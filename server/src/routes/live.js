// Live try-on sessions: the phone streams its camera to a GPU and sees the try-on in real time.
//
//  1. POST /api/live            (app, signed in or guest) checks credits / guest quota, wakes the GPU
//                               and returns a session id + secret key. Nothing is charged yet.
//  2. The app opens  /live#s=<id>&k=<key>  (server/public/live.html) in a WebView.
//  3. GET  /api/live/:id        the page polls: GPU state and ETA. Each poll keeps the GPU awake.
//  4. POST /api/live/:id/start  once a GPU is ready: charges the session and returns a signed
//                               wss:// address on that GPU, valid for `liveMinutes`.
//  5. POST /api/live/:id/end    the page closes the session (the GPU stops itself 2 min after the last one).
// The key (only its hash is stored) is what the page uses instead of the app's login token.
import { Router } from 'express'
import crypto from 'node:crypto'
import { config } from '../config.js'
import { Job, Product } from '../models.js'
import { guestId, optionalUser } from '../auth.js'
import { debitCredits, getSettings, guestUsage, useGuestQuota } from '../services.js'
import { liveServer, publicStatus, touch, wake, workerKey, workerPush } from '../gpu.js'
import { loadGarmentImage } from '../garments.js'
import { assertId, buildVideoPrompt, httpError, rateLimit } from '../util.js'
import { productFor } from './tryon.js'

const r = Router()

// GPU workers report their status here (no user login; the worker key is checked).
r.post('/gpu/worker', async (req, res) => {
  const vastId = Number(req.body?.vast_id)
  const out = Number.isSafeInteger(vastId) && vastId > 0 ? await workerPush(vastId, req.get('x-worker-token'), req.body) : null
  if (!out) throw httpError(401, 'Unknown GPU or wrong key')
  res.json(out)
})
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex')

// wss token the GPU worker checks: <sessionId>.<expiry unix s>.<HMAC with WORKER_TOKEN>
export function streamToken(sessionId, exp, key = config.workerToken) {
  const sig = crypto.createHmac('sha256', key).update(`${sessionId}.${exp}`).digest('base64url')
  return `${sessionId}.${exp}.${sig}`
}

async function session(req, { withProduct = false } = {}) {
  const id = assertId(req.params.id, 'session id')
  const key = String(req.query.k || req.get('x-live-key') || '')
  let q = Job.findOne({ _id: id, kind: 'live' }).select('+liveKeyHash')
  if (withProduct) q = q.populate('product')
  const job = await q
  const ok = job && key.length >= 20 && crypto.timingSafeEqual(Buffer.from(sha(key)), Buffer.from(job.liveKeyHash || sha('')))
  if (!ok) throw httpError(404, 'This live session was not found. Start a new try-on from the app.')
  return job
}

const endsAt = (job, minutes) => new Date(new Date(job.startedAt).getTime() + minutes * 60_000)

r.post('/live', optionalUser, rateLimit({ windowMs: 60_000, max: 6, key: req => (req.user ? `l:${req.user._id}` : `l:${guestId(req)}`), message: 'Please wait a few seconds between try-ons.' }), async (req, res) => {
  if (req.user && req.user.role !== 'org') throw httpError(403, 'Admin accounts cannot run try-ons.')
  const s = await getSettings()
  if (!req.user && !s.guestEnabled) throw httpError(403, 'Guest try-on is turned off. Please sign in with your organisation.', 'GUEST_DISABLED')
  if (s.gpu.power === 'off') throw httpError(503, 'Live try-on is switched off right now. Please try again during shop hours.', 'GPU_OFF')
  const status = await publicStatus()
  if (status.state === 'unavailable') throw httpError(503, 'Live try-on is not available right now. Please try again later.', 'GPU_UNAVAILABLE')
  const product = await productFor(req, req.body?.productId)

  const guest = req.user ? '' : guestId(req)
  const cost = req.user && !req.user.unlimitedCredits ? s.creditCostVideo : 0
  if (req.user && (req.user.credits || 0) < cost) {
    throw httpError(402, `Not enough credits. A live try-on needs ${cost} credit${cost > 1 ? 's' : ''}. Request more from Credits.`, 'INSUFFICIENT_CREDITS')
  }
  if (!req.user) {
    if (s.guestDailyLimit <= 0) throw httpError(403, 'Guest try-on is turned off. Please sign in with your organisation.', 'GUEST_DISABLED')
    if (await guestUsage(guest) >= s.guestDailyLimit) throw httpError(429, `Guest limit reached (${s.guestDailyLimit} try-ons per day). Ask the shop to sign in for more.`, 'GUEST_LIMIT')
  }

  const key = crypto.randomBytes(24).toString('base64url')
  const job = await Job.create({
    org: req.user?._id || null, guestId: guest, kind: 'live', product: product._id, productName: product.name,
    status: 'queued', cost, liveKeyHash: sha(key), lastPingAt: new Date(),
  })
  wake()
  res.status(201).json({
    session: { id: job._id, key, path: `/live#s=${job._id}&k=${key}`, minutes: s.liveMinutes, cost },
    gpu: status,
  })
})

r.get('/live/:id', async (req, res) => {
  const job = await session(req, { withProduct: true })
  const s = await getSettings()
  if (['queued', 'processing'].includes(job.status)) {
    job.lastPingAt = new Date()
    await Job.updateOne({ _id: job._id }, { lastPingAt: job.lastPingAt })
    touch()
  }
  const server = job.status === 'queued' ? await liveServer() : null
  res.set('Cache-Control', 'no-store')
  res.json({
    status: job.status,
    ready: !!server,
    gpu: await publicStatus(),
    product: { name: job.productName, brand: job.product?.brand || '' },
    minutes: s.liveMinutes,
    endsAt: job.startedAt ? endsAt(job, s.liveMinutes) : null,
    error: job.error || '',
  })
})

r.get('/live/:id/garment', async (req, res) => {
  const job = await session(req, { withProduct: true })
  if (!job.product) throw httpError(404, 'This garment was deleted.')
  const img = await loadGarmentImage(job.product)
  res.set({ 'Content-Type': img.mime, 'Cache-Control': 'private, max-age=600' })
  res.end(img.buffer)
})

// Garments the customer can switch to during the live view: the same shop's active garments (or the guest catalogue).
const garmentOf = (job, productId) => Product.findOne({ _id: assertId(productId, 'garment'), org: job.org || null, status: 'active' })

r.get('/live/:id/garments', async (req, res) => {
  const job = await session(req)
  const items = await Product.find({ org: job.org || null, status: 'active' }).sort({ createdAt: -1 }).limit(60).select('name').lean()
  res.json({ current: job.product, garments: items.map(p => ({ _id: p._id, name: p.name })) })
})

r.get('/live/:id/garments/:pid/image', async (req, res) => {
  const job = await session(req)
  const p = await garmentOf(job, req.params.pid).lean()
  if (!p) throw httpError(404, 'This garment is not available')
  const img = await loadGarmentImage(p)
  res.set({ 'Content-Type': img.mime, 'Cache-Control': 'private, max-age=600' })
  res.end(img.buffer)
})

// Switch the garment of a running session (no extra charge): the page then sends change_garment to the GPU.
r.post('/live/:id/garment', rateLimit({ windowMs: 60_000, max: 20, key: req => `lg:${req.params.id}` }), async (req, res) => {
  const job = await session(req)
  if (!['queued', 'processing'].includes(job.status)) throw httpError(410, 'This live try-on has ended. Start a new one from the app.', 'LIVE_ENDED')
  const p = await garmentOf(job, req.body?.productId).lean()
  if (!p) throw httpError(404, 'This garment is not available')
  await Job.updateOne({ _id: job._id }, { product: p._id, productName: p.name })
  touch()
  res.json({ name: p.name, prompt: buildVideoPrompt(p) })
})

r.post('/live/:id/start', rateLimit({ windowMs: 60_000, max: 10, key: req => `ls:${req.params.id}` }), async (req, res) => {
  const job = await session(req, { withProduct: true })
  const s = await getSettings()
  if (job.status === 'processing' && endsAt(job, s.liveMinutes) <= new Date()) throw httpError(410, 'This live try-on has ended. Start a new one from the app.', 'LIVE_ENDED')
  if (!['queued', 'processing'].includes(job.status)) throw httpError(410, 'This live try-on has ended. Start a new one from the app.', 'LIVE_ENDED')
  if (!job.product) throw httpError(404, 'This garment was deleted.')
  const server = await liveServer()
  if (!server) throw httpError(409, 'The GPU is still starting. Please wait a moment.', 'GPU_NOT_READY')

  let balance
  let guest
  if (job.status === 'queued') { // first start: charge once (a reconnect within the session is free)
    if (job.org) balance = (await debitCredits(job.org, job.cost, 'tryon_live', String(job._id))).balance
    else guest = await useGuestQuota(job.guestId, s.guestDailyLimit)
    const claimed = await Job.updateOne({ _id: job._id, status: 'queued' }, { status: 'processing', startedAt: new Date(), gpuServer: server._id, lastPingAt: new Date() })
    if (!claimed.modifiedCount) throw httpError(409, 'This session was started on another screen.')
    job.startedAt = new Date()
  }
  touch()
  const end = endsAt(job, s.liveMinutes)
  const token = streamToken(String(job._id), Math.floor(end.getTime() / 1000), workerKey(server))
  const via = s.gpu.streamVia || 'auto'
  const canRelay = !!(server.publicIp && server.workerPort)
  const useRelay = canRelay && (via === 'relay' || !server.liveUrl)
  if (!useRelay && !server.liveUrl) throw httpError(409, 'The GPU is still starting. Please wait a moment.', 'GPU_NOT_READY')
  const proto = req.secure || req.get('x-forwarded-proto') === 'https' ? 'wss' : 'ws'
  res.json({
    via: useRelay ? 'relay' : 'tunnel',
    ws: useRelay
      ? `${proto}://${req.get('host')}/api/live/${job._id}/ws?k=${encodeURIComponent(String(req.query.k || req.get('x-live-key') || ''))}`
      : `${server.liveUrl.replace(/^https:/, 'wss:')}/ws?t=${encodeURIComponent(token)}`,
    endsAt: end,
    prompt: buildVideoPrompt(job.product),
    ...(balance !== undefined ? { balance } : {}),
    ...(guest ? { guest } : {}),
  })
})

r.post('/live/:id/end', async (req, res) => {
  const job = await session(req)
  if (job.status === 'processing') {
    await Job.updateOne({ _id: job._id, status: 'processing' }, { status: 'done', finishedAt: new Date(), ms: Date.now() - new Date(job.startedAt).getTime() })
  } else if (job.status === 'queued') {
    await Job.updateOne({ _id: job._id, status: 'queued' }, { status: 'failed', finishedAt: new Date(), error: 'Closed before the GPU was ready' })
  }
  res.json({ ok: true })
})

export default r
