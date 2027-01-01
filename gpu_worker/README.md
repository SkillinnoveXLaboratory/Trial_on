# Drape GPU worker (live try-on)

Runs on a rented Vast.ai GPU. The Drape server rents, starts and stops these machines itself; you do not
need to log in to them.

```
phone (app WebView: https://<api>/live)  ──wss──►  Cloudflare tunnel  ──►  worker.py :8000  ──►  WearAct studio :7997
                       ▲                                                   (checks the signed       (tiny VAE, 30 FPS,
                       └── /api/live/* on the Drape server ──heartbeat──►   session token)          480x832, 2 steps)
```

| File | What it does |
|---|---|
| `onstart.sh` | Vast on-start script (the server passes its URL when renting). Downloads the files below from GitHub, starts the worker, then installs and starts the studio. |
| `live_demo.sh` | Installs WearAct, fetches Drape3.6 weights from the authenticated VPS API, applies the patches and starts the studio on 127.0.0.1:7997. |
| `wearact_patch.py` | Patches WearAct: fits 31 GB RAM machines, swaps in the tiny VAE, 30 FPS camera, no recording of customer streams. |
| `wearact_tiny_vae.py` | Streaming TAEW2.2 encoder/decoder (about 8 → 22+ FPS on an RTX 5090). |
| `drape_fp8.py` | Loads the existing FP8 generator and text encoder and handles runtime quantization. |
| `worker.py` | Control process: Cloudflare quick tunnel (https for phone cameras), `/heartbeat` for the server, `/ws` proxy that only lets signed sessions through, self-stop if the server goes silent. |
| `rtc.py` | WebRTC live video (optional, needs `aiortc`): H.264 camera in and try-on out through the TURN relay on the VPS (`vps/setup_turn.sh`), JSON on a data channel, paced output so WearAct's chunks play smoothly. The server's `/api/live/:id/rtc` forwards the phone's offer to the worker's `/rtc/offer`. Off unless `TURN_URLS` + `TURN_SECRET` are set on the server; the WebSocket route is the fallback. |

## VPS model access

The API reads the 11 runtime files from `/home/drape.skillinnovex.in/Model` or `MODEL_DIR`. Run
`node server.js check-model` as the API's service user to check file access and exact sizes without starting the server.
The API logs the same check at startup. Keep the model directory outside the public web root.

The worker uses `DRAPE_SERVER` (HTTPS), `VAST_ID` or `CONTAINER_ID`, and `WORKER_TOKEN` to fetch
`/api/gpu/model-files` and its allowlisted files. Interrupted transfers resume with HTTP Range.
The worker caches the model under `/root/wearact_live/drape36` and stops setup on a failed download.
The model's source and license are documented in [WearAct-480p](https://huggingface.co/TaobaoTmall-AlgorithmProducts/WearAct-480p#license).

Deploy the API first and publish the updated worker scripts at the configured startup source.
The default is the `gpu_worker` directory on the GitHub `main` branch. Confirm the loaded checkpoint in
`/root/wearact_live/demo.log` under `[wan] checkpoint`.

## How the server manages GPUs

* **Auto start**: a customer opens live try-on → the first enabled GPU in the pool starts (about 3 min).
* **Auto rent**: if none can start (empty pool, or the machine was taken while stopped), the cheapest offer
  matching *Auto-rent* (default: RTX 5090, $0.20–0.50/h, 30 GB VRAM, 30 GB RAM, 98% reliability) is rented.
  A failed auto-rented GPU is destroyed and replaced. A machine that failed is skipped for 6 hours; there is no pause.
* **Auto stop**: 2 minutes with no live page open → stop (the disk and model stay, so the next start is quick).

All of this is set in the Admin Panel → GPU servers. The server needs `VAST_API_KEY` and `WORKER_TOKEN`
(24+ random characters) in its environment.

## A GPU rented in the Vast console

Admin Panel → GPU servers → **Import instance** → copy the one-line setup command → paste it in the GPU's
terminal (Vast → Open → Terminal, or SSH). It carries only that GPU's own key (derived from `WORKER_TOKEN`),
installs everything, and hooks itself into the boot so it starts again after a stop. The worker reports in to
the server itself (`POST /api/gpu/worker`), so no port has to be opened. The terminal button on the server
row shows the command again.

## Logs on a GPU

`/root/drape/onstart.log`, `/root/drape/worker.log`, `/root/wearact_live/demo.log` (per-chunk timing).
