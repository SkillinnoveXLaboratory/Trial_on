# Drape GPU worker (WearAct on Vast.ai)

This folder runs on the GPU. You don't install it by hand: when the Admin Panel rents a GPU, the server tells Vast to run `onstart.sh`, which installs everything and starts `worker.py`.

## What happens on a GPU

| Event | Time |
|---|---|
| First boot of a new machine: clone WearAct, install deps, download ~23 GB weights | ~10 min |
| Later starts (after the server stopped it): model loads from disk | ~2–3 min |
| First try-on with a new garment: text encoder runs once on the CPU (then cached) | +1–3 min once |
| Each try-on, 6 s clip at 16 fps on an RTX PRO 4000 / 4090 | ~25–40 s |

## Requirements for the machine
GPU ≥ 24 GB, RAM ≥ 64 GB, disk ≥ 60 GB, CUDA ≥ 12.8, not in China (Hugging Face is blocked there). The Admin Panel lists only machines that meet these rules.

## Environment variables (the server sets these when renting)
| Name | Meaning |
|---|---|
| `WORKER_TOKEN` | Shared secret, must match the server's `WORKER_TOKEN` (24+ chars) |
| `WORKER_PORT` | Port the worker listens on (default 8000, exposed with `-p 8000:8000`) |
| `IDLE_STOP_MINUTES` | Self-stop if the server stops sending heartbeats for this long |
| `WORKER_SRC_URL` | Optional: where `onstart.sh` downloads `worker.py` from (default: this GitHub repo) |

`onstart.sh` and `worker.py` are downloaded from the GitHub repo's `main` branch, so **push this folder before renting a GPU** from the Admin Panel.

## Using an instance you rented by hand
1. Rent in the Vast console (template `vastai/pytorch`, disk 60 GB, **On-Demand**).
2. In the instance's Docker options add: `-p 8000:8000 -e WORKER_TOKEN=<same as server> -e WORKER_PORT=8000`.
3. On-start script: `curl -fsSL https://raw.githubusercontent.com/SkillinnoveXLaboratory/Trial_on/main/gpu_worker/onstart.sh -o /root/o.sh && bash /root/o.sh &`
4. In the Admin Panel → GPU Servers → **Import**, enter the instance id.

## Checking a worker
```bash
ssh -p <port> root@<host>
tail -f /workspace/drape_worker.log           # install + model loading + each try-on
curl localhost:8000/health                      # {"ready": true, ...} when the model is loaded
```

## Self-stop safety
The server sends a heartbeat every ~15 s with "stop after N seconds". If heartbeats stop (for example the Render free server is asleep) and the GPU is idle past that time, the worker stops its own instance using the `CONTAINER_API_KEY` / `CONTAINER_ID` Vast puts in the container. The disk is kept, so the next start is quick.

## Not yet verified on a real GPU
The worker was written against the WearAct pipeline API that was benchmarked by hand (low-VRAM mode on an RTX PRO 4000: 81 frames in 26 s, peak 22 GB). The end-to-end run through `worker.py` still needs one test on a rented GPU.
