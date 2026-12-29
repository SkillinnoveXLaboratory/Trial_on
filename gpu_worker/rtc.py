"""
WebRTC live video for the Drape GPU worker (H.264 both ways, through our TURN relay on the VPS).

Why: the WebSocket route sends one JPEG per frame over TCP through Render. Phone uplinks stall on
that (head-of-line blocking, ~25 Mbit/s), which capped the app at ~11-14 FPS. WebRTC sends video as
a real codec (H.264, ~2-3 Mbit/s) over UDP with congestion control, and the phone decodes it in hardware.

  phone camera --H.264/RTP--> TURN (VPS) --> this worker --JPEG q90--> WearAct studio (127.0.0.1)
  phone screen <--H.264/RTP-- TURN (VPS) <-- this worker <--JPEG----- WearAct studio
  JSON control (start, change_garment, queue, errors) rides a data channel named "ctl".

The worker's /rtc/offer route (worker.py) calls `answer_offer` with the phone's SDP offer, the signed
session token's expiry and the TURN servers the Drape server issued.
"""
from __future__ import annotations

import asyncio
import collections
import io
import json
import os
import time
from fractions import Fraction

import numpy as np
import websockets
from aiortc import (MediaStreamTrack, RTCConfiguration, RTCIceServer, RTCPeerConnection,
                    RTCSessionDescription)
from av import VideoFrame
from PIL import Image

try:  # optional Real-ESRGAN sharpening of the outgoing frames (needs torch; off unless /root/drape/sr is set)
    import drape_sr
except Exception:  # pragma: no cover
    drape_sr = None

W, H = 480, 832  # the frame WearAct expects (portrait)
IN_JPEG_QUALITY = 90  # local hop to the studio: quality is free here
PREBUFFER, MAX_QUEUE = 6, 48
CLOCK = 90000

sessions: set = set()


def _mbit(name: str, default: float) -> int:
    """A bitrate in Mbit/s from the environment (DRAPE_RTC_MIN / _START / _MAX) or /root/drape/rtc_min etc."""
    try:
        val = os.environ.get(name) or open("/root/drape/" + name[6:].lower()).read().strip()
        return int(float(val) * 1_000_000)
    except Exception:  # noqa: BLE001
        return int(default * 1_000_000)


def tune_bitrates(start=None, low=None, high=None):
    """aiortc starts video at 0.5-1 Mbit/s and lowers it to its floor when the network looks busy, which turned the
    sharpened 720x1248 picture hazy a minute into a session. The floor is 3 Mbit/s now, so the picture stays sharp
    (on a link that cannot carry that, frames are late rather than blurred)."""
    start = start or _mbit("DRAPE_RTC_START", 4.5)
    low = low or _mbit("DRAPE_RTC_MIN", 3)
    high = high or _mbit("DRAPE_RTC_MAX", 8)
    print(f"[rtc] video bitrate {low / 1e6:g}-{high / 1e6:g} Mbit/s (start {start / 1e6:g})", flush=True)
    try:
        from aiortc.codecs import h264, vpx
        for mod in (h264, vpx):
            for name, val in (("DEFAULT_BITRATE", start), ("MIN_BITRATE", low), ("MAX_BITRATE", high)):
                if hasattr(mod, name):
                    setattr(mod, name, val)
    except Exception:
        pass


tune_bitrates()


def cover_crop(frame: VideoFrame) -> np.ndarray:
    """Camera frame (any size) -> 480x832 RGB, centre crop like CSS object-fit: cover."""
    w, h = frame.width, frame.height
    s = max(W / w, H / h)
    sw, sh = max(W, round(w * s)), max(H, round(h * s))
    rgb = frame.reformat(width=sw, height=sh, format="rgb24").to_ndarray()
    y, x = (sh - H) // 2, (sw - W) // 2
    return rgb[y:y + H, x:x + W]


def to_jpeg(rgb: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, format="JPEG", quality=IN_JPEG_QUALITY)
    return buf.getvalue()


def from_jpeg(data: bytes) -> np.ndarray:
    return np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))


def studio_frame(data: bytes) -> np.ndarray:
    """A try-on frame from the studio, sharpened with Real-ESRGAN when it is switched on."""
    rgb = from_jpeg(data)
    enh = drape_sr.get() if drape_sr else None
    if enh is not None:
        try:
            return enh(rgb)
        except Exception as e:
            print(f"[sr] frame failed, sending plain: {e}", flush=True)
    return rgb


if drape_sr is not None and drape_sr.strength() > 0:
    drape_sr.warm_up_async()


class PacedTrack(MediaStreamTrack):
    """Outgoing try-on video. WearAct delivers frames in bursts (8 frames per chunk); sending them as they
    come looks like jump-pause-jump. Frames are queued and released at the rate they arrive on average,
    keeping about two chunks buffered (adds ~one chunk of delay, motion stays steady)."""
    kind = "video"

    def __init__(self):
        super().__init__()
        self.q: collections.deque = collections.deque(maxlen=MAX_QUEUE)
        self.arrivals: collections.deque = collections.deque(maxlen=90)
        self.event = asyncio.Event()
        self.playing = False
        self.next_at = 0.0
        self.t0 = time.monotonic()
        self.last = np.zeros((H, W, 3), np.uint8)
        self.sent = 0

    def push(self, rgb: np.ndarray):
        self.arrivals.append(time.monotonic())
        self.q.append(rgb)
        self.event.set()

    def rate(self) -> float:
        a = self.arrivals
        if len(a) < 9 or a[-1] - a[0] < 0.5:
            return 20.0
        return (len(a) - 1) / (a[-1] - a[0])

    def frame(self, rgb: np.ndarray) -> VideoFrame:
        f = VideoFrame.from_ndarray(rgb, format="rgb24")
        f.pts = int((time.monotonic() - self.t0) * CLOCK)
        f.time_base = Fraction(1, CLOCK)
        return f

    async def recv(self) -> VideoFrame:
        while not self.q or (not self.playing and len(self.q) < PREBUFFER):
            if not self.q:
                self.playing = False
            self.event.clear()
            try:
                await asyncio.wait_for(self.event.wait(), 0.5)
            except asyncio.TimeoutError:
                if self.sent:  # keep the stream alive with the last frame; nothing before the first one
                    return self.frame(self.last)
        now = time.monotonic()
        if not self.playing:
            self.playing, self.next_at = True, now
        if now < self.next_at:
            await asyncio.sleep(self.next_at - now)
            now = time.monotonic()
        fps = max(8.0, min(30.0, self.rate()))
        adjust = 1.15 if len(self.q) > 16 else 0.85 if len(self.q) < 4 else 1.0
        self.next_at = max(self.next_at + 1.0 / (fps * adjust), now - 0.05)
        self.last = self.q.popleft()
        self.sent += 1
        return self.frame(self.last)


class Session:
    def __init__(self, exp: float, studio_url: str, on_end):
        self.exp = exp
        self.studio_url = studio_url
        self.on_end = on_end
        self.out = PacedTrack()
        self.pc: RTCPeerConnection | None = None
        self.dc = None
        self.dc_backlog: list[str] = []
        self.studio = None
        self.started = False  # the studio said "started": camera frames go to it from now on
        self.busy = False  # a frame is on its way to the studio
        self.frames_in = 0
        self.closed = False
        self.tasks: list[asyncio.Task] = []

    # --- control channel -------------------------------------------------
    def to_phone(self, obj_or_text):
        text = obj_or_text if isinstance(obj_or_text, str) else json.dumps(obj_or_text)
        if self.dc is not None and self.dc.readyState == "open":
            self.dc.send(text)
        elif len(self.dc_backlog) < 50:
            self.dc_backlog.append(text)

    def attach_channel(self, dc):
        self.dc = dc

        @dc.on("open")
        def _open():
            for t in self.dc_backlog:
                dc.send(t)
            self.dc_backlog.clear()

        @dc.on("message")
        def _msg(m):
            if isinstance(m, str) and self.studio is not None:
                asyncio.ensure_future(self.studio.send(m))

        if dc.readyState == "open":
            _open()

    # --- media -------------------------------------------------------------
    async def pump_camera(self, track):
        while not self.closed:
            try:
                frame = await track.recv()
            except Exception:
                return
            self.frames_in += 1
            if not self.started or self.busy or self.studio is None:
                continue  # drop: the studio only wants frames once started, and never a backlog
            self.busy = True
            asyncio.ensure_future(self.send_frame(frame))

    async def send_frame(self, frame):
        try:
            data = await asyncio.to_thread(lambda: to_jpeg(cover_crop(frame)))
            await self.studio.send(data)
        except Exception:
            pass
        finally:
            self.busy = False

    async def pump_studio(self):
        async with websockets.connect(self.studio_url, max_size=None, ping_interval=20) as studio:
            self.studio = studio
            async for msg in studio:
                if isinstance(msg, bytes):
                    try:
                        self.out.push(await asyncio.to_thread(studio_frame, msg))
                    except Exception:
                        pass
                    continue
                try:
                    kind = json.loads(msg).get("type")
                except ValueError:
                    continue
                if kind == "output_frame":
                    continue  # per-frame metadata, not needed on the phone
                if kind == "started":
                    self.started = True
                self.to_phone(msg)

    async def stats(self):
        last_in, last_out = 0, 0
        while not self.closed:
            await asyncio.sleep(1)
            self.to_phone({"type": "drape_stats", "in_fps": self.frames_in - last_in, "out_fps": self.out.sent - last_out})
            last_in, last_out = self.frames_in, self.out.sent

    async def run(self):
        try:
            self.tasks.append(asyncio.ensure_future(self.stats()))
            studio = asyncio.ensure_future(self.pump_studio())
            self.tasks.append(studio)
            done, _ = await asyncio.wait([studio], timeout=max(1.0, self.exp - time.time()))
            if not done:
                self.to_phone({"type": "session_timeout", "message": "Your live try-on time is up."})
                await asyncio.sleep(0.5)
        except Exception:
            pass
        finally:
            await self.close()

    async def close(self):
        if self.closed:
            return
        self.closed = True
        for t in self.tasks:
            t.cancel()
        try:
            if self.studio is not None:
                await self.studio.close()
        except Exception:
            pass
        try:
            if self.pc is not None:
                await self.pc.close()
        except Exception:
            pass
        sessions.discard(self)
        self.on_end()


def ice_config(servers: list) -> RTCConfiguration:
    out = []
    for s in servers or []:
        urls = s.get("urls")
        if not urls:
            continue
        out.append(RTCIceServer(urls=urls, username=s.get("username"), credential=s.get("credential")))
    return RTCConfiguration(iceServers=out)


async def answer_offer(sdp: str, exp: float, ice_servers: list, studio_url: str, on_start, on_end) -> dict:
    sess = Session(exp, studio_url, on_end)
    pc = RTCPeerConnection(ice_config(ice_servers))
    sess.pc = pc
    sessions.add(sess)
    on_start()

    @pc.on("datachannel")
    def _dc(dc):
        sess.attach_channel(dc)

    @pc.on("track")
    def _track(track):
        if track.kind == "video":
            sess.tasks.append(asyncio.ensure_future(sess.pump_camera(track)))

    @pc.on("connectionstatechange")
    async def _state():
        if pc.connectionState in ("failed", "closed"):
            await sess.close()

    try:
        await pc.setRemoteDescription(RTCSessionDescription(sdp=sdp, type="offer"))
        pc.addTrack(sess.out)  # reuses the phone's sendrecv video transceiver
        await pc.setLocalDescription(await pc.createAnswer())  # gathers host + TURN candidates
    except Exception:
        await sess.close()
        raise
    asyncio.ensure_future(sess.run())

    # The phone has 30 s to connect; otherwise the session is dropped (frees the studio).
    async def watchdog():
        await asyncio.sleep(30)
        if pc.connectionState not in ("connected",) and not sess.closed:
            await sess.close()
    asyncio.ensure_future(watchdog())
    return {"sdp": pc.localDescription.sdp, "type": pc.localDescription.type}
