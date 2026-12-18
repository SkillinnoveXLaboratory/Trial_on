import { Router } from 'express'
import crypto from 'node:crypto'
import multer from 'multer'
import { config } from '../config.js'
import { Blob as BlobDoc, Job, Product } from '../models.js'
import { guestId, optionalUser } from '../auth.js'
import { addCredits, debitCredits, getSettings, guestUsage, refundGuestQuota, useGuestQuota } from '../services.js'
import { publicStatus, wake } from '../gpu.js'
import { assertId, httpError, isId, rateLimit, sniffVideo } from '../util.js'

const r = Router()

const perMinute = rateLimit({ windowMs: 60_000, max: 6, key: req => req.user ? `u:${req.user._id}` : guestId(req), message: 'Please wait a few seconds between try-ons.' })

// Signed link for a result (lets the video player load it without auth headers). Valid 24 h.
export function resultToken(jobId, exp = Date.now() + 24 * 3600_000) {
  const sig = crypto.createHmac('sha256', config.jwtSecret).update(`${jobId}.${exp}`).digest('base64url')
  return `${exp}.${sig}`
}
function checkResultToken(jobId, t) {
  const [exp, sig] = String(t || '').split('.')
  if (!exp || !sig || Number(exp) < Date.now()) return false
  const want = resultToken(jobId, Number(exp)).split('.')[1]
  const a = Buffer.from(sig)
  const b = Buffer.from(want)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export async function productFor(req, productId) {
  if (!isId(productId)) throw httpError(400, 'Please choose a garment')
  const filter = req.user ? { _id: productId, org: req.user._id } : { _id: productId, org: null }
  const p = await Product.findOne({ ...filter, status: 'active' }).lean()
  if (!p) throw httpError(404, 'This garment is not available')
  return p
}

function jobJson(job) {
  const out = {
    _id: job._id,
    kind: job.kind,
    status: job.status,
    productName: job.productName,
    cost: job.cost,
    refunded: job.refunded,
    error: job.error,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
    ms: job.ms,
  }
  if (job.status === 'done' && job.result) out.resultUrl = `/api/jobs/${job._id}/result?t=${resultToken(String(job._id))}`
  return out
}

/* ---------- live video try-on (guest or organisation, GPU) ---------- */
const videoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxVideoBytes, files: 1, fields: 5 } }).single('video')
const withVideo = (req, res, next) => videoUpload(req, res, err => {
  if (!err) return next()
  if (err.code === 'LIMIT_FILE_SIZE') return next(httpError(413, `The clip is too large (max ${Math.round(config.maxVideoBytes / 1048576)} MB). Record a shorter clip.`))
  next(httpError(400, 'Could not read the recorded clip'))
})

r.post('/tryon/video', optionalUser, perMinute, withVideo, async (req, res) => {
  if (req.user && req.user.role !== 'org') throw httpError(403, 'Admin accounts cannot run try-ons.')
  const s = await getSettings()
  if (!req.user && !s.guestEnabled) throw httpError(403, 'Guest try-on is turned off. Please sign in with your organisation.', 'GUEST_DISABLED')
  if (s.gpu.power === 'off') throw httpError(503, 'Live try-on is switched off right now. Please try again during shop hours.', 'GPU_OFF')
  const status = await publicStatus()
  if (status.state === 'unavailable') throw httpError(503, 'Live try-on is not available right now. Please try again later.', 'GPU_UNAVAILABLE')
  const product = await productFor(req, req.body?.productId)
  if (!req.file) throw httpError(400, 'Please record a short clip first')
  const mime = sniffVideo(req.file.buffer)
  if (!mime) throw httpError(400, 'The clip must be an MP4, MOV or WebM video')

  const guest = req.user ? '' : guestId(req)
  const cost = req.user && !req.user.unlimitedCredits ? s.creditCostVideo : 0 // unlimited accounts are never charged
  const job = new Job({ org: req.user?._id || null, guestId: guest, kind: 'video', product: product._id, productName: product.name, status: 'queued', cost })
  let balance
  if (req.user) balance = (await debitCredits(req.user._id, cost, 'tryon_video', String(job._id))).balance
  else await useGuestQuota(guest, s.guestDailyLimit)
  try {
    const input = await BlobDoc.create({ data: req.file.buffer, mime })
    job.input = input._id
    await job.save()
  } catch (e) {
    if (req.user) await addCredits(req.user._id, cost, 'refund', { ref: String(job._id), note: 'Upload failed' }).catch(() => {})
    else await refundGuestQuota(guest).catch(() => {})
    throw e
  }
  wake()
  const guestInfo = req.user ? undefined : { used: await guestUsage(guest), limit: s.guestDailyLimit }
  res.status(202).json({ job: jobJson(job), balance, guest: guestInfo, gpu: status })
})

/* ---------- job status / result ---------- */
async function ownedJob(req) {
  const job = await Job.findById(assertId(req.params.id, 'job id')).lean()
  const mine = job && (req.user ? String(job.org) === String(req.user._id) : !job.org && job.guestId === guestId(req))
  if (!mine) throw httpError(404, 'Try-on not found')
  return job
}

r.get('/jobs/:id', optionalUser, async (req, res) => {
  const job = await ownedJob(req)
  const active = ['queued', 'starting_gpu', 'processing'].includes(job.status)
  let position
  if (active) position = await Job.countDocuments({ kind: 'video', status: { $in: ['queued', 'starting_gpu', 'processing'] }, createdAt: { $lt: job.createdAt } })
  res.set('Cache-Control', 'no-store')
  res.json({ job: jobJson(job), gpu: active ? await publicStatus() : undefined, position })
})

r.get('/jobs/:id/result', async (req, res) => {
  const id = assertId(req.params.id, 'job id')
  if (!checkResultToken(id, req.query.t)) throw httpError(403, 'This link has expired')
  const job = await Job.findById(id).select('result status').lean()
  if (!job?.result) throw httpError(404, 'Result not found')
  const blob = await BlobDoc.findById(job.result).lean()
  if (!blob) throw httpError(410, 'This result has expired (results are kept for 24 hours)')
  const buf = Buffer.from(blob.data.buffer ?? blob.data)
  res.set({ 'Content-Type': blob.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' })
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || '')
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, buf.length - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), buf.length - 1) : buf.length - 1
    if (start >= buf.length || start > end) return res.status(416).set('Content-Range', `bytes */${buf.length}`).end()
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${buf.length}`)
    return res.end(buf.subarray(start, end + 1))
  }
  res.end(buf)
})

/* ---------- GPU status for the app's loading screen ---------- */
r.get('/gpu/status', async (_req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json(await publicStatus())
})

// The app calls this when the live try-on screen opens, so the GPU warms up while the customer records.
r.post('/gpu/wake', optionalUser, rateLimit({ windowMs: 60_000, max: 6, key: req => `w:${req.user ? req.user._id : guestId(req)}` }), async (req, res) => {
  const s = await getSettings()
  if (!req.user && !s.guestEnabled) return res.json(await publicStatus())
  const status = await publicStatus()
  if (s.gpu.power !== 'off' && status.state !== 'unavailable') wake()
  res.json(status)
})

export default r
