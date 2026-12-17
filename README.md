# Drape: AI Virtual Try-On

Shops show customers their own garments on them: **photo try-on** in seconds (Seedream via Kie.ai, with Google
Gemini as fallback) and **live video try-on** (WearAct on rented Vast.ai GPUs that switch on and off automatically).

```
Trial_On_App/   Expo (React Native) app: open with Expo Go. Guest mode + organisation accounts
Admin_Panel/    Vite + React + Tailwind admin: users, credits, products, jobs, GPU servers, settings
server/         Express + MongoDB API (Render): auth, org-scoped catalogue, credits, try-on, GPU manager
gpu_worker/     FastAPI worker that runs WearAct on a Vast.ai GPU (installed by onstart.sh)
Prototype/      The original web prototype (PWA), kept for reference
```

- **How to deploy and run everything:** [DEPLOY.md](DEPLOY.md)
- **Every function and the build checklist:** [SKILLS.md](SKILLS.md)

## Quick start (local)

```
cd server && cp .env.example .env    # set MONGODB_URI and JWT_SECRET
npm install && npm run dev            # API on :8080
npm run create-admin -- --email you@example.com --name "Your Name"

cd ../Admin_Panel && npm install && npm run dev     # http://localhost:5175
cd ../Trial_On_App && npm install && npx expo start # scan the QR code with Expo Go
```

## Roles

| Role | Where | Can do |
|---|---|---|
| Guest | App | Public demo catalogue, photo try-on (daily limit per phone) |
| Organisation | App | Own garments only (add from camera or gallery), photo and live try-on, credits and requests |
| Admin / Super admin | Admin panel | Users (create, edit, suspend, delete, credits), credit requests, products, jobs, GPU pool, settings, audit |

## Privacy

The server never writes customer photos to disk. Photo try-on images pass through to the AI provider (Kie.ai keeps
uploads for at most 24 hours). Live clips and result videos are stored in MongoDB with a 24-hour expiry. Saved
looks stay on the phone.
