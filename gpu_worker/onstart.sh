#!/bin/bash
# Vast.ai on-start script for the Drape live GPU. Runs on every start of the instance.
#  * First boot: installs WearAct + the Drape speed patches, downloads ~13.6 GB from the VPS.
#  * Later starts (after Stop): everything is on the disk, only the model loads (~2.5 min).
# Starts two things:
#  1. worker.py   control process on WORKER_PORT: HTTPS tunnel, readiness, signed /ws proxy, self-stop
#  2. live_demo.sh  the WearAct live studio on 127.0.0.1:7997 (tiny VAE, 30 FPS, ~22-28 FPS on an RTX 5090)
# Needs these env vars (the Drape server sets them when it rents a GPU):
#   WORKER_TOKEN (24+ chars), DRAPE_SERVER (HTTPS), VAST_ID or CONTAINER_ID, WORKER_PORT, IDLE_STOP_MINUTES
set -u
D=/root/drape
mkdir -p "$D"
exec >>"$D/onstart.log" 2>&1
exec 9>"$D/.onstart.lock"
flock -n 9 || { echo "onstart already running, $(date)"; exit 0; }
echo "=== drape onstart $(date) ==="

# Settings from the setup command (GPU rented in the Vast console) are saved, so every boot reuses them.
if [ -n "${WORKER_TOKEN:-}" ] && [ -n "${DRAPE_SERVER:-}" ]; then
  ( umask 077; printf 'export WORKER_TOKEN=%q WORKER_PORT=%q DRAPE_SERVER=%q VAST_ID=%q\n' \
      "$WORKER_TOKEN" "${WORKER_PORT:-8000}" "$DRAPE_SERVER" "${VAST_ID:-${CONTAINER_ID:-}}" > "$D/env" )
elif [ -f "$D/env" ]; then
  . "$D/env"
fi
export WORKER_PORT="${WORKER_PORT:-8000}" WORKER_TOKEN="${WORKER_TOKEN:-}" DRAPE_SERVER="${DRAPE_SERVER:-}" VAST_ID="${VAST_ID:-${CONTAINER_ID:-}}"

# A GPU rented in the Vast console runs its own on-start script: hook ours into every boot.
if [ "${DRAPE_INSTALL_BOOT:-0}" = 1 ]; then
  cp "$0" "$D/onstart.sh" 2>/dev/null || true
  LINE="nohup bash $D/onstart.sh >/dev/null 2>&1 &"
  mkdir -p /etc/vast_boot.d && printf '#!/bin/bash\n%s\n' "$LINE" > /etc/vast_boot.d/90-drape.sh && chmod +x /etc/vast_boot.d/90-drape.sh
  for f in /workspace/skillinnovex/start.sh /root/onstart.sh; do
    if [ -d "$(dirname "$f")" ] && ! grep -qs "drape/onstart.sh" "$f"; then echo "$LINE" >> "$f"; fi
  done
  grep -qs "drape/onstart.sh" /root/.bashrc || echo "pgrep -f '[d]rape/worker.py' >/dev/null || ($LINE)" >> /root/.bashrc
  echo "boot hooks installed"
fi
SRC="${DRAPE_SRC_URL:-https://raw.githubusercontent.com/SkillinnoveXLaboratory/Trial_on/main/gpu_worker}"

# CUDA 13 images register NVIDIA's forward-compat libcuda ahead of the host driver. GeForce cards refuse it
# (PyTorch: "Error 804: forward compatibility was attempted on non supported HW"), so use the host driver.
if [ -e /lib/x86_64-linux-gnu/libcuda.so.1 ] && grep -qs "cuda[^ ]*/compat" /etc/ld.so.conf.d/*; then
  for f in $(grep -ls "cuda[^ ]*/compat" /etc/ld.so.conf.d/*); do sed -i 's#^\(/usr/local/cuda[^ ]*/compat\)#\# drape: \1#' "$f"; done
  ldconfig && echo "cuda compat libs disabled (host driver used)"
fi

command -v curl >/dev/null || { apt-get update -qq && apt-get install -y -qq curl; }
if ! command -v uv >/dev/null; then curl -LsSf https://astral.sh/uv/install.sh | sh; fi
export PATH="$HOME/.local/bin:$PATH"

for f in live_demo.sh wearact_patch.py wearact_tiny_vae.py drape_fp8.py worker.py drape_bench.py drape_monitor.sh; do
  if curl -fsSL "$SRC/$f" -o "$D/$f.new"; then
    mv "$D/$f.new" "$D/$f"
  elif [ "$f" = live_demo.sh ]; then
    echo "Error: could not fetch the current model startup script"
    exit 1
  else
    echo "download failed: $f"
  fi
  [ -f "$D/$f" ] || { echo "missing $f, giving up"; exit 1; }
done
# optional: WebRTC live video (the worker runs without it)
curl -fsSL "$SRC/rtc.py" -o "$D/rtc.py.new" && mv "$D/rtc.py.new" "$D/rtc.py" || echo "rtc.py not downloaded: WebRTC off"
# Real-ESRGAN sharpening of every live frame: on (strength 0.5; "0" in $D/sr turns it off).
# Its two small weight files (~5 MB each, BSD-3, official Real-ESRGAN release) are fetched here so a new
# machine has them; only if that fails is sharpening switched off for this boot.
curl -fsSL "$SRC/drape_sr.py" -o "$D/drape_sr.py.new" && mv "$D/drape_sr.py.new" "$D/drape_sr.py" || echo "drape_sr.py not downloaded: frames not sharpened"
[ -f "$D/sr" ] || echo 0.5 > "$D/sr"
mkdir -p "$D/sr_weights"
for w in realesr-general-x4v3.pth realesr-general-wdn-x4v3.pth; do
  if [ ! -s "$D/sr_weights/$w" ] || [ "$(stat -c %s "$D/sr_weights/$w")" -lt 1000000 ]; then
    curl -fsSL --retry 3 --connect-timeout 20 -o "$D/sr_weights/$w.part" "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/$w" \
      && [ "$(stat -c %s "$D/sr_weights/$w.part")" -gt 1000000 ] && mv -f "$D/sr_weights/$w.part" "$D/sr_weights/$w" \
      || { rm -f "$D/sr_weights/$w.part"; echo "Real-ESRGAN weight $w not downloaded"; }
  fi
done
if [ -s "$D/sr_weights/realesr-general-x4v3.pth" ] && [ -s "$D/sr_weights/realesr-general-wdn-x4v3.pth" ]; then
  echo "sharpening: on (Real-ESRGAN, strength $(cat "$D/sr"))"
else
  export DRAPE_SR=0
  echo "sharpening: OFF (Real-ESRGAN weights missing)"
fi

if [ ! -x "$D/cloudflared" ]; then
  curl -fsSL -o "$D/cloudflared" https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 \
    && chmod +x "$D/cloudflared" || echo "cloudflared download failed"
fi

# The worker has its own small environment, so it answers the Drape server while WearAct installs.
[ -x "$D/venv/bin/python" ] || uv venv -q -p 3.11 "$D/venv"
uv pip install -q -p "$D/venv/bin/python" fastapi uvicorn websockets
uv pip install -q -p "$D/venv/bin/python" aiortc pillow numpy || echo "aiortc install failed: WebRTC off, WebSocket route still works"
pkill -f "[d]rape/worker.py" || true
CLOUDFLARED="$D/cloudflared" nohup "$D/venv/bin/python" "$D/worker.py" >> "$D/worker.log" 2>&1 < /dev/null &
echo "worker started (pid $!) on port ${WORKER_PORT:-8000}"
# torch for the frame sharpening, in the background while WearAct installs (the worker picks it up within a minute)
( uv pip install -q -p "$D/venv/bin/python" torch --index-url https://download.pytorch.org/whl/cu128 \
    && echo "torch ready for frame sharpening" || echo "torch install failed: frames not sharpened" ) &

# WearAct live studio (installs on the first boot, then starts; waits until it answers).
bash "$D/live_demo.sh"
rc=$?
echo "studio script finished with $rc at $(date)"
# Show the failure in the Admin Panel instead of a progress bar that never moves.
if [ "$rc" -ne 0 ]; then
  # The real cause: the last Python exception in the studio log ("Application startup failed" is only
  # uvicorn's summary), else the last error line of this script, else its last line.
  why=$(grep -E '^[A-Za-z_.]*(Error|Exception)(: |$)' /root/wearact_live/demo.log 2>/dev/null | tail -n 1)
  [ -n "$why" ] || why=$(grep -E 'Error|error:|failed|missing' "$D/onstart.log" | grep -v 'studio script finished' | tail -n 1)
  [ -n "$why" ] || why=$(grep -v -E '^[[:space:]]*$' "$D/onstart.log" | grep -v 'studio script finished' | tail -n 1)
  printf "Setup failed: %s" "$(printf '%s' "$why" | tr -d '\r' | cut -c1-220)" > "$D/stage"
  # keep the studio log's last lines next to the worker log for SSH checks
  tail -n 60 /root/wearact_live/demo.log > "$D/last_error.log" 2>/dev/null || true
fi
