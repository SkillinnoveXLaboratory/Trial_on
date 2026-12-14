// Drape – AI Virtual Try-On API
// POST /api/tryon  { personImage, garmentImage, garment }  ->  { image, model, provider }
// Images are data URLs (base64). The server keeps no copy after the response.
//
// Providers (choose with PROVIDER):
//   kie    – ByteDance Seedream 4.0 Edit via Kie.ai   (KIE_API_KEY)
//   gemini – Google Gemini image model ("Nano Banana") (GEMINI_API_KEY)
// If the main provider fails and the other one has a key, it is tried as a fallback.

import express from 'express'
import cors from 'cors'

try { process.loadEnvFile?.('.env') } catch { /* no .env file: use real env vars (Render) */ }

const {
  GEMINI_API_KEY = '',
  GEMINI_MODEL = 'gemini-3.1-flash-lite-image',
  KIE_API_KEY = '',
  KIE_MODEL = 'bytedance/seedream-v4-edit',
  KIE_RESOLUTION = '1K',
  PORT = 8080,
  ALLOWED_ORIGINS = '*',
} = process.env
const PROVIDER = (process.env.PROVIDER || (KIE_API_KEY ? 'kie' : 'gemini')).toLowerCase()
const FALLBACK = process.env.FALLBACK !== 'off'
const RATE_LIMIT_PER_HOUR = Number(process.env.RATE_LIMIT_PER_HOUR || 30)
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 400)
const MAX_IMAGE_BYTES = Number(process.env.MAX_IMAGE_MB || 8) * 1024 * 1024

const app = express()
app.set('trust proxy', 1) // Render sits behind a proxy
app.disable('x-powered-by')

const origins = ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || origins.includes('*') || origins.includes(origin)) return cb(null, true)
    cb(new Error('Origin not allowed'))
  },
}))
app.use(express.json({ limit: `${Math.ceil((MAX_IMAGE_BYTES * 2 * 1.4) / 1024 / 1024) + 1}mb` }))

/* ---------- limits (in-memory; resets when the instance restarts) ---------- */
const hits = new Map()
let day = new Date().toISOString().slice(0, 10)
let dayCount = 0

function limit(req, res, next) {
  const today = new Date().toISOString().slice(0, 10)
  if (today !== day) { day = today; dayCount = 0; hits.clear() }
  if (dayCount >= DAILY_LIMIT) return res.status(429).json({ error: 'Daily try-on limit reached. Please try again tomorrow.' })
  const now = Date.now()
  const list = (hits.get(req.ip) || []).filter(t => now - t < 3600_000)
  if (list.length >= RATE_LIMIT_PER_HOUR) return res.status(429).json({ error: 'Too many try-ons from this device. Please wait a while.' })
  list.push(now); hits.set(req.ip, list)
  next()
}

/* ---------- helpers ---------- */
const DATA_URL = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/
const sleep = ms => new Promise(r => setTimeout(r, ms))

function parseImage(dataUrl, label) {
  const m = typeof dataUrl === 'string' && dataUrl.match(DATA_URL)
  if (!m) throw httpError(400, `${label} must be a PNG, JPEG or WebP data URL`)
  const bytes = Math.floor((m[2].length * 3) / 4)
  if (bytes > MAX_IMAGE_BYTES) throw httpError(413, `${label} is too large`)
  const mimeType = m[1] === 'image/jpg' ? 'image/jpeg' : m[1]
  return { mimeType, data: m[2], dataUrl: `data:${mimeType};base64,${m[2]}` }
}

function httpError(status, message) { return Object.assign(new Error(message), { status }) }

const clean = (s, max = 80) => String(s || '').replace(/[^\p{L}\p{N} ,.'&()/-]/gu, '').slice(0, max)

function buildPrompt(g = {}) {
  const name = clean(g.name) || 'the garment'
  const type = clean(g.type) || 'garment'
  const area = g.full
    ? 'Replace the full outfit with the dress.'
    : 'Replace only the upper-body clothing; keep trousers/lower clothing unchanged.'
  return [
    'Virtual try-on.',
    `Image 1 is a photo of a customer. Image 2 shows a catalogue garment: "${name}" (${type}).`,
    'Create a photorealistic photo of the SAME person from image 1 wearing the garment from image 2.',
    "Keep the person's face, identity, skin tone, hair, body shape, pose, expression, background, lighting and camera framing exactly as in image 1.",
    area,
    "Reproduce the garment's colour, fabric texture, pattern, print, collar, buttons and cut faithfully, with natural fit, folds and shadows.",
    'Ignore any other person, mannequin, hanger or background in image 2.',
    'Output one image only.',
  ].join(' ')
}

/* ---------- provider: Google Gemini ---------- */
async function generateGemini(person, garmentImg, garment) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`
  const body = {
    contents: [{
      role: 'user',
      parts: [
        { text: buildPrompt(garment) },
        { inline_data: { mime_type: person.mimeType, data: person.data } },
        { inline_data: { mime_type: garmentImg.mimeType, data: garmentImg.data } },
      ],
    }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
  }
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(100_000),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) {
    console.error('[gemini]', r.status, j?.error?.message)
    throw httpError(r.status === 429 ? 429 : 502, r.status === 429 ? 'Google AI quota reached. Please try again later.' : 'The AI service rejected the request. Please try another photo.')
  }
  const parts = j?.candidates?.[0]?.content?.parts || []
  const img = parts.map(p => p.inlineData || p.inline_data).find(d => d?.data)
  if (!img) {
    const reason = j?.promptFeedback?.blockReason || j?.candidates?.[0]?.finishReason
    console.warn('[gemini] no image returned', reason)
    throw httpError(422, /SAFETY|PROHIBITED/.test(reason || '')
      ? 'The photo could not be processed for safety reasons. Try a different photo.'
      : 'No image was produced. Try a clearer, front-facing photo.')
  }
  return `data:${img.mimeType || img.mime_type || 'image/png'};base64,${img.data}`
}

/* ---------- provider: Kie.ai (ByteDance Seedream) ---------- */
const KIE = process.env.KIE_BASE_URL || 'https://api.kie.ai'                         // jobs
const KIE_UPLOAD = process.env.KIE_UPLOAD_URL || 'https://kieai.redpandaai.co'      // file uploads

async function kieCall(path, init = {}, base = KIE) {
  const r = await fetch(`${base}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${KIE_API_KEY}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(30_000),
  })
  const j = await r.json().catch(() => ({}))
  const code = Number(j.code ?? r.status)
  if (!r.ok || (code && code !== 200) || j.success === false) {
    console.error('[kie]', path.split('?')[0], code, j.msg)
    const msg = {
      401: 'Try-on service key is invalid.',
      402: 'Try-on credits have run out. Please top up the Kie.ai account.',
      429: 'The try-on service is busy. Please try again in a few seconds.',
      455: 'The try-on service is under maintenance. Please try again later.',
    }[code] || 'The try-on service rejected the request. Please try another photo.'
    throw httpError(code === 429 ? 429 : 502, msg)
  }
  return j.data
}

// Kie.ai only accepts image URLs, so inputs go to its temporary file store first (deleted after 24 h).
async function kieUpload(img, name) {
  const ext = img.mimeType.split('/')[1].replace('jpeg', 'jpg')
  const d = await kieCall('/api/file-base64-upload', {
    method: 'POST',
    body: JSON.stringify({ base64Data: img.dataUrl, uploadPath: 'drape/tryon', fileName: `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}` }),
  }, KIE_UPLOAD)
  if (!d?.downloadUrl) throw httpError(502, 'Could not upload the photo to the try-on service.')
  return d.downloadUrl
}

async function generateKie(person, garmentImg, garment) {
  const [personUrl, garmentUrl] = await Promise.all([kieUpload(person, 'person'), kieUpload(garmentImg, 'garment')])
  const task = await kieCall('/api/v1/jobs/createTask', {
    method: 'POST',
    body: JSON.stringify({
      model: KIE_MODEL,
      input: {
        prompt: buildPrompt(garment),
        image_urls: [personUrl, garmentUrl],
        image_size: 'portrait_4_3',
        image_resolution: KIE_RESOLUTION,
        max_images: 1,
        nsfw_checker: true,
      },
    }),
  })
  const taskId = task?.taskId
  if (!taskId) throw httpError(502, 'The try-on service did not start the job.')

  const deadline = Date.now() + 100_000
  let wait = 2000
  while (Date.now() < deadline) {
    await sleep(wait)
    wait = Math.min(wait + 500, 4000)
    const d = await kieCall(`/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`)
    if (d?.state === 'success') {
      let urls = []
      try { urls = JSON.parse(d.resultJson || '{}').resultUrls || [] } catch { /* ignore */ }
      if (!urls[0]) throw httpError(502, 'The try-on service returned no image.')
      const img = await fetch(urls[0], { signal: AbortSignal.timeout(30_000) })
      if (!img.ok) throw httpError(502, 'Could not download the generated image.')
      const type = img.headers.get('content-type')?.split(';')[0] || 'image/png'
      return `data:${type};base64,${Buffer.from(await img.arrayBuffer()).toString('base64')}`
    }
    if (d?.state === 'fail') {
      console.warn('[kie] task failed', taskId, d.failCode, d.failMsg)
      throw httpError(422, /nsfw|sensitive|safety|moderat/i.test(d.failMsg || '')
        ? 'The photo could not be processed for safety reasons. Try a different photo.'
        : 'No image was produced. Try a clearer, front-facing photo.')
    }
  }
  throw Object.assign(new Error('timeout'), { name: 'TimeoutError' })
}

/* ---------- provider registry ---------- */
const PROVIDERS = {
  kie: { key: () => KIE_API_KEY, model: () => `seedream-v4-edit (Kie.ai)`, run: generateKie },
  gemini: { key: () => GEMINI_API_KEY, model: () => GEMINI_MODEL, run: generateGemini },
}
if (!PROVIDERS[PROVIDER]) throw new Error(`Unknown PROVIDER "${PROVIDER}". Use: ${Object.keys(PROVIDERS).join(', ')}`)

function chain() {
  const order = [PROVIDER, ...Object.keys(PROVIDERS).filter(p => p !== PROVIDER && FALLBACK)]
  return order.filter(p => PROVIDERS[p].key())
}

/* ---------- routes ---------- */
app.get('/', (_req, res) => res.json({ name: 'drape-tryon-server', ok: true }))

app.get('/health', (_req, res) => res.json({
  ok: true,
  configured: chain().length > 0,
  provider: PROVIDER,
  model: PROVIDERS[PROVIDER].model(),
  fallback: chain().slice(1),
  usedToday: dayCount,
  dailyLimit: DAILY_LIMIT,
}))

app.post('/api/tryon', limit, async (req, res) => {
  const started = Date.now()
  try {
    const providers = chain()
    if (!providers.length) throw httpError(503, 'Server has no AI provider key configured.')
    const person = parseImage(req.body?.personImage, 'personImage')
    const garmentImg = parseImage(req.body?.garmentImage, 'garmentImage')
    dayCount++
    let lastErr
    for (const p of providers) {
      try {
        const image = await PROVIDERS[p].run(person, garmentImg, req.body?.garment)
        console.log(`[tryon] ok via ${p} ${clean(req.body?.garment?.id, 40)} in ${Date.now() - started}ms`)
        return res.json({ image, provider: p, model: PROVIDERS[p].model(), ms: Date.now() - started })
      } catch (e) {
        lastErr = e
        // a bad photo will fail everywhere: don't spend credits on the fallback
        if (e.status === 422 || e.status === 400 || e.status === 413 || e.name === 'TimeoutError') break
        console.warn(`[tryon] ${p} failed: ${e.message}`)
      }
    }
    throw lastErr
  } catch (e) {
    const status = e.status || (e.name === 'TimeoutError' ? 504 : 500)
    if (status >= 500) console.error('[tryon]', e.message)
    res.status(status).json({ error: status === 504 ? 'The AI service took too long. Please try again.' : e.message || 'Server error' })
  }
})

app.use((err, _req, res, _next) => {
  if (err.message === 'Origin not allowed') return res.status(403).json({ error: 'Origin not allowed' })
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Images are too large' })
  res.status(400).json({ error: 'Bad request' })
})

app.listen(PORT, () => console.log(`Drape try-on server on :${PORT} · provider ${PROVIDER} (${PROVIDERS[PROVIDER].model()}) · ready: ${chain().join(' → ') || 'NO KEYS'}`))
