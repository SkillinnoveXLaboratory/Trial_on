"""Patch a WearAct checkout for the Drape live demo. Safe to run again.

usage: python wearact_patch.py /root/wearact_live/WearAct

1. Memory: build the T5 text encoder and the 5B DiT in bf16, memory-map the T5 file and
   load the checkpoint onto the GPU, so the demo fits a 31 GB RAM machine (it was
   OOM-killed before).
2. Speed: WAN_TINY_DECODER / WAN_TINY_ENCODER point at a TAEW2.2 checkpoint and swap the
   Wan 2.2 VAE for the tiny one on the live path (see wearact_tiny_vae.py). Without
   those env vars the original VAE runs.
3. Camera: send and play at 30 FPS instead of 22.
4. Privacy: no recording of customer streams unless WAN_RECORD_DIR is set.

Each edit is checked: if WearAct's code has changed and a pattern is missing, the script
stops and says which one, instead of half-patching.
"""
import sys
from pathlib import Path

root = Path(sys.argv[1] if len(sys.argv) > 1 else "/root/wearact_live/WearAct")
MARK = "# drape:"


def patch(rel, edits):
    path = root / rel
    text = path.read_text()
    changed = False
    for name, old, new in edits:
        if new in text:
            continue
        if text.count(old) != 1:
            sys.exit(f"[patch] {rel}: cannot apply '{name}' (pattern found {text.count(old)} times)")
        text = text.replace(old, new, 1)
        changed = True
    if changed:
        backup = path.with_name(path.name + ".orig")
        if not backup.exists():
            backup.write_text(path.read_text())
        path.write_text(text)
    print(f"[patch] {rel}: {'patched' if changed else 'already patched'}")


patch("demo/third_party/wan_src/utils/wan_wrapper.py", [
    ("t5 bf16",
     "            dtype=torch.float32,\n            device=torch.device('cpu')",
     f"            dtype=torch.bfloat16,  {MARK} build in bf16 (weights are bf16) to halve peak RAM\n"
     "            device=torch.device('cpu')"),
    ("t5 mmap",
     "map_location='cpu', weights_only=False)",
     'map_location="cpu", weights_only=False, mmap=True)'),
    ("tiny vae loader",
     "class WanVAEWrapper(torch.nn.Module):",
     '''def _tiny_module():
    import sys
    path = os.environ.get("WAN_TINY_DECODER") or os.environ["WAN_TINY_ENCODER"]
    if os.path.dirname(path) not in sys.path:
        sys.path.insert(0, os.path.dirname(path))
    import wearact_tiny_vae
    return wearact_tiny_vae


def _tiny_decoder():
    return _tiny_module().get()


def _tiny_encoder():
    return _tiny_module().get_encoder()


class WanVAEWrapper(torch.nn.Module):'''),
    ("tiny vae reset",
     "    def clear_cache(self) -> None:\n        self.model.clear_cache()\n",
     f'''    def clear_cache(self) -> None:
        self.model.clear_cache()
        if os.environ.get("WAN_TINY_DECODER"):  {MARK} tiny streaming decoder
            _tiny_decoder().reset()
        if os.environ.get("WAN_TINY_ENCODER"):  {MARK} tiny streaming encoder
            _tiny_encoder().reset()
'''),
    ("tiny encoder",
     '''        if use_cache:
            assert pixel.shape[0] == 1, "Batch size must be 1 when using cache"
''',
     f'''        if use_cache and os.environ.get("WAN_TINY_ENCODER"):  {MARK} camera chunks via TAEW2.2
            assert pixel.shape[0] == 1, "Batch size must be 1 when using cache"
            lat = _tiny_encoder().encode(pixel[0].permute(1, 0, 2, 3), first_chunk)
            return lat.float().unsqueeze(0)
        if use_cache:
            assert pixel.shape[0] == 1, "Batch size must be 1 when using cache"
'''),
    ("tiny decoder",
     '''        assert latent.shape[0] == 1, "Batch size must be 1 when using cache"
        # from [batch_size, num_frames, num_channels, height, width]''',
     f'''        assert latent.shape[0] == 1, "Batch size must be 1 when using cache"
        if os.environ.get("WAN_TINY_DECODER"):  {MARK} TAEW2.2-Super, ~60x faster decode
            return (_tiny_decoder().decode(latent[0], first_chunk).float() * 2 - 1).unsqueeze(0)
        # from [batch_size, num_frames, num_channels, height, width]'''),
])

patch("demo/src/streamedit/backends/wan_runtime.py", [
    ("checkpoint on gpu",
     '    with safe_open(path, framework="pt", device="cpu") as handle:',
     f'    _dev = "cuda" if torch.cuda.is_available() else "cpu"  {MARK} stage checkpoint on GPU, not in RAM\n'
     '    with safe_open(path, framework="pt", device=_dev) as handle:'),
    ("dit bf16",
     '''        else:
            pipeline = CausalInferencePipeline(
                config, device=device_obj, load_pretrained_dit=load_base_dit)''',
     f'''        else:
            torch.set_default_dtype(torch.bfloat16)  {MARK} build the 5B DiT in bf16 to fit 31 GB RAM
            try:
                pipeline = CausalInferencePipeline(
                    config, device=device_obj, load_pretrained_dit=load_base_dit)
            finally:
                torch.set_default_dtype(torch.float32)'''),
])

patch("demo/run.sh", [
    ("camera 30 fps", "  --fps 22 --seed 42 \\", "  --fps 30 --seed 42 \\"),
    # Privacy: the studio saved every customer's camera stream to disk. Only record when asked to.
    ("no recordings",
     '  --record-dir "${WAN_RECORD_DIR:-$REPO_ROOT/output/recordings}" \\',
     '  ${WAN_RECORD_DIR:+--record-dir "$WAN_RECORD_DIR"} \\'),
])
