import mongoose from 'mongoose'
import { config } from './config.js'

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    if (code) this.code = code
  }
}
export const httpError = (status, message, code) => new HttpError(status, message, code)

export const sleep = ms => new Promise(r => setTimeout(r, ms))

export const isId = v => typeof v === 'string' && mongoose.isValidObjectId(v) && /^[a-f0-9]{24}$/i.test(v)
export function assertId(v, label = 'id') {
  if (!isId(v)) throw httpError(400, `Invalid ${label}`)
  return v
}

export const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
export const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/

export function intIn(v, min, max, label) {
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw httpError(400, `${label} must be a whole number from ${min} to ${max}`)
  return n
}

export function page(req, max = 100) {
  const limit = Math.min(max, Math.max(1, Number(req.query.limit) || 20))
  const p = Math.max(1, Number(req.query.page) || 1)
  return { limit, skip: (p - 1) * limit, page: p }
}

/* ---------- images: check real file type from magic bytes, never trust the client mime ---------- */
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return null
}
export function sniffVideo(buf) {
  if (!buf || buf.length < 12) return null
  const box = buf.toString('ascii', 4, 8)
  if (box === 'ftyp') return buf.toString('ascii', 8, 10) === 'qt' ? 'video/quicktime' : 'video/mp4'
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm'
  return null
}

const DATA_URL = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/
export function parseDataUrl(dataUrl, label, maxBytes) {
  const m = typeof dataUrl === 'string' && dataUrl.match(DATA_URL)
  if (!m) throw httpError(400, `${label} must be a PNG, JPEG or WebP image`)
  const b64 = m[2].replace(/\s/g, '')
  const buf = Buffer.from(b64, 'base64')
  if (buf.length > maxBytes) throw httpError(413, `${label} is too large`)
  const mime = sniffImage(buf)
  if (!mime) throw httpError(400, `${label} is not a valid image`)
  return { mimeType: mime, data: buf.toString('base64'), buffer: buf, dataUrl: `data:${mime};base64,${buf.toString('base64')}` }
}

/* ---------- small in-memory rate limiter (per process) ---------- */
export function rateLimit({ windowMs, max, key = req => req.ip, message = 'Too many requests. Please wait a moment and try again.' }) {
  if (config.isTest) max *= 100 // the test suite signs up many accounts from one IP
  const hits = new Map()
  setInterval(() => {
    const now = Date.now()
    for (const [k, list] of hits) {
      const kept = list.filter(t => now - t < windowMs)
      if (kept.length) hits.set(k, kept); else hits.delete(k)
    }
  }, Math.min(windowMs, 60_000)).unref()
  return (req, res, next) => {
    const k = key(req)
    const now = Date.now()
    const list = (hits.get(k) || []).filter(t => now - t < windowMs)
    if (list.length >= max) {
      res.set('Retry-After', String(Math.ceil((windowMs - (now - list[0])) / 1000)))
      return res.status(429).json({ error: message, code: 'RATE_LIMITED' })
    }
    list.push(now)
    hits.set(k, list)
    next()
  }
}

export const clean = (s, max = 80) => String(s || '').replace(/[^\p{L}\p{N} ,.'&()/-]/gu, '').slice(0, max)

export function buildPrompt(g = {}) {
  const name = clean(g.name) || 'the garment'
  const type = clean(g.type) || 'garment'
  const area = g.fullOutfit || g.full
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

// Prompt for WearAct video try-on ([image1] = the garment reference).
export function buildVideoPrompt(g = {}) {
  const name = clean(g.name) || 'the garment'
  const type = clean(g.type) || 'garment'
  return `The person is wearing the ${type} "${name}" shown in [image1]. Keep the face, hair, body, motion and background unchanged.`
}
