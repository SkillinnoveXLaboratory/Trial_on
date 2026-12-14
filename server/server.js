// Drape – AI Virtual Try-On API
// POST /api/tryon  { personImage, garmentImage, garment }  ->  { image, model }
// Images are data URLs (base64). Nothing is written to disk or kept in memory after the response.

import express from 'express'
import cors from 'cors'

try { process.loadEnvFile?.('.env') } catch { /* no .env file: use real env vars (Render) */ }

const {
  GEMINI_API_KEY = '',
  GEMINI_MODEL = 'gemini-2.5-flash-image',
  PORT = 8080,
  ALLOWED_ORIGINS = '*',
} = process.env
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

function parseImage(dataUrl, label) {
  const m = typeof dataUrl === 'string' && dataUrl.match(DATA_URL)
  if (!m) throw httpError(400, `${label} must be a PNG, JPEG or WebP data URL`)
  const bytes = Math.floor((m[2].length * 3) / 4)
  if (bytes > MAX_IMAGE_BYTES) throw httpError(413, `${label} is too large`)
  return { mimeType: m[1] === 'image/jpg' ? 'image/jpeg' : m[1], data: m[2] }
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

async function generate(person, garmentImg, garment) {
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
    signal: AbortSignal.timeout(110_000),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) {
    const msg = j?.error?.message || `Google AI error ${r.status}`
    console.error('[gemini]', r.status, msg)
    throw httpError(r.status === 429 ? 429 : 502, r.status === 429 ? 'Google AI quota reached. Please try again later.' : 'The AI service rejected the request. Please try another photo.')
  }
  const parts = j?.candidates?.[0]?.content?.parts || []
  const img = parts.map(p => p.inlineData || p.inline_data).find(d => d?.data)
  if (!img) {
    const reason = j?.promptFeedback?.blockReason || j?.candidates?.[0]?.finishReason
    console.warn('[gemini] no image returned', reason, parts.find(p => p.text)?.text?.slice(0, 200))
    throw httpError(422, reason === 'SAFETY' || reason === 'PROHIBITED_CONTENT' || reason === 'IMAGE_SAFETY'
      ? 'The photo could not be processed for safety reasons. Try a different photo.'
      : 'No image was produced. Try a clearer, front-facing photo.')
  }
  return `data:${img.mimeType || img.mime_type || 'image/png'};base64,${img.data}`
}

/* ---------- routes ---------- */
app.get('/', (_req, res) => res.json({ name: 'drape-tryon-server', ok: true }))

app.get('/health', (_req, res) => res.json({
  ok: true,
  configured: Boolean(GEMINI_API_KEY),
  model: GEMINI_MODEL,
  usedToday: dayCount,
  dailyLimit: DAILY_LIMIT,
}))

app.post('/api/tryon', limit, async (req, res) => {
  const started = Date.now()
  try {
    if (!GEMINI_API_KEY) throw httpError(503, 'Server is missing GEMINI_API_KEY.')
    const person = parseImage(req.body?.personImage, 'personImage')
    const garmentImg = parseImage(req.body?.garmentImage, 'garmentImage')
    dayCount++
    const image = await generate(person, garmentImg, req.body?.garment)
    console.log(`[tryon] ok ${clean(req.body?.garment?.id, 40)} in ${Date.now() - started}ms`)
    res.json({ image, model: GEMINI_MODEL, ms: Date.now() - started })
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

app.listen(PORT, () => console.log(`Drape try-on server on :${PORT} · model ${GEMINI_MODEL} · key ${GEMINI_API_KEY ? 'set' : 'MISSING'}`))
