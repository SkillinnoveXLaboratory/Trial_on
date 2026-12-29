"""8-bit (FP8) storage for the WearAct DiT and the Wan T5 text encoder. Safe to run again.

usage: python drape_fp8.py /root/wearact_live/WearAct/weights

Each large 2-D weight is stored as float8_e4m3fn with one float32 scale per row, which halves
the files on disk (WearAct 10 GB -> ~5 GB, T5 11.4 GB -> ~5.7 GB). At load time the weights are
turned back into bf16, so the model runs exactly as before; only the stored copy is smaller.

The compressed files stay on this GPU machine and are never uploaded or shared: WearAct is
CC BY-NC-ND 4.0 (no sharing of modified copies). Run with DRAPE_FP8=0 in live_demo.sh to skip.
"""
import json
import os
import sys

import torch

FP8 = torch.float8_e4m3fn
FP8_MAX = 448.0
SCALE = ".__drape_scale"   # key suffix of a row-scale tensor
MARK = "drape_fp8"         # safetensors metadata key on a compressed file
T5_SRC = "models_t5_umt5-xxl-enc-bf16.pth"
T5_FP8 = "models_t5_umt5-xxl-enc-fp8.safetensors"
DEV = "cuda" if torch.cuda.is_available() else "cpu"


def _worth_it(t):
    return t.is_floating_point() and t.dim() == 2 and t.numel() >= 65536


def quantize(t):
    """bf16/fp32 [rows, cols] -> (fp8 tensor, float32 row scales)."""
    t = t.to(DEV, torch.float32)
    scale = (t.abs().amax(dim=1, keepdim=True) / FP8_MAX).clamp(min=1e-12)
    q = (t / scale).clamp(-FP8_MAX, FP8_MAX).to(FP8)
    return q.cpu(), scale.squeeze(1).cpu()


def _restore(q, s, dtype=torch.bfloat16):
    return (q.to(torch.float32) * s.to(q.device, torch.float32).unsqueeze(1)).to(dtype)


def dequant(tensors, dtype=torch.bfloat16):
    """Turn a compressed state dict back into `dtype` weights, in place, one tensor at a time
    (so memory never holds both full copies). Uncompressed dicts are returned unchanged."""
    scales = [k for k in tensors if k.endswith(SCALE)]
    for sk in scales:
        k = sk[: -len(SCALE)]
        s = tensors.pop(sk)
        if tensors.get(k) is not None and tensors[k].dtype == FP8:
            tensors[k] = _restore(tensors[k], s, dtype)
    return tensors


def load_t5_into(module, model_dir):
    """Fill the T5 encoder from the compressed file, tensor by tensor. False if there is none."""
    path = os.path.join(model_dir, T5_FP8)
    if not os.path.isfile(path):
        return False
    from safetensors import safe_open
    target = module.state_dict()
    with safe_open(path, framework="pt", device="cpu") as f:
        keys = [k for k in f.keys() if not k.endswith(SCALE)]
        missing, extra = set(target) - set(keys), set(keys) - set(target)
        if missing or extra:
            raise KeyError(f"[fp8] T5 keys differ: missing {sorted(missing)[:3]}, extra {sorted(extra)[:3]}")
        scaled = set(f.keys())
        with torch.no_grad():
            for k in keys:
                t = f.get_tensor(k)
                if k + SCALE in scaled:
                    t = _restore(t, f.get_tensor(k + SCALE), target[k].dtype)
                target[k].copy_(t)
    print(f"[fp8] T5 loaded from {path}")
    return True


def quantize_runtime(module):
    """Run the DiT's big Linear layers in 8 bits on the GPU (torchao), for speed and memory.

    DRAPE_QUANT: none | auto (live_demo.sh default) | fp8 | int8 | int8w
      fp8   - FP8 weights and activations, per row (RTX 40xx / 50xx, H100: compute 8.9+)
      int8  - INT8 weights and activations (RTX 30xx / A-series and newer)
      int8w - INT8 weights only (saves memory, not much speed)
      auto  - fp8 on 8.9+ GPUs, else int8
    Returns the mode used, or None. Any failure leaves the model in bf16.
    """
    mode = os.environ.get("DRAPE_QUANT", "none").strip().lower()
    if mode in ("", "none", "0", "off") or not torch.cuda.is_available():
        return None
    cap = torch.cuda.get_device_capability()
    if mode == "auto":
        mode = "fp8" if cap >= (8, 9) else "int8"
    if mode == "fp8" and cap < (8, 9):
        print(f"[quant] fp8 needs compute 8.9+, this GPU is {cap}: using int8")
        mode = "int8"
    try:
        import torchao.quantization as tq
    except ImportError:
        print("[quant] torchao is not installed: running bf16")
        return None

    def config():
        if mode == "fp8":
            cls = getattr(tq, "Float8DynamicActivationFloat8WeightConfig", None)
            if cls is not None:
                # activation_value_lb: without a floor an all-zero row (WearAct pads with them)
                # gets scale 0 and turns into NaN, which ruins every frame.
                for kw in ({"granularity": tq.PerRow(), "activation_value_lb": 1e-12},
                           {"granularity": tq.PerRow()}, {}):
                    try:
                        return cls(**kw)
                    except TypeError:
                        continue
            return tq.float8_dynamic_activation_float8_weight()
        if mode == "int8":
            cls = getattr(tq, "Int8DynamicActivationInt8WeightConfig", None)
            return cls() if cls is not None else tq.int8_dynamic_activation_int8_weight()
        cls = getattr(tq, "Int8WeightOnlyConfig", None)
        return cls() if cls is not None else tq.int8_weight_only()

    # Only the transformer blocks' attention and MLP matmuls. The timestep and text embeddings
    # stay bf16: 8-bit activations there turn the whole frame into NaN.
    # DRAPE_QUANT_SKIP: extra regex of layer names to keep in bf16 (e.g. "ffn\.2").
    import re
    skip = os.environ.get("DRAPE_QUANT_SKIP", "").strip()
    skip_re = re.compile(skip) if skip else None

    def big_linear(m, name):
        if not (isinstance(m, torch.nn.Linear) and m.in_features >= 1024 and m.out_features >= 1024):
            return False
        if "blocks." not in name:
            return False
        if skip_re and skip_re.search(name):
            return False
        # An all-zero weight row (some heads are switched off) gets weight scale 0 in torchao
        # and its whole output channel turns NaN: keep such layers in bf16.
        with torch.no_grad():
            if (m.weight.abs().amax(dim=1) == 0).any():
                zero_row_layers.add(name)
                return False
        return True

    zero_row_layers = set()

    try:
        n = sum(1 for name, m in module.named_modules() if big_linear(m, name))
        before = torch.cuda.memory_allocated() / 1e9
        tq.quantize_(module, config(), filter_fn=big_linear)
        torch.cuda.empty_cache()
        after = torch.cuda.memory_allocated() / 1e9
        print(f"[quant] {mode}: {n} linear layers quantized, GPU memory {before:.1f} -> {after:.1f} GB"
              f" ({len(zero_row_layers)} kept bf16: all-zero weight rows)")
        if os.environ.get("DRAPE_QUANT_DEBUG") == "1":  # needs WAN_CUDA_GRAPH=0
            _debug_hooks(module, big_linear)
        return mode
    except Exception as exc:  # keep serving in bf16 rather than failing the studio
        print(f"[quant] {mode} failed ({exc!r}): running bf16")
        return None


def _debug_hooks(module, pick):
    """Print the first few quantized layers whose output is not finite (diagnostics only)."""
    seen = [0]

    def hook(m, args, out, name=""):
        if seen[0] >= 5 or not isinstance(out, torch.Tensor) or torch.isfinite(out).all():
            return
        seen[0] += 1
        x = args[0]
        rows = x.reshape(-1, x.shape[-1]).float()
        print(f"[quant-debug] {name}: in {tuple(x.shape)} {x.dtype} finite={torch.isfinite(x).all().item()} "
              f"amax={rows.abs().max().item():.3g} zero_rows={(rows.abs().amax(1) == 0).sum().item()} "
              f"out nan={torch.isnan(out).sum().item()} inf={torch.isinf(out).sum().item()}", flush=True)

    for name, m in module.named_modules():
        if pick(m, name):
            m.register_forward_hook(lambda mod, a, o, _n=name: hook(mod, a, o, _n))


def is_compressed(path):
    from safetensors import safe_open
    try:
        with safe_open(path, framework="pt", device="cpu") as f:
            return (f.metadata() or {}).get(MARK) == "1"
    except Exception:
        return False


def _save(tensors, meta, dst):
    from safetensors.torch import save_file
    tmp = dst + ".tmp"
    save_file(tensors, tmp, metadata={**(meta or {}), MARK: "1"})
    os.replace(tmp, dst)


def _compress_dict(items):
    out, saved = {}, 0
    for k, t in items:
        if _worth_it(t):
            q, s = quantize(t)
            saved += t.numel() * t.element_size() - q.numel() - s.numel() * 4
            out[k], out[k + SCALE] = q, s
        else:
            out[k] = t.detach().contiguous().cpu()
    return out, saved


def compress_wearact(path):
    """Rewrite model.safetensors in place (same name, so WearAct's loader finds it)."""
    from safetensors import safe_open
    if is_compressed(path):
        print(f"[fp8] {path}: already compressed")
        return
    with safe_open(path, framework="pt", device="cpu") as f:
        meta = f.metadata()
        out, saved = _compress_dict((k, f.get_tensor(k)) for k in f.keys())
    _save(out, meta, path)
    print(f"[fp8] {path}: saved {saved / 1e9:.1f} GB")


def compress_t5(weights_dir):
    base = os.path.join(weights_dir, "Wan2.2-TI2V-5B")
    src, dst = os.path.join(base, T5_SRC), os.path.join(base, T5_FP8)
    if os.path.isfile(dst) and is_compressed(dst):
        print(f"[fp8] {dst}: already compressed")
    else:
        state = torch.load(src, map_location="cpu", weights_only=False, mmap=True)
        out, saved = _compress_dict(state.items())
        del state
        _save(out, {"source": T5_SRC}, dst)
        print(f"[fp8] {dst}: saved {saved / 1e9:.1f} GB")
    if os.path.isfile(src):
        os.remove(src)  # the compressed copy replaces it
        print(f"[fp8] removed {src}")


if __name__ == "__main__":
    weights = sys.argv[1] if len(sys.argv) > 1 else "/root/wearact_live/WearAct/weights"
    compress_t5(weights)
    compress_wearact(os.path.join(weights, "WearAct-480p", "model.safetensors"))
    print(json.dumps({"ok": True}))
