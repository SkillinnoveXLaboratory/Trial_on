# Drape – AI Virtual Try-On (Android prototype)

```
Prototype/   React + Vite web app styled as an Android phone   → deploy on Vercel
server/      server.js (Express): Seedream via Kie.ai or Google Gemini → deploy on Render
```

## Demo flow
Splash → Login (demo: `demo@drape.app` / `demo1234`, or Google/Apple demo buttons) → pick a garment →
consent → front camera **auto-scan** (outline, pose lock, 3-2-1 auto capture; manual shutter, gallery and flip
also work) → review → AI generation → before/after slider → save / share / retake. Looks are saved on the phone.
Fallbacks: "Use demo model photo" (no camera), "Offline preview" (server down), and a **Google Flow handoff**
screen (copy the prompt, download both images, open Flow, import the result). This matches the manual flow in the quote.

## 1. Server on Render
1. Push `server/` to a GitHub repo (or set it as the root directory of a monorepo).
2. Render → New → Web Service (or Blueprint with `render.yaml`). Build `npm install`, start `npm start`, Node 20+.
3. Environment variables (see `.env.example`):
   - `PROVIDER`: `kie` (ByteDance Seedream 4.0 Edit, about $0.025/image) or `gemini` (Google, about $0.034/image)
   - `KIE_API_KEY`: from https://kie.ai/api-key (needed for `kie`)
   - `GEMINI_API_KEY`: from https://aistudio.google.com/apikey (needed for `gemini`). If both keys are set,
     the other provider is tried automatically when the main one fails (`FALLBACK=off` disables this).
   - `GEMINI_MODEL`: default `gemini-3.1-flash-lite-image`
   - `ALLOWED_ORIGINS`: your Vercel URL, e.g. `https://drape-tryon.vercel.app`
   - `RATE_LIMIT_PER_HOUR`, `DAILY_LIMIT`, `MAX_IMAGE_MB` (optional)
4. Check `https://<service>.onrender.com/health` → `"configured": true`.

Local: `cd server && cp .env.example .env && npm install && npm run dev` (port 8080).

## 2. App on Vercel
1. `cd Prototype && npm install && npm run build` (local: `npm run dev`).
2. Vercel → import `Prototype/` → set env `VITE_API_URL=https://<service>.onrender.com` → deploy.
3. Open the Vercel URL on an Android phone in Chrome → ⋮ → **Add to Home screen**. It opens full screen like an app.
   The camera needs HTTPS. Vercel provides it.

## API
`POST /api/tryon`
```json
{ "personImage": "data:image/jpeg;base64,...", "garmentImage": "data:image/jpeg;base64,...",
  "garment": { "id": "rust-bomber", "name": "Rust Bomber Jacket", "type": "bomber jacket", "full": false } }
```
→ `{ "image": "data:image/png;base64,...", "provider": "kie", "model": "seedream-v4-edit (Kie.ai)", "ms": 14000 }`

`GET /health` → `{ ok, configured, provider, model, fallback, usedToday, dailyLimit }`

The server never writes images to disk. With Kie.ai, input photos go to Kie.ai's temporary file store
(deleted after 24 hours) because their API only accepts image URLs.
