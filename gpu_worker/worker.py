"""
Drape GPU worker (live mode): the control process that sits next to the WearAct live studio.

The studio (WearAct's real-time web server, started by live_demo.sh) does the try-on on
127.0.0.1:7997. This worker:
  * opens an HTTPS tunnel (Cloudflare quick tunnel, no account needed) to itself, so phones can
    stream to the GPU over https/wss (cameras only work on secure pages);
  * proxies /ws to the studio, but only for sessions the Drape server signed (token in the URL),
    so the studio itself is never exposed;
  * reports readiness and the public tunnel URL to the Drape server's heartbeat;
  * stops its own Vast instance if the Drape server goes silent and nobody is streaming.

Endpoints (on WORKER_PORT, reachable on the Vast public port and through the tunnel):
  GET  /health                -> {"ok", "ready", "loading", "active", "error"}
  POST /heartbeat             header X-Worker-Token; body {"stop_after_seconds": int}
                              -> {"ready", "loading", "active", "live_url", "error"}
  WS   /ws?t=<sid>.<exp>.<sig> sig = base64url(HMAC-SHA256(WORKER_TOKEN, "<sid>.<exp>"))
                              -> the studio's /ws, closed when <exp> (unix seconds) passes
  POST /rtc/offer             header X-Worker-Token; body {"t", "sdp", "type": "offer", "ice_servers"}
                              -> {"sdp", "type": "answer"}: WebRTC H.264 stream (rtc.py) via our TURN relay
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.request

import uvicorn
import websockets
from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect

PORT = int(os.environ.get("WORKER_PORT", "8000"))
TOKEN = os.environ.get("WORKER_TOKEN", "")
IDLE_STOP_MINUTES = float(os.environ.get("IDLE_STOP_MINUTES", "15"))
STUDIO = os.environ.get("STUDIO_URL", "http://127.0.0.1:7997")
CLOUDFLARED = os.environ.get("CLOUDFLARED", "/root/drape/cloudflared")
SERVER = os.environ.get("DRAPE_SERVER", "").rstrip("/")  # set: report in to the server (no open port needed)
VAST_ID = os.environ.get("VAST_ID") or os.environ.get("CONTAINER_ID") or ""
TUNNEL_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")

try:  # WebRTC (rtc.py, needs aiortc): optional, the WebSocket route keeps working without it
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import rtc
    RTC_ERROR = ""
except Exception as _e:  # noqa: BLE001
    rtc = None
    RTC_ERROR = f"{type(_e).__name__}: {_e}"[:160]
try:  # Real-ESRGAN sharpening of every outgoing frame (drape_sr.py, needs torch)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import drape_sr
    if drape_sr.strength() > 0:
        drape_sr.warm_up_async()
except Exception:  # noqa: BLE001
    drape_sr = None

app = FastAPI(title="drape-gpu-worker", docs_url=None, redoc_url=None, openapi_url=None)

state = {
    "studio_loaded": False,  # WearAct model loaded and answering
    "live_url": "",  # public https URL of this worker (tunnel)
    "tunnel_ok": False,  # the tunnel reaches us from outside
    "active": 0,  # open customer streams
    "last_stream_end": time.time(),
    "deadline": time.time() + IDLE_STOP_MINUTES * 60,  # until the first heartbeat arrives
    "error": "",
}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def check_token(token: str | None):
    if not TOKEN or not token or not hmac.compare_digest(token, TOKEN):
        raise HTTPException(status_code=401, detail="unauthorised")


def session_ok(t: str) -> float:
    """Returns the expiry (unix seconds) of a valid session token, or 0."""
    try:
        sid, exp, sig = t.split(".")
        want = base64.urlsafe_b64encode(hmac.new(TOKEN.encode(), f"{sid}.{exp}".encode(), hashlib.sha256).digest()).rstrip(b"=").decode()
        if hmac.compare_digest(sig, want) and float(exp) > time.time():
            return float(exp)
    except (ValueError, AttributeError):
        pass
    return 0.0


def ready() -> bool:
    # The model answers. Phones reach us through the Cloudflare link (live_url) when it works, otherwise
    # through the Drape server's relay on our public port, so the link is not required.
    return state["studio_loaded"]


# ---------------------------------------------------------------- tunnel + probes
def tunnel_loop():
    """Keeps a Cloudflare quick tunnel to this worker open; restarts it if it dies.
    Waits longer after each failure (30 s up to 10 min): quick tunnels are rate limited per IP, and many Vast
    containers share one IP, so fast retries keep the limit (HTTP 429) from ever clearing."""
    wait = 30
    while True:
        if not os.path.exists(CLOUDFLARED):
            state["error"] = f"cloudflared missing at {CLOUDFLARED}"
            time.sleep(30)
            continue
        log("starting tunnel")
        started = time.time()
        proc = subprocess.Popen(
            [CLOUDFLARED, "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{PORT}"],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        last = ""
        for line in proc.stdout:  # cloudflared prints the URL in a banner
            if " ERR " in line or "failed" in line:
                last = line.strip()[-160:]
            m = TUNNEL_RE.search(line)
            if m and m.group(0) != state["live_url"]:
                state["live_url"] = m.group(0)
                state["tunnel_ok"] = False
                state["error"] = ""
                log("tunnel url", state["live_url"])
        proc.wait()
        state["live_url"], state["tunnel_ok"] = "", False
        if time.time() - started > 600:  # it ran fine for a while: reconnect quickly
            wait = 30
        state["error"] = f"secure link failed, retrying in {wait}s: {last}"[:200]
        log("tunnel exited", proc.returncode, last, f"retry in {wait}s")
        time.sleep(wait)
        wait = min(600, wait * 2)


def get_json(url: str, timeout: float = 8):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "drape-worker"}), timeout=timeout) as r:
        return json.loads(r.read().decode() or "{}")


def probe_loop():
    while True:
        try:
            state["studio_loaded"] = bool(get_json(f"{STUDIO}/health", 5).get("runtime_loaded"))
        except Exception:
            state["studio_loaded"] = False
        url = state["live_url"]
        if url:
            try:
                state["tunnel_ok"] = get_json(f"{url}/health", 10).get("ok") is True
            except Exception:
                state["tunnel_ok"] = False  # a fresh quick tunnel can take ~30 s to resolve
        time.sleep(10 if not ready() else 20)


# ---------------------------------------------------------------- self-stop watchdog
def stop_self(reason: str) -> bool:
    """Stops this Vast instance (data stays on disk). Uses the per-instance key Vast puts in the container."""
    cid, key = os.environ.get("CONTAINER_ID"), os.environ.get("CONTAINER_API_KEY")
    log(f"self-stop: {reason}")
    if not cid or not key:
        log("CONTAINER_ID / CONTAINER_API_KEY not set; cannot stop myself")
        return False
    req = urllib.request.Request(
        f"https://console.vast.ai/api/v0/instances/{cid}",
        data=json.dumps({"state": "stopped"}).encode(), method="PUT",
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            log("self-stop response", r.status)
            return True
    except Exception as e:
        log("self-stop failed", e)
        return False


def watchdog():
    while True:
        time.sleep(30)
        now = time.time()
        if state["active"] or now - state["last_stream_end"] < 120 or now < state["deadline"]:
            continue
        state["deadline"] = now + (600 if stop_self("no heartbeat from the Drape server and nobody streaming") else 300)


DRAPE_DIR = "/root/drape"
_restart = {"at": 0.0}


def apply_steps(steps) -> None:
    """Generation steps chosen in the Admin Panel (1 = fastest, 2 = best quality). Saved for the next start;
    a running studio with a different setting is restarted (model reload ~2-3 min) when nobody is streaming."""
    try:
        want = int(steps)
    except (TypeError, ValueError):
        return
    if want not in (1, 2):
        return
    path = os.path.join(DRAPE_DIR, "steps")
    try:
        with open(path, encoding="utf-8") as f:
            saved = f.read().strip()
    except OSError:
        saved = ""
    if saved != str(want):
        with open(path, "w", encoding="utf-8") as f:
            f.write(str(want))
    try:
        with open(os.path.join(DRAPE_DIR, "steps_running"), encoding="utf-8") as f:
            running = f.read().strip()
    except OSError:
        return  # the studio has not been started yet: it reads the saved value when it starts
    script = os.path.join(DRAPE_DIR, "live_demo.sh")
    if running == str(want) or not state["studio_loaded"] or state["active"] or not os.path.exists(script):
        return
    if time.time() - _restart["at"] < 600:  # at most one restart per 10 min
        return
    _restart["at"] = time.time()
    log(f"restarting the studio with {want} generation step(s)")
    state["studio_loaded"] = False
    subprocess.Popen(["bash", script], stdout=open(os.path.join(DRAPE_DIR, "onstart.log"), "a"), stderr=subprocess.STDOUT,
                     stdin=subprocess.DEVNULL, start_new_session=True)


def push_loop():
    """Reports our status to the Drape server every 15 s; its answer sets the self-stop deadline."""
    while True:
        if SERVER and VAST_ID.isdigit():
            try:
                body = dict(status(), vast_id=int(VAST_ID))
                req = urllib.request.Request(
                    f"{SERVER}/api/gpu/worker", data=json.dumps(body).encode(), method="POST",
                    headers={"Content-Type": "application/json", "X-Worker-Token": TOKEN, "User-Agent": "drape-worker"},
                )
                with urllib.request.urlopen(req, timeout=20) as r:
                    answer = json.loads(r.read().decode() or "{}")
                secs = float(answer.get("stop_after_seconds", 0))
                apply_steps(answer.get("steps"))
                if secs > 0:
                    state["deadline"] = time.time() + max(60.0, min(secs, 24 * 3600.0))
            except Exception as e:  # server asleep or unreachable: the watchdog deadline still applies
                log("push failed", type(e).__name__, str(e)[:120])
        time.sleep(15)


# ---------------------------------------------------------------- install progress (shown in the Admin Panel)
STAGE_FILE = os.environ.get("DRAPE_STAGE_FILE", "/root/drape/stage")
WEIGHTS_DIR = "/root/wearact_live/drape36"
WEIGHTS_GB = 13.58  # Drape3.6 FP8 generator, text encoder, Wan VAE and decoder
STAGES = [  # (start of the stage text written by live_demo.sh, percent when it begins)
    ("GPU", 2), ("System packages", 4), ("Python", 7), ("WearAct code", 10), ("PyTorch", 13),
    ("Weights", 25), ("Drape patches", 88), ("Starting", 92), ("Waiting", 94), ("READY", 99),
]
_progress = {"at": 0.0, "value": {}}


def dir_gb(path: str) -> float:
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total / 1e9


def setup_info() -> dict:
    if time.time() - _progress["at"] < 10:
        return _progress["value"]
    try:
        with open(STAGE_FILE, encoding="utf-8", errors="replace") as f:
            stage = f.read().strip()
    except OSError:
        stage = "Installing"
    if stage.startswith("Setup failed"):
        _progress["at"], _progress["value"] = time.time(), {"stage": stage[:240], "percent": 0}
        return _progress["value"]
    percent = 1
    for prefix, pct in STAGES:
        if stage.startswith(prefix):
            percent = pct
    if stage.startswith("Weights"):
        gb = dir_gb(WEIGHTS_DIR)
        percent = 25 + int(min(1.0, gb / WEIGHTS_GB) * 62)
        src = "Cloudflare R2" if stage.startswith("Weights from R2") else "VPS" if stage.startswith("Weights from VPS") else ""
        stage = f"Downloading from {src}: {gb:.1f} of {WEIGHTS_GB:.1f} GB" if src else f"Downloading the model: {gb:.1f} of {WEIGHTS_GB:.1f} GB"
    elif stage.startswith("Waiting") or stage.startswith("READY"):
        stage = "Loading the model on the GPU"
    elif stage.startswith("PyTorch"):
        stage = "Installing PyTorch"
    _progress["at"], _progress["value"] = time.time(), {"stage": stage[:100], "percent": percent}
    return _progress["value"]


# ---------------------------------------------------------------- routes
def status():
    return {
        "setup": {"stage": "Ready", "percent": 100} if ready() else setup_info(),
        "ready": ready(),
        "loading": not state["studio_loaded"],
        "active": state["active"],
        "live_url": state["live_url"] if state["tunnel_ok"] else "",
        "error": state["error"],
    }


@app.get("/health")
def health():
    s = status()
    return {"ok": True, "ready": s["ready"], "loading": s["loading"], "active": s["active"], "error": s["error"],
            "webrtc": rtc is not None}


@app.post("/heartbeat")
def heartbeat(body: dict, x_worker_token: str | None = Header(default=None)):
    check_token(x_worker_token)
    try:
        seconds = max(60.0, min(float(body.get("stop_after_seconds", IDLE_STOP_MINUTES * 60)), 24 * 3600.0))
    except (TypeError, ValueError):
        seconds = IDLE_STOP_MINUTES * 60
    state["deadline"] = time.time() + seconds
    apply_steps(body.get("steps"))
    return status()


def _stream_started():
    state["active"] += 1


def _stream_ended():
    state["active"] = max(0, state["active"] - 1)
    state["last_stream_end"] = time.time()


@app.post("/rtc/offer")
async def rtc_offer(body: dict, x_worker_token: str | None = Header(default=None)):
    """WebRTC handshake, called by the Drape server (worker key) for a signed session (token t)."""
    check_token(x_worker_token)
    if rtc is None:
        raise HTTPException(status_code=404, detail=f"webrtc unavailable: {RTC_ERROR}")
    exp = session_ok(str(body.get("t", "")))
    if not exp:
        raise HTTPException(status_code=401, detail="bad session token")
    sdp = str(body.get("sdp", ""))
    if body.get("type") != "offer" or not sdp:
        raise HTTPException(status_code=400, detail="bad offer")
    if not state["studio_loaded"]:
        raise HTTPException(status_code=409, detail="model still loading")
    try:
        return await rtc.answer_offer(sdp, exp, body.get("ice_servers") or [], STUDIO.replace("http", "ws", 1) + "/ws",
                                      _stream_started, _stream_ended)
    except Exception as e:  # noqa: BLE001
        log("rtc offer failed", type(e).__name__, str(e)[:160])
        raise HTTPException(status_code=500, detail="webrtc setup failed")


@app.websocket("/ws")
async def ws_proxy(client: WebSocket):
    exp = session_ok(client.query_params.get("t", ""))
    if not exp:
        await client.close(code=4401)
        return
    await client.accept()
    state["active"] += 1
    try:
        async with websockets.connect(STUDIO.replace("http", "ws", 1) + "/ws", max_size=None, ping_interval=20) as studio:

            async def up():
                while True:
                    msg = await client.receive()
                    if msg["type"] == "websocket.disconnect":
                        return
                    if msg.get("bytes") is not None:
                        await studio.send(msg["bytes"])
                    elif msg.get("text") is not None:
                        await studio.send(msg["text"])

            async def down():
                async for msg in studio:
                    if isinstance(msg, bytes):
                        if drape_sr is not None:  # sharpen every frame (Real-ESRGAN), same size
                            try:
                                msg = await asyncio.to_thread(drape_sr.enhance_jpeg, msg)
                            except Exception as e:
                                log("sr frame failed, sending plain", type(e).__name__, str(e)[:120])
                        await client.send_bytes(msg)
                    else:
                        await client.send_text(msg)

            tasks = [asyncio.create_task(up()), asyncio.create_task(down())]
            done, pending = await asyncio.wait(tasks, timeout=max(1.0, exp - time.time()), return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
            if not done:  # session time is up
                await client.send_text(json.dumps({"type": "session_timeout", "message": "Your live try-on time is up."}))
    except (WebSocketDisconnect, websockets.ConnectionClosed, OSError) as e:
        log("stream ended", type(e).__name__)
    finally:
        state["active"] -= 1
        state["last_stream_end"] = time.time()
        try:
            await client.close()
        except RuntimeError:
            pass


if __name__ == "__main__":
    if len(TOKEN) < 24:
        log("WORKER_TOKEN is missing or shorter than 24 characters; refusing to start")
        sys.exit(1)
    for fn in (tunnel_loop, probe_loop, watchdog, push_loop):
        threading.Thread(target=fn, daemon=True).start()
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="warning")
