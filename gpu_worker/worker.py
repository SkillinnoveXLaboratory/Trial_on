"""
Drape GPU worker: runs WearAct live video try-on on a Vast.ai GPU.

Endpoints (all but /health need header  X-Worker-Token: $WORKER_TOKEN):
  GET  /health      -> {"ok", "ready", "loading", "busy", "error"}
  POST /heartbeat   {"stop_after_seconds": int} -> {"ready", "busy"}
       The Drape server calls this every ~15 s. If it stops calling (server asleep or crashed) and
       the GPU is idle past the deadline, the worker stops its own Vast instance so no money is wasted.
  POST /tryon       multipart: video (file), garment (file), prompt, garment_key, max_seconds -> video/mp4

Notes
  * Low-VRAM mode: the T5 text encoder (~11 GB) runs on the CPU, so 24 GB GPUs work.
  * Prompt embeddings are cached per garment on disk, so a garment's 1-3 min T5 cost is paid once.
  * One try-on at a time (GPU lock). A second request gets 409 and the server retries.
"""
from __future__ import annotations

import hashlib
import hmac
import io
import json
import os
import sys
import tempfile
import threading
import time
import traceback
import urllib.request
from pathlib import Path

import numpy as np
import torch
import uvicorn
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse, Response
from PIL import Image

WEARACT_DIR = Path(os.environ.get("WEARACT_DIR", "/workspace/WearAct"))
WEIGHTS = WEARACT_DIR / "weights"
CACHE_DIR = Path(os.environ.get("DRAPE_CACHE", "/workspace/drape_cache"))
PORT = int(os.environ.get("WORKER_PORT", "8000"))
TOKEN = os.environ.get("WORKER_TOKEN", "")
TARGET_FPS = float(os.environ.get("TARGET_FPS", "16"))
MAX_SECONDS_CAP = float(os.environ.get("MAX_SECONDS_CAP", "10"))
IDLE_STOP_MINUTES = float(os.environ.get("IDLE_STOP_MINUTES", "15"))
DEVICE = os.environ.get("DEVICE", "cuda:0")

sys.path.insert(0, str(WEARACT_DIR / "inference"))
CACHE_DIR.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

app = FastAPI(title="drape-gpu-worker", docs_url=None, redoc_url=None, openapi_url=None)

state = {
    "pipe": None,
    "loading": True,
    "error": "",
    "busy": False,
    "deadline": time.time() + IDLE_STOP_MINUTES * 60,  # until the first heartbeat arrives
    "last_job_end": time.time(),
    "jobs": 0,
}
gpu_lock = threading.Lock()


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def check_token(token: str | None):
    if not TOKEN or not token or not hmac.compare_digest(token, TOKEN):
        raise HTTPException(status_code=401, detail="unauthorised")


# ---------------------------------------------------------------- model
def load_model():
    try:
        from pipeline_wan import WanVideoEditPipeline  # noqa: WPS433 (WearAct repo)

        t0 = time.time()
        torch.cuda.set_device(torch.device(DEVICE))
        pipe = WanVideoEditPipeline.from_pretrained(
            str(WEIGHTS / "Wan2.2-TI2V-5B"),
            checkpoint=str(WEIGHTS / "WearAct-480p" / "model.safetensors"),
            allow_legacy_checkpoint=True,
        ).to(DEVICE)

        # Low-VRAM: keep T5 on the CPU, cache each prompt's embedding on disk.
        te = pipe.text_encoder.to("cpu")
        torch.cuda.empty_cache()
        dev = torch.device(DEVICE)
        memory_cache: dict[str, object] = {}

        def cached_text_forward(text_prompts):
            prompt = text_prompts[0]
            key = hashlib.sha256(prompt.encode("utf-8")).hexdigest()[:32]
            path = CACHE_DIR / f"emb_{key}.pt"
            if key in memory_cache:
                ctx = memory_cache[key]
            elif path.exists():
                ctx = torch.load(path, map_location="cpu", weights_only=True)
                memory_cache[key] = ctx
            else:
                s = time.time()
                ids, mask = te.tokenizer(text_prompts)
                seq_lens = mask.gt(0).sum(dim=1).long()
                with torch.no_grad():
                    ctx = te.text_encoder(ids, mask)
                for u, v in zip(ctx, seq_lens):
                    u[v:] = 0.0
                ctx = [u.detach().cpu() for u in ctx] if isinstance(ctx, (list, tuple)) else ctx.detach().cpu()
                torch.save(ctx, path)
                memory_cache[key] = ctx
                log(f"T5 on CPU {time.time() - s:.1f}s (cached {key})")
            moved = [u.to(dev) for u in ctx] if isinstance(ctx, (list, tuple)) else ctx.to(dev)
            return {"prompt_embeds": moved}

        te.forward = cached_text_forward
        state["pipe"] = pipe
        log(f"model ready in {time.time() - t0:.0f}s, GPU memory {torch.cuda.memory_allocated() / 1e9:.1f} GB")
    except Exception as e:  # keep the process alive so /health can report the error
        state["error"] = f"{type(e).__name__}: {e}"
        log("model load failed\n" + traceback.format_exc())
    finally:
        state["loading"] = False


def read_video(path: str, max_seconds: float):
    """Returns (frames [T,H,W,3], fps) at about TARGET_FPS, at most max_seconds long.
    Uses WearAct's own reader (same format its CLI feeds the pipeline), then drops frames to TARGET_FPS."""
    try:
        from main import _read_video_rgb  # WearAct inference/main.py
    except Exception:
        _read_video_rgb = None
    if _read_video_rgb is not None:
        import av

        with av.open(path) as c:
            s = c.streams.video[0]
            src_fps = float(s.average_rate or s.guessed_rate or 30)
        video, fps = _read_video_rgb(Path(path), max_frames=int(max_seconds * src_fps) + 1)
        fps = float(fps or src_fps)
        step = max(1, round(fps / TARGET_FPS))
        video = video[::step]
        if len(video) < 5:
            raise HTTPException(status_code=422, detail="The clip is too short. Record at least 1 second.")
        return video, fps / step

    import av

    with av.open(path) as container:
        stream = container.streams.video[0]
        src_fps = float(stream.average_rate or stream.guessed_rate or 30)
        step = max(1, round(src_fps / TARGET_FPS))
        out_fps = src_fps / step
        limit = int(max_seconds * out_fps)
        frames = []
        for i, frame in enumerate(container.decode(stream)):
            if i % step:
                continue
            frames.append(frame.to_ndarray(format="rgb24"))
            if len(frames) >= limit:
                break
    if len(frames) < 5:
        raise HTTPException(status_code=422, detail="The clip is too short. Record at least 1 second.")
    return np.stack(frames), out_fps


def write_mp4(frames_iter, fps: float) -> bytes:
    """Encodes float frames [0,1] to H.264 MP4 (falls back to MPEG-4 if H.264 is unavailable)."""
    import av

    tmp = tempfile.NamedTemporaryFile(suffix=".mp4", delete=False)
    tmp.close()
    container = av.open(tmp.name, mode="w")
    stream = None
    try:
        for chunk in frames_iter:
            for f in chunk:
                img = (np.clip(f, 0.0, 1.0) * 255).astype(np.uint8)
                if stream is None:
                    h, w = img.shape[:2]
                    for codec in ("libx264", "h264", "libopenh264", "mpeg4"):
                        try:
                            stream = container.add_stream(codec, rate=round(fps))
                            break
                        except Exception:  # codec not built into this FFmpeg
                            continue
                    stream.width, stream.height = w - w % 2, h - h % 2
                    stream.pix_fmt = "yuv420p"
                    if stream.codec_context.name in ("libx264", "h264"):
                        stream.options = {"crf": "20", "preset": "veryfast", "movflags": "+faststart"}
                img = img[: stream.height, : stream.width]
                for packet in stream.encode(av.VideoFrame.from_ndarray(img, format="rgb24")):
                    container.mux(packet)
        if stream is not None:
            for packet in stream.encode():
                container.mux(packet)
    finally:
        container.close()
    data = Path(tmp.name).read_bytes()
    os.unlink(tmp.name)
    return data


# ---------------------------------------------------------------- self-stop watchdog
def stop_self(reason: str):
    """Stops this Vast instance (data stays on disk). Uses the per-instance key Vast puts in the container."""
    cid = os.environ.get("CONTAINER_ID")
    key = os.environ.get("CONTAINER_API_KEY")
    log(f"self-stop: {reason}")
    if not cid or not key:
        log("CONTAINER_ID / CONTAINER_API_KEY not set; cannot stop myself")
        return False
    req = urllib.request.Request(
        f"https://console.vast.ai/api/v0/instances/{cid}",
        data=json.dumps({"state": "stopped"}).encode(),
        method="PUT",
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
        if state["busy"]:
            continue
        if now > state["deadline"] and now - state["last_job_end"] > 120:
            if stop_self(f"no heartbeat from the Drape server and idle past deadline"):
                state["deadline"] = now + 600  # don't spam while Vast stops us
            else:
                state["deadline"] = now + 300


# ---------------------------------------------------------------- routes
@app.get("/health")
def health():
    return {"ok": True, "ready": state["pipe"] is not None, "loading": state["loading"], "busy": state["busy"], "error": state["error"]}


@app.post("/heartbeat")
def heartbeat(body: dict, x_worker_token: str | None = Header(default=None)):
    check_token(x_worker_token)
    seconds = body.get("stop_after_seconds", IDLE_STOP_MINUTES * 60)
    try:
        seconds = max(60.0, min(float(seconds), 24 * 3600.0))
    except (TypeError, ValueError):
        seconds = IDLE_STOP_MINUTES * 60
    state["deadline"] = time.time() + seconds
    return {"ready": state["pipe"] is not None, "busy": state["busy"], "loading": state["loading"], "error": state["error"], "jobs": state["jobs"]}


@app.post("/tryon")
def tryon(
    video: UploadFile = File(...),
    garment: UploadFile = File(...),
    prompt: str = Form(...),
    garment_key: str = Form(""),
    max_seconds: float = Form(6),
    x_worker_token: str | None = Header(default=None),
):
    check_token(x_worker_token)
    pipe = state["pipe"]
    if pipe is None:
        raise HTTPException(status_code=503, detail=state["error"] or "Model is still loading")
    if not gpu_lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="GPU busy")
    state["busy"] = True
    t0 = time.time()
    tmp_path = None
    try:
        if len(prompt) > 600:
            raise HTTPException(status_code=400, detail="Prompt too long")
        max_seconds = max(1.0, min(float(max_seconds), MAX_SECONDS_CAP))
        with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as f:
            f.write(video.file.read())
            tmp_path = f.name
        frames, fps = read_video(tmp_path, max_seconds)
        try:
            reference = Image.open(io.BytesIO(garment.file.read())).convert("RGB")
        except Exception:
            raise HTTPException(status_code=400, detail="Garment image is not valid")

        def chunks():
            for chunk in pipe.stream(prompt, frames, reference, seed=42):
                yield chunk.frames

        data = write_mp4(chunks(), fps)
        state["jobs"] += 1
        log(f"try-on {garment_key or '-'}: {len(frames)} frames @ {fps:.1f} fps in {time.time() - t0:.1f}s")
        return Response(content=data, media_type="video/mp4")
    except HTTPException:
        raise
    except torch.cuda.OutOfMemoryError:
        torch.cuda.empty_cache()
        raise HTTPException(status_code=422, detail="The clip is too large for this GPU. Record a shorter clip.")
    except Exception as e:
        log("try-on failed\n" + traceback.format_exc())
        raise HTTPException(status_code=500, detail=f"Try-on failed: {type(e).__name__}")
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.unlink(tmp_path)
        state["busy"] = False
        state["last_job_end"] = time.time()
        gpu_lock.release()


@app.exception_handler(Exception)
def unhandled(_req, exc):
    log("unhandled", exc)
    return JSONResponse(status_code=500, content={"detail": "Internal error"})


if __name__ == "__main__":
    if len(TOKEN) < 24:
        log("WORKER_TOKEN is missing or shorter than 24 characters; refusing to start")
        sys.exit(1)
    threading.Thread(target=load_model, daemon=True).start()
    threading.Thread(target=watchdog, daemon=True).start()
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="warning")
