#!/bin/bash
# Vast.ai on-start script for the Drape live GPU. Runs on every start of the instance.
#  * First boot (~15 min): installs WearAct + the Drape speed patches, downloads ~23 GB of weights.
#  * Later starts (after Stop): everything is on the disk, only the model loads (~2.5 min).
# Starts two things:
#  1. worker.py   control process on WORKER_PORT: HTTPS tunnel, readiness, signed /ws proxy, self-stop
#  2. live_demo.sh  the WearAct live studio on 127.0.0.1:7997 (tiny VAE, 30 FPS, ~22-28 FPS on an RTX 5090)
# Needs these env vars (the Drape server sets them when it rents a GPU):
#   WORKER_TOKEN (24+ chars), WORKER_PORT (default 8000), IDLE_STOP_MINUTES
set -u
D=/root/drape
mkdir -p "$D"
exec >>"$D/onstart.log" 2>&1
echo "=== drape onstart $(date) ==="
SRC="${DRAPE_SRC_URL:-https://raw.githubusercontent.com/SkillinnoveXLaboratory/Trial_on/main/gpu_worker}"

command -v curl >/dev/null || { apt-get update -qq && apt-get install -y -qq curl; }
if ! command -v uv >/dev/null; then curl -LsSf https://astral.sh/uv/install.sh | sh; fi
export PATH="$HOME/.local/bin:$PATH"

for f in live_demo.sh wearact_patch.py wearact_tiny_vae.py worker.py; do
  if curl -fsSL "$SRC/$f" -o "$D/$f.new"; then mv "$D/$f.new" "$D/$f"; else echo "download failed: $f"; fi
  [ -f "$D/$f" ] || { echo "missing $f, giving up"; exit 1; }
done

if [ ! -x "$D/cloudflared" ]; then
  curl -fsSL -o "$D/cloudflared" https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 \
    && chmod +x "$D/cloudflared" || echo "cloudflared download failed"
fi

# The worker has its own small environment, so it answers the Drape server while WearAct installs.
[ -x "$D/venv/bin/python" ] || uv venv -q -p 3.11 "$D/venv"
uv pip install -q -p "$D/venv/bin/python" fastapi uvicorn websockets
pkill -f "[d]rape/worker.py" || true
CLOUDFLARED="$D/cloudflared" nohup "$D/venv/bin/python" "$D/worker.py" >> "$D/worker.log" 2>&1 < /dev/null &
echo "worker started (pid $!) on port ${WORKER_PORT:-8000}"

# WearAct live studio (installs on the first boot, then starts; waits until it answers).
bash "$D/live_demo.sh"
echo "studio script finished with $? at $(date)"
