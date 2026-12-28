"""Measure WearAct's real FPS and save its output frames, on the GPU machine itself.

It plays a test video into the running studio (ws://127.0.0.1:7997/ws) like a phone camera
would (480x832 JPEG frames at 30 FPS), saves every try-on frame that comes back and reports
the frames per second. Run on the GPU, so the network is not part of the number.

usage (in the WearAct venv, studio running):
  python drape_bench.py run --label bf16  [--seconds 45]
  python drape_bench.py run --label fp8
  python drape_bench.py compare bf16 fp8         # side-by-side video + still frames
Results go to /root/bench/<label>/ (frames, summary.json, video.mp4).
"""
import argparse
import asyncio
import base64
import json
import os
import statistics
import time

import cv2
import numpy as np

W, H, FPS = 480, 832, 30
OUT = "/root/bench"
EX = "/root/wearact_live/WearAct/assets/examples/dance_01"


def frames_from(video):
    cap = cv2.VideoCapture(video)
    frames = []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        h, w = f.shape[:2]
        s = min(w / W, h / H)  # centre crop to 480:832, then resize (like the phone page)
        cw, ch = int(W * s), int(H * s)
        x, y = (w - cw) // 2, (h - ch) // 2
        f = cv2.resize(f[y:y + ch, x:x + cw], (W, H), interpolation=cv2.INTER_AREA)
        frames.append(cv2.imencode(".jpg", f, [cv2.IMWRITE_JPEG_QUALITY, 60])[1].tobytes())
    if not frames:
        raise SystemExit(f"no frames in {video}")
    return frames


async def run(args):
    import websockets
    out = os.path.join(OUT, args.label)
    os.makedirs(out, exist_ok=True)
    for f in os.listdir(out):
        if f.endswith(".jpg"):
            os.remove(os.path.join(out, f))
    frames = frames_from(args.video)
    with open(args.ref, "rb") as fh:
        ref = "data:image/png;base64," + base64.b64encode(fh.read()).decode()
    prompt = open(args.prompt_file, encoding="utf8").read().strip()

    got, profiles, sent = [], {}, 0
    started = asyncio.Event()
    async with websockets.connect("ws://127.0.0.1:7997/ws", max_size=16 * 2**20) as ws:
        async def receiver():
            async for msg in ws:
                if isinstance(msg, bytes):
                    got.append(time.perf_counter())
                    with open(os.path.join(out, f"{len(got):05d}.jpg"), "wb") as fh:
                        fh.write(msg)
                    continue
                m = json.loads(msg)
                t = m.get("type")
                if t == "session_granted":
                    await ws.send(json.dumps({"type": "start", "source": "camera", "prompt": prompt,
                                              "ref_image": ref, "fps": FPS, "width": W, "height": H,
                                              "input_codec": "mjpeg", "output_codec": "mjpeg",
                                              "output_quality": 90}))
                elif t == "started":
                    started.set()
                elif t == "output_frame" and isinstance(m.get("profile"), dict):
                    p = m["profile"]
                    if "chunk_idx" in p:
                        profiles[p["chunk_idx"]] = p
                elif t == "error":
                    print("[bench] studio error:", m.get("message"))

        rx = asyncio.create_task(receiver())
        await asyncio.wait_for(started.wait(), 600)
        t0 = time.perf_counter()
        while time.perf_counter() - t0 < args.seconds:
            await ws.send(frames[sent % len(frames)])
            sent += 1
            await asyncio.sleep(max(0.0, t0 + sent / FPS - time.perf_counter()))
        await asyncio.sleep(3)  # let the last chunks arrive
        rx.cancel()

    warm = [t for t in got if t - t0 >= args.warmup]
    span = (warm[-1] - warm[0]) if len(warm) > 1 else 0
    fps = (len(warm) - 1) / span if span > 0 else 0.0
    per_sec = {}
    for t in warm:
        per_sec[int(t - t0)] = per_sec.get(int(t - t0), 0) + 1
    dit = [p["t_dit"] for i, p in sorted(profiles.items()) if i >= 3 and "t_dit" in p]
    total = [sum(p.get(k, 0) for k in ("t_encode", "t_dit", "t_decode", "t_pack"))
             for i, p in sorted(profiles.items()) if i >= 3]
    frames_per_chunk = 8
    summary = {
        "label": args.label, "gpu": gpu_name(), "quant": os.environ.get("DRAPE_QUANT", "none"),
        "sent_frames": sent, "output_frames": len(got),
        "output_fps": round(fps, 1),
        "slowest_second_fps": min(per_sec.values()) if per_sec else 0,
        "gpu_dit_s_per_chunk": round(statistics.median(dit), 3) if dit else None,
        "gpu_total_s_per_chunk": round(statistics.median(total), 3) if total else None,
        "gpu_capacity_fps": round(frames_per_chunk / statistics.median(total), 1) if total else None,
        "gpu_memory_gb": gpu_mem(),
    }
    json.dump(summary, open(os.path.join(out, "summary.json"), "w"), indent=2)
    make_video(out, max(1.0, fps or FPS))
    print(json.dumps(summary, indent=2))


def gpu_name():
    try:
        import subprocess
        return subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
                              capture_output=True, text=True).stdout.strip()
    except Exception:
        return ""


def gpu_mem():
    try:
        import subprocess
        r = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True).stdout.strip()
        return round(int(r.splitlines()[0]) / 1024, 1)
    except Exception:
        return None


def _jpgs(d):
    return sorted(os.path.join(d, f) for f in os.listdir(d) if f.endswith(".jpg"))


def make_video(d, fps):
    import imageio.v2 as imageio
    files = _jpgs(d)
    if not files:
        return
    with imageio.get_writer(os.path.join(d, "video.mp4"), fps=fps, quality=8) as w:
        for f in files:
            w.append_data(cv2.cvtColor(cv2.imread(f), cv2.COLOR_BGR2RGB))


def compare(a, b):
    import imageio.v2 as imageio
    fa, fb = _jpgs(os.path.join(OUT, a)), _jpgs(os.path.join(OUT, b))
    n = min(len(fa), len(fb))
    if not n:
        raise SystemExit("run both labels first")
    dst = os.path.join(OUT, f"compare_{a}_vs_{b}")
    os.makedirs(dst, exist_ok=True)

    def pair(i):
        x, y = cv2.imread(fa[i]), cv2.imread(fb[i])
        y = cv2.resize(y, (x.shape[1], x.shape[0]))
        img = np.hstack([x, y])
        for text, ox in ((a, 10), (b, x.shape[1] + 10)):
            cv2.putText(img, text, (ox, 34), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 255), 2)
        return img

    with imageio.get_writer(os.path.join(dst, "side_by_side.mp4"), fps=15, quality=8) as w:
        for i in range(n):
            w.append_data(cv2.cvtColor(pair(i), cv2.COLOR_BGR2RGB))
    for k, i in enumerate(np.linspace(n // 4, n - 1, 4).astype(int)):
        cv2.imwrite(os.path.join(dst, f"still_{k + 1}.jpg"), pair(i))
    print(f"[bench] wrote {dst}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--label", required=True)
    r.add_argument("--seconds", type=float, default=45)
    r.add_argument("--warmup", type=float, default=10)
    r.add_argument("--video", default=os.path.join(EX, "input.mp4"))
    r.add_argument("--ref", default=os.path.join(EX, "reference.png"))
    r.add_argument("--prompt-file", default=os.path.join(EX, "prompt.txt"))
    c = sub.add_parser("compare")
    c.add_argument("a")
    c.add_argument("b")
    args = ap.parse_args()
    asyncio.run(run(args)) if args.cmd == "run" else compare(args.a, args.b)
