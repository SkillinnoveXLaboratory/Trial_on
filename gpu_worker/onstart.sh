#!/bin/bash
# Vast.ai on-start script for the Drape GPU worker. Runs on every start of the instance.
#  * First boot (~10 min): clones WearAct, installs Python deps, downloads ~23 GB of weights.
#  * Later starts (after Stop): everything is already on the disk, so only the model loads (~2 min).
# Needs these env vars on the instance (the Drape server sets them when it rents a GPU):
#   WORKER_TOKEN (24+ chars), WORKER_PORT (default 8000), IDLE_STOP_MINUTES
set -u
LOG=/workspace/drape_worker.log
WORKER_URL="${WORKER_SRC_URL:-https://raw.githubusercontent.com/SkillinnoveXLaboratory/Trial_on/main/gpu_worker/worker.py}"
mkdir -p /workspace
cd /workspace
echo "=== drape onstart $(date) ===" >> "$LOG"

# Vast images keep Python in /venv/main
if [ -f /venv/main/bin/activate ]; then source /venv/main/bin/activate; fi
PIP="pip"
command -v uv >/dev/null 2>&1 && PIP="uv pip"

if [ ! -d /workspace/WearAct/.git ]; then
  git clone --depth 1 https://github.com/TaobaoTmall-AlgorithmProducts/WearAct.git /workspace/WearAct >> "$LOG" 2>&1 || { echo "clone failed" >> "$LOG"; exit 1; }
fi

if [ ! -f /workspace/.drape_deps_ok ]; then
  cd /workspace/WearAct
  # torch from the image is kept (requirements do not pin it)
  $PIP install -r requirements.txt >> "$LOG" 2>&1 && \
  $PIP install fastapi uvicorn python-multipart av >> "$LOG" 2>&1 && \
  touch /workspace/.drape_deps_ok || { echo "dependency install failed" >> "$LOG"; exit 1; }
fi

if [ ! -f /workspace/WearAct/weights/WearAct-480p/model.safetensors ] || [ ! -d /workspace/WearAct/weights/Wan2.2-TI2V-5B ]; then
  cd /workspace/WearAct
  python scripts/download_weights.py --hub hf --output ./weights --include-detectors >> "$LOG" 2>&1 || { echo "weights download failed" >> "$LOG"; exit 1; }
fi

curl -fsSL "$WORKER_URL" -o /workspace/drape_worker.py.new >> "$LOG" 2>&1 && mv /workspace/drape_worker.py.new /workspace/drape_worker.py
[ -f /workspace/drape_worker.py ] || { echo "worker.py missing" >> "$LOG"; exit 1; }

pkill -f drape_worker.py 2>/dev/null || true
cd /workspace
nohup python /workspace/drape_worker.py >> "$LOG" 2>&1 &
echo "worker started (pid $!) on port ${WORKER_PORT:-8000}" >> "$LOG"
