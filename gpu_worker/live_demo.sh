#!/usr/bin/env bash
# WearAct live-streaming test on one rented Vast.ai GPU.
#
# Installs WearAct, downloads the Drape3.6 model from the private VPS and starts the official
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
# TAEHV pinned to the tested source and TAEW2.2-Super weights.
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
# torchao must match the installed PyTorch: a mismatched build imports with "Unable to import torchao Tensor
# objects" and the model silently runs in bf16 (slower, more VRAM). Take it from PyTorch's own index first.
tao_ok() { "$PY" -c "import torchao.quantization as tq, sys; sys.exit(0 if hasattr(tq, 'Float8DynamicActivationFloat8WeightConfig') or hasattr(tq, 'float8_dynamic_activation_float8_weight') else 1)" 2>/dev/null; }
case "$DRAPE_QUANT" in none|"") ;; *)
  if ! tao_ok; then
    uv pip install -q -p "$PY" torchao --index-url https://download.pytorch.org/whl/cu128 2>/dev/null || true
    tao_ok || uv pip install -q -p "$PY" torchao || true
  fi
  if tao_ok; then echo "8-bit runtime: torchao $("$PY" -c 'import torchao; print(torchao.__version__)') ready"
  else echo "8-bit runtime OFF: torchao does not work with this PyTorch, the model runs in bf16"; fi ;;
esac
"$PY" -c "import torch; print('torch', torch.__version__, 'cuda', torch.version.cuda, 'gpu', torch.cuda.get_device_name(0))"

say "Weights: finding the model source"
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
# Keep this package separate from any older checkpoint already cached on the GPU.
MODEL_ROOT="$ROOT/drape36"
W="$MODEL_ROOT/weights"
CHECKPOINT="$W/drape36_generator/model.safetensors"
TAE_DIR="$MODEL_ROOT/drape36_decoder"
VAST_ID="${VAST_ID:-${CONTAINER_ID:-}}"
if [[ ! "${DRAPE_SERVER:-}" =~ ^https://[a-zA-Z0-9.:-]+/?$ || ! "$VAST_ID" =~ ^[0-9]+$ || -z "${WORKER_TOKEN:-}" ]]; then
  echo "Error: the VPS download requires an HTTPS DRAPE_SERVER, VAST_ID and WORKER_TOKEN" >&2
  exit 1
fi
mkdir -p "$MODEL_ROOT"
# Do not leave a token in a URL, a command argument, or an on-disk curl configuration.
vps_get() {
  printf 'header = "X-Vast-Id: %s"\nheader = "X-Worker-Token: %s"\n' "$VAST_ID" "$WORKER_TOKEN" |
    curl -q --config - --fail --silent --show-error --proto '=https' --connect-timeout 20 \
      --retry 4 --retry-delay 5 --speed-limit 1024 --speed-time 120 "$@"
}
BASE="${DRAPE_SERVER%/}/api/gpu/model-files"
manifest=$(vps_get "$BASE")
# Reject unexpected paths, incomplete manifests and missing model components before starting.
files=$(printf '%s' "$manifest" | "$PY" -c '
import json, re, sys
files = json.load(sys.stdin)["files"]
if len(files) != 11:
    sys.exit("Error: incomplete VPS model manifest")
for item in files:
    name, path, size = item["id"], item["path"], item["bytes"]
    if not re.fullmatch(r"[a-z0-9-]+", name) or not re.fullmatch(r"(weights|drape36_decoder)/[\w./-]+", path) or ".." in path:
        sys.exit("Error: invalid VPS model path")
    if not isinstance(size, int) or size < 1:
        sys.exit("Error: invalid model size")
    url = item.get("url") or "-"
    if url != "-" and not re.fullmatch(r"https://[a-f0-9]{32}\.r2\.cloudflarestorage\.com/[A-Za-z0-9._~%/?&=-]+", url):
        sys.exit("Error: invalid R2 link")
    print(name, size, path, url)
')
# R2 links (1-hour signed, private bucket) when the server has a Cloudflare R2 copy; the VPS stays the fallback.
declare -A URL=()
while read -r id bytes path url; do [ "$url" != "-" ] && URL[$id]="$url"; done <<< "$files"
SOURCE=VPS; [ ${#URL[@]} -eq 11 ] && SOURCE=R2
echo "Model source: $SOURCE"
# Parallel download: every file at once, and the big files split into 256 MB byte ranges, about
# DRAPE_DL_JOBS (default 8, leaving VPS bandwidth for live customers) connections together. One connection from a single VPS is usually far
# below its real bandwidth. Each range resumes where it stopped; a finished file is never fetched again.
DEF_JOBS=8; [ "$SOURCE" = R2 ] && DEF_JOBS=16  # R2 takes many connections; the VPS also carries live customers
DL_JOBS="${DRAPE_DL_JOBS:-$DEF_JOBS}"; [[ "$DL_JOBS" =~ ^[0-9]+$ ]] && [ "$DL_JOBS" -ge 1 ] && [ "$DL_JOBS" -le 64 ] || DL_JOBS=$DEF_JOBS
CHUNK=$((256 * 1024 * 1024))
# fetch_range <id> <start> <end> <out>: appends the missing tail of one byte range, own retries (no duplicate bytes).
fetch_range() {
  local id="$1" a="$2" b="$3" out="$4" want=$(( $3 - $2 + 1 )) have try
  local r2="${URL[$id]:-}"
  for try in 1 2 3 4 5 6 7 8; do
    have=$(stat -c %s "$out" 2>/dev/null || echo 0)
    [ "$have" -eq "$want" ] && return 0
    [ "$have" -gt "$want" ] && rm -f "$out" && have=0
    if [ -n "$r2" ] && [ "$try" -le 4 ]; then  # R2 first; the signed link goes through stdin, not the command line
      printf 'url = "%s"\n' "$r2" |
        curl -q --config - --fail --silent --show-error --proto '=https' --connect-timeout 20 \
          --speed-limit 1024 --speed-time 60 --range "$((a + have))-$b" >> "$out" || sleep $((try * 2))
    else
      printf 'header = "X-Vast-Id: %s"\nheader = "X-Worker-Token: %s"\n' "$VAST_ID" "$WORKER_TOKEN" |
        curl -q --config - --fail --silent --show-error --proto '=https' --connect-timeout 20 \
          --speed-limit 1024 --speed-time 120 --range "$((a + have))-$b" "$BASE/$id" >> "$out" || sleep $((try * 3))
    fi
  done
  [ "$(stat -c %s "$out" 2>/dev/null || echo 0)" -eq "$want" ]
}
# If the VPS (or its proxy) ignores byte ranges, fall back to one whole-file connection per file.
probe_id=$(printf '%s\n' "$files" | sort -k2 -n | head -1 | cut -d' ' -f1)
[ "$SOURCE" = R2 ] && probe=1 || probe=$(printf 'header = "X-Vast-Id: %s"\nheader = "X-Worker-Token: %s"\n' "$VAST_ID" "$WORKER_TOKEN" |
  curl -q --config - --fail --silent --proto '=https' --connect-timeout 20 --range 0-0 "$BASE/$probe_id" | wc -c) || probe=0
if [ "$probe" != 1 ]; then echo "VPS does not serve byte ranges: one connection per file"; CHUNK=$((1 << 40)); fi
declare -a TASKS=() BIG=()
while read -r id bytes path _url; do
  dest="$MODEL_ROOT/$path"
  mkdir -p "$(dirname "$dest")"
  if [ -f "$dest" ] && [ "$(stat -c %s "$dest")" = "$bytes" ]; then
    continue
  fi
  n=$(( (bytes + CHUNK - 1) / CHUNK ))
  for ((i = 0; i < n; i++)); do
    a=$((i * CHUNK)); b=$(( (i + 1) * CHUNK - 1 )); [ "$b" -ge "$bytes" ] && b=$((bytes - 1))
    TASKS+=("$id $a $b $dest.part$i")
  done
  BIG+=("$id $bytes $n $dest")
done <<< "$files"
if [ ${#TASKS[@]} -gt 0 ]; then
  say "Weights from $SOURCE: ${#BIG[@]} files, ${#TASKS[@]} parts, $DL_JOBS at a time"
  t0=$(date +%s)
  running=0; failed=0
  for t in "${TASKS[@]}"; do
    read -r id a b out <<< "$t"
    fetch_range "$id" "$a" "$b" "$out" &
    running=$((running + 1))
    if [ "$running" -ge "$DL_JOBS" ]; then wait -n || failed=1; running=$((running - 1)); fi
  done
  while [ "$running" -gt 0 ]; do wait -n || failed=1; running=$((running - 1)); done
  [ "$failed" = 0 ] || { echo "Error: some model parts did not download (run again: finished parts are kept)" >&2; exit 1; }
  # Join the parts in order, then check the exact size.
  for f in "${BIG[@]}"; do
    read -r id bytes n dest <<< "$f"
    : > "$dest.part"
    for ((i = 0; i < n; i++)); do cat "$dest.part$i" >> "$dest.part" && rm -f "$dest.part$i"; done
    if [ "$(stat -c %s "$dest.part")" != "$bytes" ]; then
      rm -f "$dest.part"
      echo "Error: incomplete model file: $dest" >&2
      exit 1
    fi
    mv -f "$dest.part" "$dest"
  done
  secs=$(( $(date +%s) - t0 )); [ "$secs" -ge 1 ] || secs=1
  echo "Model downloaded in ${secs}s"
fi

# This package already contains FP8 weights. Use the existing dequantization hooks.
"$PY" - "$CHECKPOINT" "$W/Wan2.2-TI2V-5B/models_t5_umt5-xxl-enc-fp8.safetensors" <<'PY'
import sys
from safetensors import safe_open
for path, count in zip(sys.argv[1:], (1131, 411)):
    with safe_open(path, framework="pt", device="cpu") as model:
        if len(model.keys()) != count or (model.metadata() or {}).get("drape_fp8") != "1":
            sys.exit(f"Error: unexpected FP8 checkpoint: {path}")
        if path == sys.argv[1] and model.metadata().get("model_type") != "Drape_3.6":
            sys.exit("Error: unexpected generator model type")
PY
say "Drape patches (RAM fit, tiny VAE, 30 FPS camera)"
for f in wearact_patch.py wearact_tiny_vae.py drape_fp8.py; do
  [ -f "$HERE/$f" ] || { echo "missing $HERE/$f: copy it next to live_demo.sh"; exit 1; }
done
# Verify the VPS copies before importing the decoder or loading its weights.
printf '%s  %s\n' "$TAEHV_PY_SHA" "$TAE_DIR/drape36_decoder.py" "$TAEW_SHA" "$TAE_DIR/drape36_decoder_weights.pth" | sha256sum -c -
cp "$TAE_DIR/drape36_decoder.py" "$TAE_DIR/taehv.py"
# TAEHV picks its layout from the weight file NAME ("taew2_2" + "_super" = TAEW2.2-Super). Under any other
# name it builds the wrong decoder and fails with KeyError: 'decoder.13.conv.weight'.
TAE_WEIGHTS="$TAE_DIR/taew2_2_super.pth"
ln -sf drape36_decoder_weights.pth "$TAE_WEIGHTS"
cp "$HERE/wearact_tiny_vae.py" "$TAE_DIR/"
"$PY" "$HERE/wearact_patch.py" "$REPO"

# Two GPUs in the machine: the main model (DiT) runs on GPU 0 and WearAct's full-quality video encoder on
# GPU 1 (WearAct's own --multi-gpu mode, sequence-parallel size 1 + independent encoder). The full encoder
# is sharper than the tiny one (30.6 vs 23.6 on the test clip) and costs GPU 0 no FPS there.
# Opt-in: DRAPE_SPLIT_GPU=1 (or "1" in /root/drape/split_gpu). Default: single GPU, tiny encoder + decoder.
NGPU=$(nvidia-smi -L 2>/dev/null | grep -c '^GPU ' || true)
SPLIT="${DRAPE_SPLIT_GPU:-$(cat /root/drape/split_gpu 2>/dev/null || echo 0)}"  # off unless 1: testing on one GPU
GPU_ARGS=(--single-gpu --gpus 0); SPLIT_ENV=(); GPU_MODE="single GPU"
if [ "$NGPU" -ge 2 ] && [ "$SPLIT" = "1" ]; then
  GPU_ARGS=(--multi-gpu --gpus 0,1); SPLIT_ENV=(WAN_SP_SIZE=1 WAN_VAE_ENCODER_INDEPENDENT=1)
  GPU_MODE="2 GPUs: model on GPU 0, full encoder on GPU 1"
  : "${DRAPE_TINY_ENCODER:=0}"
fi

TINY_ENV=()
if [ "${DRAPE_TINY_VAE:-1}" = "1" ]; then
  TINY_ENV=(WAN_TINY_DECODER="$TAE_WEIGHTS")
  # The tiny encoder smears faces and fabric (sharpness 30.6 -> 23.6 on the test clip; the tiny
  # decoder costs only 29.5 -> 28.4). DRAPE_TINY_ENCODER=0 (or "0" in /root/drape/tiny_encoder, kept across
  # restarts) keeps the full Wan encoder: sharper, a little slower.
  TINY_ENC="${DRAPE_TINY_ENCODER:-$(cat /root/drape/tiny_encoder 2>/dev/null || echo 1)}"  # default 1: tiny encoder, full FPS ("0" = sharper, slower)
  [ "$TINY_ENC" = "1" ] && TINY_ENV+=(WAN_TINY_ENCODER="$TAE_WEIGHTS")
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

say "Starting the live web studio ($GPU_MODE, 480p, $STEPS step(s)) on 127.0.0.1:7997"
pkill -f "$PROC" 2>/dev/null || true
sleep 2
cd "$REPO"
env "${TINY_ENV[@]}" "${STEP_ENV[@]}" "${SPLIT_ENV[@]}" WAN_PYTHON="$PY" WAN_REPORT_TIMING=1 \
  nohup bash demo/run.sh "${GPU_ARGS[@]}" --weights-dir "$W" --wan-ckpt "$CHECKPOINT" >"$LOG" 2>&1 < /dev/null &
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
