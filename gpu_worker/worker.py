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
TUNNEL_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")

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
    return state["studio_loaded"] and state["tunnel_ok"] and bool(state["live_url"])


# ---------------------------------------------------------------- tunnel + probes
def tunnel_loop():
    """Keeps a Cloudflare quick tunnel to this worker open; restarts it if it dies."""
    while True:
        if not os.path.exists(CLOUDFLARED):
            state["error"] = f"cloudflared missing at {CLOUDFLARED}"
            time.sleep(30)
            continue
        log("starting tunnel")
        proc = subprocess.Popen(
            [CLOUDFLARED, "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{PORT}"],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        for line in proc.stdout:  # cloudflared prints the URL in a banner
            m = TUNNEL_RE.search(line)
            if m and m.group(0) != state["live_url"]:
                state["live_url"] = m.group(0)
                state["tunnel_ok"] = False
                log("tunnel url", state["live_url"])
        proc.wait()
        log("tunnel exited", proc.returncode)
        state["live_url"], state["tunnel_ok"] = "", False
        time.sleep(5)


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


# ---------------------------------------------------------------- routes
def status():
    return {
        "ready": ready(),
        "loading": not state["studio_loaded"],
        "active": state["active"],
        "live_url": state["live_url"] if state["tunnel_ok"] else "",
        "error": state["error"],
    }


@app.get("/health")
def health():
    s = status()
    return {"ok": True, "ready": s["ready"], "loading": s["loading"], "active": s["active"], "error": s["error"]}


@app.post("/heartbeat")
def heartbeat(body: dict, x_worker_token: str | None = Header(default=None)):
    check_token(x_worker_token)
    try:
        seconds = max(60.0, min(float(body.get("stop_after_seconds", IDLE_STOP_MINUTES * 60)), 24 * 3600.0))
    except (TypeError, ValueError):
        seconds = IDLE_STOP_MINUTES * 60
    state["deadline"] = time.time() + seconds
    return status()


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
    for fn in (tunnel_loop, probe_loop, watchdog):
        threading.Thread(target=fn, daemon=True).start()
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="warning")
