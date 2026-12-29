#!/usr/bin/env bash
# WearAct live-streaming test on one rented Vast.ai GPU.
#
# Installs WearAct, downloads the 480p streaming weights and starts the official
# real-time web studio (live webcam in, try-on video out) in single-GPU mode on port 7997.
# This is a test bench, not the production worker: run it, measure the FPS, destroy the instance.
#
# Tuned settings (measured on one RTX 5090, 480x832, 2 denoising steps):
#   original WearAct demo         about  8 FPS, 1.7 s delay (and OOM on 31 GB RAM machines)
#   + tiny VAE decoder            about 22 FPS, 0.74 s delay
#   + tiny VAE encoder, 30 FPS    the current default (expected about 26-28 FPS)
# The patches live in wearact_patch.py and wearact_tiny_vae.py (next to this script).
# DRAPE_TINY_VAE=0 runs the original Wan VAE instead.
#
# Copy to the GPU:        scp -P <PORT> gpu_worker/live_demo.sh gpu_worker/wearact_patch.py \
#                             gpu_worker/wearact_tiny_vae.py gpu_worker/drape_fp8.py root@<HOST>:/root/
# On the GPU (as root):   bash live_demo.sh            # install + start (re-run safe)
#                         bash live_demo.sh stop       # stop the demo
# On your PC:             ssh -p <PORT> root@<HOST> -N -L 7997:127.0.0.1:7997
#                         then open http://localhost:7997 in Chrome and allow the camera
# Logs on the GPU:        tail -f /root/wearact_live/demo.log   (timing lines show per-chunk speed)
set -euo pipefail

ROOT=/root/wearact_live
REPO="$ROOT/WearAct"
VENV="$ROOT/venv"
LOG="$ROOT/demo.log"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TAE_DIR="$ROOT/taehv"
# TAEHV pinned to the commit that was tested (taehv.py + TAEW2.2-Super weights).
TAEHV_COMMIT=9055eee0391548d1787938d040a161cbe396bf98
TAEHV_PY_SHA=99545f093b36c16297ad182ce18a5dce2ebc98bb611f5e8dfa2dce431ba39ce2
TAEW_SHA=b1d5304060552b9005a5999a4b94c4454316af01debae9e347715feaeb4a3d0f
# "[s]treamedit" so pkill/pgrep do not match their own command line.
PROC="[s]treamedit.server.app"
mkdir -p "$ROOT"

if [ "${1:-}" = "stop" ]; then
  pkill -f "$PROC" && echo "stopped" || echo "not running"
  exit 0
fi

say() { printf '\n[%s] %s\n' "$(date +%H:%M:%S)" "$*"; printf '%s' "$*" > "${DRAPE_STAGE_FILE:-/root/drape/stage}" 2>/dev/null || true; }

say "GPU"
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader

say "System packages"
if ! command -v ffmpeg >/dev/null || ! command -v git >/dev/null; then
  apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git ffmpeg >/dev/null
fi

say "Python 3.11 environment (uv)"
if ! command -v uv >/dev/null; then
  curl -LsSf https://astral.sh/uv/install.sh | sh >/dev/null
fi
export PATH="$HOME/.local/bin:$PATH"
[ -x "$VENV/bin/python" ] || uv venv -q -p 3.11 "$VENV"
PY="$VENV/bin/python"

say "WearAct code"
if [ -d "$REPO/.git" ]; then git -C "$REPO" pull -q --ff-only || true
else git clone -q https://github.com/TaobaoTmall-AlgorithmProducts/WearAct.git "$REPO"; fi

say "PyTorch + requirements (CUDA 12.8 wheels: Ampere, Ada, Hopper and Blackwell GPUs)"
if ! "$PY" -c "import torch, sys; sys.exit(0 if torch.cuda.is_available() else 1)" 2>/dev/null; then
  uv pip install -q -p "$PY" torch torchvision --index-url https://download.pytorch.org/whl/cu128
fi
uv pip install -q -p "$PY" -r "$REPO/requirements.txt"
export DRAPE_QUANT="${DRAPE_QUANT:-auto}"  # 8-bit DiT: fp8 on RTX 40xx/50xx (about 1.5x faster), int8 on older; none = bf16
case "$DRAPE_QUANT" in none|"") ;; *) uv pip install -q -p "$PY" torchao || echo "torchao install failed: 8-bit runtime off" ;; esac
"$PY" -c "import torch; print('torch', torch.__version__, 'cuda', torch.version.cuda, 'gpu', torch.cuda.get_device_name(0))"

say "Weights (Wan2.2-TI2V-5B base + WearAct-480p, about 30 GB the first time)"
export HF_HUB_ENABLE_HF_TRANSFER=0
W="$REPO/weights"
have_weights() { [ -f "$W/WearAct-480p/model.safetensors" ] && { [ -f "$W/Wan2.2-TI2V-5B/models_t5_umt5-xxl-enc-bf16.pth" ] || [ -f "$W/Wan2.2-TI2V-5B/models_t5_umt5-xxl-enc-fp8.safetensors" ]; }; }
drive_copy() {  # the ready 8-bit weights (12.6 GB) from the private Drive copy, if the server offers one
  [ -n "${DRAPE_SERVER:-}" ] && [ -n "${WORKER_TOKEN:-}" ] && [[ "${VAST_ID:-}" =~ ^[0-9]+$ ]] || return 1
  local src conf
  src=$(curl -fsS -m 40 -X POST -H "Content-Type: application/json" -H "X-Worker-Token: $WORKER_TOKEN" \
        -d "{\"vast_id\": $VAST_ID}" "$DRAPE_SERVER/api/gpu/model-source" 2>/dev/null) || { echo "no Drive copy offered: Hugging Face"; return 1; }
  command -v rclone >/dev/null || curl -fsSL https://rclone.org/install.sh | bash >/dev/null 2>&1 || { echo "rclone install failed"; return 1; }
  conf=$(umask 077; mktemp)  # 1-hour read-only token: kept only for this copy, then deleted
  SRC_JSON="$src" "$PY" -c 'import json, os, sys
j = json.loads(os.environ["SRC_JSON"])
tok = json.dumps({"access_token": j["access_token"], "token_type": "Bearer", "expiry": j["expiry"]})
open(sys.argv[1], "w").write("[d]\ntype = drive\nscope = drive.readonly\nroot_folder_id = %s\ntoken = %s\n" % (j["folder_id"], tok))' "$conf" \
    || { rm -f "$conf"; return 1; }
  mkdir -p "$W"
  rclone --config "$conf" copy d:weights "$W" --transfers 8 --drive-chunk-size 64M --stats 30s --stats-one-line -v 2>&1 \
    | grep --line-buffered -E "Transferred:|ERROR" || true
  rm -f "$conf"
  have_weights && "$PY" -c 'import sys; sys.path.insert(0, sys.argv[1]); import drape_fp8 as d; sys.exit(0 if d.is_compressed(sys.argv[2]) else 1)' \
    "$HERE" "$W/WearAct-480p/model.safetensors"
}
if ! have_weights; then
  say "Weights: copying the ready 8-bit files from Drive"
  drive_copy && echo "Drive copy done: no download or compression needed" || echo "Drive copy not used: downloading from Hugging Face"
fi
if [ ! -f "$W/WearAct-480p/model.safetensors" ] || { [ ! -f "$W/Wan2.2-TI2V-5B/models_t5_umt5-xxl-enc-bf16.pth" ] && [ ! -f "$W/Wan2.2-TI2V-5B/models_t5_umt5-xxl-enc-fp8.safetensors" ]; }; then
  (cd "$REPO" && "$PY" scripts/download_weights.py --hub hf \
    --base-repo Wan-AI/Wan2.2-TI2V-5B \
    --model-repo TaobaoTmall-AlgorithmProducts/WearAct-480p \
    --output ./weights)
fi
if [ "${DRAPE_FP8:-1}" = "1" ]; then  # 8-bit copies of the DiT and T5: ~24 GB -> ~14 GB on disk, kept on this machine only
  say "Compressing weights to 8-bit (first time only)"
  "$PY" "$HERE/drape_fp8.py" "$W" || echo "8-bit compression failed: running with the full weights"
fi
du -sh "$REPO/weights" || true

say "Drape patches (RAM fit, tiny VAE, 30 FPS camera)"
for f in wearact_patch.py wearact_tiny_vae.py drape_fp8.py; do
  [ -f "$HERE/$f" ] || { echo "missing $HERE/$f: copy it next to live_demo.sh"; exit 1; }
done
mkdir -p "$TAE_DIR"
cp "$HERE/wearact_tiny_vae.py" "$TAE_DIR/"
fetch() {  # fetch <file> <sha256>
  if ! echo "$2  $TAE_DIR/$1" | sha256sum -c --status 2>/dev/null; then
    curl -fsSL -o "$TAE_DIR/$1" "https://raw.githubusercontent.com/madebyollin/taehv/$TAEHV_COMMIT/$1"
    echo "$2  $TAE_DIR/$1" | sha256sum -c --status || { echo "checksum mismatch: $1"; exit 1; }
  fi
}
fetch taehv.py "$TAEHV_PY_SHA"
fetch taew2_2_super.pth "$TAEW_SHA"
"$PY" "$HERE/wearact_patch.py" "$REPO"

TINY_ENV=()
if [ "${DRAPE_TINY_VAE:-1}" = "1" ]; then
  TINY_ENV=(WAN_TINY_DECODER="$TAE_DIR/taew2_2_super.pth")
  # The tiny encoder smears faces and fabric (sharpness 30.6 -> 23.6 on the test clip; the tiny
  # decoder costs only 29.5 -> 28.4). DRAPE_TINY_ENCODER=0 (or "0" in /root/drape/tiny_encoder, kept across
  # restarts) keeps the full Wan encoder: sharper, a little slower.
  TINY_ENC="${DRAPE_TINY_ENCODER:-$(cat /root/drape/tiny_encoder 2>/dev/null || echo 1)}"  # default 1: tiny encoder, full FPS ("0" = sharper, slower)
  [ "$TINY_ENC" = "1" ] && TINY_ENV+=(WAN_TINY_ENCODER="$TAE_DIR/taew2_2_super.pth")
fi

# Generation steps per chunk: 2 = WearAct default (best quality), 1 = fastest (~1.6x, softer).
# The Admin Panel setting reaches the GPU through the worker, which writes /root/drape/steps.
STEPS="${DRAPE_STEPS:-$(cat /root/drape/steps 2>/dev/null || echo 2)}"
CFG_SRC="$REPO/demo/src/streamedit/configs/causal_cd_tokencat_infer.yaml"
STEP_ENV=()
if [ "$STEPS" = "1" ] && [ -f "$CFG_SRC" ]; then
  sed -E 's/^denoising_step_list:.*/denoising_step_list: [1000]/' "$CFG_SRC" > "$ROOT/wearact_1step.yaml"
  grep -q '^denoising_step_list: \[1000\]$' "$ROOT/wearact_1step.yaml" && STEP_ENV=(WAN_CONFIG="$ROOT/wearact_1step.yaml") || STEPS=2
else
  STEPS=2
fi

say "Starting the live web studio (single GPU, 480p, $STEPS step(s)) on 127.0.0.1:7997"
pkill -f "$PROC" 2>/dev/null || true
sleep 2
cd "$REPO"
env "${TINY_ENV[@]}" "${STEP_ENV[@]}" WAN_PYTHON="$PY" WAN_REPORT_TIMING=1 \
  nohup bash demo/run.sh --single-gpu --gpus 0 --weights-dir ./weights >"$LOG" 2>&1 < /dev/null &
echo "$STEPS" > /root/drape/steps_running 2>/dev/null || true
echo "pid $!  ·  log: $LOG  ·  tiny VAE: ${DRAPE_TINY_VAE:-1} (tiny encoder: ${TINY_ENC:-1})  ·  steps: $STEPS"

say "Waiting for the server (the first start compiles kernels and can take several minutes)"
for i in $(seq 1 180); do
  if curl -s -o /dev/null -m 2 http://127.0.0.1:7997/; then
    say "READY  ·  tunnel from your PC:  ssh -p <PORT> root@<HOST> -N -L 7997:127.0.0.1:7997  ·  open http://localhost:7997"
    exit 0
  fi
  # run.sh starts python a moment later: only a process missing on two checks 5 s apart counts as exited
  if ! pgrep -f "$PROC" >/dev/null && { sleep 5; ! pgrep -f "$PROC" >/dev/null; }; then
    say "The demo exited. Last log lines:"; tail -n 40 "$LOG"; exit 1
  fi
  sleep 10
done
say "Still not answering after 30 min. Check: tail -n 80 $LOG"
exit 1
