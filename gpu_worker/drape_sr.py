"""Optional sharper live frames: Real-ESRGAN compact on each try-on frame before it is sent to the phone.

realesr-general-x4v3 blended with realesr-general-wdn-x4v3 ("denoise strength", 0.5 keeps more fabric
texture), FP16 on the GPU, ~10-15 ms a 480x832 frame on an RTX 5090. The 4x result is reduced to 720x1248:
1.5x the model frame, the largest portrait size inside H.264 level 3.1 (aiortc's encoder setting); the phone's
own sharpening scales it to the screen.

Every frame, on both routes: WebRTC frames go out at 720x1248, relay frames are sharpened and kept at their
size. Strength from /root/drape/sr (onstart.sh writes "0.5"; "0" = off) or DRAPE_SR. Needs torch in the
worker's venv (onstart.sh installs it). Only if it cannot load or a frame fails is the plain frame sent.

Real-ESRGAN: Copyright (c) 2021 Xintao Wang, BSD 3-Clause License (https://github.com/xinntao/Real-ESRGAN).
"""
from __future__ import annotations

import io
import os
import threading
import time
import urllib.request

import numpy as np

DRAPE_DIR = "/root/drape"
WEIGHTS = {
    "realesr-general-x4v3.pth": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth",
    "realesr-general-wdn-x4v3.pth": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-wdn-x4v3.pth",
}
OUT_W, OUT_H = 720, 1248


def strength() -> float:
    """Denoise strength from DRAPE_SR or /root/drape/sr; 0 = off."""
    raw = os.environ.get("DRAPE_SR")
    if raw is None:
        try:
            with open(os.path.join(DRAPE_DIR, "sr"), encoding="utf-8") as f:
                raw = f.read().strip()
        except OSError:
            raw = "0"
    try:
        v = float(raw)
    except ValueError:
        return 0.0
    return max(0.0, min(1.0, v))


class Enhancer:
    def __init__(self, dn: float):
        import torch
        import torch.nn as nn
        import torch.nn.functional as F

        class SRVGGNetCompact(nn.Module):  # architecture from xinntao/Real-ESRGAN (BSD-3-Clause)
            def __init__(self, feat=64, convs=32, up=4):
                super().__init__()
                self.up = up
                body = [nn.Conv2d(3, feat, 3, 1, 1), nn.PReLU(num_parameters=feat)]
                for _ in range(convs):
                    body += [nn.Conv2d(feat, feat, 3, 1, 1), nn.PReLU(num_parameters=feat)]
                body += [nn.Conv2d(feat, 3 * up * up, 3, 1, 1)]
                self.body = nn.ModuleList(body)
                self.shuffle = nn.PixelShuffle(up)

            def forward(self, x):
                y = x
                for m in self.body:
                    y = m(y)
                return self.shuffle(y) + F.interpolate(x, scale_factor=self.up, mode="nearest")

        self.torch, self.F = torch, F
        wdir = os.path.join(DRAPE_DIR, "sr_weights")
        os.makedirs(wdir, exist_ok=True)
        for name, url in WEIGHTS.items():
            path = os.path.join(wdir, name)
            if not os.path.isfile(path):
                urllib.request.urlretrieve(url, path + ".part")
                os.replace(path + ".part", path)

        def load(name):
            sd = torch.load(os.path.join(wdir, name), map_location="cpu")
            return sd.get("params", sd)

        sd = load("realesr-general-x4v3.pth")
        if dn < 1:
            wd = load("realesr-general-wdn-x4v3.pth")
            sd = {k: dn * sd[k] + (1 - dn) * wd[k] for k in sd}
        net = SRVGGNetCompact()
        net.load_state_dict(sd, strict=True)
        torch.backends.cudnn.benchmark = True
        self.net = net.eval().cuda().half().to(memory_format=torch.channels_last)
        self.lock = threading.Lock()
        with torch.inference_mode():  # warm-up (cuDNN picks its kernels)
            self(np.zeros((832, 480, 3), np.uint8))

    def __call__(self, rgb: np.ndarray, size: tuple[int, int] | None = None) -> np.ndarray:
        """Sharpened copy of an RGB frame, (width, height) = size or 720x1248 (portrait)."""
        torch, F = self.torch, self.F
        with self.lock, torch.inference_mode():
            x = torch.from_numpy(np.array(rgb, dtype=np.uint8, copy=True)).cuda(non_blocking=True)
            x = x.permute(2, 0, 1)[None].half().div_(255).contiguous(memory_format=torch.channels_last)
            h, w = rgb.shape[:2]
            ow, oh = size or ((OUT_W, OUT_H) if h >= w else (OUT_H, OUT_W))
            y = F.interpolate(self.net(x), size=(oh, ow), mode="area")
            return y[0].clamp_(0, 1).mul_(255).round_().byte().permute(1, 2, 0).contiguous().cpu().numpy()


_state = {"enh": None, "tried": None, "failed_at": 0.0}
_load_lock = threading.Lock()


def get() -> Enhancer | None:
    """The enhancer if switched on and working, else None. Loads (once per strength) on first use."""
    dn = strength()
    if dn <= 0:
        return None
    with _load_lock:
        # load when the strength changes, and retry a failed load every minute (on a new GPU torch is
        # still being installed when the worker starts)
        retry = _state["enh"] is None and time.time() - _state["failed_at"] > 60
        if _state["tried"] != dn or retry:
            _state["tried"] = dn
            _state["enh"] = None
            try:
                _state["enh"] = Enhancer(dn)
                print(f"[sr] Real-ESRGAN compact on (denoise {dn}), frames {OUT_W}x{OUT_H}", flush=True)
            except Exception as e:  # no torch (yet), no GPU memory, no download: plain frames for now
                _state["failed_at"] = time.time()
                print(f"[sr] not loaded, retrying in 60 s: {type(e).__name__}: {str(e)[:120]}", flush=True)
        return _state["enh"]


def enhance_jpeg(data: bytes, quality: int = 88) -> bytes:
    """Relay route: sharpen a studio JPEG and keep its size (the relay's bandwidth stays the same)."""
    enh = get()
    if enh is None:
        return data
    from PIL import Image
    rgb = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))
    out = enh(rgb, size=(rgb.shape[1], rgb.shape[0]))
    buf = io.BytesIO()
    Image.fromarray(out).save(buf, format="JPEG", quality=quality)
    return buf.getvalue()


def warm_up_async() -> None:
    """Load in the background at worker start, so the first live frames are not delayed."""
    threading.Thread(target=get, daemon=True).start()
