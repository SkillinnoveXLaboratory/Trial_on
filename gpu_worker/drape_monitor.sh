#!/usr/bin/env bash
# Measures one live try-on session on this GPU, with real numbers (no estimates):
#   VRAM with the model idle and at peak, GPU load, power, temperature, the studio's RAM,
#   FPS and time per chunk (drape_bench.py plays WearAct's sample clip into the studio, like a phone),
#   and whether the 8-bit runtime is really on.
# Run on the GPU once the Admin Panel shows "Ready":
#   bash /root/drape/drape_monitor.sh [seconds, default 45]
# Results: /root/bench/monitor_<time>/ (gpu.csv sampled every 0.5 s, bench.log, summary.txt)
set -uo pipefail
SECS="${1:-45}"
[[ "$SECS" =~ ^[0-9]+$ ]] && [ "$SECS" -ge 10 ] && [ "$SECS" -le 600 ] || SECS=45
PY=/root/wearact_live/venv/bin/python
OUT="/root/bench/monitor_$(date +%H%M%S)"
mkdir -p "$OUT"

curl -s -m 5 -o /dev/null http://127.0.0.1:7997/ || { echo "The studio is not running on port 7997: wait until the panel shows Ready."; exit 1; }
[ -f /root/drape/drape_bench.py ] || { echo "drape_bench.py is missing in /root/drape"; exit 1; }

q() { nvidia-smi --query-gpu="$1" --format=csv,noheader,nounits | head -1 | tr -d ' '; }
GPU_NAME=$(nvidia-smi --query-gpu=name --format=csv,noheader | head -1)
VRAM_TOTAL=$(q memory.total)
VRAM_IDLE=$(q memory.used)
STUDIO_PID=$(pgrep -f streamedit.server.app | head -1)
RSS_IDLE=$([ -n "$STUDIO_PID" ] && ps -o rss= -p "$STUDIO_PID" | tr -d ' ' || echo 0)

nvidia-smi --query-gpu=memory.used,utilization.gpu,power.draw,temperature.gpu --format=csv,noheader,nounits -lms 500 > "$OUT/gpu.csv" &
SMI=$!
( peak=0; while kill -0 "$SMI" 2>/dev/null; do
    r=$([ -n "$STUDIO_PID" ] && ps -o rss= -p "$STUDIO_PID" | tr -d ' ' || echo 0)
    [ "${r:-0}" -gt "$peak" ] && peak=$r && echo "$peak" > "$OUT/rss_peak"
    sleep 1
  done ) &
echo "Measuring for $SECS s (plus a short warm-up) on $GPU_NAME ..."
"$PY" /root/drape/drape_bench.py run --label "monitor_$(date +%H%M%S)" --seconds "$SECS" > "$OUT/bench.log" 2>&1
BENCH_RC=$?
kill "$SMI" 2>/dev/null; wait "$SMI" 2>/dev/null

# Load statistics only while the GPU was actually working (samples above 5 % load).
read -r PEAK_MB AVG_UTIL MAX_UTIL AVG_W MAX_T < <(awk -F', *' '
  { if ($1 > pk) pk = $1; if ($4 > mt) mt = $4
    if ($2 > 5) { n++; su += $2; sw += $3; if ($2 > mu) mu = $2 } }
  END { printf "%d %.0f %d %.0f %d\n", pk, (n ? su / n : 0), mu, (n ? sw / n : 0), mt }' "$OUT/gpu.csv")
RSS_PEAK=$(cat "$OUT/rss_peak" 2>/dev/null || echo "$RSS_IDLE")
QUANT=$(grep -h "\[quant\]" /root/wearact_live/demo.log 2>/dev/null | tail -n 1)
TAO=$(grep -h "8-bit runtime" /root/drape/onstart.log 2>/dev/null | tail -n 1)
JSON=$(grep -l '"output_fps"' /root/bench/monitor_*/summary.json 2>/dev/null | xargs -r ls -t | head -1)

{
  echo "== TryonInteraktv live benchmark  $(date -u '+%Y-%m-%d %H:%M UTC')"
  echo "GPU                      $GPU_NAME ($VRAM_TOTAL MiB)"
  echo "8-bit runtime            ${QUANT:-no [quant] line in demo.log}"
  echo "torchao install          ${TAO:-unknown}"
  echo "VRAM, model idle         $VRAM_IDLE MiB"
  echo "VRAM, peak in session    $PEAK_MB MiB   (extra for one session: $((PEAK_MB - VRAM_IDLE)) MiB)"
  echo "GPU load while working   average ${AVG_UTIL} %, max ${MAX_UTIL} %"
  echo "Power / temperature      average ${AVG_W} W, max ${MAX_T} C"
  echo "Studio RAM (system)      idle $((RSS_IDLE / 1024)) MiB, peak $((RSS_PEAK / 1024)) MiB"
  if [ -n "$JSON" ] && [ "$BENCH_RC" = 0 ]; then
    "$PY" - "$JSON" <<'PY'
import json, sys
s = json.load(open(sys.argv[1]))
dit, tot = s.get("gpu_dit_s_per_chunk"), s.get("gpu_total_s_per_chunk")
print(f"FPS received             {s.get('output_fps')} (slowest second {s.get('slowest_second_fps')})")
print(f"GPU capacity             {s.get('gpu_capacity_fps')} FPS")
if dit and tot:
    print(f"Time per chunk           {tot * 1000:.0f} ms total, {dit * 1000:.0f} ms main model ({dit / tot * 100:.0f} %), "
          f"{(tot - dit) * 1000:.0f} ms everything else ({(tot - dit) / tot * 100:.0f} %)")
PY
  else
    echo "FPS                      benchmark failed, see $OUT/bench.log"
  fi
  echo "Raw data                 $OUT"
} | tee "$OUT/summary.txt"
