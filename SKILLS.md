# Drape AI Virtual Try-On: system skills and build checklist

This is the source of truth for what the system does. Every function below is either built and ticked, or still open.

## 1. Architecture

```
Trial_On/
├── Trial_On_App/   Expo (React Native) app. Opens in Expo Go by QR code. Guest mode + Organisation login
├── Admin_Panel/    Vite + React + Tailwind web admin (users, credits, products, GPU servers, settings)
├── server/         Node 20 + Express 5 + MongoDB API (Render). Auth, orgs, products, credits, try-on, Vast.ai GPU manager
├── gpu_worker/     Python FastAPI service that runs WearAct on a Vast.ai GPU (live video try-on)
└── Prototype/      Original PWA prototype (kept; still works against /api/tryon)
```

```
 Phone (Expo Go) ──HTTPS──▶ server (Render) ──▶ MongoDB Atlas
                               │  live try-on  ──▶ Vast.ai GPU (gpu_worker, WearAct)
                               └─ Vast.ai REST API (start / stop / rent / destroy)
 Admin Panel (web) ──HTTPS──▶ server /api/admin/*
```

## 2. Roles

| Role | Where | Can do |
|---|---|---|
| Guest | App, no account | Browse the public demo catalogue and run live video try-ons (limited per device per day). No credits are needed |
| Organisation (`org`) | App | Own catalogue (add/edit/delete garments with photos), try-on with own garments, credit balance, request credits, history |
| Admin (`admin`, `super_admin`) | Admin Panel | Everything: users, balances, credit requests, products, jobs, GPU servers, settings, audit log |

## 3. Data model (MongoDB)

| Collection | Key fields |
|---|---|
| `users` | name, email (unique), passwordHash, role (`org`/`admin`/`super_admin`), orgName, phone, status (`active`/`suspended`), credits (int), tokenVersion, lastLoginAt |
| `products` | org (ref user or null = public demo), name, brand, category, type, price, color, tag, fullOutfit, imageId, status (`active`/`hidden`), promptCached |
| `images` | data (Buffer), mime, size, owner, createdAt. Served at `/api/images/:id` with long cache |
| `creditrequests` | org, amount, note, status (`pending`/`approved`/`rejected`), approvedAmount, adminNote, decidedBy, decidedAt |
| `transactions` | org, delta (+/-), balanceAfter, kind (`topup`/`adjust`/`tryon_photo`/`tryon_video`/`refund`/`welcome`), ref, by, note |
| `jobs` | org or guestId, kind (`video`; `photo` only on old records), product, status (`queued`/`starting_gpu`/`processing`/`done`/`failed`), cost, error, resultId, gpuInstance, timings |
| `results` | job, data (Buffer), mime, expireAt (TTL 24 h) |
| `gpuservers` | vastId, label, gpuName, pricePerHour, enabled (in pool), priority, lastKnownStatus, publicIp, workerPort, lastHealthyAt, createdBy |
| `settings` | singleton: creditCostVideo, welcomeCredits, guestDailyLimit, gpu: { autoStart, idleMinutes, schedule {enabled, days[], start, end, timezone}, maxPricePerHour, minGpuRamGb, minCpuRamGb, minReliability, excludeCountries[], diskGb, image, workerPort } |
| `auditlogs` | actor, action, target, details, ip, at |

## 4. Server functions (API)

### Auth `/api/auth`
- [x] `POST /register`: organisation sign-up (name, orgName, email, password). Welcome credits from settings
- [x] `POST /login`: email + password → JWT (role in token). Rate-limited, constant-time failure
- [x] `GET /me`: current user + balance
- [x] `PUT /me`: update name / orgName / phone
- [x] `POST /change-password`: requires current password; bumps tokenVersion (signs out other devices)
- [x] JWT middleware with tokenVersion check, suspended accounts rejected (403 `ACCOUNT_SUSPENDED`)

### Catalogue `/api/products`
- [x] `GET /public`: guest demo catalogue (org = null, active)
- [x] `GET /`: org's own garments (scoped by token, never another org's)
- [x] `POST /`: create garment (multipart image ≤ 6 MB, jpeg/png/webp, re-validated by magic bytes)
- [x] `PUT /:id`: edit (owner only), optional new image
- [x] `DELETE /:id`: delete (owner only) + its image
- [x] `GET /api/images/:id`: serve stored image with ETag / immutable cache

### Credits `/api/credits`
- [x] `GET /`: balance + last transactions
- [x] `POST /requests`: ask admin for credits (amount, note); max 3 pending
- [x] `GET /requests`: own requests with status
- [x] Atomic debit (`findOneAndUpdate` with `credits >= cost`) + refund on failure, ledger row each time

### Try-on `/api/tryon`
- [x] Photo try-on removed (2026-12-18): live video is the only try-on, for guests and organisations
- [x] `POST /api/tryon/video`: multipart short clip + productId → creates job, wakes GPU. Org: debits credits. Guest: daily device limit, given back on failure
- [x] `GET /api/jobs/:id`: job status (`queued`/`starting_gpu`/`processing`/`done`/`failed`) + ETA + GPU state for loading screen
- [x] `GET /api/jobs/:id/result`: result video/image (owner only, token or job secret)
- [x] `GET /api/gpu/status`: public-safe GPU state (`off`/`starting`/`ready`/`busy`) so the app shows "Starting server…"
- [x] Legacy `POST /api/tryon` kept for the PWA prototype (guest limits)

### Admin `/api/admin` (admin role required, every write audited)
- [x] `GET /stats`: dashboard numbers, users by role, 7-day try-ons, credits used, revenue proxy, pending requests
- [x] `GET /users` (search, role, status, pagination), `GET /users/:id` (with balance, products, transactions)
- [x] `POST /users`: create org or admin
- [x] `PUT /users/:id`: edit profile, role, status (suspend → sessions ended), reset password
- [x] `DELETE /users/:id`: delete user + their products/images/requests (cannot delete self / last super admin)
- [x] `POST /users/:id/credits`: add / deduct credits, or `{set: N}` for an exact balance, with note (ledger)
- [x] `PUT /users/:id {unlimitedCredits}`: unlimited plan, try-ons never charged or refused
- [x] `GET /credit-requests` + `POST /credit-requests/:id/approve` (amount editable) + `/reject`
- [x] `GET /transactions`: ledger with filters
- [x] `GET /products`: all orgs' products; `PUT /products/:id` (hide/show/edit); `DELETE /products/:id`; public demo catalogue CRUD
- [x] `GET /jobs`: try-on job log
- [x] `GET /settings`, `PUT /settings`
- [x] `GET /audit`: audit log
- [x] `GET /todo`: counts for header bell / sidebar badges

### GPU manager `/api/admin/gpu` (Vast.ai)
- [x] `GET /offers`: live Vast offers **filtered to machines that can run WearAct** (GPU ≥ 24 GB, RAM ≥ 64 GB, reliability ≥ 99%, verified, CUDA ≥ 12.8, not excluded countries, disk ≥ 50 GB), sorted by price. `?type=ondemand|reserved` (reserved shows the prepay-discount price), `?all=1` lists every GPU and marks the WearAct-ready ones; only those can be rented
- [x] `POST /rent`: rent an offer with the WearAct worker image + onstart script, add to pool
- [x] `GET /servers`: pool with live Vast status merged (running/stopped/loading/offline), price, GPU, health
- [x] `POST /servers/:id/start`, `/stop`: manual toggle
- [x] `PUT /servers/:id`: enable/disable in pool, priority, label
- [x] `DELETE /servers/:id`: destroy on Vast (confirm) and remove
- [x] `POST /servers/import`: add an instance already rented in the Vast console
- [x] `POST /power`: "Working hours ON / OFF" master switch (keeps primary running or stops all)
- [x] Auto-start: a video job with no ready GPU starts the highest-priority enabled server; if it fails or goes `exited/offline`, tries the next (failover)
- [x] Auto-stop: no request for `idleMinutes` (default 5) and outside working-hours schedule → stop
- [x] Working-hours schedule (days + start/end, Asia/Kolkata): keeps the primary on inside the window
- [x] Worker health checks (`/health` with shared secret), heartbeat with `stopAfter` so the worker can stop itself if the server sleeps (Render free)
- [x] Vast API rate-limit aware (serialised calls, 429 backoff)

## 5. GPU worker (`gpu_worker/`)
- [x] FastAPI: `GET /health`, `POST /heartbeat`, `POST /tryon` (video + garment image + prompt → mp4)
- [x] Shared-secret header `X-Worker-Token`
- [x] Low-VRAM mode (T5 on CPU) so 24 GB cards work; prompt-embedding cache per garment on disk
- [x] One job at a time (GPU lock), max frames / seconds limits
- [x] Self-stop watchdog (uses Vast `CONTAINER_API_KEY`/`CONTAINER_ID`) when no heartbeat and idle
- [x] `onstart.sh`: installs WearAct + weights on first boot (cached on disk after Stop), starts the worker
- [ ] Verified end to end on a real GPU (needs a rented GPU; run `gpu_worker/README.md` test)

## 6. Mobile app (`Trial_On_App/`, Expo Go)
Design is the same as the prototype (Plus Jakarta Sans, ink #0b0b0f, lime #c8f169, pill buttons, cards)
- [x] Splash → Welcome: **Continue as guest** (direct) or **Organisation login / sign-up**
- [x] Guest: public catalogue, live video try-on, free try-ons left shown
- [x] Org: home shows only their garments; empty state links to "Add garment"
- [x] Home: greeting, hero, search, category chips, grid with select / like, sticky "Try on" bar
- [x] Consent screen (stored)
- [x] Camera: front camera, auto-scan pose lock with countdown, manual shutter, flip, pick from gallery
- [x] Review → Processing (steps animation) → Result (before/after slider, save to gallery, share, retake)
- [x] Live video try-on (org): record 5 s clip → "Starting GPU server…" loading with live status → video result
- [x] Looks history (on device)
- [x] My garments (org): list, add with camera/gallery photo, edit, hide, delete
- [x] Credits (org): balance, cost per try-on, request credits, request status, history
- [x] Profile: account, server status, consent switch, change password, sign out
- [x] Session in SecureStore, 401 → signed out, offline/timeout errors handled, Android back button

## 7. Admin Panel (`Admin_Panel/`), same look as the TractorApp admin (dark sidebar, white header, cards)
- [x] Login (admins only), session, sign out
- [x] Dashboard: greeting card, try-ons, credits used, organisations, users-by-role donut, weekly chart, GPU status card
- [x] Users: list/search/filter, create, view (balance, products, ledger), edit, suspend, reset password, delete, add/deduct credits
- [x] Credit requests: approve (edit amount) / reject with note; sidebar badge
- [x] Transactions ledger
- [x] Products: all garments, hide/show, delete; public demo catalogue add/edit
- [x] Try-on jobs log
- [x] GPU servers: pool table with live status, Start/Stop toggles, Working-hours master switch, auto-stop minutes, schedule, offers list (On-demand / Reserved, WearAct-ready only / All GPUs, price-sorted) with Rent, import existing, destroy
- [x] Settings: credit costs, welcome credits, guest limit
- [x] Audit log, My account (change password)

## 8. Production checklist
- [x] Secrets only in env (`.env` git-ignored, Render env): `MONGODB_URI`, `JWT_SECRET`, `VAST_API_KEY`, `WORKER_TOKEN`
- [x] Passwords bcrypt (cost 11), JWT 30 days with tokenVersion revocation
- [x] Rate limits (login, register, try-on), body size limits, MIME + magic-byte checks
- [x] Every org query scoped by `req.user._id`; admin routes role-checked
- [x] Security headers, CORS allow-list, no stack traces to clients
- [x] Automated API tests (in-memory MongoDB, Vast + AI mocked)
- [x] `npm run create-admin` script for the first super admin
- [x] Deploy docs: Render (server), Vercel (admin), Expo Go / EAS (app), Vast (worker)
- [ ] Revoke the Kie.ai key that leaked earlier; it is no longer used (owner action)
- [ ] WearAct commercial licence (CC BY-NC-ND 4.0, non-commercial; owner action before paid use)
