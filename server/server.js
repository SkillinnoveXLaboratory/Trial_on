// TryonInteraktv – AI Virtual Try-On API (organisations, credits, admin, Vast.ai GPU manager, live video try-on)
// The whole server is this one file.
//   Start:        npm start                  (node server.js)
//   First admin:  npm run create-admin -- --email you@company.com --name "Your Name"
//   Model access: node server.js check-model
//   Model on Cloudflare R2: node server.js upload-model-r2   then   node server.js check-r2
//   Tests:        npm test                   (tests/server.test.js in the repo root)
//
// The tests import this file with DRAPE_NO_START=1 so it does not start.
/*
 * ---------- Environment (server/.env for local use, git-ignored; on Render / the VPS set them there) ----------
 * # Copy to server/.env for local use (git-ignored). On Render, set these in Environment.
 * # Never commit real values.
 *
 * # --- required ---
 * MONGODB_URI=
 * # 32+ random characters, e.g.  node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
 * JWT_SECRET=
 *
 * # --- general ---
 * NODE_ENV=production
 * PORT=3018
 * # Comma-separated browser origins allowed (Admin Panel + PWA). The mobile app needs no entry.
 * ALLOWED_ORIGINS=
 *
 * # --- live video try-on on Vast.ai GPUs ---
 * VAST_API_KEY=
 * # Shared secret between this server and the GPU worker, 24+ random characters
 * WORKER_TOKEN=
 * # HTTPS API origin for rented GPUs and the private model directory on the VPS
 * PUBLIC_URL=https://drape.skillinnovex.in
 * MODEL_DIR=/home/drape.skillinnovex.in/Model
 * # Optional Cloudflare R2 copy of the model (private bucket, much faster GPU setup)
 * R2_ACCOUNT_ID=
 * R2_ACCESS_KEY_ID=
 * R2_SECRET_ACCESS_KEY=
 * R2_BUCKET=
 * # GPU manager check interval in ms (default 15000)
 * GPU_TICK_MS=15000
 * # WebRTC live video through the TURN relay on the VPS (vps/setup_turn.sh). Leave empty to keep it off.
 * # e.g. turn:203.0.113.5:3478?transport=udp,turn:203.0.113.5:3478?transport=tcp
 * TURN_URLS=
 * # The static-auth-secret from the VPS (/root/turn_secret.txt there). 16+ characters.
 * TURN_SECRET=
 * # Ready 8-bit weights in Google Drive (optional; faster GPU starts). Folder id from its Drive URL, and the
 * # service account JSON key file (chmod 600) whose e-mail has Viewer access to that folder only.
 * DRIVE_MODEL_FOLDER=
 * DRIVE_SA_FILE=
 *
 * # --- limits ---
 * MAX_IMAGE_MB=8  # garment photo uploads
 * MAX_VIDEO_MB=12
 */
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import readline from 'node:readline'
import bcrypt from 'bcryptjs'
import cors from 'cors'
import express, { Router } from 'express'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import multer from 'multer'
import ssh2 from 'ssh2'
import { WebSocket, WebSocketServer } from 'ws'

/* ====================================================================================================
 * Config (environment variables)   (was src/config.js)
 * ==================================================================================================== */

// All configuration comes from the environment (Render → Environment, or server/.env locally).
// Never hard-code secrets here.
try { process.loadEnvFile?.('.env') } catch { /* no .env file: real env vars are used */ }

const env = process.env
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v))

const config = {
  port: num(env.PORT, 3018),
  isTest: env.NODE_ENV === 'test',
  isProd: env.NODE_ENV === 'production',
  mongoUri: env.MONGODB_URI || '',
  jwtSecret: env.JWT_SECRET || '',
  jwtDays: num(env.JWT_DAYS, 30),
  allowedOrigins: (env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim()).filter(Boolean),
  publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),

  // limits
  maxImageBytes: num(env.MAX_IMAGE_MB, 8) * 1024 * 1024,
  maxVideoBytes: num(env.MAX_VIDEO_MB, 12) * 1024 * 1024,

  // GPU (Vast.ai) – the key never leaves the server
  vastKey: env.VAST_API_KEY || '',
  vastBase: (env.VAST_BASE_URL || 'https://console.vast.ai').replace(/\/+$/, ''),
  workerToken: env.WORKER_TOKEN || '',
  modelDir: resolve(env.MODEL_DIR || '/home/drape.skillinnovex.in/Model'),
  // Cloudflare R2 copy of the model (private bucket; GPUs get 1-hour signed links). All four set = on.
  r2: {
    account: (env.R2_ACCOUNT_ID || '').trim(),
    keyId: (env.R2_ACCESS_KEY_ID || '').trim(),
    secret: (env.R2_SECRET_ACCESS_KEY || '').trim(),
    bucket: (env.R2_BUCKET || '').trim(),
    prefix: (env.R2_PREFIX ?? 'drape36/').trim(),
  },
  gpuTickMs: num(env.GPU_TICK_MS, 15000),

  // WebRTC live video through our TURN relay (coturn on the VPS, `use-auth-secret`). Both unset: WebRTC off.
  // TURN_URLS e.g. "turn:203.0.113.5:3478?transport=udp,turn:203.0.113.5:3478?transport=tcp"
  turnUrls: (env.TURN_URLS || '').split(',').map(s => s.trim()).filter(Boolean),
  turnSecret: env.TURN_SECRET || '',

  // Ready 8-bit weights in Google Drive (private testing copy): GPUs copy them in place of downloading
  // ~30 GB from Hugging Face and compressing. A Google service account with Viewer access to that one
  // folder; its JSON key file stays on this server, GPUs only get a 1-hour read-only access token.
  driveFolderId: (env.DRIVE_MODEL_FOLDER || '').trim(),
  driveKeyFile: (env.DRIVE_SA_FILE || '').trim(),
}

function assertConfig() {
  const missing = []
  if (!config.mongoUri) missing.push('MONGODB_URI')
  if (!config.jwtSecret || config.jwtSecret.length < 32) missing.push('JWT_SECRET (at least 32 characters)')
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
}

/* ====================================================================================================
 * Helpers   (was src/util.js)
 * ==================================================================================================== */

class HttpError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    if (code) this.code = code
  }
}
const httpError = (status, message, code) => new HttpError(status, message, code)

const sleep = ms => new Promise(r => setTimeout(r, ms))

const isId = v => typeof v === 'string' && mongoose.isValidObjectId(v) && /^[a-f0-9]{24}$/i.test(v)
function assertId(v, label = 'id') {
  if (!isId(v)) throw httpError(400, `Invalid ${label}`)
  return v
}

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/

function intIn(v, min, max, label) {
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw httpError(400, `${label} must be a whole number from ${min} to ${max}`)
  return n
}

function page(req, max = 100) {
  const limit = Math.min(max, Math.max(1, Number(req.query.limit) || 20))
  const p = Math.max(1, Number(req.query.page) || 1)
  return { limit, skip: (p - 1) * limit, page: p }
}

/* ---------- images: check real file type from magic bytes, never trust the client mime ---------- */
function sniffImage(buf) {
  if (!buf || buf.length < 12) return null
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return null
}
function sniffVideo(buf) {
  if (!buf || buf.length < 12) return null
  const box = buf.toString('ascii', 4, 8)
  if (box === 'ftyp') return buf.toString('ascii', 8, 10) === 'qt' ? 'video/quicktime' : 'video/mp4'
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm'
  return null
}

const DATA_URL = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/
function rateLimit({ windowMs, max, key = req => req.ip, message = 'Too many requests. Please wait a moment and try again.' }) {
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

const clean = (s, max = 80) => String(s || '').replace(/[^\p{L}\p{N} ,.'&()/-]/gu, '').slice(0, max)

// Prompt for WearAct video try-on ([image1] = the garment reference).
function buildVideoPrompt(g = {}) {
  const name = clean(g.name) || 'the garment'
  const type = clean(g.type) || 'garment'
  return `The person is wearing the ${type} "${name}" shown in [image1]. Keep the face, hair, body, motion and background unchanged.`
}

/* ====================================================================================================
 * Database models   (was src/models.js)
 * ==================================================================================================== */

const { Schema, model, Types } = mongoose
const ref = (name, opts = {}) => ({ type: Types.ObjectId, ref: name, ...opts })

/* ---------- users (organisations and admins) ---------- */
const userSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 120 },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['org', 'admin', 'super_admin'], default: 'org', index: true },
  orgName: { type: String, trim: true, maxlength: 100, default: '' },
  phone: { type: String, trim: true, maxlength: 20, default: '' },
  status: { type: String, enum: ['active', 'suspended'], default: 'active', index: true },
  credits: { type: Number, default: 0, min: 0 },
  unlimitedCredits: { type: Boolean, default: false }, // set by an admin: try-ons are never charged
  tokenVersion: { type: Number, default: 0 },
  lastLoginAt: Date,
}, { timestamps: true })
userSchema.set('toJSON', {
  transform: (_d, o) => { delete o.passwordHash; delete o.tokenVersion; delete o.__v; return o },
})
const User = model('User', userSchema)

/* ---------- stored images (garment photos) ---------- */
const imageSchema = new Schema({
  data: { type: Buffer, required: true },
  mime: { type: String, required: true },
  size: Number,
  owner: ref('User', { index: true }),
}, { timestamps: true })
const Image = model('Image', imageSchema)

/* ---------- garments ---------- */
const CATEGORIES = ['Shirts', 'Tees', 'Outerwear', 'Formal', 'Women', 'Kids', 'Ethnic', 'Other']
const productSchema = new Schema({
  org: ref('User', { default: null, index: true }), // null = public demo catalogue (guest mode)
  name: { type: String, required: true, trim: true, maxlength: 80 },
  brand: { type: String, trim: true, maxlength: 60, default: '' },
  category: { type: String, enum: CATEGORIES, default: 'Other' },
  type: { type: String, trim: true, maxlength: 80, default: 'garment' }, // e.g. "shirt", "evening dress"
  price: { type: Number, min: 0, max: 10_000_000, default: 0 },
  color: { type: String, match: /^#[0-9a-fA-F]{6}$/, default: '#9ca3af' },
  tag: { type: String, trim: true, maxlength: 20, default: '' },
  fullOutfit: { type: Boolean, default: false },
  image: ref('Image'),
  imageUrl: { type: String, default: '' }, // seeded demo items use a CDN url instead of an upload
  status: { type: String, enum: ['active', 'hidden'], default: 'active', index: true },
}, { timestamps: true })
productSchema.index({ org: 1, createdAt: -1 })
const Product = model('Product', productSchema)

/* ---------- credits ---------- */
const creditRequestSchema = new Schema({
  org: ref('User', { required: true, index: true }),
  amount: { type: Number, required: true, min: 1, max: 100000 },
  note: { type: String, trim: true, maxlength: 300, default: '' },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
  approvedAmount: Number,
  adminNote: { type: String, trim: true, maxlength: 300, default: '' },
  decidedBy: ref('User'),
  decidedAt: Date,
}, { timestamps: true })
const CreditRequest = model('CreditRequest', creditRequestSchema)

const transactionSchema = new Schema({
  org: ref('User', { required: true, index: true }),
  delta: { type: Number, required: true },
  balanceAfter: { type: Number, required: true },
  kind: { type: String, enum: ['topup', 'adjust', 'welcome', 'purchase', 'tryon_photo', 'tryon_video', 'tryon_live', 'refund'], required: true, index: true },
  ref: { type: String, default: '' },
  by: ref('User'),
  note: { type: String, maxlength: 300, default: '' },
}, { timestamps: true })
transactionSchema.index({ createdAt: -1 })
const Transaction = model('Transaction', transactionSchema)

/* ---------- credit purchases (Cashfree) ---------- */
const paymentSchema = new Schema({
  org: ref('User', { required: true, index: true }),
  orderId: { type: String, required: true, unique: true }, // our id, sent to Cashfree as order_id
  amount: { type: Number, required: true }, // rupees
  credits: { type: Number, required: true },
  status: { type: String, enum: ['created', 'paid', 'failed', 'expired'], default: 'created', index: true },
  mode: { type: String, enum: ['sandbox', 'production'], default: 'sandbox' },
  credited: { type: Boolean, default: false },
  cfOrderId: { type: String, default: '' },
  paidAt: Date,
  error: { type: String, default: '' },
}, { timestamps: true })
paymentSchema.index({ createdAt: -1 })
const Payment = model('Payment', paymentSchema)

/* ---------- try-on jobs ---------- */
const jobSchema = new Schema({
  org: ref('User', { default: null, index: true }),
  guestId: { type: String, default: '' },
  kind: { type: String, enum: ['photo', 'video', 'live'], required: true }, // live = streamed try-on session
  product: ref('Product'),
  productName: { type: String, default: '' },
  status: { type: String, enum: ['queued', 'starting_gpu', 'processing', 'done', 'failed'], default: 'queued', index: true },
  cost: { type: Number, default: 0 }, // credits charged so far (live: grows each minute)
  ratePerHour: { type: Number, default: 0 }, // live: credits per hour, charged per started minute (0 = flat `cost`)
  refunded: { type: Boolean, default: false },
  attempts: { type: Number, default: 0 },
  provider: { type: String, default: '' },
  error: { type: String, default: '' },
  input: ref('Blob'),
  result: ref('Blob'),
  gpuServer: ref('GpuServer'),
  startedAt: Date,
  finishedAt: Date,
  ms: Number,
  // live sessions: the live page proves it owns the session with a random key (only its hash is stored)
  liveKeyHash: { type: String, default: '', select: false },
  lastPingAt: Date,
}, { timestamps: true })
jobSchema.index({ createdAt: -1 })
jobSchema.index({ kind: 1, status: 1, lastPingAt: -1 })
const Job = model('Job', jobSchema)

// short-lived binary data (uploaded clips, generated videos). Deleted automatically after 24 h.
const blobSchema = new Schema({
  data: { type: Buffer, required: true },
  mime: { type: String, required: true },
  expireAt: { type: Date, default: () => new Date(Date.now() + 24 * 3600_000) },
})
blobSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 })
const BlobDoc = model('Blob', blobSchema)

/* ---------- GPU servers (Vast.ai instances in the pool) ---------- */
const gpuServerSchema = new Schema({
  vastId: { type: Number, required: true, unique: true },
  label: { type: String, trim: true, maxlength: 60, default: '' },
  gpuName: { type: String, default: '' },
  numGpus: { type: Number, default: 1 },
  gpuRamGb: Number,
  cpuRamGb: Number,
  location: { type: String, default: '' },
  pricePerHour: { type: Number, default: 0 },
  enabled: { type: Boolean, default: true }, // part of the auto start/failover pool
  priority: { type: Number, default: 1 }, // lower = tried first
  lastStatus: { type: String, default: 'unknown' }, // Vast actual_status
  intendedStatus: { type: String, default: '' },
  statusMsg: { type: String, default: '' },
  publicIp: { type: String, default: '' },
  workerPort: { type: Number, default: 0 },
  healthy: { type: Boolean, default: false },
  lastHealthyAt: Date,
  lastStartAt: Date,
  runningSince: Date, // Vast container started, even if the worker never came up
  lastWorkerAt: Date, // last successful heartbeat or authenticated worker report
  lastStartupCheck: Date,
  lastStopAt: Date,
  failures: { type: Number, default: 0 },
  auto: { type: Boolean, default: false }, // rented by the auto-rent rule; destroyed and replaced when it fails
  machineId: Number, // Vast machine, so a machine that failed is not rented again
  instanceKey: { type: Boolean, default: false }, // imported: its worker uses a per-instance key, not WORKER_TOKEN
  sshHost: String,
  sshPort: Number,
  serverUrl: String, // our public URL as seen at import (the setup command reports here)
  setupState: { type: String, default: '' }, // imported GPUs: connecting | started | failed: ...
  setupAt: Date,
  setupTries: { type: Number, default: 0 },
  setupStage: { type: String, default: '' }, // what the GPU is doing now, from its worker
  setupPercent: { type: Number, default: 0 },
  setupProgressAt: { type: Date, default: null }, // last time the stage or percent moved (a slow download is not a stuck one)
  lastPushAt: Date, // last status the worker sent us itself (works without an open port)
  liveUrl: { type: String, default: '' }, // https tunnel to the worker, reported by its heartbeat
  createdBy: ref('User'),
}, { timestamps: true })
const GpuServer = model('GpuServer', gpuServerSchema)

// Every auto rent, kept even when the server is removed: the rent limit and the bad-machine list use it.
const autoRentLogSchema = new Schema({
  vastId: Number,
  machineId: Number,
  failed: { type: Boolean, default: false },
  reason: { type: String, default: '' },
  counted: { type: Boolean, default: true }, // false after an admin pressed Resume auto-rent
}, { timestamps: true })
autoRentLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 86400 })
const AutoRentLog = model('AutoRentLog', autoRentLogSchema)

// Server-held keys (the SSH key it adds to imported GPUs to start their setup).
const KeyStore = model('KeyStore', new Schema({ _id: String, private: String, public: String }, { timestamps: true }))

/* ---------- settings (single document) ---------- */
const settingsSchema = new Schema({
  _id: { type: String, default: 'global' },
  creditCostVideo: { type: Number, default: 5, min: 0 },
  welcomeCredits: { type: Number, default: 10, min: 0 },
  guestDailyLimit: { type: Number, default: 5, min: 0 },
  guestEnabled: { type: Boolean, default: true },
  maxVideoSeconds: { type: Number, default: 6, min: 2, max: 15 },
  liveMinutes: { type: Number, default: 5, min: 1, max: 60 }, // length of one paid live try-on session
  liveCreditsPerHour: { type: Number, default: 100, min: 0, max: 100000 }, // live try-on price, charged per started minute (0 = flat creditCostVideo)
  // Shops buy credits with Cashfree (1 credit = Rs 1). The secret key is stored encrypted and never sent back.
  payments: {
    enabled: { type: Boolean, default: false },
    mode: { type: String, enum: ['sandbox', 'production'], default: 'sandbox' },
    appId: { type: String, default: '' },
    secretEnc: { type: String, default: '' },
    packs: { type: [Number], default: [500, 2000, 5000, 10000] },
  },
  // Vast.ai API key set from the Admin Panel (encrypted). Empty = use VAST_API_KEY from the server .env.
  vast: {
    keyEnc: { type: String, default: '' },
  },
  gpu: {
    power: { type: String, enum: ['auto', 'on', 'off'], default: 'auto' }, // master switch
    autoStart: { type: Boolean, default: true },
    idleMinutes: { type: Number, default: 2, min: 1, max: 240 },
    schedule: {
      enabled: { type: Boolean, default: false },
      days: { type: [Number], default: [1, 2, 3, 4, 5, 6] }, // 0 = Sunday
      start: { type: String, default: '10:00' },
      end: { type: String, default: '21:00' },
      timezone: { type: String, default: 'Asia/Kolkata' },
      rentAndDestroy: { type: Boolean, default: false }, // rent the GPUs before the start, destroy them after the end
      leadMinutes: { type: Number, default: 20, min: 0, max: 90 }, // how early to rent, so they are ready at the start
    },
    // Auto-rent: when no GPU in the pool can start, rent the cheapest offer that matches these rules.
    // Defaults = the tested live setup (1x RTX 5090, 32 GB VRAM, 31 GB RAM: about 22-28 FPS at 480p).
    autoRent: { type: Boolean, default: true },
    // GPU pool: one live customer per GPU. "Always on" keeps poolSize GPUs running; Auto grows with the customers
    // waiting, up to poolSize. "Add GPU" in the Admin Panel raises it by one and rents a GPU straight away.
    poolSize: { type: Number, default: 1, min: 1, max: 10 },
    fallbackMaxPrice: { type: Number, default: 1, min: 0.1, max: 5 }, // "Add GPU" when nothing matches the rules: best GPU up to this price
    gpuNames: { type: [String], default: ['RTX 5090'] }, // empty = any GPU that meets the memory rules
    minPricePerHour: { type: Number, default: 0.2 },
    maxPricePerHour: { type: Number, default: 0.5 },
    minGpuRamGb: { type: Number, default: 30 },
    minCpuRamGb: { type: Number, default: 30 },
    minReliability: { type: Number, default: 0.98 },
    profileVersion: { type: Number, default: 3 }, // 2 = live 5090 defaults applied (see migrateSettings)
    minCuda: { type: Number, default: 12.8 },
    excludeCountries: { type: [String], default: ['CN', 'HK'] },
    diskGb: { type: Number, default: 60 },
    streamVia: { type: String, enum: ['auto', 'webrtc', 'relay', 'tunnel'], default: 'auto' }, // auto: WebRTC if TURN is set up, else Cloudflare link, else our relay
    denoiseSteps: { type: Number, default: 2 }, // WearAct steps per chunk: 2 = best quality, 1 = fastest (~35 FPS, softer)
    templateHash: { type: String, default: '' }, // optional Vast template (its hash id): rents use it, with our env + on-start
    image: { type: String, default: 'vastai/pytorch:cuda-13.0.3-auto' }, // Vast's recommended image: most hosts have it cached
    workerPort: { type: Number, default: 8000 },
    onstartUrl: { type: String, default: 'https://raw.githubusercontent.com/SkillinnoveXLaboratory/Trial_on/main/gpu_worker/onstart.sh' },
  },
}, { timestamps: true, minimize: false })
const Settings = model('Settings', settingsSchema)

/* ---------- audit log ---------- */
const auditSchema = new Schema({
  actor: ref('User'),
  actorName: String,
  action: { type: String, required: true },
  target: { type: String, default: '' },
  details: { type: Schema.Types.Mixed },
  ip: String,
}, { timestamps: true })
auditSchema.index({ createdAt: -1 })
const Audit = model('Audit', auditSchema)

/* ---------- guest usage (per device per day) ---------- */
const guestUsageSchema = new Schema({
  key: { type: String, required: true, unique: true }, // `${day}:${deviceId}`
  count: { type: Number, default: 0 },
  expireAt: { type: Date, required: true },
})
guestUsageSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 })
const GuestUsage = model('GuestUsage', guestUsageSchema)

/* ====================================================================================================
 * Settings, credits, audit, guest limits   (was src/services.js)
 * ==================================================================================================== */

// Settings cache, credits ledger, audit log, guest limits.

/* ---------- settings ---------- */
let cached = null
let cachedAt = 0
async function getSettings({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cachedAt < 10_000) return cached
  let s = await Settings.findById('global').lean()
  if (!s) s = (await Settings.create({ _id: 'global' })).toObject()
  panelVastKey = s.vast?.keyEnc ? unseal(s.vast.keyEnc) : ''
  cached = s
  cachedAt = Date.now()
  return s
}
function clearSettingsCache() { cached = null }

// One-time move of a stored settings document to the live RTX 5090 profile (auto-rent, $0.2-0.5/h,
// 2-minute auto-stop). Reads the raw document: Mongoose would fill in the new default and hide the gap.
async function migrateSettings() {
  const raw = await Settings.collection.findOne({ _id: 'global' })
  const v = raw?.gpu?.profileVersion || 0
  if (!raw || v >= 3) return false
  if (v === 2) { // v3: the cached CUDA 13 image instead of :latest (new GPUs booted slowly)
    if (!raw.gpu?.image || raw.gpu.image === 'vastai/pytorch:latest') await Settings.updateOne({ _id: 'global' }, { $set: { 'gpu.image': 'vastai/pytorch:cuda-13.0.3-auto' } })
    await Settings.updateOne({ _id: 'global' }, { $set: { 'gpu.profileVersion': 3 } })
    clearSettingsCache()
    return true
  }
  await Settings.updateOne({ _id: 'global' }, {
    $set: {
      'gpu.autoRent': true, 'gpu.gpuNames': ['RTX 5090'], 'gpu.minPricePerHour': 0.2, 'gpu.maxPricePerHour': 0.5,
      'gpu.minGpuRamGb': 30, 'gpu.minCpuRamGb': 30, 'gpu.minReliability': 0.98, 'gpu.idleMinutes': 2,
      'gpu.profileVersion': 3, 'gpu.image': 'vastai/pytorch:cuda-13.0.3-auto', liveMinutes: raw.liveMinutes || 5,
    },
  })
  clearSettingsCache()
  return true
}

/* ---------- live try-on billing: credits per hour, charged per started minute ---------- */
const liveDue = (minutes, rate) => Math.ceil((minutes * rate) / 60)
const LIVE_PING_GRACE_MS = 45_000
// Charges a running live session up to now (or its last ping / its end). Returns false when the credits ran out
// (the session is then ended). Safe to call often and from several places: the charge is claimed atomically.
async function billLive(job, { minutes: sessionMinutes } = {}) {
  if (!job.org || !job.ratePerHour || !job.startedAt) return true
  const start = new Date(job.startedAt).getTime()
  const caps = [Date.now()]
  if (sessionMinutes) caps.push(start + sessionMinutes * 60_000)
  if (job.lastPingAt) caps.push(new Date(job.lastPingAt).getTime() + LIVE_PING_GRACE_MS)
  const minutes = Math.max(1, Math.ceil((Math.min(...caps) - start) / 60_000))
  const target = liveDue(minutes, job.ratePerHour)
  const charged = job.cost || 0
  if (target <= charged) return true
  const due = target - charged
  const claim = await Job.updateOne({ _id: job._id, cost: charged }, { $set: { cost: target } })
  if (!claim.modifiedCount) return true // another request charged this minute
  job.cost = target
  const user = await User.findOneAndUpdate({ _id: job.org, credits: { $gte: due } }, { $inc: { credits: -due } }, { new: true, projection: { credits: 1 } })
  if (!user) {
    await Job.updateOne({ _id: job._id }, { $set: { cost: charged, status: 'done', finishedAt: new Date(), error: 'Your credits ran out', ms: Date.now() - start } })
    job.cost = charged
    job.status = 'done'
    job.error = 'Your credits ran out'
    return false
  }
  // one history line per session, updated as the minutes add up
  await Transaction.findOneAndUpdate(
    { org: job.org, kind: 'tryon_live', ref: String(job._id) },
    { $inc: { delta: -due }, $set: { balanceAfter: user.credits, note: `${minutes} min live try-on` } },
    { upsert: true },
  )
  job.balance = user.credits
  return true
}

/* ---------- credits (atomic; never goes below zero) ---------- */
async function debitCredits(orgId, cost, kind, ref = '') {
  if (!cost) return { balance: (await User.findById(orgId).select('credits').lean())?.credits ?? 0 }
  const user = await User.findOneAndUpdate(
    { _id: orgId, credits: { $gte: cost } },
    { $inc: { credits: -cost } },
    { new: true, projection: { credits: 1 } },
  )
  if (!user) {
    const exists = await User.exists({ _id: orgId })
    if (!exists) throw httpError(404, 'Account not found')
    throw httpError(402, `Not enough credits. This try-on needs ${cost} credit${cost > 1 ? 's' : ''}. Request more from Credits.`, 'INSUFFICIENT_CREDITS')
  }
  await Transaction.create({ org: orgId, delta: -cost, balanceAfter: user.credits, kind, ref })
  return { balance: user.credits }
}

async function addCredits(orgId, amount, kind, { by, note = '', ref = '' } = {}) {
  if (!Number.isInteger(amount) || amount === 0) throw httpError(400, 'Amount must be a non-zero whole number')
  const filter = amount < 0 ? { _id: orgId, credits: { $gte: -amount } } : { _id: orgId }
  const user = await User.findOneAndUpdate(filter, { $inc: { credits: amount } }, { new: true, projection: { credits: 1 } })
  if (!user) {
    if (!(await User.exists({ _id: orgId }))) throw httpError(404, 'User not found')
    throw httpError(400, 'Cannot deduct more credits than the user has')
  }
  await Transaction.create({ org: orgId, delta: amount, balanceAfter: user.credits, kind, by, note, ref })
  return { balance: user.credits }
}

/* ---------- audit ---------- */
function audit(req, action, target = '', details) {
  return Audit.create({
    actor: req.user?._id,
    actorName: req.user?.name,
    action,
    target: String(target || ''),
    details,
    ip: req.ip,
  }).catch(e => console.error('[audit]', e.message))
}

/* ---------- guest limit (per device per day, stored so restarts don't reset it) ---------- */
async function useGuestQuota(guest, limit) {
  if (limit <= 0) throw httpError(403, 'Guest try-on is turned off. Please sign in with your organisation.', 'GUEST_DISABLED')
  const day = new Date().toISOString().slice(0, 10)
  const key = `${day}:${guest}`
  const doc = await GuestUsage.findOneAndUpdate(
    { key, count: { $lt: limit } },
    { $inc: { count: 1 }, $setOnInsert: { expireAt: new Date(Date.now() + 2 * 86400_000) } },
    { new: true, upsert: true },
  ).catch(e => {
    if (e.code === 11000) return null // limit reached: the conditional upsert collided with the existing doc
    throw e
  })
  if (!doc) throw httpError(429, `Guest limit reached (${limit} try-ons per day). Ask the shop to sign in for more.`, 'GUEST_LIMIT')
  return { used: doc.count, limit }
}
async function refundGuestQuota(guest) {
  const day = new Date().toISOString().slice(0, 10)
  await GuestUsage.updateOne({ key: `${day}:${guest}`, count: { $gt: 0 } }, { $inc: { count: -1 } })
}
async function guestUsage(guest) {
  const day = new Date().toISOString().slice(0, 10)
  return (await GuestUsage.findOne({ key: `${day}:${guest}` }).lean())?.count || 0
}

/* ====================================================================================================
 * Auth: tokens, passwords, guards   (was src/auth.js)
 * ==================================================================================================== */

const BCRYPT_COST = config.isTest ? 4 : 11
// Used to keep login timing the same whether or not the email exists.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_COST)

const hashPassword = pw => bcrypt.hash(pw, BCRYPT_COST)
const checkPassword = (pw, hash) => bcrypt.compare(pw, hash || DUMMY_HASH)

function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 128) throw httpError(400, 'Password must be 8 to 128 characters')
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw httpError(400, 'Password must contain letters and numbers')
  return pw
}

function signToken(user) {
  return jwt.sign({ sub: String(user._id), role: user.role, v: user.tokenVersion || 0 }, config.jwtSecret, {
    expiresIn: `${config.jwtDays}d`,
    algorithm: 'HS256',
  })
}

async function userFromRequest(req) {
  const h = req.get('authorization') || ''
  const m = h.match(/^Bearer\s+(.+)$/i)
  if (!m) return null
  let payload
  try {
    payload = jwt.verify(m[1], config.jwtSecret, { algorithms: ['HS256'] })
  } catch {
    throw httpError(401, 'Your session has expired. Please sign in again.', 'SESSION_EXPIRED')
  }
  const user = await User.findById(payload.sub)
  if (!user || (user.tokenVersion || 0) !== payload.v) throw httpError(401, 'Your session has ended. Please sign in again.', 'SESSION_ENDED')
  if (user.status !== 'active') throw httpError(403, 'This account is suspended. Contact support.', 'ACCOUNT_SUSPENDED')
  return user
}

// Requires a signed-in user (any role unless roles are given).
const requireUser = (...roles) => async (req, _res, next) => {
  try {
    const user = await userFromRequest(req)
    if (!user) throw httpError(401, 'Please sign in.', 'AUTH_REQUIRED')
    if (roles.length && !roles.includes(user.role)) throw httpError(403, 'You do not have access to this.', 'FORBIDDEN')
    req.user = user
    next()
  } catch (e) { next(e) }
}
const requireOrg = requireUser('org')
const requireAdmin = requireUser('admin', 'super_admin')

// Guest or signed-in: sets req.user when a valid token is sent, otherwise continues as guest.
const optionalUser = async (req, _res, next) => {
  try {
    req.user = await userFromRequest(req)
    next()
  } catch (e) { next(e) }
}

// Stable guest id from the app (random UUID kept on the device). Falls back to IP.
function guestId(req) {
  const id = String(req.get('x-device-id') || '').trim()
  return /^[A-Za-z0-9-]{8,64}$/.test(id) ? `d:${id}` : `ip:${req.ip}`
}

/* ====================================================================================================
 * Garment images   (was src/garments.js)
 * ==================================================================================================== */

const ALLOWED_HOSTS = /^https:\/\/(images\.unsplash\.com|[a-z0-9.-]+\.(cloudinary\.com|googleusercontent\.com))\//i

// Public URL of a garment image for clients.
function productImageUrl(p) {
  if (p.image) return `/api/images/${p.image}`
  return p.imageUrl || ''
}

function productJson(p) {
  const o = typeof p.toObject === 'function' ? p.toObject() : { ...p }
  return {
    _id: o._id,
    org: o.org || null,
    name: o.name,
    brand: o.brand,
    category: o.category,
    type: o.type,
    price: o.price,
    color: o.color,
    tag: o.tag,
    fullOutfit: !!o.fullOutfit,
    status: o.status,
    image: productImageUrl(o),
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  }
}

// Loads the garment picture bytes for the AI (never trusts an image sent by the client).
async function loadGarmentImage(p) {
  if (p.image) {
    const img = await Image.findById(p.image).lean()
    if (!img) throw httpError(404, 'Garment image is missing. Please upload it again.')
    return { buffer: Buffer.from(img.data.buffer ?? img.data), mime: img.mime }
  }
  if (p.imageUrl && ALLOWED_HOSTS.test(p.imageUrl)) {
    const u = new URL(p.imageUrl)
    if (u.hostname === 'images.unsplash.com') { // whole garment (not the 4:5 card crop) at a good size for the AI
      u.searchParams.set('fit', 'max')
      u.searchParams.set('w', '900')
      u.searchParams.delete('h')
    }
    const r = await fetch(u, { signal: AbortSignal.timeout(20_000) })
    if (!r.ok) throw httpError(502, 'Could not load the garment image.')
    const buffer = Buffer.from(await r.arrayBuffer())
    const mime = sniffImage(buffer)
    if (!mime) throw httpError(502, 'Garment image is not a valid picture.')
    return { buffer, mime }
  }
  throw httpError(400, 'This garment has no image.')
}

/* ====================================================================================================
 * Vast.ai client   (was src/vast.js)
 * ==================================================================================================== */

// Vast.ai REST client. Docs: https://docs.vast.ai/api-reference
//   search offers   POST   /api/v0/bundles
//   rent an offer   PUT    /api/v0/asks/{offerId}          → { success, new_contract }
//   list instances  GET    /api/v1/instances (cursor: next_token / after_token)
//   start / stop    PUT    /api/v0/instances/{id}          body { state: 'running' | 'stopped' }
//   destroy         DELETE /api/v0/instances/{id}
// Calls are serialised and spaced out because Vast rate-limits per endpoint (429).

const MIN_GAP_MS = 1100

class VastClient {
  constructor(key, base) {
    this.key = key
    this.base = base
    this.chain = Promise.resolve()
    this.last = 0
  }

  request(method, path, body) {
    const run = async () => {
      for (let attempt = 0; ; attempt++) {
        const wait = this.last + MIN_GAP_MS - Date.now()
        if (wait > 0) await sleep(wait)
        this.last = Date.now()
        let r
        try {
          r = await fetch(`${this.base}${path}`, {
            method,
            headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(30_000),
          })
        } catch (e) {
          if (attempt < 2) { await sleep(1500 * (attempt + 1)); continue }
          throw httpError(502, `Could not reach Vast.ai (${e.name === 'TimeoutError' ? 'timeout' : 'network error'})`)
        }
        const j = await r.json().catch(() => ({}))
        if (r.status === 429 && attempt < 3) { await sleep(2000 * (attempt + 1)); continue }
        if (!r.ok || j.success === false) {
          const msg = j.msg || j.error || j.detail || `HTTP ${r.status}`
          console.error('[vast]', method, path.split('?')[0], r.status, msg)
          const status = r.status === 401 || r.status === 403 ? 502 : r.status === 404 || r.status === 410 ? 404 : 502
          throw httpError(status, r.status === 401 ? 'Vast.ai API key is invalid.' : `Vast.ai: ${msg}`)
        }
        return j
      }
    }
    const p = this.chain.then(run, run)
    this.chain = p.catch(() => {})
    return p
  }

  async currentUser() {
    return this.request('GET', '/api/v0/users/current/')
  }

  async searchOffers(query) {
    const j = await this.request('POST', '/api/v0/bundles', query)
    const offers = j.offers
    return Array.isArray(offers) ? offers : offers ? [offers] : []
  }

  async listInstances() {
    try {
      const out = []
      let token = null
      for (let i = 0; i < 20; i++) {
        const qs = new URLSearchParams({ limit: '25' })
        if (token) qs.set('after_token', token)
        const j = await this.request('GET', `/api/v1/instances?${qs}`)
        out.push(...(j.instances || []))
        token = j.next_token
        if (!token) break
      }
      return out
    } catch (e) {
      if (e.status !== 404) throw e
      const j = await this.request('GET', '/api/v0/instances/') // older endpoint
      return j.instances || []
    }
  }

  async attachSsh(id, key) {
    return this.request('POST', `/api/v0/instances/${encodeURIComponent(id)}/ssh/`, { ssh_key: key })
  }

  // Vast can report a running container even when its launcher is stuck in a restart loop.
  async startupError(id) {
    const { result_url } = await this.request('PUT', `/api/v0/instances/request_logs/${id}/`, { tail: '12' })
    const url = new URL(result_url)
    if (url.origin !== 'https://s3.amazonaws.com' || !/^\/(public\.)?vast\.ai\/instance_logs\//.test(url.pathname)) return ''
    // The log snapshot is uploaded asynchronously. Never send the Vast key to the log host.
    for (let attempt = 0; attempt < 3; attempt++) {
      await sleep(2000)
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) })
      if (res.status === 404 || res.status === 403) continue
      if (!res.ok) return ''
      const lines = (await res.text()).split(/\r?\n/)
      const failures = lines.filter(line => /^\/\.launch: line \d+: ssh: command not found$/.test(line.trim()))
      return failures.length >= 3 ? 'Vast launcher repeatedly failed: ssh: command not found' : ''
    }
    return ''
  }

  async createInstance(offerId, body) {
    const j = await this.request('PUT', `/api/v0/asks/${encodeURIComponent(offerId)}`, body)
    const id = Number(j.new_contract)
    if (!id) throw httpError(502, 'Vast.ai did not return the new instance id')
    return id
  }

  setState(id, state) {
    return this.request('PUT', `/api/v0/instances/${encodeURIComponent(id)}`, { state })
  }

  destroy(id) {
    return this.request('DELETE', `/api/v0/instances/${encodeURIComponent(id)}`)
  }
}

let override = null
let client = null
let panelVastKey = '' // from Settings.vast.keyEnc, loaded with the settings; wins over VAST_API_KEY
const vastKey = () => panelVastKey || config.vastKey
function vast() {
  if (override) return override
  const key = vastKey()
  if (!key) throw httpError(503, 'No Vast.ai API key. Add it in Admin Panel → My account.', 'VAST_NOT_CONFIGURED')
  if (!client || client.key !== key) client = new VastClient(key, config.vastBase)
  return client
}
const vastConfigured = () => !!override || !!vastKey()
function setVastClient(fake) { override = fake } // tests only

/* ---------- offer search ---------- */
// type: 'ondemand' (pay per hour, stop/start any time) or 'reserved' (same machines, discounted when you prepay).
// all: false = only machines that meet the WearAct rules; true = every rentable single-GPU machine.
const OFFER_TYPES = ['ondemand', 'reserved']
function offerQuery(g, { type = 'ondemand', all = false } = {}) {
  const base = {
    limit: all ? 200 : 80,
    type: OFFER_TYPES.includes(type) ? type : 'ondemand',
    verified: { eq: true },
    rentable: { eq: true },
    rented: { eq: false },
    num_gpus: { eq: 1 },
    order: [['dph_total', 'asc']],
  }
  if (all) return base
  return {
    ...base,
    gpu_ram: { gte: Math.round(g.minGpuRamGb * 1000) },
    cpu_ram: { gte: Math.round(g.minCpuRamGb * 950) },
    reliability: { gte: g.minReliability },
    cuda_max_good: { gte: g.minCuda },
    disk_space: { gte: g.diskGb },
    dph_total: { lte: g.maxPricePerHour },
    ...(g.excludeCountries?.length ? { geolocation: { notin: g.excludeCountries } } : {}),
  }
}

// Offers the auto-rent rule may take: WearAct-capable, the configured GPU model(s), inside the price
// range. Most reliable first among equal prices, so a flaky host is not picked just for a cent.
function autoRentQuery(g) {
  const q = offerQuery(g)
  q.dph_total = { gte: g.minPricePerHour || 0, lte: g.maxPricePerHour }
  if (g.gpuNames?.length) q.gpu_name = { in: g.gpuNames }
  return q
}
function autoRentCandidates(raw, g, badMachines = new Set()) {
  const names = (g.gpuNames || []).map(n => n.toLowerCase())
  const preferred = (g.preferNames || []).map(n => n.toLowerCase())
  const pref = o => (preferred.some(n => o.gpuName.toLowerCase() === n) ? 0 : 1)
  return normaliseOffers(raw, g)
    .filter(o => o.pricePerHour >= (g.minPricePerHour || 0))
    .filter(o => o.machineId == null || !badMachines.has(Number(o.machineId)))
    .filter(o => !names.length || names.some(n => o.gpuName.toLowerCase() === n))
    .sort(g.bestFirst
      ? (a, b) => pref(a) - pref(b) || b.dlperf - a.dlperf || a.pricePerHour - b.pricePerHour // fallback: your GPU model, else the fastest
      : (a, b) => a.pricePerHour - b.pricePerHour || b.reliability - a.reliability)
}

// Rules for "Add GPU" when no offer matches the saved ones: any WearAct-capable GPU (same memory, reliability and
// country rules) up to the fallback price cap, your GPU model first, then the fastest.
function fallbackRules(g) {
  return {
    ...g, gpuNames: [], preferNames: g.gpuNames || [], bestFirst: true, minPricePerHour: 0,
    maxPricePerHour: Math.max(g.maxPricePerHour || 0, g.fallbackMaxPrice || 1),
  }
}

const countryOf = loc => {
  const m = String(loc || '').match(/,\s*([A-Z]{2})\s*$/) || String(loc || '').match(/^([A-Z]{2})$/)
  return m ? m[1] : ''
}

// Why an offer cannot run WearAct ('' = it can). Checked locally because the API may ignore unknown filters.
function wearactProblem(o, g, excluded) {
  if (o.gpuRamGb < g.minGpuRamGb - 1) return `GPU memory ${o.gpuRamGb} GB < ${g.minGpuRamGb} GB`
  if (o.cpuRamGb < g.minCpuRamGb * 0.95) return `RAM ${o.cpuRamGb} GB < ${g.minCpuRamGb} GB`
  if (o.reliability < g.minReliability) return `Reliability ${(o.reliability * 100).toFixed(1)}% too low`
  if (o.cuda && o.cuda < g.minCuda) return `CUDA ${o.cuda} < ${g.minCuda}`
  if (o.pricePerHour > g.maxPricePerHour) return `Above your price cap $${g.maxPricePerHour}/h`
  if (o.country && excluded.has(o.country)) return `Country ${o.country} is excluded`
  return ''
}

// Clean shape for the admin panel. all=false keeps only WearAct-capable offers; all=true keeps every offer and marks them.
function normaliseOffers(raw, g, { all = false, type = 'ondemand' } = {}) {
  const excluded = new Set((g.excludeCountries || []).map(x => x.toUpperCase()))
  return raw
    .map(o => {
      const onDemand = Number(o.dph_total || 0)
      const discounted = Number(o.discounted_dph_total || 0)
      const offer = {
        id: o.id ?? o.ask_contract_id,
        machineId: o.machine_id ?? null,
        type,
        gpuName: o.gpu_name || '',
        numGpus: o.num_gpus || 1,
        gpuRamGb: Math.round((o.gpu_ram || 0) / 1024),
        cpuRamGb: Math.round((o.cpu_ram || 0) / 1024),
        cpuName: o.cpu_name || '',
        reliability: Number(o.reliability ?? o.reliability2 ?? 0),
        location: o.geolocation || '',
        country: countryOf(o.geolocation),
        pricePerHour: onDemand,
        // reserved: the price after the prepay discount (Vast gives up to ~40% for 1–3 months prepaid)
        reservedPricePerHour: type === 'reserved' && discounted > 0 && discounted < onDemand ? discounted : null,
        cuda: Number(o.cuda_max_good || 0),
        diskGb: Math.round(o.disk_space || 0),
        inetDownMbps: Math.round(o.inet_down || 0),
        dlperf: Math.round((o.dlperf || 0) * 10) / 10,
        datacenter: !!o.hosting_type || /datacenter/i.test(o.host_type || ''),
        verified: o.verified !== false,
      }
      offer.wearactProblem = wearactProblem(offer, g, excluded)
      offer.wearact = !offer.wearactProblem
      offer.effectivePrice = offer.reservedPricePerHour ?? offer.pricePerHour
      return offer
    })
    .filter(o => o.id && (all || o.wearact))
    .sort((x, y) => x.effectivePrice - y.effectivePrice)
}

// Body for PUT /asks/{id}: worker image + onstart script that installs WearAct and starts the worker.
function rentBody(g, label) {
  const env = [
    `-p ${g.workerPort}:${g.workerPort}`,
    `-e WORKER_PORT=${g.workerPort}`,
    `-e WORKER_TOKEN=${config.workerToken}`,
    `-e IDLE_STOP_MINUTES=${Math.max(10, g.idleMinutes + 10)}`,
    `-e DRAPE_SERVER=${config.publicUrl || 'https://drape.skillinnovex.in'}`,
  ].join(' ')
  return {
    ...(g.templateHash ? { template_hash_id: g.templateHash } : {}),
    image: g.image,
    disk: g.diskGb,
    runtype: 'ssh_direct',
    label,
    env,
    onstart: `curl -fsSL ${g.onstartUrl} -o /root/drape_onstart.sh && bash /root/drape_onstart.sh >> /root/drape_onstart.log 2>&1 &`,
    cancel_unavail: true,
  }
}

/* ====================================================================================================
 * TURN credentials (WebRTC)   (was src/turn.js)
 * ==================================================================================================== */

// Short-lived TURN credentials for WebRTC live video (coturn "use-auth-secret" / TURN REST scheme):
//   username = "<expiry unix s>:<label>",  credential = base64(HMAC-SHA1(TURN_SECRET, username))
// The phone and the GPU worker both relay their video through our TURN server on the VPS, so neither
// needs an open port and carrier NAT does not matter. TURN_SECRET never leaves this server.

const turnEnabled = () => config.turnUrls.length > 0 && config.turnSecret.length >= 16

function iceServers(label, ttlSeconds = 3600) {
  if (!turnEnabled()) return []
  const username = `${Math.floor(Date.now() / 1000) + ttlSeconds}:${String(label).replace(/[^a-zA-Z0-9]/g, '').slice(0, 32)}`
  const credential = crypto.createHmac('sha1', config.turnSecret).update(username).digest('base64')
  const host = config.turnUrls[0].replace(/^turns?:/, '').split('?')[0]
  return [
    { urls: [`stun:${host}`] },
    { urls: config.turnUrls, username, credential },
  ]
}

/* ====================================================================================================
 * Google Drive model copy: 1-hour read-only tokens for GPUs (service account, OAuth JWT bearer flow)
 * ==================================================================================================== */

// DRIVE_SA_FILE: the service account's JSON key (chmod 600, never in git). Share only the model folder
// with the service account's e-mail as Viewer: the token can read nothing else.
const driveEnabled = () => !!(config.driveFolderId && config.driveKeyFile)
let driveKey = null
let driveCached = null // { token, expiresAt }
let driveTokenImpl = null // tests only
function setDriveTokenImpl(fn) { driveTokenImpl = fn; driveCached = null }

async function driveAccessToken() {
  if (driveTokenImpl) return driveTokenImpl()
  if (driveCached && driveCached.expiresAt - Date.now() > 40 * 60_000) return driveCached // 40+ min left
  driveKey ??= JSON.parse(readFileSync(config.driveKeyFile, 'utf8'))
  const { client_email: iss, private_key: key, token_uri: aud = 'https://oauth2.googleapis.com/token' } = driveKey
  if (!iss || !key) throw new Error('DRIVE_SA_FILE is not a service account key')
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss, scope: 'https://www.googleapis.com/auth/drive.readonly', aud, iat: now, exp: now + 3600 })}`
  const assertion = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`
  const r = await fetch(aud, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    signal: AbortSignal.timeout(15_000),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.access_token) throw new Error(`Google token: HTTP ${r.status} ${j.error || ''}`.trim())
  driveCached = { token: j.access_token, expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000 }
  return driveCached
}

/* ====================================================================================================
 * GPU auto setup over SSH   (was src/gpu-setup.js)
 * ==================================================================================================== */

/**
 * Starts the TryonInteraktv setup on a GPU that was rented in the Vast.ai console (its own on-start script is not ours).
 * The server adds its own SSH key to the instance through the Vast API, connects over SSH and runs the
 * one-line setup command in the background. No one has to paste anything. The command carries only that
 * GPU's own key (workerKey), never WORKER_TOKEN.
 */

const RETRY_MS = 10 * 60_000 // a GPU that has not reported in this long after a setup run gets another one
const MAX_TRIES = 4
const running = new Set()

let sshImpl = null // tests replace the SSH step
function setSshImpl(fn) { sshImpl = fn }

async function serverKey() {
  let k = await KeyStore.findById('ssh').lean()
  if (!k) {
    const pair = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'drape-server' })
    await KeyStore.updateOne({ _id: 'ssh' }, { $setOnInsert: { private: pair.private, public: pair.public } }, { upsert: true })
    k = await KeyStore.findById('ssh').lean()
  }
  return k
}

function setupCommandFor(srv, g, base) {
  const env = `DRAPE_SERVER=${base} VAST_ID=${srv.vastId} WORKER_TOKEN=${workerKey(srv)} WORKER_PORT=${g.workerPort} DRAPE_INSTALL_BOOT=1`
  return `curl -fsSL ${g.onstartUrl} -o /root/drape_onstart.sh && (${env} setsid nohup bash /root/drape_onstart.sh >/dev/null 2>&1 < /dev/null &)`
}

const serverBase = srv => config.publicUrl || srv.serverUrl || ''

function sshExec({ host, port, privateKey, command }) {
  return new Promise((resolve, reject) => {
    const c = new ssh2.Client()
    const done = (err) => { try { c.end() } catch { /* closed */ } err ? reject(err) : resolve() }
    c.on('ready', () => {
      c.exec(command, (err, stream) => {
        if (err) return done(err)
        let out = ''
        stream.on('data', d => { out += d }).stderr.on('data', d => { out += d })
        stream.on('close', code => (code ? done(new Error(`setup exited with ${code}: ${out.slice(-200)}`)) : done()))
      })
    })
    c.on('error', done)
    c.connect({ host, port, username: 'root', privateKey, readyTimeout: 25_000 })
  })
}

// sleep(): see Helpers

async function mark(srv, upd) {
  Object.assign(srv, upd)
  await GpuServer.updateOne({ _id: srv._id }, upd)
}

/** Runs the setup on one imported GPU. Never throws; the result is stored in setupState. */
async function runSetup(srv, { force = false } = {}) {
  const id = String(srv._id)
  if (running.has(id)) return false
  if (!srv.instanceKey || (!force && (srv.setupTries || 0) >= MAX_TRIES)) return false
  const base = serverBase(srv)
  if (!base) { await mark(srv, { setupState: 'failed: the server URL is unknown (set PUBLIC_URL)' }); return false }
  running.add(id)
  try {
    await mark(srv, { setupState: 'connecting', setupAt: new Date(), setupTries: (srv.setupTries || 0) + 1 })
    const g = (await getSettings()).gpu
    const command = setupCommandFor(srv, g, base)
    if (sshImpl) {
      await sshImpl(srv, command)
    } else {
      const key = await serverKey()
      try { await vast().attachSsh(srv.vastId, key.public) } catch (e) { if (!/exist|already/i.test(e.message)) throw e }
      const list = await vast().listInstances()
      const i = list.find(x => Number(x.id) === srv.vastId)
      const host = i?.ssh_host || i?.public_ipaddr
      const port = Number(i?.ssh_port || i?.ports?.['22/tcp']?.[0]?.HostPort || 22)
      if (!host) throw new Error('Vast has no SSH address for this instance yet')
      let last
      for (let n = 0; n < 4; n++) { // a new key takes a few seconds to reach the instance
        try { await sshExec({ host, port, privateKey: key.private, command }); last = null; break } catch (e) { last = e; await sleep(12_000) }
      }
      if (last) throw last
    }
    await mark(srv, { setupState: 'started', setupAt: new Date() })
    console.log(`[gpu] setup started on #${srv.vastId}`)
    return true
  } catch (e) {
    await mark(srv, { setupState: `failed: ${String(e.message).slice(0, 200)}` })
    console.error(`[gpu] setup on #${srv.vastId} failed:`, e.message)
    return false
  } finally {
    running.delete(id)
  }
}

/** Called every tick: an imported GPU that runs but does not report in gets the setup (again). */
function autoSetup(servers, pushRecent) {
  for (const s of servers) {
    if (!s.instanceKey || !s.enabled || s.lastStatus !== 'running' || s.intendedStatus === 'stopped') continue
    if (s.healthy || pushRecent(s) || running.has(String(s._id))) continue
    if (s.setupAt && Date.now() - new Date(s.setupAt).getTime() < RETRY_MS) continue
    runSetup(s).catch(() => {})
  }
}

function _resetSetupForTests() { running.clear() }

/* ====================================================================================================
 * GPU manager   (was src/gpu.js)
 * ==================================================================================================== */

// GPU manager: keeps Vast.ai GPU servers on only when needed.
//
//  • Auto start  – a live try-on (or the app opening the live screen) starts the highest-priority enabled server.
//                  If it fails or Vast reports it exited/offline, the next server in the pool is tried (failover).
//  • Auto rent   – if no server in the pool can start (none yet, or the machine's GPU was taken while stopped),
//                  the cheapest offer matching the GPU rules (default RTX 5090, $0.2–0.5/h) is rented. An
//                  auto-rented server that fails is destroyed and replaced. A machine that failed is skipped for 6 hours.
//  • Auto stop   – no request for `idleMinutes` (default 2) and outside working hours → stop.
//  • Working hours schedule and a master switch (auto / on / off) set from the Admin Panel.
//  • Heartbeat   – every tick tells each running worker when to stop itself, so a GPU is never left running
//                  if this server sleeps or crashes (Render free tier sleeps after 15 min).

const DEAD = new Set(['exited', 'offline', 'unknown', 'destroyed'])
const START_GRACE_MS = 3 * 60_000 // Vast may still report "exited" just after a start command
const START_TIMEOUT_MS = 45 * 60_000 // first boot on a new machine installs WearAct + weights (~15 min)
const STALL_MS = 12 * 60_000 // past START_TIMEOUT_MS a first boot is kept while its progress still moves within this time
const FIRST_BOOT_MAX_MS = 100 * 60_000 // ...but never longer than this
const PULL_TIMEOUT_MS = 15 * 60_000 // Vast "loading" (image download) on a new machine
const WORKER_CHECK_MS = 2 * 60_000 // allow the worker environment to install before checking the launch log
const WORKER_TIMEOUT_MS = 8 * 60_000 // no worker contact after the container has started
const RESUME_TIMEOUT_MS = 8 * 60_000 // a server that was ready before loads in ~2.5 min; longer = its GPU is gone
const LIVE_PING_MS = 60_000 // a live page pings every ~20 s; older = the customer left
const JOB_WAIT_MS = 30 * 60_000
const JOB_RUN_MS = 15 * 60_000
const WAKE_HOLD_MS = 3 * 60_000
const BOOT_ETA_S = 180 // stopped server → model loaded
const NEW_BOOT_ETA_S = 1500 // freshly rented server: install + 13.6 GB of weights

const state = {
  lastActivity: Date.now(),
  wakeAt: 0,
  busy: new Map(), // serverId -> jobId
  lastRefresh: 0,
  ticking: false,
  timer: null,
  lastError: '',
  lastTickAt: 0,
  renting: false,
}

/* ---------- worker HTTP (overridable in tests) ---------- */
let workerFetchImpl = (url, init) => fetch(url, init)
function setWorkerFetch(fn) { workerFetchImpl = fn } // tests only

// The key a worker trusts: WORKER_TOKEN for GPUs we rented, a per-instance key derived from it for imported
// ones (their setup command shows the key, so a leak exposes one GPU, never WORKER_TOKEN itself).
function workerKey(srv) {
  if (!srv.instanceKey) return config.workerToken
  return crypto.createHmac('sha256', config.workerToken).update(`gpu:${srv.vastId}`).digest('hex')
}
// Install / load progress the worker reports: { stage, percent }
function progressOf(j, ready) {
  if (ready) return { setupStage: 'Ready', setupPercent: 100, setupTries: 0 }
  const p = j?.setup || {}
  return { setupStage: String(p.stage || (j?.loading ? 'Loading the model' : '')).slice(0, 250), setupPercent: Math.max(0, Math.min(99, Math.round(Number(p.percent) || 0))) }
}
// Stamps setupProgressAt when the worker's stage text (it carries the GB count) or percent changed.
function withProgressStamp(srv, upd) {
  if (upd.setupStage !== undefined && (upd.setupStage !== (srv.setupStage || '') || upd.setupPercent !== (srv.setupPercent || 0))) upd.setupProgressAt = new Date()
  return upd
}
const pushRecent = srv => srv.lastPushAt && Date.now() - new Date(srv.lastPushAt).getTime() < 60_000

function workerFetch(srv, path, init = {}, timeout = 6000) {
  if (!srv.publicIp || !srv.workerPort) return Promise.reject(new Error('Worker address unknown'))
  return workerFetchImpl(`http://${srv.publicIp}:${srv.workerPort}${path}`, {
    ...init,
    headers: { 'X-Worker-Token': workerKey(srv), ...(init.headers || {}) },
    signal: AbortSignal.timeout(timeout),
  })
}

// WebRTC handshake: forwards the phone's offer to the worker and returns its answer ({ sdp, type }).
async function workerRtcOffer(srv, body) {
  const r = await workerFetch(srv, '/rtc/offer', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, 20000) // the worker gathers its TURN candidates before answering
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(j.detail || `worker answered ${r.status}`), { status: r.status })
  return j
}

/* ---------- helpers ---------- */
function touch() { state.lastActivity = Date.now() }

function wake() {
  touch()
  state.wakeAt = Date.now()
  kick()
}

function kick() {
  if (!state.timer) return // loop not running (tests call tick() directly)
  setImmediate(() => tick().catch(e => console.error('[gpu] tick', e.message)))
}

function inSchedule(s, now = new Date()) {
  if (!s?.enabled) return false
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: s.timezone || 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)
  const get = t => parts.find(p => p.type === t)?.value
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))
  const mins = (Number(get('hour')) % 24) * 60 + Number(get('minute'))
  const toMin = hhmm => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return h * 60 + (m || 0) }
  const a = toMin(s.start)
  const b = toMin(s.end)
  if (!(s.days || []).includes(day)) return false
  return a <= b ? mins >= a && mins < b : mins >= a || mins < b
}

// off | starting | ready | busy | offline | destroyed
function serverState(srv) {
  if (srv.lastStatus === 'destroyed') return 'destroyed'
  if (state.busy.has(String(srv._id))) return 'busy'
  if (srv.intendedStatus === 'stopped') return 'off' // stop requested; Vast may report "running" for a few more seconds
  const sinceStart = srv.lastStartAt ? Date.now() - new Date(srv.lastStartAt).getTime() : Infinity
  if (srv.lastStatus === 'running') return srv.healthy ? 'ready' : 'starting' // container up, model loading
  if (srv.intendedStatus === 'running') {
    if (DEAD.has(srv.lastStatus) && sinceStart > START_GRACE_MS) return 'offline'
    return 'starting'
  }
  if (['loading', 'created', 'scheduling'].includes(srv.lastStatus)) return 'starting'
  return 'off'
}

/* ---------- Vast sync ---------- */
async function refresh(settings) {
  const servers = await GpuServer.find()
  if (!servers.length || !vastConfigured()) return servers
  let list
  try {
    list = await vast().listInstances()
    state.lastError = ''
  } catch (e) {
    state.lastError = e.message
    return servers
  }
  const byId = new Map(list.map(i => [Number(i.id), i]))
  for (const srv of servers) {
    const i = byId.get(srv.vastId)
    if (!i) {
      if (Date.now() - new Date(srv.createdAt || 0).getTime() < 3 * 60_000) continue // just rented: Vast may not list it yet
      Object.assign(srv, { lastStatus: 'destroyed', intendedStatus: '', healthy: false, publicIp: '', workerPort: 0 })
    } else {
      const port = i.ports?.[`${settings.gpu.workerPort}/tcp`]?.[0]?.HostPort
      Object.assign(srv, {
        lastStatus: i.actual_status || i.cur_state || 'unknown',
        intendedStatus: i.intended_status || '',
        statusMsg: String(i.status_msg || '').slice(0, 300),
        publicIp: i.public_ipaddr || '',
        workerPort: port ? Number(port) : 0,
        gpuName: i.gpu_name || srv.gpuName,
        numGpus: i.num_gpus || srv.numGpus,
        gpuRamGb: i.gpu_ram ? Math.round(i.gpu_ram / 1024) : srv.gpuRamGb,
        cpuRamGb: i.cpu_ram ? Math.round(i.cpu_ram / 1024) : srv.cpuRamGb,
        location: i.geolocation || srv.location,
        pricePerHour: i.dph_total ?? srv.pricePerHour,
        sshHost: i.ssh_host || srv.sshHost,
        sshPort: i.ssh_port || srv.sshPort,
      })
      if (srv.lastStatus !== 'running') { srv.healthy = false; srv.liveUrl = ''; srv.runningSince = undefined }
      else if (!srv.runningSince) srv.runningSince = new Date()
    }
    await srv.save()
  }
  state.lastRefresh = Date.now()
  return servers
}

async function heartbeat(srv, stopAfterSeconds) {
  if (!srv.workerPort && pushRecent(srv)) return // no open port: the worker reports in itself (workerPush)
  try {
    const r = await workerFetch(srv, '/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stop_after_seconds: stopAfterSeconds, steps: state.steps === 1 ? 1 : 2 }),
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok || typeof j.ready !== 'boolean') throw new Error(`Worker heartbeat failed (${r.status})`)
    srv.lastWorkerAt = new Date()
    srv.healthy = j.ready
    srv.liveUrl = /^https:\/\/[a-z0-9.-]+$/i.test(j.live_url || '') ? j.live_url : ''
    const prog = withProgressStamp(srv, progressOf(j, srv.healthy))
    Object.assign(srv, prog)
    if (j.active > 0) touch() // someone is streaming right now
  } catch {
    if (pushRecent(srv)) return
    srv.healthy = false
  }
  if (srv.healthy) { srv.lastHealthyAt = new Date(); srv.failures = 0 }
  await GpuServer.updateOne({ _id: srv._id }, { healthy: srv.healthy, lastHealthyAt: srv.lastHealthyAt, lastWorkerAt: srv.lastWorkerAt, failures: srv.failures, liveUrl: srv.liveUrl || '', setupStage: srv.setupStage || '', setupPercent: srv.setupPercent || 0, ...(srv.setupProgressAt ? { setupProgressAt: srv.setupProgressAt } : {}) })
}

async function startServer(srv, why = 'manual') {
  await vast().setState(srv.vastId, 'running')
  const update = { intendedStatus: 'running', lastStartAt: new Date(), statusMsg: '', setupStage: '', setupPercent: 0, setupProgressAt: null }
  Object.assign(srv, update, { runningSince: undefined, lastStartupCheck: undefined })
  await GpuServer.updateOne({ _id: srv._id }, { $set: update, $unset: { runningSince: 1, lastStartupCheck: 1 } })
  console.log(`[gpu] start #${srv.vastId} (${why})`)
}

async function stopServer(srv, why = 'manual') {
  await vast().setState(srv.vastId, 'stopped')
  Object.assign(srv, { intendedStatus: 'stopped', healthy: false, lastStopAt: new Date() })
  await GpuServer.updateOne({ _id: srv._id }, { intendedStatus: 'stopped', healthy: false, lastStopAt: srv.lastStopAt })
  console.log(`[gpu] stop #${srv.vastId} (${why})`)
}

// Destroy a GPU on purpose (rent-and-destroy schedule): not a failure, so its machine is not skipped later.
async function destroyServer(s, why) {
  try { await vast().destroy(s.vastId) } catch (e) { if (e.status !== 404) throw e }
  Object.assign(s, { lastStatus: 'destroyed', intendedStatus: '', healthy: false, liveUrl: '', statusMsg: why })
  await GpuServer.updateOne({ _id: s._id }, { lastStatus: 'destroyed', intendedStatus: '', healthy: false, liveUrl: '', statusMsg: why })
  console.log(`[gpu] destroyed #${s.vastId} (${why})`)
}

// An auto-rented server that failed is not worth keeping (its disk still costs money): destroy it.
async function retire(s, reason) {
  try { await vast().destroy(s.vastId) } catch (e) { if (e.status !== 404) { state.lastError = e.message; return false } }
  Object.assign(s, { lastStatus: 'destroyed', intendedStatus: '', healthy: false, liveUrl: '', statusMsg: reason.slice(0, 300) })
  await GpuServer.updateOne({ _id: s._id }, { lastStatus: 'destroyed', intendedStatus: '', healthy: false, liveUrl: '', statusMsg: s.statusMsg })
  await AutoRentLog.updateOne({ vastId: s.vastId }, { failed: true, reason: reason.slice(0, 300) })
  state.lastError = `Replaced auto GPU #${s.vastId} (machine ${s.machineId || "?"}): ${reason}`.slice(0, 300)
  console.log(`[gpu] destroyed auto server #${s.vastId}: ${reason}`)
  return true
}

// Rent the cheapest offer matching the auto-rent rules and add it to the pool.
async function autoRent(g, why = 'no GPU could start') {
  if (state.renting) return null
  if (!config.workerToken || config.workerToken.length < 24) { state.lastError = 'Auto-rent needs WORKER_TOKEN (24+ characters) on the server'; return null }
  const since = new Date(Date.now() - 6 * 3600_000)
  state.renting = true
  try {
    const bad = new Set((await AutoRentLog.find({ failed: true, createdAt: { $gt: since } }).lean()).map(x => x.machineId).filter(Boolean))
    const offers = autoRentCandidates(await vast().searchOffers(autoRentQuery(g)), g, bad)
    if (!offers.length) { state.lastError = `No ${g.gpuNames?.join(' / ') || 'GPU'} offer between $${g.minPricePerHour} and $${g.maxPricePerHour}/h right now`; return null }
    for (const offer of offers.slice(0, 3)) { // the cheapest may be taken a second before us
      const label = `drape-auto-${Date.now().toString(36)}`
      let vastId
      try { vastId = await vast().createInstance(offer.id, rentBody(g, label)) } catch (e) { state.lastError = e.message; continue }
      await AutoRentLog.create({ vastId, machineId: offer.machineId })
      const srv = await GpuServer.create({
        vastId, label, auto: true, machineId: offer.machineId, gpuName: offer.gpuName, numGpus: offer.numGpus, gpuRamGb: offer.gpuRamGb, cpuRamGb: offer.cpuRamGb,
        location: offer.location, pricePerHour: offer.pricePerHour, priority: 50, enabled: true,
        intendedStatus: 'running', lastStatus: 'loading', lastStartAt: new Date(),
      })
      console.log(`[gpu] auto-rented #${vastId} ${offer.gpuName} $${offer.pricePerHour}/h ${offer.location} (${why})`)
      state.lastError = ''
      return srv
    }
    return null
  } finally {
    state.renting = false
  }
}

// A running container with no worker is different from a worker reporting progress on a large download.
async function startupFailure(s) {
  if (s.setupStage?.startsWith('Setup failed')) return s.setupStage
  if (!s.auto || s.lastStatus !== 'running' || !s.runningSince) return ''
  const since = new Date(s.runningSince).getTime()
  if (new Date(s.lastWorkerAt || 0).getTime() >= since) return ''
  const elapsed = Date.now() - since
  if (elapsed < WORKER_CHECK_MS) return ''
  if (!s.lastStartupCheck && vast().startupError) {
    s.lastStartupCheck = new Date()
    await GpuServer.updateOne({ _id: s._id }, { lastStartupCheck: s.lastStartupCheck })
    const reason = await vast().startupError(s.vastId).catch(() => '')
    // A worker push may have arrived while Vast was preparing the log.
    const latest = await GpuServer.findById(s._id).select('lastWorkerAt intendedStatus').lean()
    if (!latest || latest.intendedStatus !== 'running' || new Date(latest.lastWorkerAt || 0).getTime() >= since) return ''
    if (reason) return reason
  }
  if (elapsed >= WORKER_TIMEOUT_MS) return 'No worker response after 8 minutes with the container running'
  if (!s.setupStage) {
    s.setupStage = 'Waiting for the GPU worker to respond'
    await GpuServer.updateOne({ _id: s._id, setupStage: '' }, { setupStage: s.setupStage })
  }
  return ''
}

// Make sure `want` enabled servers are ready, busy or starting; fail over to the next on errors, rent one more
// (one a tick) when the stopped ones cannot cover it.
async function ensurePool(servers, why, g, want = 1) {
  let pool = servers
    .filter(s => s.enabled && s.lastStatus !== 'destroyed')
    .sort((a, b) => a.priority - b.priority || a.pricePerHour - b.pricePerHour)

  // Starting for too long, or Vast says it died: count a failure and move on.
  for (const s of pool) {
    const st = serverState(s)
    const limit = s.lastHealthyAt ? RESUME_TIMEOUT_MS : START_TIMEOUT_MS
    // Time "starting" counts from the later of the last start and the last healthy moment: a GPU that was
    // ready a minute ago and is reloading its model (steps / encoder change) is not stuck.
    const ref = Math.max(s.lastStartAt ? new Date(s.lastStartAt).getTime() : 0, s.lastHealthyAt ? new Date(s.lastHealthyAt).getTime() : 0)
    let since = ref ? Date.now() - ref : 0
    // Its worker still reports in (loading the model): give it the full first-boot time.
    if (s.lastStatus === 'running' && pushRecent(s) && since < START_TIMEOUT_MS) since = 0
    // A new machine still downloading the Docker image after 15 min has a slow link: try another one.
    const slowPull = s.auto && !s.lastHealthyAt && ['loading', 'created', 'scheduling'].includes(s.lastStatus) && since > PULL_TIMEOUT_MS
    const failure = st === 'starting' ? await startupFailure(s) : ''
    // First boot past 45 min: keep it while the download / install still moves (at most FIRST_BOOT_MAX_MS).
    const moving = !s.lastHealthyAt && s.lastStatus === 'running' && s.setupProgressAt && Date.now() - new Date(s.setupProgressAt).getTime() < STALL_MS && since < FIRST_BOOT_MAX_MS
    const stuck = (st === 'starting' && since > limit && !moving) || slowPull || !!failure
    if (st === 'offline' || stuck) {
      s.failures = (s.failures || 0) + 1
      s.statusMsg = failure || (slowPull ? 'Docker image download too slow on this machine' : stuck ? (s.setupStage ? `Did not become ready in time (stopped at: ${s.setupStage})`.slice(0, 300) : 'Did not become ready in time') : `Vast reports ${s.lastStatus}${s.statusMsg ? ': ' + s.statusMsg : ''}`.slice(0, 300))
      if (failure) s.setupStage = failure.startsWith('Setup failed') ? failure : `Setup failed: ${failure}`
      await GpuServer.updateOne({ _id: s._id }, { failures: s.failures, statusMsg: s.statusMsg, setupStage: s.setupStage })
      if (s.auto && g?.autoRent && want > 0) { await retire(s, s.statusMsg); continue }
      try { await stopServer(s, 'failover') } catch { /* already down */ }
      s.intendedStatus = 'stopped'
    }
  }
  if (!want) return
  pool = pool.filter(s => s.lastStatus !== 'destroyed')
  const up = s => ['ready', 'busy', 'starting'].includes(serverState(s))
  let need = want - pool.filter(up).length
  if (state.renting || need <= 0) return

  const recentFail = s => (s.failures || 0) >= 2 && s.lastStartAt && Date.now() - new Date(s.lastStartAt).getTime() < 30 * 60_000
  const idle = pool.filter(s => !up(s) && !s.setupStage?.startsWith('Setup failed'))
  const candidates = [...idle.filter(s => !recentFail(s)), ...idle.filter(recentFail)]
  for (const s of candidates) {
    try {
      await startServer(s, why)
      if (--need <= 0) return
    } catch (e) {
      s.failures = (s.failures || 0) + 1
      s.statusMsg = e.message.slice(0, 300)
      await GpuServer.updateOne({ _id: s._id }, { failures: s.failures, statusMsg: s.statusMsg })
      state.lastError = e.message
      if (s.auto && g?.autoRent) await retire(s, `Could not start: ${e.message}`) // its GPU was taken while stopped
    }
  }
  if (g?.autoRent) {
    if (await autoRent(g, why)) return
  } else {
    state.lastError = pool.length ? 'No GPU server could be started. Check the pool in the Admin Panel.' : 'No enabled GPU server in the pool'
  }
}

// A worker reporting in itself (POST /api/gpu/worker): needed when the GPU has no open port (rented in the Vast console).
// The GPU server whose worker key this is, or null.
async function workerByKey(vastId, token) {
  const srv = await GpuServer.findOne({ vastId, lastStatus: { $ne: 'destroyed' } })
  if (!srv || !config.workerToken) return null
  const want = Buffer.from(workerKey(srv))
  const got = Buffer.from(String(token || ''))
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null
  return srv
}

async function workerPush(vastId, token, body = {}) {
  const srv = await workerByKey(vastId, token)
  if (!srv) return null
  const ready = body.ready === true && srv.lastStatus === 'running'
  const liveUrl = ready && /^https:\/\/[a-z0-9.-]+$/i.test(body.live_url || '') ? body.live_url : ''
  const upd = { healthy: ready, liveUrl, lastPushAt: new Date(), lastWorkerAt: new Date(), ...withProgressStamp(srv, progressOf(body, ready)), ...(ready ? { lastHealthyAt: new Date(), failures: 0 } : {}) }
  await GpuServer.updateOne({ _id: srv._id }, upd)
  if (Number(body.active) > 0) touch()
  const steps = (await getSettings()).gpu.denoiseSteps === 1 ? 1 : 2 // from the settings, so a server restart cannot flip it
  return { stop_after_seconds: srv.intendedStatus === 'stopped' ? 60 : (state.stopAfter || 900), steps }
}

// GPUs streaming a live try-on now (started session whose page pinged in the last minute).
async function liveBusyIds() {
  const ids = await Job.distinct('gpuServer', { kind: 'live', status: 'processing', gpuServer: { $ne: null }, lastPingAt: { $gte: new Date(Date.now() - LIVE_PING_MS) } })
  return new Set(ids.map(String))
}

// The GPU for a live session: one healthy GPU per customer.
//  - a started session stays on its own GPU (reconnects, the WebRTC offer, the relay); if that GPU went away it
//    moves to a free one
//  - a waiting session gets a free GPU, first come first served
// Without a job: any free GPU (status checks).
async function liveServer(job = null) {
  // reachable through its Cloudflare link (liveUrl) or through our relay (public IP + port)
  const servers = (await GpuServer.find({ enabled: true, lastStatus: 'running', healthy: true }).sort({ priority: 1, createdAt: 1 }).lean())
    .filter(s => s.liveUrl || (s.publicIp && s.workerPort))
  if (job?.gpuServer) {
    const own = servers.find(s => String(s._id) === String(job.gpuServer))
    if (own) return own
  }
  const busy = await liveBusyIds()
  const free = servers.filter(s => !busy.has(String(s._id)) && !state.busy.has(String(s._id)))
  if (!job || job.status === 'processing') {
    const pick = free[0] || null
    if (pick && job) await Job.updateOne({ _id: job._id }, { gpuServer: pick._id })
    return pick
  }
  const earlier = await Job.countDocuments({ kind: 'live', status: 'queued', lastPingAt: { $gte: new Date(Date.now() - LIVE_PING_MS) }, createdAt: { $lt: job.createdAt } })
  return free[earlier] || null
}

// Live customers waiting for, or streaming on, a GPU (their page pinged in the last minute).
async function liveDemand() {
  const since = new Date(Date.now() - LIVE_PING_MS)
  await Job.updateMany( // pages that went away: close their sessions
    { kind: 'live', status: { $in: ['queued', 'processing'] }, lastPingAt: { $lt: new Date(Date.now() - 10 * 60_000) } },
    [{ $set: { status: { $cond: [{ $eq: ['$status', 'processing'] }, 'done', 'failed'] }, finishedAt: '$$NOW', error: { $cond: [{ $eq: ['$status', 'processing'] }, '', 'Left before the GPU was ready'] } } }],
  )
  return Job.exists({ kind: 'live', status: { $in: ['queued', 'processing'] }, lastPingAt: { $gte: since } })
}

/* ---------- jobs ---------- */
async function failJob(job, message) {
  const res = await Job.updateOne({ _id: job._id, status: { $ne: 'failed' } }, { status: 'failed', error: String(message).slice(0, 300), finishedAt: new Date() })
  if (!res.modifiedCount) return
  const claim = await Job.updateOne({ _id: job._id, refunded: false }, { refunded: true })
  if (claim.modifiedCount) {
    if (job.org && job.cost) await addCredits(job.org, job.cost, 'refund', { ref: String(job._id), note: 'Try-on failed' }).catch(e => console.error('[gpu] refund', e.message))
    else if (!job.org && job.guestId) await refundGuestQuota(job.guestId).catch(() => {})
  }
  if (job.input) await BlobDoc.deleteOne({ _id: job.input }).catch(() => {})
}

async function runJob(job, srv) {
  const sid = String(srv._id)
  state.busy.set(sid, String(job._id))
  touch()
  try {
    await Job.updateOne({ _id: job._id }, { status: 'processing', gpuServer: srv._id, startedAt: new Date(), $inc: { attempts: 1 } })
    const [input, product, settings] = await Promise.all([BlobDoc.findById(job.input), Product.findById(job.product).lean(), getSettings()])
    if (!input) throw httpError(410, 'The recorded clip expired. Please record again.')
    if (!product) throw httpError(404, 'This garment was deleted.')
    const garment = await loadGarmentImage(product)
    const form = new FormData()
    form.append('video', new Blob([input.data], { type: input.mime }), 'input.mp4')
    form.append('garment', new Blob([garment.buffer], { type: garment.mime }), `garment.${garment.mime.split('/')[1]}`)
    form.append('prompt', buildVideoPrompt(product))
    form.append('garment_key', `${product._id}-${new Date(product.updatedAt || 0).getTime()}`)
    form.append('max_seconds', String(settings.maxVideoSeconds))
    const r = await workerFetch(srv, '/tryon', { method: 'POST', body: form }, JOB_RUN_MS)
    if (!r.ok) {
      const j = await r.json().catch(() => ({}))
      throw httpError(r.status === 400 || r.status === 422 ? 422 : 502, String(j.detail || j.error || 'The GPU worker could not make the video.'))
    }
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length < 1000) throw httpError(502, 'The GPU worker returned an empty video.')
    const out = await BlobDoc.create({ data: buf, mime: 'video/mp4' })
    await Job.updateOne({ _id: job._id }, { status: 'done', result: out._id, finishedAt: new Date(), ms: Date.now() - new Date(job.createdAt).getTime() })
    await BlobDoc.deleteOne({ _id: job.input }).catch(() => {})
  } catch (e) {
    const networkError = !e.status
    if (networkError) await GpuServer.updateOne({ _id: srv._id }, { healthy: false })
    const fresh = await Job.findById(job._id).lean()
    if (networkError && (fresh?.attempts || 0) < 2) {
      await Job.updateOne({ _id: job._id }, { status: 'queued' }) // worker went away: retry on the next ready GPU
    } else {
      await failJob(job, networkError ? 'The GPU server stopped responding.' : e.message)
    }
  } finally {
    state.busy.delete(sid)
    touch()
    kick()
  }
}

/* ---------- main loop ---------- */
async function tick() {
  if (state.ticking) return
  state.ticking = true
  state.lastTickAt = Date.now()
  try {
    const settings = await getSettings()
    const g = settings.gpu
    let servers = await GpuServer.find()
    let pending = await Job.find({ kind: 'video', status: { $in: ['queued', 'starting_gpu'] } }).sort({ createdAt: 1 })

    for (const job of pending) {
      if (Date.now() - new Date(job.createdAt).getTime() > JOB_WAIT_MS) await failJob(job, 'No GPU server became ready in time.')
    }
    pending = pending.filter(j => Date.now() - new Date(j.createdAt).getTime() <= JOB_WAIT_MS)

    const live = await liveDemand()
    if (live) touch()
    const usable = servers.filter(s => s.enabled && s.lastStatus !== 'destroyed')
    const canRent = g.autoRent && g.power !== 'off' && vastConfigured()
    if ((!usable.length && !canRent) || !vastConfigured()) {
      for (const job of pending) await failJob(job, 'Live try-on is not available right now.')
      if (servers.length && vastConfigured() && Date.now() - state.lastRefresh > 60_000) await refresh(settings)
      return
    }

    const active = servers.some(s => s.intendedStatus === 'running' || s.lastStatus === 'running')
    if (active || pending.length || live || Date.now() - state.wakeAt < WAKE_HOLD_MS || Date.now() - state.lastRefresh > 60_000) {
      servers = await refresh(settings)
    }

    const lead = g.schedule?.rentAndDestroy ? (g.schedule.leadMinutes ?? 20) : 0
    // rent-and-destroy: switch on `lead` minutes early, so the GPUs are set up when the shop opens
    const schedOn = inSchedule(g.schedule) || (lead > 0 && inSchedule(g.schedule, new Date(Date.now() + lead * 60_000)))
    const idleFor = Date.now() - state.lastActivity
    const idleLimit = g.idleMinutes * 60_000
    const demand = pending.length > 0 || !!live || Date.now() - state.wakeAt < WAKE_HOLD_MS
    const forcedOn = g.power === 'on' || (g.power === 'auto' && schedOn)
    const shouldStart = g.power !== 'off' && (forcedOn || (demand && g.autoStart))
    const shouldKeep = shouldStart || (g.power === 'auto' && idleFor < idleLimit) || state.busy.size > 0

    // heartbeat: tell each running worker when to stop itself if it hears nothing more from us
    const stopAfter = forcedOn ? 3600 : Math.max(120, Math.round((idleLimit - idleFor) / 1000) + 300)
    state.stopAfter = stopAfter
    state.steps = g.denoiseSteps === 1 ? 1 : 2
    autoSetup(servers, pushRecent)
    for (const s of servers.filter(x => x.lastStatus === 'running')) await heartbeat(s, stopAfter)

    if (g.power === 'off') {
      for (const job of pending) await failJob(job, 'Live try-on is switched off right now.')
      pending = []
    } else if (shouldStart) {
      const poolSize = Math.max(1, Math.min(10, g.poolSize || 1))
      const liveCount = await Job.countDocuments({ kind: 'live', status: { $in: ['queued', 'processing'] }, lastPingAt: { $gte: new Date(Date.now() - LIVE_PING_MS) } })
      // Always on / shop hours: the whole pool. Auto: one GPU per customer waiting or streaming, up to the pool size.
      const want = forcedOn ? poolSize : Math.min(poolSize, Math.max(1, liveCount + pending.length))
      await ensurePool(servers, forcedOn ? (g.power === 'on' ? 'switched on' : 'working hours') : 'customer request', g, want)
      // pool size lowered: stop the idle GPUs above it, last in the order first
      const busyLive = await liveBusyIds()
      const upList = servers.filter(s => s.enabled && ['ready', 'busy', 'starting'].includes(serverState(s)))
        .sort((a, b) => b.priority - a.priority || new Date(b.createdAt) - new Date(a.createdAt))
      let extra = upList.length - poolSize
      for (const s of upList) {
        if (extra <= 0) break
        if (serverState(s) !== 'ready' || busyLive.has(String(s._id)) || state.busy.has(String(s._id))) continue
        try { await stopServer(s, `pool size ${poolSize}`); extra-- } catch (e) { state.lastError = e.message }
      }
    } else if (servers.some(s => s.auto && serverState(s) === 'starting')) {
      // A first boot can fail after the last customer leaves. Stop it without renting a replacement.
      await ensurePool(servers.filter(s => s.auto && serverState(s) === 'starting'), 'idle setup check', g, 0)
    }

    // dispatch waiting jobs to free ready servers
    for (const job of pending) {
      const free = servers.find(s => s.enabled && serverState(s) === 'ready')
      if (free) {
        runJob(job, free).catch(e => console.error('[gpu] job', e.message))
      } else if (job.status === 'queued') {
        await Job.updateOne({ _id: job._id, status: 'queued' }, { status: 'starting_gpu' })
      }
    }

    // live sessions: charge the minutes used (also for pages that closed without saying goodbye)
    const running = await Job.find({ kind: 'live', status: 'processing', ratePerHour: { $gt: 0 } })
    for (const j of running) await billLive(j, { minutes: settings.liveMinutes }).catch(e => console.error('[live] billing', e.message))

    // idle stop. Rent-and-destroy schedule: after the shop hours, auto-rented GPUs are destroyed instead of stopped
    // (a stopped Vast GPU is usually taken by someone else, so the next start would rent a new one anyway).
    const destroyIdle = g.power === 'auto' && g.schedule?.enabled && g.schedule?.rentAndDestroy && !schedOn
    if (!shouldKeep && destroyIdle) {
      const busyLive = await liveBusyIds()
      for (const s of servers) {
        const st = serverState(s)
        if (!s.auto || st === 'destroyed' || state.busy.has(String(s._id)) || busyLive.has(String(s._id))) continue
        await destroyServer(s, 'shop hours ended').catch(e => { state.lastError = e.message })
      }
    }
    if (!shouldKeep) {
      for (const s of servers) {
        if (destroyIdle && s.auto) continue
        const st = serverState(s)
        // A GPU still in its first setup (never healthy) is left to finish: stopping it mid-install wastes it.
        const firstBoot = g.power !== 'off' && st === 'starting' && !s.lastHealthyAt
        if (!firstBoot && (st === 'ready' || st === 'starting' || (st === 'offline' && s.intendedStatus === 'running')) && !state.busy.has(String(s._id))) {
          try { await stopServer(s, g.power === 'off' ? 'switched off' : `idle ${Math.round(idleFor / 60000)} min`) } catch (e) { state.lastError = e.message }
        }
      }
    }
  } finally {
    state.ticking = false
  }
}

// After a restart: jobs that were mid-flight go back to the queue (or fail and refund after 2 tries).
async function recoverJobs() {
  const stuck = await Job.find({ kind: 'video', status: 'processing' })
  for (const job of stuck) {
    if ((job.attempts || 0) < 2) await Job.updateOne({ _id: job._id }, { status: 'queued' })
    else await failJob(job, 'The server restarted during your try-on.')
  }
}

function startGpuLoop() {
  if (state.timer) return
  recoverJobs().catch(e => console.error('[gpu] recover', e.message))
  state.timer = setInterval(() => tick().catch(e => console.error('[gpu] tick', e.message)), config.gpuTickMs)
  state.timer.unref?.()
}
function stopGpuLoop() { clearInterval(state.timer); state.timer = null }

/* ---------- status for app and admin ---------- */
async function publicStatus() {
  const settings = await getSettings()
  const servers = await GpuServer.find({ enabled: true, lastStatus: { $ne: 'destroyed' } }).lean()
  const queue = await Job.countDocuments({ kind: 'video', status: { $in: ['queued', 'starting_gpu', 'processing'] } })
    + await Job.countDocuments({ kind: 'live', status: 'queued', lastPingAt: { $gte: new Date(Date.now() - LIVE_PING_MS) } }) // live customers waiting for a GPU
  const canRent = settings.gpu.autoRent && vastConfigured()
  if ((!servers.length && !canRent) || !vastConfigured()) return { state: 'unavailable', queue }
  if (settings.gpu.power === 'off') return { state: 'switched_off', queue }
  if (state.renting) return { state: 'starting', queue, etaSeconds: NEW_BOOT_ETA_S }
  const states = servers.map(serverState)
  const live = await liveBusyIds()
  const free = servers.filter(s => serverState(s) === 'ready' && !live.has(String(s._id)))
  if (free.length) return { state: 'ready', queue, etaSeconds: 0, free: free.length }
  if (states.includes('ready') || states.includes('busy')) { // every GPU has a customer: about when the next one frees up
    const running = await Job.find({ kind: 'live', status: 'processing', startedAt: { $ne: null } }).select('startedAt').lean()
    const left = running.map(j => new Date(j.startedAt).getTime() + settings.liveMinutes * 60_000 - Date.now()).filter(ms => ms > 0)
    return { state: 'busy', queue, etaSeconds: left.length ? Math.max(20, Math.round(Math.min(...left) / 1000)) : 40 * Math.max(1, queue) }
  }
  if (states.includes('starting')) {
    const starting = servers.filter(s => serverState(s) === 'starting')
      .map(s => ({ at: new Date(s.lastStartAt || Date.now()).getTime(), eta: s.lastHealthyAt ? BOOT_ETA_S : NEW_BOOT_ETA_S }))
      .sort((a, b) => b.at - a.at)[0]
    const elapsed = (Date.now() - starting.at) / 1000
    return { state: 'starting', queue, etaSeconds: Math.max(60, Math.round(starting.eta - elapsed)) }
  }
  // off: a stopped server resumes in ~3 min; with none left, a new one is rented (~15 min)
  return { state: 'off', queue, etaSeconds: servers.some(s => s.lastHealthyAt) ? BOOT_ETA_S : NEW_BOOT_ETA_S }
}

function managerInfo() {
  return {
    lastActivity: new Date(state.lastActivity),
    lastTickAt: state.lastTickAt ? new Date(state.lastTickAt) : null,
    lastRefresh: state.lastRefresh ? new Date(state.lastRefresh) : null,
    busy: state.busy.size,
    lastError: state.lastError,
    renting: state.renting,
    loopRunning: !!state.timer,
  }
}
function busyJob(serverId) { return state.busy.get(String(serverId)) || null }
function _resetForTests() { state.busy.clear(); state.lastActivity = Date.now(); state.wakeAt = 0; state.lastRefresh = 0; state.lastError = ''; state.renting = false }
function _setActivity(ms) { state.lastActivity = ms; state.wakeAt = Math.min(state.wakeAt, ms) }

/* ====================================================================================================
 * Routes: /api/auth   (was src/routes/auth.js)
 * ==================================================================================================== */

const authRoutes = Router()
const loginLimit = rateLimit({ windowMs: 15 * 60_000, max: 10, key: req => `${req.ip}:${String(req.body?.email || '').toLowerCase()}`, message: 'Too many sign-in attempts. Please wait 15 minutes.' })
const registerLimit = rateLimit({ windowMs: 60 * 60_000, max: 5, message: 'Too many accounts created from this network. Please try later.' })

const publicUser = u => ({
  _id: u._id,
  name: u.name,
  email: u.email,
  role: u.role,
  orgName: u.orgName,
  phone: u.phone,
  status: u.status,
  credits: u.credits,
  unlimitedCredits: !!u.unlimitedCredits,
  createdAt: u.createdAt,
})

authRoutes.post('/register', registerLimit, async (req, res) => {
  const name = str(req.body?.name, 80)
  const orgName = str(req.body?.orgName, 100)
  const email = str(req.body?.email, 120).toLowerCase()
  const phone = str(req.body?.phone, 20)
  if (name.length < 2) throw httpError(400, 'Please enter your name')
  if (orgName.length < 2) throw httpError(400, 'Please enter your organisation or shop name')
  if (!EMAIL.test(email)) throw httpError(400, 'Please enter a valid email address')
  validatePassword(req.body?.password)
  if (await User.exists({ email })) throw httpError(409, 'An account with this email already exists. Please sign in.')
  let user
  try {
    user = await User.create({ name, orgName, email, phone, role: 'org', passwordHash: await hashPassword(req.body.password) })
  } catch (e) {
    if (e.code === 11000) throw httpError(409, 'An account with this email already exists. Please sign in.')
    throw e
  }
  const { welcomeCredits } = await getSettings()
  if (welcomeCredits > 0) {
    const { balance } = await addCredits(user._id, welcomeCredits, 'welcome', { note: 'Welcome credits' })
    user.credits = balance
  }
  res.status(201).json({ token: signToken(user), user: publicUser(user) })
})

authRoutes.post('/login', loginLimit, async (req, res) => {
  const email = str(req.body?.email, 120).toLowerCase()
  const password = typeof req.body?.password === 'string' ? req.body.password : ''
  const user = await User.findOne({ email }).select('+passwordHash')
  const ok = await checkPassword(password, user?.passwordHash)
  if (!user || !ok) throw httpError(401, 'Email or password is incorrect')
  if (user.status !== 'active') throw httpError(403, 'This account is suspended. Contact support.', 'ACCOUNT_SUSPENDED')
  // The admin panel asks for admin accounts only; the app accepts organisations only.
  const want = req.body?.as
  if (want === 'admin' && !['admin', 'super_admin'].includes(user.role)) throw httpError(403, 'This account is not an admin account.')
  if (want === 'org' && user.role !== 'org') throw httpError(403, 'Admin accounts sign in on the Admin Panel, not in the app.')
  user.lastLoginAt = new Date()
  await user.save()
  res.json({ token: signToken(user), user: publicUser(user) })
})

authRoutes.get('/me', requireUser(), async (req, res) => {
  res.json({ user: publicUser(req.user) })
})

authRoutes.put('/me', requireUser(), async (req, res) => {
  const u = req.user
  if (req.body?.name !== undefined) {
    const name = str(req.body.name, 80)
    if (name.length < 2) throw httpError(400, 'Please enter your name')
    u.name = name
  }
  if (req.body?.orgName !== undefined && u.role === 'org') {
    const orgName = str(req.body.orgName, 100)
    if (orgName.length < 2) throw httpError(400, 'Please enter your organisation name')
    u.orgName = orgName
  }
  if (req.body?.phone !== undefined) u.phone = str(req.body.phone, 20)
  await u.save()
  res.json({ user: publicUser(u) })
})

authRoutes.post('/change-password', requireUser(), rateLimit({ windowMs: 15 * 60_000, max: 8 }), async (req, res) => {
  const user = await User.findById(req.user._id).select('+passwordHash')
  if (!(await checkPassword(String(req.body?.currentPassword || ''), user.passwordHash))) throw httpError(400, 'Current password is incorrect')
  validatePassword(req.body?.newPassword)
  user.passwordHash = await hashPassword(req.body.newPassword)
  user.tokenVersion = (user.tokenVersion || 0) + 1 // signs out every other device
  await user.save()
  res.json({ ok: true, token: signToken(user) })
})

authRoutes.post('/logout-all', requireUser(), async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } })
  res.json({ ok: true })
})

/* ====================================================================================================
 * Routes: /api/products   (was src/routes/products.js)
 * ==================================================================================================== */

const MAX_IMAGE = 6 * 1024 * 1024
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE, files: 1, fields: 20 },
}).single('image')

// multer errors → clear messages
const withUpload = (req, res, next) => imageUpload(req, res, err => {
  if (!err) return next()
  if (err.code === 'LIMIT_FILE_SIZE') return next(httpError(413, 'Image is too large (max 6 MB)'))
  next(httpError(400, 'Could not read the uploaded image'))
})

async function saveImage(file, owner) {
  if (!file) return null
  const mime = sniffImage(file.buffer)
  if (!mime) throw httpError(400, 'Please upload a JPEG, PNG or WebP photo')
  return Image.create({ data: file.buffer, mime, size: file.size, owner })
}

// Shared field parsing for org and admin garment forms.
function productFields(body, { partial = false } = {}) {
  const out = {}
  const has = k => body[k] !== undefined
  if (!partial || has('name')) {
    const name = str(body.name, 80)
    if (name.length < 2) throw httpError(400, 'Garment name is required')
    out.name = name
  }
  if (has('brand')) out.brand = str(body.brand, 60)
  if (has('category')) {
    if (!CATEGORIES.includes(body.category)) throw httpError(400, `Category must be one of: ${CATEGORIES.join(', ')}`)
    out.category = body.category
  }
  if (has('type')) out.type = str(body.type, 80) || 'garment'
  if (has('price')) {
    const price = Number(body.price)
    if (!Number.isFinite(price) || price < 0 || price > 10_000_000) throw httpError(400, 'Price must be a positive number')
    out.price = Math.round(price)
  }
  if (has('color')) {
    if (!/^#[0-9a-fA-F]{6}$/.test(String(body.color))) throw httpError(400, 'Colour must look like #112233')
    out.color = body.color
  }
  if (has('tag')) out.tag = str(body.tag, 20)
  if (has('fullOutfit')) out.fullOutfit = body.fullOutfit === true || body.fullOutfit === 'true'
  if (has('status')) {
    if (!['active', 'hidden'].includes(body.status)) throw httpError(400, 'Status must be active or hidden')
    out.status = body.status
  }
  return out
}

const productRoutes = Router()

// Guest mode: the public demo catalogue.
productRoutes.get('/public', async (_req, res) => {
  const items = await Product.find({ org: null, status: 'active' }).sort({ createdAt: 1 }).lean()
  res.set('Cache-Control', 'public, max-age=60')
  res.json({ products: items.map(productJson), categories: CATEGORIES })
})

// Organisation catalogue (only ever the signed-in organisation's own items).
productRoutes.get('/', requireOrg, async (req, res) => {
  const filter = { org: req.user._id }
  if (req.query.status === 'active') filter.status = 'active'
  const items = await Product.find(filter).sort({ createdAt: -1 }).limit(500).lean()
  res.json({ products: items.map(productJson), categories: CATEGORIES })
})

productRoutes.post('/', requireOrg, withUpload, async (req, res) => {
  if (!req.file) throw httpError(400, 'Please add a photo of the garment')
  const fields = productFields(req.body || {})
  const count = await Product.countDocuments({ org: req.user._id })
  if (count >= 500) throw httpError(400, 'You have reached the limit of 500 garments')
  const img = await saveImage(req.file, req.user._id)
  const p = await Product.create({ ...fields, org: req.user._id, image: img._id })
  res.status(201).json({ product: productJson(p) })
})

productRoutes.put('/:id', requireOrg, withUpload, async (req, res) => {
  const p = await Product.findOne({ _id: assertId(req.params.id), org: req.user._id })
  if (!p) throw httpError(404, 'Garment not found')
  Object.assign(p, productFields(req.body || {}, { partial: true }))
  if (req.file) {
    const img = await saveImage(req.file, req.user._id)
    const old = p.image
    p.image = img._id
    p.imageUrl = ''
    if (old) await Image.deleteOne({ _id: old })
  }
  await p.save()
  res.json({ product: productJson(p) })
})

productRoutes.delete('/:id', requireOrg, async (req, res) => {
  const p = await Product.findOneAndDelete({ _id: assertId(req.params.id), org: req.user._id })
  if (!p) throw httpError(404, 'Garment not found')
  if (p.image) await Image.deleteOne({ _id: p.image })
  res.json({ ok: true })
})

/* ====================================================================================================
 * Routes: /api/credits   (was src/routes/credits.js)
 * ==================================================================================================== */

const creditRoutes = Router()
creditRoutes.use(requireOrg)

creditRoutes.get('/', async (req, res) => {
  const [s, transactions, pending] = await Promise.all([
    getSettings(),
    Transaction.find({ org: req.user._id }).sort({ createdAt: -1 }).limit(50).lean(),
    CreditRequest.countDocuments({ org: req.user._id, status: 'pending' }),
  ])
  res.json({
    balance: req.user.credits,
    unlimited: !!req.user.unlimitedCredits,
    costs: { video: s.creditCostVideo, livePerHour: s.liveCreditsPerHour || 0, livePerMinute: s.liveCreditsPerHour ? +(s.liveCreditsPerHour / 60).toFixed(2) : 0 },
    payments: { enabled: paymentsReady(s), packs: s.payments?.packs || [] },
    pendingRequests: pending,
    transactions,
  })
})

creditRoutes.get('/requests', async (req, res) => {
  const requests = await CreditRequest.find({ org: req.user._id }).sort({ createdAt: -1 }).limit(50).lean()
  res.json({ requests })
})

creditRoutes.post('/requests', async (req, res) => {
  const amount = intIn(req.body?.amount, 1, 100000, 'Amount')
  const note = str(req.body?.note, 300)
  const pending = await CreditRequest.countDocuments({ org: req.user._id, status: 'pending' })
  if (pending >= 3) throw httpError(400, 'You already have 3 requests waiting. Please wait for the admin to review them.')
  const request = await CreditRequest.create({ org: req.user._id, amount, note })
  res.status(201).json({ request })
})

creditRoutes.delete('/requests/:id', async (req, res) => {
  const out = await CreditRequest.deleteOne({ _id: req.params.id, org: req.user._id, status: 'pending' }).catch(() => ({ deletedCount: 0 }))
  if (!out.deletedCount) throw httpError(404, 'Pending request not found')
  res.json({ ok: true })
})

/* ====================================================================================================
 * Routes: try-on jobs   (was src/routes/tryon.js)
 * ==================================================================================================== */

const tryonRoutes = Router()

const perMinute = rateLimit({ windowMs: 60_000, max: 6, key: req => req.user ? `u:${req.user._id}` : guestId(req), message: 'Please wait a few seconds between try-ons.' })

// Signed link for a result (lets the video player load it without auth headers). Valid 24 h.
function resultToken(jobId, exp = Date.now() + 24 * 3600_000) {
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

async function productFor(req, productId) {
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

tryonRoutes.post('/tryon/video', optionalUser, perMinute, withVideo, async (req, res) => {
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

tryonRoutes.get('/jobs/:id', optionalUser, async (req, res) => {
  const job = await ownedJob(req)
  const active = ['queued', 'starting_gpu', 'processing'].includes(job.status)
  let position
  if (active) position = await Job.countDocuments({ kind: 'video', status: { $in: ['queued', 'starting_gpu', 'processing'] }, createdAt: { $lt: job.createdAt } })
  res.set('Cache-Control', 'no-store')
  res.json({ job: jobJson(job), gpu: active ? await publicStatus() : undefined, position })
})

tryonRoutes.get('/jobs/:id/result', async (req, res) => {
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
tryonRoutes.get('/gpu/status', async (_req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json(await publicStatus())
})

// The app calls this when the live try-on screen opens, so the GPU warms up while the customer records.
tryonRoutes.post('/gpu/wake', optionalUser, rateLimit({ windowMs: 60_000, max: 6, key: req => `w:${req.user ? req.user._id : guestId(req)}` }), async (req, res) => {
  const s = await getSettings()
  if (!req.user && !s.guestEnabled) return res.json(await publicStatus())
  const status = await publicStatus()
  if (s.gpu.power !== 'off' && status.state !== 'unavailable') wake()
  res.json(status)
})

/* ====================================================================================================
 * Routes: live try-on sessions   (was src/routes/live.js)
 * ==================================================================================================== */

// Live try-on sessions: the phone streams its camera to a GPU and sees the try-on in real time.
//
//  1. POST /api/live            (app, signed in or guest) checks credits / guest quota, wakes the GPU
//                               and returns a session id + secret key. Nothing is charged yet.
//  2. The app opens  /live#s=<id>&k=<key>  (LIVE_PAGE below) in a WebView.
//  3. GET  /api/live/:id        the page polls: GPU state and ETA. Each poll keeps the GPU awake.
//  4. POST /api/live/:id/start  once a GPU is ready: charges the session and returns a signed
//                               wss:// address on that GPU, valid for `liveMinutes`.
//  5. POST /api/live/:id/end    the page closes the session (the GPU stops itself 2 min after the last one).
// The key (only its hash is stored) is what the page uses instead of the app's login token.

const liveRoutes = Router()

// GPU workers report their status here (no user login; the worker key is checked).
liveRoutes.post('/gpu/worker', async (req, res) => {
  const vastId = Number(req.body?.vast_id)
  const out = Number.isSafeInteger(vastId) && vastId > 0 ? await workerPush(vastId, req.get('x-worker-token'), req.body) : null
  if (!out) throw httpError(401, 'Unknown GPU or wrong key')
  res.json(out)
})

// Only these runtime files are served. The original checkpoint backup and setup scripts stay on the VPS.
const modelFiles = [
  { id: 'decoder-weights', path: 'drape36_decoder/drape36_decoder_weights.pth', bytes: 41011171 },
  { id: 'decoder', path: 'drape36_decoder/drape36_decoder.py', bytes: 26475 },
  { id: 'generator-config', path: 'weights/drape36_generator/config.json', bytes: 414 },
  { id: 'generator', path: 'weights/drape36_generator/model.safetensors', bytes: 5008066976 },
  { id: 'wan-config', path: 'weights/Wan2.2-TI2V-5B/config.json', bytes: 251 },
  { id: 'encoder', path: 'weights/Wan2.2-TI2V-5B/models_t5_umt5-xxl-enc-fp8.safetensors', bytes: 5686160368 },
  { id: 'vae', path: 'weights/Wan2.2-TI2V-5B/Wan2.2_VAE.pth', bytes: 2818839170 },
  { id: 'special-tokens', path: 'weights/Wan2.2-TI2V-5B/google/umt5-xxl/special_tokens_map.json', bytes: 6623 },
  { id: 'spiece', path: 'weights/Wan2.2-TI2V-5B/google/umt5-xxl/spiece.model', bytes: 4548313 },
  { id: 'tokenizer-config', path: 'weights/Wan2.2-TI2V-5B/google/umt5-xxl/tokenizer_config.json', bytes: 61728 },
  { id: 'tokenizer', path: 'weights/Wan2.2-TI2V-5B/google/umt5-xxl/tokenizer.json', bytes: 16837417 },
]

async function checkModelFile(file) {
  const path = join(config.modelDir, file.path)
  if (await realpath(path) !== path) throw new Error('unexpected symlink')
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size !== file.bytes) throw new Error(`expected ${file.bytes} bytes, found ${info.size}`)
  } finally {
    await handle.close()
  }
  return path
}

async function checkModelAccess() {
  const failures = []
  for (const file of modelFiles) {
    try {
      await checkModelFile(file)
    } catch (err) {
      failures.push(`${file.path}: ${err.code || err.message}`)
    }
  }
  if (failures.length) console.error(`[model] Cannot serve ${config.modelDir}: ${failures.join(', ')}`)
  else console.log(`[model] All ${modelFiles.length} runtime files readable in ${config.modelDir}`)
  return failures.length === 0
}

/* ---------- Cloudflare R2 copy of the model ----------
 * Downloads from R2 are free and far faster than one VPS. The bucket stays private: each GPU gets
 * AWS SigV4 presigned GET links that expire after an hour. Upload once on the VPS with
 *   node server.js upload-model-r2        (skips files already there with the right size)
 *   node server.js check-r2               (HEAD every file through a signed link)
 */
const r2Ready = () => { const r = config.r2; return !!(r.account && r.keyId && r.secret && r.bucket && /^[a-f0-9]{32}$/.test(r.account)) }
const rfc3986 = v => encodeURIComponent(v).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
// Generic SigV4 query signing (also checked in the tests against AWS's published example).
function presignV4({ method = 'GET', host, path, region, service = 's3', keyId, secret, expires = 3600, query = {}, now = new Date() }) {
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const date = amzDate.slice(0, 8)
  const scope = `${date}/${region}/${service}/aws4_request`
  const params = {
    ...query,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${keyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host',
  }
  const qs = Object.keys(params).sort().map(k => `${rfc3986(k)}=${rfc3986(params[k])}`).join('&')
  const canonical = [method, path, qs, `host:${host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, crypto.createHash('sha256').update(canonical).digest('hex')].join('\n')
  const h = (k, v) => crypto.createHmac('sha256', k).update(v).digest()
  const kSign = h(h(h(h(`AWS4${secret}`, date), region), service), 'aws4_request')
  return `https://${host}${path}?${qs}&X-Amz-Signature=${crypto.createHmac('sha256', kSign).update(toSign).digest('hex')}`
}
function r2Url(key, { method = 'GET', query = {}, expires = 3600 } = {}) {
  const r = config.r2
  const path = '/' + [r.bucket, ...`${r.prefix}${key}`.split('/')].map(rfc3986).join('/')
  return presignV4({ method, host: `${r.account}.r2.cloudflarestorage.com`, path, region: 'auto', keyId: r.keyId, secret: r.secret, expires, query })
}
async function r2Size(key) {
  const r = await fetch(r2Url(key, { method: 'HEAD', expires: 300 }), { method: 'HEAD' })
  if (r.status === 404) return -1
  if (!r.ok) throw new Error(`R2 HEAD ${key}: HTTP ${r.status}`)
  return Number(r.headers.get('content-length'))
}
async function checkR2() {
  if (!r2Ready()) { console.error('[r2] Not configured: set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET'); return false }
  let ok = true
  for (const file of modelFiles) {
    const size = await r2Size(file.path).catch(e => { console.error(`[r2] ${e.message}`); return -2 })
    if (size !== file.bytes) { ok = false; console.error(`[r2] ${file.path}: ${size === -1 ? 'missing' : size === -2 ? 'error' : `${size} bytes, expected ${file.bytes}`}`) }
  }
  console.log(ok ? `[r2] All ${modelFiles.length} model files in R2 bucket ${config.r2.bucket}` : '[r2] R2 copy incomplete: GPUs download from the VPS')
  return ok
}
// Multipart upload (parts of 32 MB, 4 at a time); files already in R2 with the right size are skipped.
async function uploadModelR2() {
  if (!r2Ready()) { console.error('[r2] Not configured: set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET in .env'); return false }
  const PART = 32 * 1024 * 1024
  for (const file of modelFiles) {
    const local = await checkModelFile(file)
    if (await r2Size(file.path) === file.bytes) { console.log(`[r2] ${file.path}: already uploaded`); continue }
    const t0 = Date.now()
    const handle = await open(local, 'r')
    try {
      const init = await fetch(r2Url(file.path, { method: 'POST', query: { uploads: '' } }), { method: 'POST' })
      const initXml = await init.text()
      const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(initXml)?.[1]
      if (!init.ok || !uploadId) throw new Error(`R2 could not start the upload of ${file.path}: HTTP ${init.status}`)
      const parts = Math.ceil(file.bytes / PART)
      const etags = new Array(parts)
      let next = 0
      const worker = async () => {
        for (let i = next++; i < parts; i = next++) {
          const len = Math.min(PART, file.bytes - i * PART)
          const buf = Buffer.alloc(len)
          await handle.read(buf, 0, len, i * PART)
          for (let attempt = 1; ; attempt++) {
            const r = await fetch(r2Url(file.path, { method: 'PUT', query: { partNumber: String(i + 1), uploadId } }), { method: 'PUT', body: buf }).catch(e => ({ ok: false, status: e.message }))
            if (r.ok) { etags[i] = r.headers.get('etag'); break }
            if (attempt >= 5) throw new Error(`R2 part ${i + 1} of ${file.path} failed: ${r.status}`)
            await sleep(attempt * 2000)
          }
          process.stdout.write(`\r[r2] ${file.path}: ${etags.filter(Boolean).length}/${parts} parts`)
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      const body = `<CompleteMultipartUpload>${etags.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${e}</ETag></Part>`).join('')}</CompleteMultipartUpload>`
      const done = await fetch(r2Url(file.path, { method: 'POST', query: { uploadId } }), { method: 'POST', body, headers: { 'Content-Type': 'application/xml' } })
      if (!done.ok) throw new Error(`R2 could not finish ${file.path}: HTTP ${done.status} ${(await done.text()).slice(0, 200)}`)
    } finally {
      await handle.close()
    }
    const secs = Math.max(1, Math.round((Date.now() - t0) / 1000))
    console.log(`\n[r2] ${file.path}: uploaded in ${secs}s (${Math.round(file.bytes / secs / 1048576)} MB/s)`)
  }
  return checkR2()
}
// Whether the R2 copy is complete: checked at start and then at most every 10 minutes.
let r2State = { at: 0, ok: false }
async function r2Usable() {
  if (!r2Ready()) return false
  if (Date.now() - r2State.at < 10 * 60_000) return r2State.ok
  r2State = { at: Date.now(), ok: await checkR2().catch(() => false) }
  return r2State.ok
}

liveRoutes.use('/gpu/model-files', async (req, res, next) => {
  const vastId = Number(req.get('x-vast-id'))
  const srv = Number.isSafeInteger(vastId) && vastId > 0 ? await workerByKey(vastId, req.get('x-worker-token')) : null
  if (!srv || !srv.enabled) throw httpError(401, 'Unknown GPU or wrong key')
  res.set('Cache-Control', 'private, no-store')
  next()
})

liveRoutes.get('/gpu/model-files', async (_req, res) => {
  // R2 first (url: 1-hour signed link per file); the VPS files stay the fallback for every part.
  const r2 = await r2Usable()
  const vps = await checkModelAccess()
  if (!r2 && !vps) throw httpError(503, 'Model files unavailable (no R2 copy and the VPS files are missing). Check the server log.')
  res.json({ source: r2 ? 'r2' : 'vps', files: modelFiles.map(f => (r2 ? { ...f, url: r2Url(f.path) } : f)) })
})

liveRoutes.get('/gpu/model-files/:id', async (req, res, next) => {
  const file = modelFiles.find(f => f.id === req.params.id)
  if (!file) throw httpError(404, 'Unknown model file')
  const path = await checkModelFile(file).catch(() => {
    throw httpError(503, 'VPS model file unavailable')
  })
  // Express streams the file and handles Range requests for interrupted multi-GB transfers.
  res.sendFile(path, { cacheControl: false, acceptRanges: true }, err => {
    if (err && !res.headersSent) next(err) // a GPU that drops a multi-GB download mid-file is not a server error
  })
})

// Legacy Drive endpoint for older workers. Current workers use only the VPS model files above.
liveRoutes.post('/gpu/model-source', rateLimit({ windowMs: 60_000, max: 6 }), async (req, res) => {
  const vastId = Number(req.body?.vast_id)
  const srv = Number.isSafeInteger(vastId) && vastId > 0 ? await workerByKey(vastId, req.get('x-worker-token')) : null
  if (!srv) throw httpError(401, 'Unknown GPU or wrong key')
  if (!driveEnabled()) throw httpError(404, 'No Drive model copy configured', 'NO_DRIVE')
  try {
    const { token, expiresAt } = await driveAccessToken()
    res.json({ kind: 'gdrive', folder_id: config.driveFolderId, access_token: token, expiry: new Date(expiresAt).toISOString() })
  } catch (e) {
    console.error('[drive] token failed:', e.message)
    throw httpError(502, 'Could not get a Drive token', 'DRIVE_FAILED')
  }
})
// sha(): see the live video relay

// wss token the GPU worker checks: <sessionId>.<expiry unix s>.<HMAC with WORKER_TOKEN>
function streamToken(sessionId, exp, key = config.workerToken) {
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

liveRoutes.post('/live', optionalUser, rateLimit({ windowMs: 60_000, max: 6, key: req => (req.user ? `l:${req.user._id}` : `l:${guestId(req)}`), message: 'Please wait a few seconds between try-ons.' }), async (req, res) => {
  if (req.user && req.user.role !== 'org') throw httpError(403, 'Admin accounts cannot run try-ons.')
  const s = await getSettings()
  if (!req.user && !s.guestEnabled) throw httpError(403, 'Guest try-on is turned off. Please sign in with your organisation.', 'GUEST_DISABLED')
  if (s.gpu.power === 'off') throw httpError(503, 'Live try-on is switched off right now. Please try again during shop hours.', 'GPU_OFF')
  const status = await publicStatus()
  if (status.state === 'unavailable') throw httpError(503, 'Live try-on is not available right now. Please try again later.', 'GPU_UNAVAILABLE')
  const product = await productFor(req, req.body?.productId)

  const guest = req.user ? '' : guestId(req)
  const charged = req.user && !req.user.unlimitedCredits
  const rate = charged ? s.liveCreditsPerHour || 0 : 0
  const cost = charged && !rate ? s.creditCostVideo : 0
  const need = rate ? liveDue(1, rate) : cost
  if (req.user && (req.user.credits || 0) < need) {
    throw httpError(402, rate
      ? `Not enough credits. Live try-on costs ${rate} credits per hour (${need} for the first minute). Buy credits in the app.`
      : `Not enough credits. A live try-on needs ${cost} credit${cost > 1 ? 's' : ''}. Request more from Credits.`, 'INSUFFICIENT_CREDITS')
  }
  if (!req.user) {
    if (s.guestDailyLimit <= 0) throw httpError(403, 'Guest try-on is turned off. Please sign in with your organisation.', 'GUEST_DISABLED')
    if (await guestUsage(guest) >= s.guestDailyLimit) throw httpError(429, `Guest limit reached (${s.guestDailyLimit} try-ons per day). Ask the shop to sign in for more.`, 'GUEST_LIMIT')
  }

  const key = crypto.randomBytes(24).toString('base64url')
  const job = await Job.create({
    org: req.user?._id || null, guestId: guest, kind: 'live', product: product._id, productName: product.name,
    status: 'queued', cost, ratePerHour: rate, liveKeyHash: sha(key), lastPingAt: new Date(),
  })
  wake()
  res.status(201).json({
    session: { id: job._id, key, path: `/live#s=${job._id}&k=${key}`, minutes: s.liveMinutes, cost, ratePerHour: rate },
    gpu: status,
  })
})

liveRoutes.get('/live/:id', async (req, res) => {
  const job = await session(req, { withProduct: true })
  const s = await getSettings()
  if (['queued', 'processing'].includes(job.status)) {
    job.lastPingAt = new Date()
    await Job.updateOne({ _id: job._id }, { lastPingAt: job.lastPingAt })
    touch()
    if (job.status === 'processing') await billLive(job, { minutes: s.liveMinutes })
  }
  const server = job.status === 'queued' ? await liveServer(job) : null
  res.set('Cache-Control', 'no-store')
  res.json({
    status: job.status,
    ready: !!server,
    gpu: await publicStatus(),
    product: { name: job.productName, brand: job.product?.brand || '' },
    minutes: s.liveMinutes,
    endsAt: job.startedAt ? endsAt(job, s.liveMinutes) : null,
    secondsLeft: job.startedAt ? Math.max(0, Math.round((endsAt(job, s.liveMinutes) - Date.now()) / 1000)) : null,
    error: job.error || '',
    ...(job.ratePerHour ? { charged: job.cost || 0, ratePerHour: job.ratePerHour } : {}),
    ...(job.balance !== undefined ? { balance: job.balance } : {}),
  })
})

liveRoutes.get('/live/:id/garment', async (req, res) => {
  const job = await session(req, { withProduct: true })
  if (!job.product) throw httpError(404, 'This garment was deleted.')
  const img = await loadGarmentImage(job.product)
  res.set({ 'Content-Type': img.mime, 'Cache-Control': 'private, max-age=600' })
  res.end(img.buffer)
})

// Garments the customer can switch to during the live view: the same shop's active garments (or the guest catalogue).
const garmentOf = (job, productId) => Product.findOne({ _id: assertId(productId, 'garment'), org: job.org || null, status: 'active' })

liveRoutes.get('/live/:id/garments', async (req, res) => {
  const job = await session(req)
  const items = await Product.find({ org: job.org || null, status: 'active' }).sort({ createdAt: -1 }).limit(60).select('name').lean()
  res.json({ current: job.product, garments: items.map(p => ({ _id: p._id, name: p.name })) })
})

liveRoutes.get('/live/:id/garments/:pid/image', async (req, res) => {
  const job = await session(req)
  const p = await garmentOf(job, req.params.pid).lean()
  if (!p) throw httpError(404, 'This garment is not available')
  const img = await loadGarmentImage(p)
  res.set({ 'Content-Type': img.mime, 'Cache-Control': 'private, max-age=600' })
  res.end(img.buffer)
})

// Switch the garment of a running session (no extra charge): the page then sends change_garment to the GPU.
liveRoutes.post('/live/:id/garment', rateLimit({ windowMs: 60_000, max: 20, key: req => `lg:${req.params.id}` }), async (req, res) => {
  const job = await session(req)
  if (!['queued', 'processing'].includes(job.status)) throw httpError(410, 'This live try-on has ended. Start a new one from the app.', 'LIVE_ENDED')
  const p = await garmentOf(job, req.body?.productId).lean()
  if (!p) throw httpError(404, 'This garment is not available')
  await Job.updateOne({ _id: job._id }, { product: p._id, productName: p.name })
  touch()
  res.json({ name: p.name, prompt: buildVideoPrompt(p) })
})

liveRoutes.post('/live/:id/start', rateLimit({ windowMs: 60_000, max: 10, key: req => `ls:${req.params.id}` }), async (req, res) => {
  const job = await session(req, { withProduct: true })
  const s = await getSettings()
  if (job.status === 'processing' && endsAt(job, s.liveMinutes) <= new Date()) throw httpError(410, 'This live try-on has ended. Start a new one from the app.', 'LIVE_ENDED')
  if (!['queued', 'processing'].includes(job.status)) throw httpError(410, 'This live try-on has ended. Start a new one from the app.', 'LIVE_ENDED')
  if (!job.product) throw httpError(404, 'This garment was deleted.')
  const server = await liveServer(job)
  if (!server) throw httpError(409, 'All GPUs are busy or starting. Please wait a moment.', 'GPU_NOT_READY')

  let balance
  let guest
  if (job.status === 'queued') { // first start: flat price charged once, or the first minute (a reconnect is free)
    if (job.org && !job.ratePerHour) balance = (await debitCredits(job.org, job.cost, 'tryon_live', String(job._id))).balance
    if (job.org && job.ratePerHour) {
      const fresh = await User.findById(job.org).select('credits').lean()
      if ((fresh?.credits || 0) < liveDue(1, job.ratePerHour)) throw httpError(402, 'Not enough credits for live try-on. Buy credits in the app.', 'INSUFFICIENT_CREDITS')
    }
    if (!job.org) guest = await useGuestQuota(job.guestId, s.guestDailyLimit)
    const now = new Date()
    const claimed = await Job.updateOne({ _id: job._id, status: 'queued' }, { status: 'processing', startedAt: now, gpuServer: server._id, lastPingAt: now })
    if (!claimed.modifiedCount) throw httpError(409, 'This session was started on another screen.')
    Object.assign(job, { startedAt: now, lastPingAt: now, status: 'processing' })
    if (job.ratePerHour) {
      if (!(await billLive(job, { minutes: s.liveMinutes }))) throw httpError(402, 'Your credits ran out. Buy credits in the app.', 'INSUFFICIENT_CREDITS')
      balance = job.balance
    }
  }
  touch()
  const end = endsAt(job, s.liveMinutes)
  const token = streamToken(String(job._id), Math.floor(end.getTime() / 1000), workerKey(server))
  const via = s.gpu.streamVia || 'auto'
  const canRelay = !!(server.publicIp && server.workerPort)
  const useRelay = canRelay && (via === 'relay' || !server.liveUrl)
  if (!useRelay && !server.liveUrl) throw httpError(409, 'The GPU is still starting. Please wait a moment.', 'GPU_NOT_READY')
  const proto = req.secure || req.get('x-forwarded-proto') === 'https' ? 'wss' : 'ws'
  // WebRTC (H.264 both ways through our TURN relay) when it is set up; the page falls back to `ws` if it fails.
  const rtc = turnEnabled() && canRelay && (via === 'auto' || via === 'webrtc')
    ? { iceServers: iceServers(`p${job._id}`, Math.max(600, Math.ceil((end.getTime() - Date.now()) / 1000) + 300)) }
    : null
  res.json({
    via: useRelay ? 'relay' : 'tunnel',
    ...(rtc ? { rtc } : {}),
    ws: useRelay
      ? `${proto}://${req.get('host')}/api/live/${job._id}/ws?k=${encodeURIComponent(String(req.query.k || req.get('x-live-key') || ''))}`
      : `${server.liveUrl.replace(/^https:/, 'wss:')}/ws?t=${encodeURIComponent(token)}`,
    endsAt: end,
    secondsLeft: Math.max(0, Math.round((end - Date.now()) / 1000)), // the page counts down on its own clock from this
    prompt: buildVideoPrompt(job.product),
    ...(balance !== undefined ? { balance } : {}),
    ...(guest ? { guest } : {}),
  })
})

// WebRTC handshake for a started session: the page's SDP offer goes to the GPU worker, its answer comes back.
// The GPU address and the worker key stay on the server; the worker checks the signed session token.
liveRoutes.post('/live/:id/rtc', rateLimit({ windowMs: 60_000, max: 12, key: req => `lr:${req.params.id}` }), async (req, res) => {
  const job = await session(req)
  const s = await getSettings()
  if (!turnEnabled()) throw httpError(404, 'WebRTC is not set up', 'RTC_OFF')
  if (job.status !== 'processing' || !job.startedAt) throw httpError(409, 'Start the session first.')
  const end = endsAt(job, s.liveMinutes)
  if (end <= new Date()) throw httpError(410, 'This live try-on has ended. Start a new one from the app.', 'LIVE_ENDED')
  const sdp = String(req.body?.sdp || '')
  if (req.body?.type !== 'offer' || sdp.length < 50 || sdp.length > 20000) throw httpError(400, 'Bad offer')
  const server = await liveServer(job)
  if (!server?.publicIp || !server?.workerPort) throw httpError(409, 'The GPU is still starting. Please wait a moment.', 'GPU_NOT_READY')
  touch()
  let answer
  try {
    answer = await workerRtcOffer(server, {
      t: streamToken(String(job._id), Math.floor(end.getTime() / 1000), workerKey(server)),
      sdp, type: 'offer',
      ice_servers: iceServers(`g${job._id}`, Math.ceil((end.getTime() - Date.now()) / 1000) + 300),
    })
  } catch (e) {
    throw httpError(e.status === 404 ? 404 : 502, 'The GPU could not open a WebRTC stream.', 'RTC_FAILED')
  }
  res.json({ sdp: String(answer.sdp || ''), type: 'answer' })
})

liveRoutes.post('/live/:id/end', async (req, res) => {
  const job = await session(req)
  if (job.status === 'processing' && job.ratePerHour) await billLive(job, { minutes: (await getSettings()).liveMinutes })
  if (job.status === 'processing') {
    await Job.updateOne({ _id: job._id, status: 'processing' }, { status: 'done', finishedAt: new Date(), ms: Date.now() - new Date(job.startedAt).getTime() })
  } else if (job.status === 'queued') {
    await Job.updateOne({ _id: job._id, status: 'queued' }, { status: 'failed', finishedAt: new Date(), error: 'Closed before the GPU was ready' })
  }
  res.json({ ok: true })
})

/* ====================================================================================================
 * Payments: shops buy credits with Cashfree (1 credit = Rs 1)
 *  1. POST /api/payments/orders  (app) creates a Cashfree order for one of the packs, returns a checkout link
 *  2. /pay#s=<session>           runs Cashfree's checkout (UPI, cards, net banking)
 *  3. /pay/done, the webhook and GET /api/payments/orders/:id all ask Cashfree for the order; a PAID order adds
 *     its credits once (claimed atomically).
 * ==================================================================================================== */

// AES-256-GCM for keys stored in the database, keyed from JWT_SECRET (rotating it means entering the key again).
const sealKey = () => crypto.createHash('sha256').update(`drape-settings:${config.jwtSecret}`).digest()
function seal(text) {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', sealKey(), iv)
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()])
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.')
}
function unseal(blob) {
  try {
    const [v, iv, tag, enc] = String(blob).split('.')
    if (v !== 'v1') return ''
    const d = crypto.createDecipheriv('aes-256-gcm', sealKey(), Buffer.from(iv, 'base64url'))
    d.setAuthTag(Buffer.from(tag, 'base64url'))
    return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8')
  } catch { return '' }
}

const paymentsReady = s => !!(s.payments?.enabled && s.payments.appId && s.payments.secretEnc)
const CF_BASE = { sandbox: 'https://sandbox.cashfree.com/pg', production: 'https://api.cashfree.com/pg' }
let cashfreeFetch = (...a) => fetch(...a)
function setCashfreeFetch(fn) { cashfreeFetch = fn || ((...a) => fetch(...a)) } // tests only

async function cashfree(s, method, path, body) {
  const pay = s.payments || {}
  const secret = unseal(pay.secretEnc || '')
  if (!pay.appId || !secret) throw httpError(503, 'Payments are not set up yet.', 'PAYMENTS_OFF')
  let r
  try {
    r = await cashfreeFetch(`${CF_BASE[pay.mode] || CF_BASE.sandbox}${path}`, {
      method,
      headers: { 'x-client-id': pay.appId, 'x-client-secret': secret, 'x-api-version': '2023-08-01', Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    throw httpError(502, 'Could not reach Cashfree. Please try again.', 'CASHFREE_DOWN')
  }
  const j = await r.json().catch(() => ({}))
  if (!r.ok) {
    console.error('[cashfree]', method, path.split('?')[0], r.status, j.message || '')
    throw Object.assign(httpError(r.status === 401 ? 502 : r.status === 404 ? 404 : 502, r.status === 401 ? 'Cashfree keys are wrong (check the App ID, secret key and mode).' : `Cashfree: ${j.message || `HTTP ${r.status}`}`, 'CASHFREE_ERROR'), { cfStatus: r.status })
  }
  return j
}

// Ask Cashfree for the order; a paid one adds its credits exactly once.
async function verifyPayment(pay) {
  if (pay.credited || pay.status === 'expired') return pay
  const s = await getSettings()
  const o = await cashfree(s, 'GET', `/orders/${encodeURIComponent(pay.orderId)}`)
  if (o.order_status === 'PAID') {
    if (Math.round(Number(o.order_amount) * 100) !== Math.round(pay.amount * 100)) {
      await Payment.updateOne({ _id: pay._id }, { status: 'failed', error: `Amount mismatch: paid ${o.order_amount}` })
      pay.status = 'failed'
      return pay
    }
    const won = await Payment.findOneAndUpdate({ _id: pay._id, credited: false }, { $set: { credited: true, status: 'paid', paidAt: new Date() } }, { new: true })
    if (won) {
      try {
        await addCredits(pay.org, pay.credits, 'purchase', { ref: pay.orderId, note: `Paid ₹${pay.amount} online` })
      } catch (e) {
        await Payment.updateOne({ _id: pay._id }, { credited: false, error: e.message }) // retried on the next check
        throw e
      }
      console.log(`[pay] ${pay.orderId} paid ₹${pay.amount}: ${pay.credits} credits added`)
    }
    Object.assign(pay, { status: 'paid', credited: true })
  } else if (['EXPIRED', 'TERMINATED'].includes(o.order_status)) {
    await Payment.updateOne({ _id: pay._id, credited: false }, { status: 'expired' })
    pay.status = 'expired'
  }
  return pay
}

const paymentRoutes = Router()

// Cashfree calls this after a payment. The signature is checked, then the order is asked for again anyway.
paymentRoutes.post('/cashfree/webhook', async (req, res) => {
  const s = await getSettings()
  const secret = unseal(s.payments?.secretEnc || '')
  const ts = String(req.get('x-webhook-timestamp') || '')
  const sig = String(req.get('x-webhook-signature') || '')
  const expect = secret && req.rawBody ? crypto.createHmac('sha256', secret).update(ts + req.rawBody).digest('base64') : ''
  const ok = expect && sig.length === expect.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))
  if (!ok) throw httpError(401, 'Bad signature')
  const orderId = String(req.body?.data?.order?.order_id || '')
  const pay = /^drp_[a-f0-9]{24}$/.test(orderId) ? await Payment.findOne({ orderId }) : null
  if (pay) await verifyPayment(pay)
  res.json({ ok: true })
})

paymentRoutes.use(requireOrg)

paymentRoutes.post('/orders', rateLimit({ windowMs: 60_000, max: 6, key: req => `pay:${req.user._id}`, message: 'Please wait a moment before trying again.' }), async (req, res) => {
  const s = await getSettings({ fresh: true })
  if (!paymentsReady(s)) throw httpError(503, 'Online payment is not available yet. Ask the TryonInteraktv admin to add credits.', 'PAYMENTS_OFF')
  const amount = Number(req.body?.amount)
  if (!(s.payments.packs || []).includes(amount)) throw httpError(400, 'Choose one of the credit packs')
  let phone = String(req.body?.phone ?? req.user.phone ?? '').replace(/[\s-]/g, '').replace(/^(\+91|91(?=\d{10}$)|0(?=\d{10}$))/, '')
  if (!/^[6-9]\d{9}$/.test(phone)) throw httpError(400, 'Enter a 10-digit mobile number for the payment receipt', 'PHONE_NEEDED')
  if (phone !== req.user.phone) await User.updateOne({ _id: req.user._id }, { phone })
  const base = config.publicUrl || `${req.protocol}://${req.get('host')}`
  const pay = new Payment({ org: req.user._id, amount, credits: amount, mode: s.payments.mode })
  pay.orderId = `drp_${pay._id}`
  await pay.save()
  let o
  try {
    o = await cashfree(s, 'POST', '/orders', {
      order_id: pay.orderId,
      order_amount: amount,
      order_currency: 'INR',
      customer_details: { customer_id: `org_${req.user._id}`, customer_phone: phone, customer_email: req.user.email, customer_name: (req.user.orgName || req.user.name || 'TryonInteraktv shop').slice(0, 60) },
      order_meta: { return_url: `${base}/pay/done?order_id={order_id}`, ...(base.startsWith('https://') ? { notify_url: `${base}/api/payments/cashfree/webhook` } : {}) },
      order_note: `${amount} TryonInteraktv credits`,
    })
  } catch (e) {
    await Payment.updateOne({ _id: pay._id }, { status: 'failed', error: e.message.slice(0, 300) })
    throw e
  }
  await Payment.updateOne({ _id: pay._id }, { cfOrderId: String(o.cf_order_id || '') })
  res.status(201).json({
    orderId: pay.orderId, amount, credits: amount,
    payUrl: `${base}/pay#s=${encodeURIComponent(o.payment_session_id)}&o=${pay.orderId}`,
  })
})

paymentRoutes.get('/orders/:orderId', async (req, res) => {
  const pay = await Payment.findOne({ orderId: String(req.params.orderId), org: req.user._id })
  if (!pay) throw httpError(404, 'Payment not found')
  await verifyPayment(pay).catch(e => console.error('[pay] verify', e.message))
  const user = await User.findById(req.user._id).select('credits').lean()
  res.json({ orderId: pay.orderId, status: pay.status, amount: pay.amount, credits: pay.credits, balance: user?.credits ?? 0 })
})

paymentRoutes.get('/', async (req, res) => {
  const payments = await Payment.find({ org: req.user._id }).sort({ createdAt: -1 }).limit(20).select('orderId amount credits status createdAt paidAt').lean()
  res.json({ payments })
})

const PAY_PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TryonInteraktv · Buy credits</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Lato:wght@400;700;900&display=swap">
<style>body{margin:0;font-family:Lato,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f5f5f6;color:#0a0a0a;display:flex;min-height:100vh;align-items:center;justify-content:center}
.c{background:#fff;border-radius:20px;padding:28px 24px;max-width:340px;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,.06)}
.s{width:28px;height:28px;border:3px solid #e4e4e7;border-top-color:#0a0a0a;border-radius:50%;margin:0 auto 16px;animation:r 1s linear infinite}@keyframes r{to{transform:rotate(360deg)}}
p{color:#71717a;font-size:14px;line-height:1.5}</style>
<script src="https://sdk.cashfree.com/js/v3/cashfree.js"></script></head>
<body><div class="c"><div class="s" id="sp"></div><h3 id="t">Opening secure payment…</h3><p id="m">Powered by Cashfree. Pay with UPI, card or net banking.</p></div>
<script>
const h = new URLSearchParams(location.hash.slice(1)); const sid = h.get('s')
const say = (t, m) => { document.getElementById('sp').style.display = 'none'; document.getElementById('t').textContent = t; document.getElementById('m').textContent = m }
if (!sid) say('Payment link is incomplete', 'Start the payment again from the TryonInteraktv app.')
else if (!window.Cashfree) say('Could not load Cashfree', 'Check your internet connection and try again.')
else Cashfree({ mode: '__MODE__' }).checkout({ paymentSessionId: sid, redirectTarget: '_self' }).then(r => { if (r && r.error) say('Payment did not open', r.error.message || 'Please try again from the app.') })
</script></body></html>`

function payDonePage(state, pay) {
  const esc = t => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch])
  const [title, text] = state === 'paid'
    ? ['Payment successful', `${pay.credits} credits were added to your shop. Go back to the TryonInteraktv app.`]
    : state === 'created'
      ? ['Payment not finished', 'If money was taken, the credits are added within a few minutes. Otherwise try again from the app.']
      : ['Payment failed', 'No credits were added. Please try again from the TryonInteraktv app.']
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TryonInteraktv · ${esc(title)}</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Lato:wght@400;700;900&display=swap">
<style>body{margin:0;font-family:Lato,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f5f5f6;color:#0a0a0a;display:flex;min-height:100vh;align-items:center;justify-content:center}
.c{background:#fff;border-radius:20px;padding:28px 24px;max-width:340px;text-align:center}p{color:#71717a;font-size:14px;line-height:1.5}
a{display:inline-block;margin-top:10px;background:#0a0a0a;color:#fff;text-decoration:none;padding:12px 22px;border-radius:12px;font-weight:600}</style></head>
<body><div class="c"><h2>${state === 'paid' ? '✓ ' : ''}${esc(title)}</h2><p>${esc(text)}</p><a href="drape://credits">Back to TryonInteraktv</a></div></body></html>`
}

/* ====================================================================================================
 * Routes: /api/admin   (was src/routes/admin.js)
 * ==================================================================================================== */

const adminRoutes = Router()
adminRoutes.use(requireAdmin)

const isSuper = u => u.role === 'super_admin'
const DAY = 86400_000

/* ---------- dashboard ---------- */
adminRoutes.get('/stats', async (_req, res) => {
  const now = Date.now()
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1)
  const lastMonthStart = new Date(monthStart.getFullYear(), monthStart.getMonth() - 1, 1)
  const weekAgo = new Date(now - 6 * DAY)
  weekAgo.setHours(0, 0, 0, 0)

  const [roles, orgsActive, orgsSuspended, products, pendingRequests, jobsThisMonth, jobsLastMonth, creditsUsed, creditsUsedLast, creditsIssued, weekly, kinds, newThisMonth, gpu, gpuServers] = await Promise.all([
    User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
    User.countDocuments({ role: 'org', status: 'active' }),
    User.countDocuments({ role: 'org', status: 'suspended' }),
    Product.countDocuments({}),
    CreditRequest.countDocuments({ status: 'pending' }),
    Job.countDocuments({ status: 'done', createdAt: { $gte: monthStart } }),
    Job.countDocuments({ status: 'done', createdAt: { $gte: lastMonthStart, $lt: monthStart } }),
    Transaction.aggregate([{ $match: { kind: { $in: ['tryon_photo', 'tryon_video'] }, createdAt: { $gte: monthStart } } }, { $group: { _id: null, n: { $sum: '$delta' } } }]),
    Transaction.aggregate([{ $match: { kind: { $in: ['tryon_photo', 'tryon_video'] }, createdAt: { $gte: lastMonthStart, $lt: monthStart } } }, { $group: { _id: null, n: { $sum: '$delta' } } }]),
    Transaction.aggregate([{ $match: { kind: { $in: ['topup', 'welcome'] }, createdAt: { $gte: monthStart } } }, { $group: { _id: null, n: { $sum: '$delta' } } }]),
    Job.aggregate([
      { $match: { createdAt: { $gte: weekAgo } } },
      { $group: { _id: { d: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } }, k: '$kind', s: '$status' }, n: { $sum: 1 } } },
    ]),
    Job.aggregate([{ $match: { status: 'done' } }, { $group: { _id: '$kind', n: { $sum: 1 } } }]),
    User.countDocuments({ createdAt: { $gte: monthStart } }),
    publicStatus(),
    GpuServer.find({ lastStatus: { $ne: 'destroyed' } }).select('label vastId gpuName lastStatus intendedStatus healthy pricePerHour enabled').lean(),
  ])

  const pct = (a, b) => (b ? ((a - b) / b) * 100 : a ? 100 : 0)
  const days = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now - i * DAY)
    const key = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d)
    const row = { date: key, label: new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'Asia/Kolkata' }).format(d), tryons: 0, failed: 0 }
    for (const w of weekly.filter(x => x._id.d === key)) {
      if (w._id.s === 'failed') row.failed += w.n
      else row.tryons += w.n
    }
    days.push(row)
  }
  const used = -(creditsUsed[0]?.n || 0)
  const usedLast = -(creditsUsedLast[0]?.n || 0)
  res.json({
    users: { byRole: Object.fromEntries(roles.map(x => [x._id, x.count])), orgsActive, orgsSuspended, newThisMonth },
    products,
    pendingRequests,
    tryons: { thisMonth: jobsThisMonth, change: pct(jobsThisMonth, jobsLastMonth), byKind: Object.fromEntries(kinds.map(x => [x._id, x.n])) },
    credits: { usedThisMonth: used, change: pct(used, usedLast), issuedThisMonth: creditsIssued[0]?.n || 0 },
    weekly: days,
    gpu: { ...gpu, servers: gpuServers },
  })
})

adminRoutes.get('/todo', async (_req, res) => {
  const [requests, failedToday] = await Promise.all([
    CreditRequest.countDocuments({ status: 'pending' }),
    Job.countDocuments({ status: 'failed', createdAt: { $gte: new Date(Date.now() - DAY) } }),
  ])
  const items = [
    { key: 'requests', label: 'Credit requests waiting', count: requests, to: '/credit-requests' },
    { key: 'failed', label: 'Failed try-ons (24 h)', count: failedToday, to: '/jobs?status=failed' },
  ]
  res.json({ items, total: requests })
})

/* ---------- users ---------- */
adminRoutes.get('/users', async (req, res) => {
  const { limit, skip, page: p } = page(req)
  const filter = {}
  if (['org', 'admin', 'super_admin'].includes(req.query.role)) filter.role = req.query.role
  if (['active', 'suspended'].includes(req.query.status)) filter.status = req.query.status
  const q = str(req.query.q, 80)
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i')
    filter.$or = [{ name: rx }, { email: rx }, { orgName: rx }, { phone: rx }]
  }
  const [users, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    User.countDocuments(filter),
  ])
  const counts = await Product.aggregate([{ $match: { org: { $in: users.map(u => u._id) } } }, { $group: { _id: '$org', n: { $sum: 1 } } }])
  const byOrg = Object.fromEntries(counts.map(c => [String(c._id), c.n]))
  res.json({ users: users.map(u => ({ ...publicUser(u), lastLoginAt: u.lastLoginAt, products: byOrg[String(u._id)] || 0 })), total, page: p, limit })
})

adminRoutes.get('/users/:id', async (req, res) => {
  const u = await User.findById(assertId(req.params.id)).lean()
  if (!u) throw httpError(404, 'User not found')
  const [products, transactions, requests, jobs] = await Promise.all([
    Product.find({ org: u._id }).sort({ createdAt: -1 }).limit(100).lean(),
    Transaction.find({ org: u._id }).sort({ createdAt: -1 }).limit(50).populate('by', 'name').lean(),
    CreditRequest.find({ org: u._id }).sort({ createdAt: -1 }).limit(20).lean(),
    Job.find({ org: u._id }).sort({ createdAt: -1 }).limit(20).select('-input -result').lean(),
  ])
  res.json({ user: { ...publicUser(u), lastLoginAt: u.lastLoginAt }, products: products.map(productJson), transactions, requests, jobs })
})

function roleAllowed(actor, role) {
  if (!['org', 'admin', 'super_admin'].includes(role)) throw httpError(400, 'Role must be org, admin or super_admin')
  if (role !== 'org' && !isSuper(actor)) throw httpError(403, 'Only a super admin can create or edit admin accounts')
  return role
}

adminRoutes.post('/users', async (req, res) => {
  const role = roleAllowed(req.user, req.body?.role || 'org')
  const name = str(req.body?.name, 80)
  const email = str(req.body?.email, 120).toLowerCase()
  if (name.length < 2) throw httpError(400, 'Name is required')
  if (!EMAIL.test(email)) throw httpError(400, 'A valid email is required')
  validatePassword(req.body?.password)
  if (await User.exists({ email })) throw httpError(409, 'A user with this email already exists')
  const user = await User.create({
    name, email, role,
    orgName: role === 'org' ? str(req.body?.orgName, 100) : '',
    phone: str(req.body?.phone, 20),
    passwordHash: await hashPassword(req.body.password),
  })
  const credits = Number(req.body?.credits || 0)
  if (role === 'org' && Number.isInteger(credits) && credits > 0) {
    const { balance } = await addCredits(user._id, credits, 'topup', { by: req.user._id, note: 'Opening balance' })
    user.credits = balance
  }
  await audit(req, 'user.create', user._id, { email, role })
  res.status(201).json({ user: publicUser(user) })
})

adminRoutes.put('/users/:id', async (req, res) => {
  const user = await User.findById(assertId(req.params.id)).select('+passwordHash')
  if (!user) throw httpError(404, 'User not found')
  if (user.role !== 'org' && !isSuper(req.user)) throw httpError(403, 'Only a super admin can edit admin accounts')
  const b = req.body || {}
  const changes = {}
  if (b.name !== undefined) { const v = str(b.name, 80); if (v.length < 2) throw httpError(400, 'Name is required'); user.name = changes.name = v }
  if (b.orgName !== undefined) user.orgName = changes.orgName = str(b.orgName, 100)
  if (b.phone !== undefined) user.phone = changes.phone = str(b.phone, 20)
  if (b.email !== undefined) {
    const email = str(b.email, 120).toLowerCase()
    if (!EMAIL.test(email)) throw httpError(400, 'A valid email is required')
    if (email !== user.email && await User.exists({ email })) throw httpError(409, 'A user with this email already exists')
    user.email = changes.email = email
  }
  if (b.role !== undefined && b.role !== user.role) {
    roleAllowed(req.user, b.role)
    if (String(user._id) === String(req.user._id)) throw httpError(400, 'You cannot change your own role')
    if (user.role === 'super_admin' && await User.countDocuments({ role: 'super_admin' }) <= 1) throw httpError(400, 'There must be at least one super admin')
    user.role = changes.role = b.role
    user.tokenVersion += 1
  }
  if (b.status !== undefined && b.status !== user.status) {
    if (!['active', 'suspended'].includes(b.status)) throw httpError(400, 'Status must be active or suspended')
    if (String(user._id) === String(req.user._id)) throw httpError(400, 'You cannot suspend yourself')
    user.status = changes.status = b.status
    if (b.status === 'suspended') user.tokenVersion += 1 // ends their sessions now
  }
  if (b.unlimitedCredits !== undefined && !!b.unlimitedCredits !== !!user.unlimitedCredits) {
    if (user.role !== 'org') throw httpError(400, 'Credits are only for organisation accounts')
    user.unlimitedCredits = changes.unlimitedCredits = !!b.unlimitedCredits
  }
  if (b.password) {
    validatePassword(b.password)
    user.passwordHash = await hashPassword(b.password)
    user.tokenVersion += 1
    changes.password = 'reset'
  }
  await user.save()
  await audit(req, 'user.update', user._id, changes)
  res.json({ user: publicUser(user) })
})

adminRoutes.delete('/users/:id', async (req, res) => {
  const user = await User.findById(assertId(req.params.id))
  if (!user) throw httpError(404, 'User not found')
  if (String(user._id) === String(req.user._id)) throw httpError(400, 'You cannot delete your own account')
  if (user.role !== 'org' && !isSuper(req.user)) throw httpError(403, 'Only a super admin can delete admin accounts')
  if (user.role === 'super_admin' && await User.countDocuments({ role: 'super_admin' }) <= 1) throw httpError(400, 'There must be at least one super admin')
  const products = await Product.find({ org: user._id }).select('image').lean()
  await Promise.all([
    Image.deleteMany({ $or: [{ owner: user._id }, { _id: { $in: products.map(p => p.image).filter(Boolean) } }] }),
    Product.deleteMany({ org: user._id }),
    CreditRequest.deleteMany({ org: user._id }),
  ])
  await User.deleteOne({ _id: user._id })
  await audit(req, 'user.delete', user._id, { email: user.email, credits: user.credits, products: products.length })
  res.json({ ok: true })
})

adminRoutes.post('/users/:id/credits', async (req, res) => {
  const user = await User.findById(assertId(req.params.id)).lean()
  if (!user) throw httpError(404, 'User not found')
  if (user.role !== 'org') throw httpError(400, 'Credits are only for organisation accounts')
  const note = str(req.body?.note, 300)
  // Either { amount: +/-N } to add or deduct, or { set: N } to make the balance exactly N.
  const setTo = req.body?.set !== undefined && req.body?.set !== '' ? intIn(req.body.set, 0, 10_000_000, 'Balance') : null
  const amount = setTo !== null ? setTo - user.credits : intIn(req.body?.amount, -1_000_000, 1_000_000, 'Amount')
  if (!amount) {
    if (setTo !== null) return res.json({ balance: user.credits })
    throw httpError(400, 'Amount cannot be zero')
  }
  const auto = setTo !== null ? `Balance set to ${setTo} by admin` : amount > 0 ? 'Added by admin' : 'Deducted by admin'
  const out = await addCredits(user._id, amount, amount > 0 ? 'topup' : 'adjust', { by: req.user._id, note: note || auto })
  await audit(req, 'credits.adjust', user._id, { amount, set: setTo ?? undefined, note })
  res.json(out)
})

/* ---------- credit requests ---------- */
adminRoutes.get('/credit-requests', async (req, res) => {
  const { limit, skip, page: p } = page(req)
  const filter = ['pending', 'approved', 'rejected'].includes(req.query.status) ? { status: req.query.status } : {}
  const [requests, total] = await Promise.all([
    CreditRequest.find(filter).sort({ status: -1, createdAt: -1 }).skip(skip).limit(limit).populate('org', 'name orgName email credits').populate('decidedBy', 'name').lean(),
    CreditRequest.countDocuments(filter),
  ])
  res.json({ requests, total, page: p, limit })
})

adminRoutes.post('/credit-requests/:id/approve', async (req, res) => {
  const id = assertId(req.params.id)
  const reqDoc = await CreditRequest.findById(id).lean()
  if (!reqDoc) throw httpError(404, 'Request not found')
  const amount = req.body?.amount !== undefined ? intIn(req.body.amount, 1, 1_000_000, 'Amount') : reqDoc.amount
  const adminNote = str(req.body?.note, 300)
  // claim it first so two admins can't approve the same request twice
  const claimed = await CreditRequest.findOneAndUpdate(
    { _id: id, status: 'pending' },
    { status: 'approved', approvedAmount: amount, adminNote, decidedBy: req.user._id, decidedAt: new Date() },
    { new: true },
  )
  if (!claimed) throw httpError(409, 'This request was already handled')
  try {
    const out = await addCredits(claimed.org, amount, 'topup', { by: req.user._id, ref: String(claimed._id), note: adminNote || 'Credit request approved' })
    await audit(req, 'credits.approve', claimed.org, { request: id, amount })
    res.json({ request: claimed, balance: out.balance })
  } catch (e) {
    await CreditRequest.updateOne({ _id: id }, { status: 'pending', $unset: { approvedAmount: 1, decidedBy: 1, decidedAt: 1 } })
    throw e
  }
})

adminRoutes.post('/credit-requests/:id/reject', async (req, res) => {
  const id = assertId(req.params.id)
  const claimed = await CreditRequest.findOneAndUpdate(
    { _id: id, status: 'pending' },
    { status: 'rejected', adminNote: str(req.body?.note, 300), decidedBy: req.user._id, decidedAt: new Date() },
    { new: true },
  )
  if (!claimed) throw httpError(409, 'This request was already handled or does not exist')
  await audit(req, 'credits.reject', claimed.org, { request: id })
  res.json({ request: claimed })
})

/* ---------- ledger ---------- */
adminRoutes.get('/transactions', async (req, res) => {
  const { limit, skip, page: p } = page(req)
  const filter = {}
  if (req.query.org) filter.org = assertId(String(req.query.org), 'org')
  if (req.query.kind) filter.kind = String(req.query.kind)
  const [transactions, total] = await Promise.all([
    Transaction.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('org', 'name orgName email').populate('by', 'name').lean(),
    Transaction.countDocuments(filter),
  ])
  res.json({ transactions, total, page: p, limit })
})

/* ---------- products (all organisations + public demo catalogue) ---------- */
adminRoutes.get('/products', async (req, res) => {
  const { limit, skip, page: p } = page(req)
  const filter = {}
  if (req.query.org === 'public') filter.org = null
  else if (req.query.org) filter.org = assertId(String(req.query.org), 'org')
  if (['active', 'hidden'].includes(req.query.status)) filter.status = req.query.status
  const q = str(req.query.q, 80)
  if (q) filter.name = new RegExp(escapeRegex(q), 'i')
  const [items, total] = await Promise.all([
    Product.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('org', 'name orgName').lean(),
    Product.countDocuments(filter),
  ])
  res.json({ products: items.map(x => ({ ...productJson(x), org: x.org ? { _id: x.org._id, name: x.org.name, orgName: x.org.orgName } : null })), total, page: p, limit, categories: CATEGORIES })
})

// Admin adds to the public demo catalogue (guest mode), or to a given organisation.
adminRoutes.post('/products', withUpload, async (req, res) => {
  const fields = productFields(req.body || {})
  let org = null
  if (req.body?.org) {
    org = assertId(String(req.body.org), 'org')
    if (!(await User.exists({ _id: org, role: 'org' }))) throw httpError(404, 'Organisation not found')
  }
  const imageUrl = str(req.body?.imageUrl, 500)
  if (!req.file && !/^https:\/\/images\.unsplash\.com\//.test(imageUrl)) throw httpError(400, 'Please add a photo of the garment')
  const img = req.file ? await saveImage(req.file, org || req.user._id) : null
  const p = await Product.create({ ...fields, org, image: img?._id, imageUrl: img ? '' : imageUrl })
  await audit(req, 'product.create', p._id, { name: p.name, org })
  res.status(201).json({ product: productJson(p) })
})

adminRoutes.put('/products/:id', withUpload, async (req, res) => {
  const p = await Product.findById(assertId(req.params.id))
  if (!p) throw httpError(404, 'Garment not found')
  const changes = productFields(req.body || {}, { partial: true })
  Object.assign(p, changes)
  if (req.file) {
    const img = await saveImage(req.file, p.org || req.user._id)
    if (p.image) await Image.deleteOne({ _id: p.image })
    p.image = img._id
    p.imageUrl = ''
  }
  await p.save()
  await audit(req, 'product.update', p._id, changes)
  res.json({ product: productJson(p) })
})

adminRoutes.delete('/products/:id', async (req, res) => {
  const p = await Product.findByIdAndDelete(assertId(req.params.id))
  if (!p) throw httpError(404, 'Garment not found')
  if (p.image) await Image.deleteOne({ _id: p.image })
  await audit(req, 'product.delete', p._id, { name: p.name, org: p.org })
  res.json({ ok: true })
})

/* ---------- try-on jobs ---------- */
adminRoutes.get('/jobs', async (req, res) => {
  const { limit, skip, page: p } = page(req)
  const filter = {}
  if (['queued', 'starting_gpu', 'processing', 'done', 'failed'].includes(req.query.status)) filter.status = req.query.status
  if (req.query.org) filter.org = assertId(String(req.query.org), 'org')
  const [jobs, total] = await Promise.all([
    Job.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).select('-input -result').populate('org', 'name orgName').lean(),
    Job.countDocuments(filter),
  ])
  res.json({ jobs, total, page: p, limit })
})

/* ---------- payments ---------- */
adminRoutes.get('/payments', async (req, res) => {
  const { limit, skip, page: p } = page(req)
  const filter = ['created', 'paid', 'failed', 'expired'].includes(req.query.status) ? { status: req.query.status } : {}
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1)
  const [payments, total, month] = await Promise.all([
    Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('org', 'name orgName email').lean(),
    Payment.countDocuments(filter),
    Payment.aggregate([{ $match: { status: 'paid', paidAt: { $gte: monthStart } } }, { $group: { _id: null, amount: { $sum: '$amount' }, n: { $sum: 1 } } }]),
  ])
  res.json({ payments, total, page: p, limit, month: { amount: month[0]?.amount || 0, count: month[0]?.n || 0 } })
})

// Checks the saved Cashfree keys: asking for an order that does not exist answers 404 with good keys, 401 with bad ones.
adminRoutes.post('/payments/test', async (_req, res) => {
  const s = await getSettings({ fresh: true })
  try {
    await cashfree(s, 'GET', '/orders/drape_key_check')
    res.json({ ok: true })
  } catch (e) {
    if (e.cfStatus === 404) return res.json({ ok: true, mode: s.payments?.mode })
    throw e
  }
})

/* ---------- settings ---------- */
adminRoutes.get('/settings', async (_req, res) => {
  res.json({ settings: settingsView(await getSettings({ fresh: true })), categories: CATEGORIES })
})

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
// The Cashfree secret never leaves the server: the panel only sees whether it is set and its last 4 characters.
function settingsView(s) {
  const { secretEnc, ...pay } = s.payments || {}
  const secret = secretEnc ? unseal(secretEnc) : ''
  const { vast: _vast, ...rest } = s
  s = rest
  return { ...s, payments: { ...pay, secretSet: !!secret, secretHint: secret ? secret.slice(-4) : '', secretBroken: !!secretEnc && !secret } }
}
adminRoutes.put('/settings', async (req, res) => {
  const b = req.body || {}
  const set = {}
  const n = (k, min, max, label) => { if (b[k] !== undefined) set[k] = intIn(b[k], min, max, label) }
  n('creditCostVideo', 0, 1000, 'Live try-on cost')
  n('welcomeCredits', 0, 100000, 'Welcome credits')
  n('guestDailyLimit', 0, 1000, 'Guest daily limit')
  n('maxVideoSeconds', 2, 15, 'Max clip length')
  n('liveMinutes', 1, 60, 'Live session length')
  n('liveCreditsPerHour', 0, 100000, 'Live credits per hour')
  if (b.guestEnabled !== undefined) set.guestEnabled = !!b.guestEnabled
  const pay = b.payments || {}
  if (pay.enabled !== undefined) set['payments.enabled'] = !!pay.enabled
  if (pay.mode !== undefined) {
    if (!['sandbox', 'production'].includes(pay.mode)) throw httpError(400, 'Mode must be sandbox (test) or production (live)')
    set['payments.mode'] = pay.mode
  }
  if (pay.appId !== undefined) {
    const v = str(pay.appId, 120)
    if (v && !/^[A-Za-z0-9_-]{6,120}$/.test(v)) throw httpError(400, 'The Cashfree App ID looks wrong')
    set['payments.appId'] = v
  }
  if (pay.secret !== undefined && pay.secret !== '') {
    const v = str(pay.secret, 200)
    if (!/^[A-Za-z0-9_-]{10,200}$/.test(v)) throw httpError(400, 'The Cashfree secret key looks wrong')
    set['payments.secretEnc'] = seal(v)
  }
  if (pay.clearSecret === true) set['payments.secretEnc'] = ''
  if (pay.packs !== undefined) {
    const list = (Array.isArray(pay.packs) ? pay.packs : String(pay.packs).split(',')).map(x => Number(String(x).trim())).filter(x => x)
    if (!list.length || list.length > 8 || list.some(x => !Number.isInteger(x) || x < 10 || x > 500000)) throw httpError(400, 'Packs must be 1 to 8 whole rupee amounts between 10 and 500000')
    set['payments.packs'] = [...new Set(list)].sort((a, c) => a - c)
  }

  const g = b.gpu || {}
  if (g.autoStart !== undefined) set['gpu.autoStart'] = !!g.autoStart
  if (g.autoRent !== undefined) set['gpu.autoRent'] = !!g.autoRent
  if (g.gpuNames !== undefined) {
    const list = (Array.isArray(g.gpuNames) ? g.gpuNames : String(g.gpuNames).split(','))
      .map(s => String(s).trim().replace(/\s+/g, ' ')).filter(Boolean)
    if (list.length > 10 || list.some(x => !/^[A-Za-z0-9 ._-]{2,40}$/.test(x))) throw httpError(400, 'GPU models must be names like RTX 5090, RTX 4090')
    set['gpu.gpuNames'] = [...new Set(list)]
  }
  if (g.idleMinutes !== undefined) set['gpu.idleMinutes'] = intIn(g.idleMinutes, 1, 240, 'Auto-stop minutes')
  if (g.power !== undefined) {
    if (!['auto', 'on', 'off'].includes(g.power)) throw httpError(400, 'Power must be auto, on or off')
    set['gpu.power'] = g.power
  }
  if (g.schedule) {
    const s = g.schedule
    if (s.enabled !== undefined) set['gpu.schedule.enabled'] = !!s.enabled
    if (s.start !== undefined) { if (!TIME.test(s.start)) throw httpError(400, 'Start time must be HH:MM'); set['gpu.schedule.start'] = s.start }
    if (s.end !== undefined) { if (!TIME.test(s.end)) throw httpError(400, 'End time must be HH:MM'); set['gpu.schedule.end'] = s.end }
    if (s.days !== undefined) {
      if (!Array.isArray(s.days) || s.days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw httpError(400, 'Days must be numbers 0 (Sun) to 6 (Sat)')
      set['gpu.schedule.days'] = [...new Set(s.days)].sort()
    }
    if (s.timezone !== undefined) {
      try { new Intl.DateTimeFormat('en', { timeZone: s.timezone }) } catch { throw httpError(400, 'Unknown time zone') }
      set['gpu.schedule.timezone'] = s.timezone
    }
    if (s.rentAndDestroy !== undefined) set['gpu.schedule.rentAndDestroy'] = !!s.rentAndDestroy
    if (s.leadMinutes !== undefined) set['gpu.schedule.leadMinutes'] = intIn(s.leadMinutes, 0, 90, 'Rent early by (minutes)')
  }
  const f = (k, min, max, label) => {
    if (g[k] === undefined) return
    const v = Number(g[k])
    if (!Number.isFinite(v) || v < min || v > max) throw httpError(400, `${label} must be between ${min} and ${max}`)
    set[`gpu.${k}`] = v
  }
  f('maxPricePerHour', 0.05, 20, 'Max price per hour')
  f('fallbackMaxPrice', 0.1, 5, 'Best-available price cap')
  if (g.poolSize !== undefined) set['gpu.poolSize'] = intIn(g.poolSize, 1, 10, 'Number of GPUs')
  f('minPricePerHour', 0, 20, 'Min price per hour')
  if (g.minPricePerHour !== undefined || g.maxPricePerHour !== undefined) {
    const cur = (await getSettings({ fresh: true })).gpu
    const lo = set['gpu.minPricePerHour'] ?? cur.minPricePerHour ?? 0
    const hi = set['gpu.maxPricePerHour'] ?? cur.maxPricePerHour
    if (lo > hi) throw httpError(400, 'Min price must not be above max price')
  }
  f('minGpuRamGb', 16, 200, 'Min GPU memory')
  f('minCpuRamGb', 16, 1024, 'Min system RAM')
  f('minReliability', 0.8, 1, 'Min reliability')
  f('minCuda', 11, 14, 'Min CUDA')
  f('diskGb', 40, 500, 'Disk size')
  f('workerPort', 1024, 65535, 'Worker port')
  if (g.excludeCountries !== undefined) {
    const list = (Array.isArray(g.excludeCountries) ? g.excludeCountries : String(g.excludeCountries).split(','))
      .map(s => String(s).trim().toUpperCase()).filter(Boolean)
    if (list.some(c => !/^[A-Z]{2}$/.test(c))) throw httpError(400, 'Countries must be 2-letter codes like CN, HK')
    set['gpu.excludeCountries'] = [...new Set(list)]
  }
  if (g.streamVia !== undefined) {
    if (!['auto', 'webrtc', 'relay', 'tunnel'].includes(g.streamVia)) throw httpError(400, 'Stream route must be auto, webrtc, relay or tunnel')
    set['gpu.streamVia'] = g.streamVia
  }
  if (g.denoiseSteps !== undefined) {
    if (![1, 2].includes(Number(g.denoiseSteps))) throw httpError(400, 'Generation steps must be 1 or 2')
    set['gpu.denoiseSteps'] = Number(g.denoiseSteps)
  }
  if (g.templateHash !== undefined) {
    const v = str(g.templateHash, 80).replace(/^.*template_id=/, '').replace(/[&#].*$/, '')
    if (v && !/^[A-Za-z0-9_-]{8,64}$/.test(v)) throw httpError(400, 'Template: paste the template hash id (or the template link from the Vast console)')
    set['gpu.templateHash'] = v
  }
  if (g.image !== undefined) {
    const v = str(g.image, 200)
    if (!/^[a-z0-9._/:@-]+$/i.test(v)) throw httpError(400, 'Docker image name is not valid')
    set['gpu.image'] = v
  }
  if (g.onstartUrl !== undefined) {
    const v = str(g.onstartUrl, 500)
    if (!/^https:\/\/[^\s'"`$;|&<>]+$/.test(v)) throw httpError(400, 'Start script URL must be a plain https URL')
    set['gpu.onstartUrl'] = v
  }
  if (set['payments.enabled']) {
    const cur = (await getSettings({ fresh: true })).payments || {}
    const appId = set['payments.appId'] ?? cur.appId
    const secret = set['payments.secretEnc'] ?? cur.secretEnc
    if (!appId || !secret) throw httpError(400, 'Add the Cashfree App ID and secret key before turning payments on')
  }
  await Settings.updateOne({ _id: 'global' }, { $set: set }, { upsert: true })
  clearSettingsCache()
  const logged = { ...set }
  if (logged['payments.secretEnc'] !== undefined) logged['payments.secretEnc'] = logged['payments.secretEnc'] ? '(changed)' : '(removed)'
  await audit(req, 'settings.update', 'global', logged)
  res.json({ settings: settingsView(await getSettings({ fresh: true })) })
})

/* ---------- audit ---------- */
adminRoutes.get('/audit', async (req, res) => {
  const { limit, skip, page: p } = page(req)
  const [items, total] = await Promise.all([Audit.find().sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), Audit.countDocuments()])
  res.json({ items, total, page: p, limit })
})

/* ====================================================================================================
 * Routes: /api/admin/gpu   (was src/routes/gpu-admin.js)
 * ==================================================================================================== */

const gpuAdminRoutes = Router()
gpuAdminRoutes.use(requireAdmin)

const view = s => ({
  _id: s._id,
  vastId: s.vastId,
  label: s.label,
  gpuName: s.gpuName,
  numGpus: s.numGpus,
  gpuRamGb: s.gpuRamGb,
  cpuRamGb: s.cpuRamGb,
  location: s.location,
  pricePerHour: s.pricePerHour,
  enabled: s.enabled,
  priority: s.priority,
  vastStatus: s.lastStatus,
  intendedStatus: s.intendedStatus,
  statusMsg: s.statusMsg,
  state: serverState(s),
  healthy: s.healthy,
  busyJob: busyJob(s._id),
  publicIp: s.publicIp,
  workerPort: s.workerPort,
  lastHealthyAt: s.lastHealthyAt,
  lastStartAt: s.lastStartAt,
  lastStopAt: s.lastStopAt,
  failures: s.failures,
  auto: !!s.auto,
  liveUrl: s.liveUrl || '',
  instanceKey: !!s.instanceKey,
  lastPushAt: s.lastPushAt || null,
  setupState: s.setupState || '',
  setupStage: s.setupStage || '',
  setupPercent: s.setupPercent || 0,
  createdAt: s.createdAt,
})

async function serverOr404(id) {
  const s = await GpuServer.findById(assertId(id))
  if (!s) throw httpError(404, 'GPU server not found')
  return s
}

gpuAdminRoutes.get('/overview', async (_req, res) => {
  const [settings, servers, status, live, credit] = await Promise.all([getSettings({ fresh: true }), GpuServer.find().sort({ priority: 1, createdAt: 1 }), publicStatus(), liveBusyIds(), vastCredit().catch(() => null)])
  const burn = burnPerHour(servers)
  res.json({
    credit: credit ? { ...credit, burnPerHour: Math.round(burn * 1000) / 1000, hoursLeft: burn > 0 ? Math.round((credit.credit / burn) * 10) / 10 : null } : { credit: null },
    configured: vastConfigured(),
    workerTokenSet: !!config.workerToken,
    status,
    manager: managerInfo(),
    gpu: settings.gpu,
    servers: servers.filter(s => s.lastStatus !== 'destroyed').map(s => ({ ...view(s), live: live.has(String(s._id)) })), // live: a customer is streaming on it
    removed: servers.filter(s => s.lastStatus === 'destroyed').map(view),
  })
})

// Vast.ai account credit (prepaid balance), cached for a minute.
let creditCache = { at: 0, value: null }
async function vastCredit({ fresh = false } = {}) {
  if (!vastConfigured()) return null
  if (!fresh && creditCache.value && Date.now() - creditCache.at < 60_000) return creditCache.value
  const v = vast()
  if (typeof v.currentUser !== 'function') return null
  const u = await v.currentUser()
  const credit = Number(u.credit ?? u.balance)
  if (!Number.isFinite(credit)) return null
  creditCache = { at: Date.now(), value: { credit: Math.round(credit * 100) / 100, checkedAt: new Date() } }
  return creditCache.value
}
const burnPerHour = servers => servers
  .filter(s => s.lastStatus !== 'destroyed' && (s.lastStatus === 'running' || s.intendedStatus === 'running'))
  .reduce((n, s) => n + (s.pricePerHour || 0), 0)

gpuAdminRoutes.get('/credit', async (req, res) => {
  const [credit, servers] = await Promise.all([vastCredit({ fresh: req.query.fresh === '1' }).catch(e => ({ error: e.message })), GpuServer.find().lean()])
  const burn = burnPerHour(servers)
  res.json({ configured: vastConfigured(), ...(credit || {}), burnPerHour: Math.round(burn * 1000) / 1000, hoursLeft: credit?.credit != null && burn > 0 ? Math.round((credit.credit / burn) * 10) / 10 : null })
})

/* ---------- Vast.ai API key (Admin Panel → My account) ----------
 * Stored encrypted in Settings; the panel only ever sees where the key comes from and its last 4 characters.
 * Changing to another Vast account is refused while GPUs are still rented (they belong to the old account
 * and would keep billing there unseen), unless force is sent. */
function vastKeyView() {
  const source = panelVastKey ? 'panel' : config.vastKey ? 'env' : 'none'
  const key = vastKey()
  return { source, set: !!key, hint: key ? key.slice(-4) : '', envSet: !!config.vastKey }
}
gpuAdminRoutes.get('/key', async (_req, res) => {
  await getSettings({ fresh: true })
  const broken = !!(cached?.vast?.keyEnc) && !panelVastKey
  res.json({ ...vastKeyView(), broken })
})
gpuAdminRoutes.put('/key', async (req, res) => {
  const key = str(req.body?.key, 200)
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(key)) throw httpError(400, 'That does not look like a Vast.ai API key (copy it from Vast → Account → Keys)')
  if (key === vastKey()) return res.json({ ...vastKeyView(), unchanged: true })
  const active = await GpuServer.countDocuments({ lastStatus: { $ne: 'destroyed' } })
  if (active && vastKey() && req.body?.force !== true) {
    throw httpError(409, `${active} GPU${active > 1 ? 's are' : ' is'} still rented on the current Vast account. Destroy ${active > 1 ? 'them' : 'it'} on the GPU page first, or they keep billing on the old account.`, 'GPUS_ACTIVE')
  }
  let user = null
  if (!override) {
    try { user = await new VastClient(key, config.vastBase).currentUser() } catch (e) {
      throw httpError(400, `Vast.ai did not accept this key: ${e.message}`, 'VAST_KEY_BAD')
    }
  }
  await Settings.updateOne({ _id: 'global' }, { $set: { 'vast.keyEnc': seal(key) } }, { upsert: true })
  clearSettingsCache()
  panelVastKey = key
  client = null
  creditCache = { at: 0, value: null }
  await audit(req, 'vast.key', 'global', { hint: key.slice(-4), forced: !!active })
  const credit = Number(user?.credit ?? user?.balance)
  res.json({ ...vastKeyView(), credit: Number.isFinite(credit) ? Math.round(credit * 100) / 100 : null, email: user?.email || '' })
})
gpuAdminRoutes.delete('/key', async (req, res) => {
  await Settings.updateOne({ _id: 'global' }, { $set: { 'vast.keyEnc': '' } }, { upsert: true })
  clearSettingsCache()
  panelVastKey = ''
  client = null
  creditCache = { at: 0, value: null }
  await audit(req, 'vast.key', 'global', { removed: true })
  res.json(vastKeyView())
})

// Live refresh from Vast now (instead of waiting for the next tick).
gpuAdminRoutes.post('/refresh', async (_req, res) => {
  touch()
  await tick()
  const servers = await GpuServer.find().sort({ priority: 1, createdAt: 1 })
  res.json({ servers: servers.filter(s => s.lastStatus !== 'destroyed').map(view), status: await publicStatus(), manager: managerInfo() })
})

// Offers cheapest first. ?type=ondemand|reserved  ?all=1 shows every GPU (WearAct-capable ones are marked).
gpuAdminRoutes.get('/offers', async (req, res) => {
  const s = await getSettings({ fresh: true })
  const g = { ...s.gpu }
  if (req.query.maxPrice) g.maxPricePerHour = Math.min(20, Math.max(0.05, Number(req.query.maxPrice) || g.maxPricePerHour))
  const type = OFFER_TYPES.includes(req.query.type) ? req.query.type : 'ondemand'
  const all = req.query.all === '1' || req.query.all === 'true'
  const raw = await vast().searchOffers(offerQuery(g, { type, all }))
  let offers = normaliseOffers(raw, g, { all, type })
  const gpu = str(req.query.gpu, 40).toLowerCase()
  if (gpu) offers = offers.filter(o => o.gpuName.toLowerCase().includes(gpu))
  res.json({
    type,
    all,
    offers: offers.slice(0, all ? 150 : 60),
    rules: { minGpuRamGb: g.minGpuRamGb, minCpuRamGb: g.minCpuRamGb, minReliability: g.minReliability, minCuda: g.minCuda, maxPricePerHour: g.maxPricePerHour, excludeCountries: g.excludeCountries, diskGb: g.diskGb },
  })
})

gpuAdminRoutes.post('/rent', async (req, res) => {
  if (!config.workerToken || config.workerToken.length < 24) throw httpError(400, 'Set WORKER_TOKEN (24+ random characters) on the server before renting a GPU.')
  const offerId = intIn(req.body?.offerId, 1, Number.MAX_SAFE_INTEGER, 'Offer id')
  const s = await getSettings({ fresh: true })
  const label = str(req.body?.label, 60) || `drape-gpu-${Date.now().toString(36)}`
  // re-check the offer is still free (the admin chose it from the list, which may show offers outside the saved rules)
  const offers = normaliseOffers(await vast().searchOffers({ ...offerQuery(s.gpu, { all: true }), id: { eq: offerId } }), s.gpu, { all: true })
  // Vast's search may not honour the id filter: if the offer is not found, rent anyway and let Vast refuse it if it is gone.
  const offer = offers.find(o => Number(o.id) === offerId) || { gpuName: str(req.body?.gpuName, 40), gpuRamGb: Number(req.body?.gpuRamGb) || 0, numGpus: 1, pricePerHour: Number(req.body?.pricePerHour) || 0, location: str(req.body?.location, 80) }
  if (offer.gpuRamGb && offer.gpuRamGb < 24) throw httpError(400, `${offer.gpuName} has ${offer.gpuRamGb} GB of GPU memory. Live try-on needs 24 GB or more.`)
  if (/V100|P100|P40|K80|T4\b|M60|Titan/i.test(offer.gpuName)) throw httpError(400, `${offer.gpuName} is too old for live try-on (no bf16 support). Pick an RTX 5090, RTX 4090 or newer.`)
  let vastId
  try { vastId = await vast().createInstance(offerId, rentBody(s.gpu, label)) } catch (e) {
    throw httpError(409, `Vast.ai could not rent this offer (it may have just been taken): ${String(e.message).slice(0, 200)}. Refresh the list and pick another.`)
  }
  const count = await GpuServer.countDocuments({ lastStatus: { $ne: 'destroyed' } })
  const srv = await GpuServer.create({
    vastId, label, gpuName: offer.gpuName, numGpus: offer.numGpus, gpuRamGb: offer.gpuRamGb, cpuRamGb: offer.cpuRamGb,
    location: offer.location, pricePerHour: offer.pricePerHour, priority: count + 1, enabled: true,
    intendedStatus: 'running', lastStatus: 'loading', lastStartAt: new Date(), createdBy: req.user._id,
  })
  await audit(req, 'gpu.rent', vastId, { offerId, gpu: offer.gpuName, price: offer.pricePerHour })
  touch()
  kick()
  res.status(201).json({ server: view(srv) })
})

// "Add GPU": rent one more GPU now and raise the pool size to match. The cheapest offer inside the auto-rent rules;
// if there is none, the best WearAct-capable GPU up to the fallback price cap (your GPU model first, then the fastest).
gpuAdminRoutes.post('/add', async (req, res) => {
  if (!vastConfigured()) throw httpError(400, 'Add the Vast.ai API key in My account first.')
  if (!config.workerToken || config.workerToken.length < 24) throw httpError(400, 'Set WORKER_TOKEN (24+ random characters) on the server before renting a GPU.')
  const s = await getSettings({ fresh: true })
  if (s.gpu.power === 'off') throw httpError(409, 'Live try-on is switched off. Choose Auto or Always on first, then add GPUs.', 'GPU_OFF')
  const count = await GpuServer.countDocuments({ enabled: true, lastStatus: { $ne: 'destroyed' } })
  if (count >= 10) throw httpError(409, 'The pool already has 10 GPUs, the most it can use.', 'POOL_FULL')
  if (state.renting) throw httpError(409, 'A GPU is being rented right now. Try again in a few seconds.', 'RENTING')
  let fallback = false
  let srv = await autoRent(s.gpu, 'added in the Admin Panel')
  if (!srv) {
    fallback = true
    srv = await autoRent(fallbackRules(s.gpu), 'added in the Admin Panel (best available)')
  }
  if (!srv) throw httpError(409, `No GPU that can run WearAct is free on Vast.ai up to ${Math.max(s.gpu.maxPricePerHour, s.gpu.fallbackMaxPrice || 1)}/h right now. Try again in a few minutes.`, 'NO_OFFER')
  const poolSize = Math.min(10, Math.max((s.gpu.poolSize || 1) + 1, count + 1))
  await Settings.updateOne({ _id: 'global' }, { $set: { 'gpu.poolSize': poolSize } })
  clearSettingsCache()
  await audit(req, 'gpu.add', srv.vastId, { gpu: srv.gpuName, price: srv.pricePerHour, fallback, poolSize })
  touch()
  kick()
  res.status(201).json({ server: view(srv), fallback, poolSize })
})

// Add an instance that was rented by hand in the Vast console.
gpuAdminRoutes.post('/import', async (req, res) => {
  const vastId = intIn(req.body?.vastId, 1, Number.MAX_SAFE_INTEGER, 'Instance id')
  if (await GpuServer.exists({ vastId, lastStatus: { $ne: 'destroyed' } })) throw httpError(409, 'This instance is already in the pool')
  const list = await vast().listInstances()
  const i = list.find(x => Number(x.id) === vastId)
  if (!i) throw httpError(404, 'No instance with this id on your Vast account')
  const count = await GpuServer.countDocuments({ lastStatus: { $ne: 'destroyed' } })
  await GpuServer.deleteOne({ vastId, lastStatus: 'destroyed' })
  const srv = await GpuServer.create({
    vastId, label: str(req.body?.label, 60) || i.label || `vast-${vastId}`, gpuName: i.gpu_name || '', numGpus: i.num_gpus || 1,
    gpuRamGb: i.gpu_ram ? Math.round(i.gpu_ram / 1024) : undefined, cpuRamGb: i.cpu_ram ? Math.round(i.cpu_ram / 1024) : undefined,
    location: i.geolocation || '', pricePerHour: i.dph_total || 0, priority: count + 1,
    lastStatus: i.actual_status || 'unknown', intendedStatus: i.intended_status || '', createdBy: req.user._id, instanceKey: true,
    serverUrl: config.publicUrl || `https://${req.get('host')}`, sshHost: i.ssh_host, sshPort: i.ssh_port,
  })
  if (srv.lastStatus === 'running') runSetup(srv).catch(() => {}) // starts the install by itself (SSH)
  await audit(req, 'gpu.import', vastId)
  res.status(201).json({ server: view(srv), setup: await setupCommand(req, srv) })
})

async function setupCommand(req, srv) {
  return setupCommandFor(srv, (await getSettings()).gpu, serverBase(srv) || `https://${req.get('host')}`)
}

gpuAdminRoutes.get('/servers/:id/setup', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (!s.instanceKey) throw httpError(400, 'This GPU was rented by the server and sets itself up.')
  await audit(req, 'gpu.setup_command', s.vastId)
  res.json({ setup: await setupCommand(req, s) })
})

gpuAdminRoutes.post('/servers/:id/setup/run', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (!s.instanceKey) throw httpError(400, 'This GPU was rented by the server and sets itself up.')
  if (s.lastStatus !== 'running') throw httpError(409, 'Start the GPU first: it must be running on Vast.ai.')
  await audit(req, 'gpu.setup_run', s.vastId)
  const ok = await runSetup(s, { force: true })
  res.json({ ok, server: view(s) })
})

gpuAdminRoutes.put('/servers/:id', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (req.body?.label !== undefined) s.label = str(req.body.label, 60)
  if (req.body?.enabled !== undefined) s.enabled = !!req.body.enabled
  if (req.body?.priority !== undefined) s.priority = intIn(req.body.priority, 1, 100, 'Priority')
  if (req.body?.resetFailures) s.failures = 0
  await s.save()
  await audit(req, 'gpu.update', s.vastId, req.body)
  res.json({ server: view(s) })
})

gpuAdminRoutes.post('/servers/:id/start', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (s.lastStatus === 'destroyed') throw httpError(400, 'This server was destroyed on Vast')
  s.failures = 0
  await s.save()
  await startServer(s, `admin ${req.user.name}`)
  touch()
  await audit(req, 'gpu.start', s.vastId)
  res.json({ server: view(s) })
})

gpuAdminRoutes.post('/servers/:id/stop', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (busyJob(s._id) && !req.body?.force) throw httpError(409, 'This GPU is making a try-on video right now. Stop anyway?', 'GPU_BUSY')
  await stopServer(s, `admin ${req.user.name}`)
  await audit(req, 'gpu.stop', s.vastId)
  res.json({ server: view(s) })
})

gpuAdminRoutes.delete('/servers/:id', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (req.body?.confirm !== s.vastId && Number(req.query.confirm) !== s.vastId) throw httpError(400, 'Confirm by sending the instance id')
  if (s.lastStatus !== 'destroyed') {
    try { await vast().destroy(s.vastId) } catch (e) { if (e.status !== 404) throw e }
  }
  await GpuServer.deleteOne({ _id: s._id })
  await audit(req, 'gpu.destroy', s.vastId)
  res.json({ ok: true })
})

// Master switch for working hours: auto (on demand), on (keep one GPU running), off (stop all, no live try-on).
gpuAdminRoutes.post('/power', async (req, res) => {
  const power = req.body?.power
  if (!['auto', 'on', 'off'].includes(power)) throw httpError(400, 'Power must be auto, on or off')
  await Settings.updateOne({ _id: 'global' }, { $set: { 'gpu.power': power } }, { upsert: true })
  clearSettingsCache()
  touch()
  await audit(req, 'gpu.power', power)
  await tick() // apply now: start the primary or stop everything
  res.json({ power, status: await publicStatus() })
})

/* ====================================================================================================
 * Live video relay (WebSocket)   (was src/relay.js)
 * ==================================================================================================== */

/**
 * Live video relay: phone <-> this server (wss, Render's https) <-> GPU worker (ws on its public Vast port).
 * Used when the GPU has no working Cloudflare link (quick tunnels are rate limited on shared Vast IPs).
 * Costs our bandwidth (about 25 Mbit/s per stream) and one extra network hop, but needs no third party.
 *
 *   wss://<api>/api/live/<sessionId>/ws?k=<session key>
 *
 * The phone never learns the GPU address or the stream token: the server signs the token itself.
 */

const PATH = /^\/api\/live\/([a-f0-9]{24})\/ws$/
const MAX_BUFFER = 2 * 1024 * 1024 // above this, drop video frames instead of building up delay
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex')

async function authorise(req) {
  const url = new URL(req.url, 'http://x')
  const m = url.pathname.match(PATH)
  if (!m) return null
  const key = url.searchParams.get('k') || ''
  const job = await Job.findOne({ _id: m[1], kind: 'live' }).select('+liveKeyHash')
  if (!job || key.length < 20) return { status: 404 }
  const a = Buffer.from(sha(key))
  const b = Buffer.from(job.liveKeyHash || sha(''))
  if (!crypto.timingSafeEqual(a, b)) return { status: 404 }
  if (job.status !== 'processing' || !job.startedAt) return { status: 409 } // POST /start first (it charges once)
  const s = await getSettings()
  const end = new Date(new Date(job.startedAt).getTime() + s.liveMinutes * 60_000)
  if (end <= new Date()) return { status: 410 }
  const gpu = await liveServer(job)
  if (!gpu || !gpu.publicIp || !gpu.workerPort) return { status: 503 }
  return { job, gpu, end }
}

function attachRelay(httpServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 })
  httpServer.on('upgrade', (req, socket, head) => {
    if (!PATH.test(new URL(req.url, 'http://x').pathname)) return // not ours
    authorise(req).then(auth => {
      if (!auth || auth.status) {
        socket.write(`HTTP/1.1 ${auth?.status || 404} Refused\r\nConnection: close\r\n\r\n`)
        return socket.destroy()
      }
      wss.handleUpgrade(req, socket, head, client => pipe(client, auth))
    }, () => socket.destroy())
  })
  return wss
}

function pipe(client, { job, gpu, end }) {
  const token = streamToken(String(job._id), Math.floor(end.getTime() / 1000), workerKey(gpu))
  const upstream = new WebSocket(`ws://${gpu.publicIp}:${gpu.workerPort}/ws?t=${encodeURIComponent(token)}`, { maxPayload: 8 * 1024 * 1024 })
  const early = [] // phone messages that arrive before the GPU connection is open
  let closed = false
  const closeBoth = (code = 1000, reason = '') => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    try { client.close(code, reason) } catch { /* gone */ }
    try { upstream.close() } catch { /* gone */ }
  }
  const timer = setTimeout(() => {
    try { client.send(JSON.stringify({ type: 'session_timeout', message: 'Your live try-on time is up.' })) } catch { /* gone */ }
    closeBoth(1000, 'time up')
  }, Math.max(1000, end.getTime() - Date.now()))

  client.on('message', (data, isBinary) => {
    touch()
    if (upstream.readyState === WebSocket.CONNECTING) { if (early.length < 50) early.push([data, isBinary]); return }
    if (upstream.readyState !== WebSocket.OPEN) return
    if (isBinary && upstream.bufferedAmount > MAX_BUFFER) return // camera frame: drop rather than lag
    upstream.send(data, { binary: isBinary })
  })
  upstream.on('open', () => { for (const [d, b] of early.splice(0)) upstream.send(d, { binary: b }) })
  upstream.on('message', (data, isBinary) => {
    if (client.readyState !== WebSocket.OPEN) return
    if (isBinary && client.bufferedAmount > MAX_BUFFER) return // output frame: drop rather than lag
    client.send(data, { binary: isBinary })
  })
  client.on('close', () => closeBoth())
  upstream.on('close', () => closeBoth(1011, 'gpu closed'))
  client.on('error', () => closeBoth())
  upstream.on('error', () => closeBoth(1011, 'gpu unreachable'))
}

/* ====================================================================================================
 * Express app   (was src/app.js)
 * ==================================================================================================== */

function createApp() {
  const app = express()
  app.set('trust proxy', 1) // Render / Vercel sit behind one proxy
  app.disable('x-powered-by')

  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      ...(config.isProd ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    })
    next()
  })

  // Native apps send no Origin header; browsers (admin panel, PWA) must be on the allow-list.
  app.use(cors({
    origin: (origin, cb) => {
      if (!origin || config.allowedOrigins.includes('*') || config.allowedOrigins.includes(origin)) return cb(null, true)
      cb(httpError(403, 'Origin not allowed'))
    },
    maxAge: 600,
  }))
  app.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { if (req.originalUrl.startsWith('/api/payments/cashfree/webhook')) req.rawBody = buf.toString('utf8') } }))

  /* ---------- health ---------- */
  app.get('/', (_req, res) => res.json({ name: 'drape-tryon-server', ok: true }))
  app.get('/health', async (_req, res) => {
    const db = mongoose.connection.readyState === 1
    let gpu = { state: 'unknown' }
    if (db) gpu = await publicStatus().catch(() => ({ state: 'unknown' }))
    res.status(db ? 200 : 503).json({
      ok: db,
      db,
      tryon: 'live-video',
      gpu: gpu.state,
    })
  })

  /* ---------- stored garment images ---------- */
  app.get('/api/images/:id', async (req, res) => {
    const id = assertId(req.params.id, 'image id')
    const etag = `"${id}"`
    if (req.get('if-none-match') === etag) return res.status(304).end()
    const img = await Image.findById(id).lean()
    if (!img) throw httpError(404, 'Image not found')
    res.set({ 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=31536000, immutable', ETag: etag })
    res.end(Buffer.from(img.data.buffer ?? img.data))
  })

  app.use('/api/auth', authRoutes)
  app.use('/api/products', productRoutes)
  app.use('/api/credits', creditRoutes)
  app.use('/api/payments', paymentRoutes)
  app.use('/api/admin/gpu', gpuAdminRoutes)
  app.use('/api/admin', adminRoutes)

  app.use('/api', liveRoutes)
  app.use('/api', tryonRoutes)

  // Live try-on page: the app opens it in a WebView (https is required for the camera).
  // Cashfree checkout page (the app opens it in the browser) and the page Cashfree returns to after paying.
  app.get('/pay', async (_req, res) => {
    const s = await getSettings()
    res.set({ 'Cache-Control': 'no-store' })
    res.type('html').send(PAY_PAGE.replace('__MODE__', s.payments?.mode === 'production' ? 'production' : 'sandbox'))
  })
  app.get('/pay/done', async (req, res) => {
    const orderId = String(req.query.order_id || '')
    const pay = /^drp_[a-f0-9]{24}$/.test(orderId) ? await Payment.findOne({ orderId }) : null
    let state = 'unknown'
    if (pay) { await verifyPayment(pay).catch(e => console.error('[pay] verify', e.message)); state = pay.status }
    res.set({ 'Cache-Control': 'no-store' })
    res.type('html').send(payDonePage(state, pay))
  })

  app.get('/live', (_req, res) => {
    res.set({ 'Cache-Control': 'no-cache', 'Permissions-Policy': 'camera=(self)' })
    res.type('html').send(LIVE_PAGE)
  })

  app.use((_req, _res, next) => next(httpError(404, 'Not found')))

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (res.headersSent) return res.end() // the response was already streaming (a download cut off half way)
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The upload is too large' })
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' })
    if (err.name === 'ValidationError') return res.status(400).json({ error: Object.values(err.errors)[0]?.message || 'Invalid data' })
    if (err.name === 'CastError') return res.status(400).json({ error: 'Invalid id' })
    const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500
    if (status === 500) console.error(`[${req.method} ${req.path}]`, err.stack || err.message)
    else if (status > 500) console.warn(`[${req.method} ${req.path}] ${status} ${err.message}`)
    res.status(status).json({ error: status === 500 ? 'Something went wrong on our side. Please try again.' : err.message, ...(err.code ? { code: err.code } : {}) })
  })
  return app
}

// Demo catalogue for guest mode (same garments as the prototype). Only inserted when empty.
const U = id => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=600&h=750&q=80`
const DEMO = [
  ['Chambray Dot Shirt', 'TryonInteraktv Basics', 'Shirts', 'shirt', 1499, '#5b6f8c', 'New', '1596755094514-f87e34085b2c'],
  ['Classic White Oxford', 'TryonInteraktv Formal', 'Shirts', 'shirt', 1799, '#f4f4f2', '', '1598033129183-c4f50c736f10'],
  ['Mustard Check Flannel', 'Northwood', 'Shirts', 'shirt', 1699, '#b8902f', 'Trending', '1607345366928-199ea26cfe3e'],
  ['Noir Graphic Tee', 'Street Lab', 'Tees', 't-shirt', 799, '#111111', '', '1583743814966-8936f5b7be1a'],
  ['Sand Print Tee', 'Street Lab', 'Tees', 't-shirt', 899, '#d9d0c1', '', '1576566588028-4147f3842f27'],
  ['Crest Black Tee', 'TryonInteraktv Basics', 'Tees', 't-shirt', 749, '#1b1b1b', '', '1618354691373-d851c5c3a990'],
  ['Cloud Sweatshirt', 'TryonInteraktv Basics', 'Outerwear', 'sweatshirt', 1299, '#f7f7f7', '', '1620799140408-edc6dcb6d633'],
  ['Heather Grey Hoodie', 'Northwood', 'Outerwear', 'hoodie', 1999, '#9ca3af', '', '1556821840-3a63f95609a7'],
  ['Rust Bomber Jacket', 'Northwood', 'Outerwear', 'bomber jacket', 2999, '#b8643f', 'Bestseller', '1591047139829-d91aecb6caea'],
  ['Biker Leather Jacket', 'Moto Co.', 'Outerwear', 'leather jacket', 5499, '#0f0f0f', '', '1551028719-00167b16eac5'],
  ['Windowpane Suit Blazer', 'TryonInteraktv Formal', 'Formal', 'suit blazer with waistcoat, shirt and tie', 6999, '#3d5a8a', '', '1594938298603-c8148c4dae35'],
  ['Scarlet Evening Gown', 'Maison Rouge', 'Women', 'full-length evening dress', 4499, '#c21d2b', '', '1595777457583-95e059d581b8', true],
  ['Crochet Fringe Poncho', 'Maison Rouge', 'Women', 'crochet poncho top', 1599, '#efe6cf', '', '1434389677669-e08b4cac3105'],
]
async function seedDemoCatalogue() {
  if (await Product.exists({ org: null })) return 0
  await Product.insertMany(DEMO.map(([name, brand, category, type, price, color, tag, img, fullOutfit]) => ({
    org: null, name, brand, category, type, price, color, tag, imageUrl: U(img), fullOutfit: !!fullOutfit,
  })))
  return DEMO.length
}

/* ====================================================================================================
 * Live try-on page (was public/live.html): the app opens /live in a WebView
 * ==================================================================================================== */

const LIVE_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no">
<meta name="robots" content="noindex">
<title>TryonInteraktv · Live try-on</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Lato:wght@400;700;900&display=swap">
<style>
  :root { --ink: #0b0b0f; --lime: #c8f169; --red: #e5484d; --glass: rgba(20, 20, 24, .55); --line: rgba(255, 255, 255, .12); }
  * { box-sizing: border-box; margin: 0; }
  html, body { height: 100%; background: #000; color: #fff; font: 14px/1.4 Lato, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; overflow: hidden; -webkit-user-select: none; user-select: none; }
  #out, #outv, #outfx, #cam { position: fixed; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  #out, #outv, #outfx { z-index: 1; opacity: 0; transition: opacity .4s; }
  #out.on, #outv.on, #outfx.on { opacity: 1; }
  #outfx { z-index: 2; pointer-events: none; }
  #cam { z-index: 0; }
  .mirror { transform: scaleX(-1); }
  #pip { position: fixed; right: 14px; bottom: calc(150px + env(safe-area-inset-bottom)); width: 92px; height: 160px; object-fit: cover; border-radius: 14px; border: 1px solid var(--line); z-index: 3; display: none; background: #111; }
  /* top left: garment card */
  .chip { position: fixed; left: 12px; top: calc(12px + env(safe-area-inset-top)); z-index: 6; display: flex; align-items: center; gap: 10px; height: 58px; padding: 6px 14px 6px 6px; border-radius: 16px; background: rgba(38, 38, 42, .62); border: 1px solid var(--line); max-width: calc(100vw - 90px); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); cursor: pointer; }
  .chip img { width: 46px; height: 46px; border-radius: 11px; object-fit: cover; background: #fff; flex: none; }
  .chip .ct { min-width: 0; }
  .chip .nm { display: flex; align-items: center; gap: 6px; font-weight: 700; font-size: 15px; }
  .chip .nm span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .chip .nm svg { flex: none; opacity: .75; }
  .chip small { display: flex; align-items: center; gap: 6px; font-size: 12.5px; color: rgba(255, 255, 255, .78); margin-top: 2px; }
  .chip small i { width: 7px; height: 7px; border-radius: 4px; background: #f5a524; }
  .chip small i.live { background: #22c55e; }
  .aitag { position: fixed; left: 12px; top: calc(94px + env(safe-area-inset-top)); z-index: 5; display: flex; align-items: center; gap: 6px; padding: 5px 11px; border-radius: 99px; background: rgba(255, 255, 255, .22); color: #fff; font-size: 12px; font-weight: 700; backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px); }
  /* top right: round buttons, one under the other */
  .rail { position: fixed; right: 12px; top: calc(12px + env(safe-area-inset-top)); z-index: 6; display: flex; flex-direction: column; gap: 10px; }
  .btn { width: 46px; height: 46px; border-radius: 23px; background: rgba(38, 38, 42, .62); border: 1px solid var(--line); color: #fff; display: grid; place-items: center; cursor: pointer; padding: 0; backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); }
  .btn.on { background: #fff; color: var(--ink); }
  /* right side: garment selector, opened by "Try on a garment" */
  .gsel { position: fixed; right: 12px; top: 50%; transform: translateY(-38%); z-index: 6; display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 10px 7px; border-radius: 40px; background: rgba(255, 255, 255, .2); border: 1px solid rgba(255, 255, 255, .25); max-height: 56vh; overflow-y: auto; scrollbar-width: none; backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px); }
  .gsel::-webkit-scrollbar { display: none; }
  .gsel button { flex: none; width: 46px; height: 46px; padding: 0; border: 0; border-radius: 50%; background: #fff; overflow: hidden; cursor: pointer; transition: width .15s, height .15s; }
  .gsel button img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .gsel button.on { width: 58px; height: 58px; box-shadow: 0 0 0 3px #fff, 0 4px 14px rgba(0, 0, 0, .35); }
  .gsel button:disabled { opacity: .5; }
  /* bottom: try-on button, photo button, time pill */
  .dock { position: fixed; left: 0; right: 0; bottom: calc(52px + env(safe-area-inset-bottom)); z-index: 6; display: flex; align-items: center; justify-content: center; gap: 12px; }
  .pillbtn { display: flex; align-items: center; gap: 10px; height: 54px; padding: 0 26px; border-radius: 99px; border: 0; background: #fff; color: var(--ink); font: 700 16px Lato, system-ui, sans-serif; box-shadow: 0 6px 20px rgba(0, 0, 0, .25); cursor: pointer; }
  .pillbtn:active { transform: scale(.97); }
  .badge { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(12px + env(safe-area-inset-bottom)); z-index: 6; display: none; gap: 8px; align-items: center; padding: 7px 14px; border-radius: 99px; background: rgba(38, 38, 42, .7); color: #fff; font-weight: 700; font-size: 12.5px; white-space: nowrap; backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px); }
  .badge i { width: 8px; height: 8px; border-radius: 4px; background: var(--red); animation: blink 1.2s infinite; }
  .snapflash { position: fixed; inset: 0; z-index: 9; background: #fff; opacity: 0; pointer-events: none; transition: opacity .25s; }
  .snapflash.on { opacity: .8; transition: none; }
  .panel { position: fixed; left: 0; right: 0; bottom: 0; z-index: 5; padding: 26px 18px calc(22px + env(safe-area-inset-bottom)); background: linear-gradient(transparent, rgba(0, 0, 0, .55)); }
  body.live .panel { bottom: calc(118px + env(safe-area-inset-bottom)); background: none; padding-top: 0; }
  .card { background: var(--glass); border: 1px solid var(--line); border-radius: 18px; padding: 14px; display: flex; gap: 12px; align-items: center; backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); }
  .card b { display: block; font-size: 14px; }
  .card small { display: block; color: rgba(255, 255, 255, .6); font-size: 12px; margin-top: 2px; }
  .spin { width: 22px; height: 22px; flex: none; border-radius: 50%; border: 3px solid rgba(255, 255, 255, .2); border-top-color: var(--lime); animation: rot 1s linear infinite; }
  .dot { width: 10px; height: 10px; flex: none; border-radius: 5px; background: var(--lime); }
  .bar { height: 4px; border-radius: 4px; background: rgba(255, 255, 255, .15); margin-top: 10px; overflow: hidden; }
  .bar div { height: 100%; width: 0; background: var(--lime); transition: width 1s linear; }
  .actions { display: flex; gap: 10px; margin-top: 12px; }
  .actions button { flex: 1; height: 48px; border-radius: 16px; border: 0; font-weight: 800; font-size: 14px; background: #fff; color: var(--ink); }
  .actions button.ghost { background: transparent; color: #fff; border: 1.5px solid var(--line); }
  .strip-old { display: flex; gap: 10px; overflow-x: auto; padding: 4px 2px 12px; scrollbar-width: none; -webkit-overflow-scrolling: touch; }
  .strip::-webkit-scrollbar { display: none; }
  .strip button { flex: none; width: 64px; padding: 0; border: 0; background: none; color: #fff; text-align: center; }
  .strip img { width: 64px; height: 84px; object-fit: cover; border-radius: 14px; border: 2px solid var(--line); background: #222; display: block; }
  .strip button.on img { border-color: var(--lime); }
  .strip button:disabled { opacity: .45; }
  .strip span { display: block; font-size: 10px; font-weight: 700; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .hidden { display: none !important; }
  @keyframes rot { to { transform: rotate(360deg); } }
  @keyframes blink { 50% { opacity: .2; } }
</style>
</head>
<body>
<video id="cam" class="mirror" playsinline muted autoplay></video>
<canvas id="out" class="mirror" width="480" height="832"></canvas>
<video id="outv" class="mirror" playsinline muted autoplay></video>
<canvas id="outfx" class="mirror"></canvas>
<video id="pip" class="mirror" playsinline muted autoplay></video>

<div class="chip" id="chip" role="button" aria-label="Change garment"><img id="gimg" alt=""><div class="ct"><div class="nm"><span id="gname">Live try-on</span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.17 6.81a2.83 2.83 0 0 0-4-4L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/></svg></div><small><i id="gdot"></i><span id="gstate">Connecting</span></small></div></div>
<div class="aitag hidden" id="aitag">AI Generated ✦</div>
<div class="rail">
  <button class="btn" id="close" aria-label="End try-on"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/></svg></button>
  <button class="btn" id="flip" aria-label="Flip camera"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 19H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5"/><path d="M13 5h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-5"/><circle cx="12" cy="12" r="3"/><path d="m18 22-3-3 3-3"/><path d="m6 2 3 3-3 3"/></svg></button>
  <button class="btn" id="settings" aria-label="Show my camera"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg></button>
</div>
<div class="gsel hidden" id="strip" aria-label="Choose a garment"></div>
<div class="dock hidden" id="dock">
  <button class="pillbtn" id="tryon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 5a2 2 0 1 1 2 2v1.6"/><path d="M12 8.6 3.3 15.2A1.5 1.5 0 0 0 4.2 18h15.6a1.5 1.5 0 0 0 .9-2.8L12 8.6z"/></svg><span>Try on a garment</span></button>
  <button class="btn" id="snap" aria-label="Save a photo"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg></button>
</div>
<div class="badge" id="badge"><i></i><span id="left">REC</span></div>
<div class="snapflash" id="snapflash"></div>

<div class="panel">
  <div class="card" id="card">
    <div class="spin" id="icon"></div>
    <div style="flex:1;min-width:0"><b id="title">Getting ready…</b><small id="sub">Checking the live server</small>
      <div class="bar hidden" id="bar"><div id="barFill"></div></div></div>
  </div>
  <div class="actions hidden" id="actions"><button class="ghost" id="done">Close</button><button id="again">Try again</button></div>
</div>

<canvas id="enc" width="480" height="832" class="hidden"></canvas>
<script>
(() => {
  'use strict'
  const W = 480, H = 832, FPS = 30
  const q = new URLSearchParams(location.hash.slice(1))
  const SID = q.get('s') || '', KEY = q.get('k') || ''
  const api = (p, opt = {}) => fetch(\`/api/live/\${SID}\${p}\${p.includes('?') ? '&' : '?'}k=\${encodeURIComponent(KEY)}\`, { cache: 'no-store', ...opt })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || \`Error \${r.status}\`), { status: r.status, code: j.code }); return j })
  const $ = id => document.getElementById(id)
  const cam = $('cam'), pip = $('pip'), out = $('out'), outv = $('outv'), outfx = $('outfx'), enc = $('enc')
  const octx = out.getContext('2d'), ectx = enc.getContext('2d')
  octx.imageSmoothingEnabled = true
  octx.imageSmoothingQuality = 'high'

  /* ---------- sharper picture on the phone's own GPU (WebGL): bicubic upscale + AMD FidelityFX RCAS ----------
     The 480x832 try-on is enlarged to the screen (at most 1920 px tall) with a Catmull-Rom bicubic filter, then
     sharpened with RCAS (robust contrast-adaptive sharpening) from AMD FidelityFX Super Resolution 1.0:
     strong on soft edges, gentle on flat areas, no halos. Costs ~1-2 ms a frame on a phone GPU, nothing on the
     server. Falls back to the plain picture without WebGL / high-precision shaders, on a GL error, or when the
     device is too slow. "#...&fx=0" in the page address turns it off; "fx=0.5" sets a softer strength (0-1).
     RCAS: Copyright (c) 2021 Advanced Micro Devices, Inc. MIT licence: permission is granted, free of charge,
     to use, copy, modify, merge, publish, distribute, sublicense and/or sell copies, provided this notice is kept.
     THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND. */
  const fx = (() => {
    const off = { ok: false, draw() {}, disable() {} }
    const opt = q.get('fx')
    if (opt === '0') return off
    const sharp = opt !== null && opt !== '' && !Number.isNaN(Number(opt)) ? Math.max(0, Math.min(1, Number(opt))) : 0.8
    let gl = null
    try { gl = outfx.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' }) } catch (_) {}
    if (!gl) return off
    const hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)
    if (!hp || hp.precision < 16) return off
    const VS = 'attribute vec2 p; varying vec2 uv; void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }'
    const UP = [ // Catmull-Rom bicubic in 9 bilinear taps
      'precision highp float; uniform sampler2D t; uniform vec2 size; varying vec2 uv;',
      'void main() {',
      '  vec2 sp = uv * size; vec2 t1 = floor(sp - 0.5) + 0.5; vec2 f = sp - t1;',
      '  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)); vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);',
      '  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)); vec2 w3 = f * f * (-0.5 + 0.5 * f);',
      '  vec2 w12 = w1 + w2; vec2 t0 = (t1 - 1.0) / size; vec2 t3 = (t1 + 2.0) / size; vec2 tm = (t1 + w2 / w12) / size;',
      '  vec4 c = texture2D(t, vec2(t0.x, t0.y)) * w0.x * w0.y + texture2D(t, vec2(tm.x, t0.y)) * w12.x * w0.y + texture2D(t, vec2(t3.x, t0.y)) * w3.x * w0.y',
      '         + texture2D(t, vec2(t0.x, tm.y)) * w0.x * w12.y + texture2D(t, tm) * w12.x * w12.y + texture2D(t, vec2(t3.x, tm.y)) * w3.x * w12.y',
      '         + texture2D(t, vec2(t0.x, t3.y)) * w0.x * w3.y + texture2D(t, vec2(tm.x, t3.y)) * w12.x * w3.y + texture2D(t, vec2(t3.x, t3.y)) * w3.x * w3.y;',
      '  gl_FragColor = vec4(clamp(c.rgb, 0.0, 1.0), 1.0);',
      '}',
    ].join(' ')
    const RC = [ // FidelityFX RCAS
      'precision highp float; uniform sampler2D t; uniform vec2 size; uniform float sharp; varying vec2 uv;',
      'float lum(vec3 c) { return c.g + 0.5 * (c.r + c.b); }',
      'void main() {',
      '  vec2 px = 1.0 / size;',
      '  vec3 b = texture2D(t, uv + vec2(0.0, px.y)).rgb; vec3 d = texture2D(t, uv - vec2(px.x, 0.0)).rgb;',
      '  vec3 e = texture2D(t, uv).rgb;',
      '  vec3 f = texture2D(t, uv + vec2(px.x, 0.0)).rgb; vec3 h = texture2D(t, uv - vec2(0.0, px.y)).rgb;',
      '  vec3 mn4 = min(min(b, d), min(f, h)); vec3 mx4 = max(max(b, d), max(f, h));',
      '  vec3 hitMin = min(mn4, e) / (4.0 * mx4 + 0.0001);',
      '  vec3 hitMax = (1.0 - max(mx4, e)) / (4.0 * mn4 - 4.0 - 0.0001);',
      '  vec3 l3 = max(-hitMin, hitMax);',
      '  float lobe = max(-0.1875, min(max(l3.r, max(l3.g, l3.b)), 0.0)) * sharp;',
      '  float bL = lum(b); float dL = lum(d); float eL = lum(e); float fL = lum(f); float hL = lum(h);',
      '  float nz = abs(0.25 * (bL + dL + fL + hL) - eL);',
      '  float rng = max(max(max(bL, dL), max(fL, hL)), eL) - min(min(min(bL, dL), min(fL, hL)), eL);',
      '  lobe *= 1.0 - 0.5 * clamp(nz / max(rng, 0.0001), 0.0, 1.0);',
      '  vec3 c = (lobe * (b + d + f + h) + e) / (4.0 * lobe + 1.0);',
      '  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);',
      '}',
    ].join(' ')
    function program(fs) {
      const p = gl.createProgram()
      for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type)
        gl.shaderSource(s, src)
        gl.compileShader(s)
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader')
        gl.attachShader(p, s)
      }
      gl.bindAttribLocation(p, 0, 'p')
      gl.linkProgram(p)
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link')
      return { p, t: gl.getUniformLocation(p, 't'), size: gl.getUniformLocation(p, 'size'), sharp: gl.getUniformLocation(p, 'sharp') }
    }
    function texture() {
      const tx = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, tx)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      return tx
    }
    let up, rc, src, mid, fb
    try {
      up = program(UP)
      rc = program(RC)
      const quad = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, quad)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
      src = texture()
      mid = texture()
      fb = gl.createFramebuffer()
    } catch (e) {
      console.warn('[fx] off:', e.message)
      return off
    }
    let sw = 0, sh = 0, ow = 0, oh = 0, frames = 0, slowMs = 0
    let maxH = 1920 // output height cap: lowered step by step on a slow phone, the sharpening itself always stays on
    function resize(w, h) { // the source's shape, enlarged to the size it is shown at, at most maxH px tall
      const k = Math.max(innerWidth / w, innerHeight / h) * (window.devicePixelRatio || 1)
      const s = Math.max(1, Math.min(k, maxH / Math.max(w, h)))
      ow = Math.round(w * s)
      oh = Math.round(h * s)
      outfx.width = ow
      outfx.height = oh
      gl.bindTexture(gl.TEXTURE_2D, mid)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ow, oh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mid, 0)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer')
      sw = w
      sh = h
    }
    function pass(pr, target, input, w, h) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target)
      gl.viewport(0, 0, ow, oh)
      gl.useProgram(pr.p)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, input)
      gl.uniform1i(pr.t, 0)
      gl.uniform2f(pr.size, w, h)
      if (pr.sharp) gl.uniform1f(pr.sharp, sharp)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }
    const me = {
      ok: true,
      draw(el) { // one new frame from the <video> (WebRTC) or the 2D canvas (relay)
        if (!me.ok) return
        const w = el.videoWidth || el.width, h = el.videoHeight || el.height
        if (!w || !h || (el.readyState !== undefined && el.readyState < 2)) return
        const t0 = performance.now()
        try {
          if (w !== sw || h !== sh) resize(w, h)
          gl.bindTexture(gl.TEXTURE_2D, src)
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el)
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
          pass(up, fb, src, w, h)
          pass(rc, null, mid, ow, oh)
          if (gl.getError() === gl.CONTEXT_LOST_WEBGL) throw new Error('context lost')
        } catch (e) {
          console.warn('[fx] off:', e.message)
          return me.disable()
        }
        // slow on this device (over 12 ms a frame on average over 90 frames): sharpen at a smaller size, never switch off
        if (frames < 90 && maxH > 1280) {
          slowMs += performance.now() - t0
          if (++frames === 90 && slowMs / 90 > 12) {
            maxH = maxH > 1440 ? 1440 : 1280
            console.warn('[fx] slow: output capped at ' + maxH + ' px')
            frames = 0; slowMs = 0; sw = 0 // re-measure at the new size
          }
        }
      },
      disable() {
        if (!me.ok) return
        me.ok = false
        const was = outfx.classList.contains('on')
        outfx.classList.remove('on')
        if (was) for (const el of [out, outv]) if (el.dataset.live) el.classList.add('on')
      },
    }
    outfx.addEventListener('webglcontextlost', e => { e.preventDefault(); me.disable() })
    return me
  })()
  const post = m => { try { window.ReactNativeWebView?.postMessage(JSON.stringify(m)) } catch (_) {} }

  let facing = 'user', stream = null, ws = null, sending = false, inflight = 0
  let cardTimer = 0, changing = null, current = '', garmentsLoaded = false
  let prompt = '', refImage = '', endsAt = 0, phase = 'wait', closed = false, retries = 0, minutes = 5, billed = false
  // WebRTC mode: camera and try-on travel as H.264 video through the TURN relay; JSON rides the "ctl" data channel
  let pc = null, dc = null, camSender = null, rtcMode = false, noRtc = false, rtcIn = 0, rtcOut = 0
  const ctlOpen = () => rtcMode ? !!dc && dc.readyState === 'open' : !!ws && ws.readyState === 1
  const sendCtl = m => { const t = JSON.stringify(m); if (rtcMode) { if (dc && dc.readyState === 'open') dc.send(t) } else if (ws && ws.readyState === 1) ws.send(t) }

  function show(title, sub = '', { spin = true, actions = false, bar = null } = {}) {
    $('card').classList.remove('hidden')
    clearTimeout(cardTimer)
    $('title').textContent = title
    $('sub').textContent = sub
    $('icon').className = spin ? 'spin' : 'dot'
    $('actions').classList.toggle('hidden', !actions)
    $('bar').classList.toggle('hidden', bar === null)
    if (bar !== null) $('barFill').style.width = \`\${Math.round(bar * 100)}%\`
  }
  const fmt = s => { s = Math.max(0, Math.round(s)); return s >= 60 ? \`\${Math.floor(s / 60)} min \${s % 60 ? \`\${s % 60} s\` : ''}\`.trim() : \`\${s} s\` }
  const fail = (title, sub, extra = {}) => { phase = 'ended'; stopStream(); show(title, sub, { spin: false, actions: true }); post({ type: 'error', message: sub || title, ...extra }) }

  /* ---------- camera ---------- */
  async function openCamera() {
    if (stream) stream.getTracks().forEach(t => t.stop())
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } })
    cam.srcObject = pip.srcObject = stream
    const m = facing === 'user'
    for (const el of [cam, pip, out, outv, outfx]) el.classList.toggle('mirror', m)
  }

  // Draw the camera into the 480x832 portrait frame the model expects (centre crop, like object-fit: cover).
  function drawFrame() {
    const vw = cam.videoWidth, vh = cam.videoHeight
    if (!vw || !vh) return false
    const s = Math.max(W / vw, H / vh), dw = vw * s, dh = vh * s
    ectx.drawImage(cam, (W - dw) / 2, (H - dh) / 2, dw, dh)
    return true
  }
  /* Camera frames are cropped + resized by the browser (createImageBitmap) and JPEG-encoded on a background
   * thread (OffscreenCanvas in a Worker), so the page's main thread stays free and the phone can keep 30 FPS.
   * Older WebViews without OffscreenCanvas fall back to the main-thread canvas. */
  const stats = { up: 0, down: 0 }
  let encoder = null
  try {
    if (typeof OffscreenCanvas === 'function' && typeof createImageBitmap === 'function') {
      const src = \`const c = new OffscreenCanvas(\${W}, \${H}), x = c.getContext('2d');
        onmessage = async e => { x.drawImage(e.data, 0, 0, \${W}, \${H}); e.data.close(); postMessage(await c.convertToBlob({ type: 'image/jpeg', quality: 0.5 })) }\`
      encoder = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })))
      encoder.onmessage = e => { inflight--; if (sending && ws && ws.readyState === 1) { ws.send(e.data); stats.up++ } }
      encoder.onerror = () => { encoder = null; inflight = 0 }
    }
  } catch (_) { encoder = null }
  function grab() { // centre crop to the 480x832 portrait frame, resized in the same step
    const vw = cam.videoWidth, vh = cam.videoHeight
    if (!vw || !vh) return null
    const s = Math.min(vw / W, vh / H), sw = W * s, sh = H * s
    return createImageBitmap(cam, (vw - sw) / 2, (vh - sh) / 2, sw, sh, { resizeWidth: W, resizeHeight: H, resizeQuality: 'medium' })
  }
  function sendLoop() {
    if (!sending) return
    setTimeout(sendLoop, 1000 / FPS)
    if (!ws || ws.readyState !== 1 || inflight > 2 || ws.bufferedAmount > 300000) return
    if (encoder) {
      const job = grab()
      if (!job) return
      inflight++
      job.then(bmp => encoder ? encoder.postMessage(bmp, [bmp]) : (bmp.close(), inflight--), () => { inflight-- })
      return
    }
    if (inflight > 1 || !drawFrame()) return
    inflight++
    enc.toBlob(b => { inflight--; if (b && sending && ws && ws.readyState === 1) { ws.send(b); stats.up++ } }, 'image/jpeg', 0.5) // ~20 KB a frame
  }
  setInterval(() => {
      + (rtcMode ? ' · WebRTC' : ' · relay') + (fx.ok ? ' · sharp' : '') // route + whether the phone-side sharpening runs
    stats.up = 0; stats.down = 0
  }, 1000)

  /* ---------- GPU stream ---------- */
  function stopStream() {
    sending = false
    while (queue.length) queue.shift().close?.()
    playing = false
    if (ws) { try { ws.close() } catch (_) {} ws = null }
    cleanupRtc()
  }

  /* ---------- WebRTC (H.264 through the TURN relay on our VPS) ---------- */
  function cleanupRtc() {
    const p = pc
    pc = null
    camSender = null
    rtcMode = false
    if (dc) { try { dc.close() } catch (_) {} dc = null }
    if (p) { p.onconnectionstatechange = null; try { p.close() } catch (_) {} }
    outv.srcObject = null
  }
  const iceDone = (p, ms) => new Promise(res => {
    if (p.iceGatheringState === 'complete') return res()
    const t = setTimeout(res, ms)
    p.addEventListener('icegatheringstatechange', () => { if (p.iceGatheringState === 'complete') { clearTimeout(t); res() } })
  })
  async function tuneSender() { // ~540p, 30 FPS, 2.5 Mbit/s: enough for the 480x832 crop, light on the phone uplink
    if (!camSender) return
    try {
      const p = camSender.getParameters()
      if (!p.encodings || !p.encodings.length) p.encodings = [{}]
      const st = camSender.track?.getSettings?.() || {}
      const short = Math.min(st.width || 720, st.height || 1280)
      Object.assign(p.encodings[0], { maxBitrate: 2500000, maxFramerate: 30, scaleResolutionDownBy: Math.max(1, short / 540) })
      p.degradationPreference = 'maintain-framerate'
      await camSender.setParameters(p)
    } catch (_) {}
  }
  function watchOut() { // count shown frames and reveal the video on the first real one
    if (!outv.requestVideoFrameCallback) { outv.addEventListener('playing', () => markLive(outv), { once: true }); return }
    const cb = () => { if (!rtcMode) return; stats.down++; fx.draw(outv); markLive(outv); outv.requestVideoFrameCallback(cb) }
    outv.requestVideoFrameCallback(cb)
  }
  async function startRtc(start) {
    rtcMode = true
    pc = new RTCPeerConnection({ iceServers: start.rtc.iceServers, bundlePolicy: 'max-bundle' })
    const p = pc
    dc = p.createDataChannel('ctl', { ordered: true })
    dc.onmessage = e => { try { onJson(JSON.parse(e.data)) } catch (_) {} }
    const tr = p.addTransceiver(stream.getVideoTracks()[0], { direction: 'sendrecv', streams: [stream] })
    camSender = tr.sender
    try { // prefer H.264: phones encode and decode it in hardware
      const caps = RTCRtpReceiver.getCapabilities?.('video')
      const h264 = caps ? caps.codecs.filter(c => /h264/i.test(c.mimeType)) : []
      if (h264.length && tr.setCodecPreferences) tr.setCodecPreferences([...h264, ...caps.codecs.filter(c => !/h264/i.test(c.mimeType))])
    } catch (_) {}
    p.ontrack = e => { outv.srcObject = e.streams[0] || new MediaStream([e.track]); outv.play().catch(() => {}); watchOut() }
    const connected = new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('WebRTC timeout')), 15000)
      p.onconnectionstatechange = () => {
        const s = p.connectionState
        if (s === 'connected') { clearTimeout(t); res() } else if (s === 'failed') { clearTimeout(t); rej(new Error('WebRTC failed')) }
        if (p === pc && (phase === 'live' || phase === 'queue')) onRtcState(s)
      }
    })
    await p.setLocalDescription(await p.createOffer())
    await iceDone(p, 2500)
    const ans = await api('/rtc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sdp: p.localDescription.sdp, type: 'offer' }) })
    await p.setRemoteDescription(ans)
    await connected
    tuneSender()
  }
  function onRtcState(s) { // a running WebRTC session dropped
    if (s !== 'failed' && s !== 'closed') return
    if (closed || phase === 'ended') return
    cleanupRtc()
    if (Date.now() >= endsAt) return finish()
    if (retries++ < 3) { show('Reconnecting…', 'The connection dropped'); setTimeout(connect, 1500) } else fail('Connection lost', 'The live server stopped answering. Please try again.')
  }

  async function connect() {
    phase = 'connecting'
    show('Connecting to the GPU…', 'Almost there')
    let start
    try { start = await api('/start', { method: 'POST' }) } catch (e) {
      if (e.code === 'GPU_NOT_READY') { phase = 'wait'; return setTimeout(poll, 3000) }
      return fail('Could not start the live try-on', e.message, { code: e.code })
    }
    if (start.balance !== undefined) post({ type: 'balance', balance: start.balance })
    if (start.guest) post({ type: 'guest', ...start.guest })
    prompt = start.prompt
    endsAt = Number.isFinite(start.secondsLeft) ? Date.now() + start.secondsLeft * 1000 : new Date(start.endsAt).getTime()
    if (start.rtc && !noRtc && window.RTCPeerConnection) {
      try { return await startRtc(start) } catch (_) { noRtc = true; cleanupRtc() } // fall back to the WebSocket route
      if (closed || phase === 'ended') return
    }
    ws = new WebSocket(start.ws)
    ws.binaryType = 'blob'
    ws.onmessage = ev => typeof ev.data === 'string' ? onJson(JSON.parse(ev.data)) : onFrame(ev.data)
    ws.onclose = () => {
      const wasLive = phase === 'live' || phase === 'queue' || phase === 'connecting'
      sending = false
      ws = null
      if (closed || phase === 'ended') return
      if (Date.now() >= endsAt) return finish()
      if (wasLive && retries++ < 3) { show('Reconnecting…', 'The connection dropped'); setTimeout(connect, 1500) }
      else fail('Connection lost', 'The live server stopped answering. Please try again.')
    }
  }
  function onJson(m) {
    switch (m.type) {
      case 'queue_position':
        phase = 'queue'
        show('Someone else is trying on', \`You are next in line\${m.position > 1 ? \` (\${m.position} ahead)\` : ''}\`)
        break
      case 'session_granted':
        sendCtl({ type: 'start', source: 'camera', prompt, ref_image: refImage, fps: FPS, width: W, height: H, input_codec: 'mjpeg', output_codec: 'mjpeg', output_quality: rtcMode ? 92 : 82 })
        break
      case 'drape_stats':
        rtcIn = m.in_fps || 0
        rtcOut = m.out_fps || 0
        break
      case 'started':
        phase = 'live'
        retries = 0
        if (!rtcMode && !sending) { sending = true; sendLoop() } // WebRTC: the camera track is already streaming
        if (changing) { // a garment switch went through
          changing = null
          flash('Garment changed', 'Give it a second to appear')
          renderStrip()
          break
        }
        show('Stand back so your upper body is in view', 'Your try-on appears in a moment', { spin: true })
        post({ type: 'started' })
        loadGarments()
        break
      case 'garment_change_rejected':
        changing = null
        renderStrip()
        flash('Could not change the garment', m.message || 'Try again in a moment.')
        break
      case 'waiting_face': case 'no_person':
        show('Step into view', 'Face the camera with your upper body visible')
        break
      case 'session_timeout':
        finish()
        break
      case 'error': case 'garment_change_rejected': case 'ingest_rejected':
        if (phase !== 'live') fail('The live try-on stopped', m.message || 'Please try again.')
        break
    }
  }
  /* ---------- smooth playback ----------
   * The GPU makes video in chunks: a burst of frames about every 0.4 s. Drawing each frame the moment it
   * arrives looks like jump-pause-jump. Instead frames go into a short queue and are shown at the rate
   * they arrive on average, so the motion is steady (adds about one chunk of delay). */
  const queue = []
  let rate = 20, lastArrival = 0, nextAt = 0, playing = false
  const PREBUFFER = 6, MAX_QUEUE = 48
  function onFrame(blob) {
    const now = performance.now()
    if (lastArrival) {
      const gap = Math.min(1000, now - lastArrival)
      rate = rate * 0.97 + (1000 / Math.max(gap, 5)) * 0.03 // smoothed frames per second the GPU delivers
    }
    lastArrival = now
    createImageBitmap(blob).then(bmp => {
      queue.push(bmp)
      while (queue.length > MAX_QUEUE) queue.shift().close?.() // far behind: drop the oldest
    }, () => {})
  }
  function render(now) {
    requestAnimationFrame(render)
    if (rtcMode && fx.ok && !outv.requestVideoFrameCallback) fx.draw(outv) // older WebViews: redraw every screen frame
    if (!playing) {
      if (queue.length < PREBUFFER) return
      playing = true
      nextAt = now
    }
    if (!queue.length) { playing = false; return } // ran dry: wait for the next chunk to rebuild the buffer
    if (now < nextAt) return
    const fps = Math.max(8, Math.min(30, rate))
    // keep about two chunks buffered: play a little faster when the queue grows, slower when it runs low
    const adjust = queue.length > 16 ? 1.15 : queue.length < 4 ? 0.85 : 1
    nextAt = Math.max(nextAt + 1000 / (fps * adjust), now - 50)
    const bmp = queue.shift()
    octx.drawImage(bmp, 0, 0, out.width, out.height)
    fx.draw(out)
    stats.down++
    bmp.close?.()
    markLive(out)
  }
  function markLive(el) { // first try-on frame: show it over the camera (the sharpened copy when it works)
    el.dataset.live = '1'
    const shown = fx.ok ? outfx : el
    if (shown.classList.contains('on')) return
    shown.classList.add('on')
    if (!changing) $('card').classList.add('hidden')
    pip.style.display = showPip ? 'block' : 'none'
    $('badge').style.display = 'flex'
    document.body.classList.add('live')
    $('dock').classList.remove('hidden')
    $('aitag').classList.remove('hidden')
    $('gdot').className = 'live'
    $('gstate').textContent = 'Live'
    renderStrip()
  }
  requestAnimationFrame(render)
  /* ---------- change garment while live ---------- */
  let garments = []
  function flash(title, sub) {
    show(title, sub, { spin: false })
    cardTimer = setTimeout(() => { if (phase === 'live') $('card').classList.add('hidden') }, 2500)
  }
  async function loadGarments() {
    if (garmentsLoaded) return
    garmentsLoaded = true
    try {
      const j = await api('/garments')
      garments = j.garments || []
      current = String(j.current || '')
      renderStrip()
    } catch (_) { garmentsLoaded = false }
  }
  let stripOpen = false, showPip = false
  function setStrip(open) {
    stripOpen = open && garments.length > 1 && phase === 'live'
    $('tryon').classList.toggle('open', stripOpen)
    renderStrip()
  }
  function renderStrip() {
    const el = $('strip')
    el.classList.toggle('hidden', !stripOpen || garments.length < 2 || phase !== 'live')
    el.replaceChildren(...garments.map(g => {
      const b = document.createElement('button')
      b.className = String(g._id) === current ? 'on' : ''
      b.disabled = !!changing
      b.setAttribute('aria-label', g.name)
      const img = document.createElement('img')
      img.loading = 'lazy'
      img.alt = ''
      img.src = \`/api/live/\${SID}/garments/\${g._id}/image?k=\${encodeURIComponent(KEY)}\`
      b.title = g.name
      b.append(img)
      b.onclick = () => changeGarment(g)
      return b
    }))
  }
  async function changeGarment(g) {
    if (changing || String(g._id) === current || phase !== 'live' || !ctlOpen()) return
    changing = String(g._id)
    renderStrip()
    show(\`Changing to \${g.name}…\`, 'Keep standing in view', { spin: true })
    try {
      const j = await api('/garment', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: g._id }) })
      const img = await fetch(\`/api/live/\${SID}/garments/\${g._id}/image?k=\${encodeURIComponent(KEY)}\`)
      if (!img.ok) throw new Error('This garment is not available')
      const blob = await img.blob()
      const data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob) })
      prompt = j.prompt
      refImage = data
      current = String(g._id)
      $('gname').textContent = j.name
      $('gimg').src = URL.createObjectURL(blob)
      sendCtl({ type: 'change_garment', source: 'camera', prompt, ref_image: refImage, fps: FPS, width: W, height: H, input_codec: 'mjpeg', output_codec: 'mjpeg', output_quality: rtcMode ? 92 : 82 })
      setTimeout(() => { if (changing === String(g._id)) { changing = null; renderStrip() } }, 30000) // no answer: unlock
    } catch (e) {
      changing = null
      renderStrip()
      flash('Could not change the garment', e.message || 'Try again in a moment.')
    }
  }

  function finish() {
    phase = 'ended'
    $('strip').classList.add('hidden')
    $('dock').classList.add('hidden')
    $('aitag').classList.add('hidden')
    document.body.classList.remove('live')
    $('gdot').className = ''
    $('gstate').textContent = 'Ended'
    stopStream()
    api('/end', { method: 'POST' }).catch(() => {})
    out.classList.remove('on')
    outv.classList.remove('on')
    outfx.classList.remove('on')
    delete out.dataset.live
    delete outv.dataset.live
    pip.style.display = 'none'
    $('badge').style.display = 'none'
    show('Your live try-on has ended', 'Start another from the app.', { spin: false, actions: true })
    post({ type: 'ended' })
  }

  /* ---------- waiting for the GPU ---------- */
  let started = Date.now(), firstEta = 0
  async function poll() {
    if (closed || phase !== 'wait') return
    let st
    try { st = await api('') } catch (e) {
      if (e.status === 404) return fail('This try-on link has expired', 'Start a new live try-on from the app.')
      show('Checking the live server…', 'Retrying', { spin: true }); return setTimeout(poll, 4000)
    }
    minutes = st.minutes || minutes
    if (st.ratePerHour) billed = true
    if (st.status === 'processing' && st.endsAt) return connect() // reopened page: rejoin the running session
    if (st.status !== 'queued') return finish()
    if (st.ready) return connect()
    const g = st.gpu || {}
    if (g.state === 'switched_off' || g.state === 'unavailable') return fail('Live try-on is not available right now', 'Please try again during shop hours.', { code: 'GPU_UNAVAILABLE' })
    const eta = g.etaSeconds || 180
    if (!firstEta) firstEta = eta + (Date.now() - started) / 1000
    const done = Math.min(0.97, (Date.now() - started) / 1000 / firstEta)
    show(g.state === 'starting' || g.state === 'off' ? 'Starting the GPU…' : 'Waiting for the GPU…',
      eta > 400 ? \`Setting up a new GPU, about \${fmt(eta)}. This happens rarely.\` : \`About \${fmt(eta)}. The first try-on after a break takes longest.\`, { bar: done })
    setTimeout(poll, 3000)
  }

  /* ---------- timer + keep-alive ---------- */
  setInterval(() => {
    if (phase === 'live' && endsAt) {
      const left = (endsAt - Date.now()) / 1000
      const used = Math.max(0, minutes * 60 - left)
      $('left').textContent = (billed ? 'REC · ' + fmt(used) + ' billed · ' : 'REC · ') + fmt(left) + ' left'
      if (left <= 0) finish()
    }
  }, 1000)
  // keep-alive; also charges the minutes used. The session ends here when the shop's credits run out.
  setInterval(() => {
    if (phase !== 'live' && phase !== 'queue' && phase !== 'connecting') return
    api('').then(st => {
      if (st && st.balance !== undefined) post({ type: 'balance', balance: st.balance })
      if (phase !== 'live' || !st || st.status === 'processing') return
      if (/credits ran out/i.test(st.error || '')) return fail('Your credits ran out', 'Buy more credits in the TryonInteraktv app to continue.', { code: 'INSUFFICIENT_CREDITS' })
      finish()
    }).catch(() => {})
  }, 15000)

  /* ---------- buttons ---------- */
  function close() {
    closed = true
    stopStream()
    if (stream) stream.getTracks().forEach(t => t.stop())
    if (phase !== 'ended') navigator.sendBeacon?.(\`/api/live/\${SID}/end?k=\${encodeURIComponent(KEY)}\`)
    post({ type: 'close' })
  }
  $('close').onclick = close
  $('done').onclick = close
  $('tryon').onclick = () => {
    if (garments.length < 2) return flash('Only one garment', 'Add more garments in the app to switch here.')
    setStrip(!stripOpen)
  }
  $('chip').onclick = () => { if (phase === 'live' && garments.length > 1) setStrip(!stripOpen) }
  $('settings').onclick = () => {
    showPip = !showPip
    $('settings').classList.toggle('on', showPip)
    if (phase === 'live') pip.style.display = showPip ? 'block' : 'none'
    flash(showPip ? 'Your camera is shown' : 'Camera preview hidden', showPip ? 'Small window at the bottom right' : 'Tap the gear to show it again')
  }
  // Photo of the current try-on frame: the app saves it to the gallery.
  $('snap').onclick = () => {
    const src = outv.classList.contains('on') || outv.dataset.live ? outv : out
    const w = src.videoWidth || src.width, h = src.videoHeight || src.height
    if (!w || !h) return
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const x = c.getContext('2d')
    x.translate(w, 0)
    x.scale(-1, 1) // the screen shows a mirror image: save what the customer sees
    x.drawImage(src, 0, 0, w, h)
    const fl = $('snapflash')
    fl.classList.add('on')
    setTimeout(() => fl.classList.remove('on'), 60)
    post({ type: 'snapshot', data: c.toDataURL('image/jpeg', 0.92) })
  }
  $('again').onclick = () => post({ type: 'again' })
  $('flip').onclick = async () => {
    facing = facing === 'user' ? 'environment' : 'user'
    try {
      await openCamera()
      if (camSender) { await camSender.replaceTrack(stream.getVideoTracks()[0]); tuneSender() } // WebRTC: swap without renegotiating
    } catch (_) {}
  }
  window.addEventListener('pagehide', () => { if (!closed && phase !== 'ended') navigator.sendBeacon?.(\`/api/live/\${SID}/end?k=\${encodeURIComponent(KEY)}\`) })

  /* ---------- boot ---------- */
  async function boot() {
    if (!SID || !KEY) return fail('This try-on link is not valid', 'Start a live try-on from the app.')
    if (!navigator.mediaDevices?.getUserMedia) return fail('Camera not supported here', 'Open the try-on from the TryonInteraktv app.')
    try { await openCamera() } catch (_) { return fail('Camera access needed', 'Allow the camera for TryonInteraktv, then try again.', { code: 'CAMERA' }) }
    try {
      const st = await api('')
      $('gname').textContent = st.product?.name || 'Live try-on'
      const img = await fetch(\`/api/live/\${SID}/garment?k=\${encodeURIComponent(KEY)}\`)
      if (!img.ok) throw new Error('garment')
      const blob = await img.blob()
      $('gimg').src = URL.createObjectURL(blob)
      refImage = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob) })
    } catch (e) {
      return fail(e.status === 404 ? 'This try-on link has expired' : 'Could not load the garment', 'Start a new live try-on from the app.')
    }
    poll()
  }
  boot()
})()
</script>
</body>
</html>
`

/* ====================================================================================================
 * First super admin (was scripts/create-admin.js)
 * Creates (or resets) a super admin.
 *   npm run create-admin -- --email you@company.com --name "Your Name"
 * The password is asked for interactively (never pass it on the command line: it stays in shell history).
 * ==================================================================================================== */

async function createAdmin() {
  const arg = name => {
    const i = process.argv.indexOf(`--${name}`)
    return i > -1 ? process.argv[i + 1] : undefined
  }

  function askHidden(question) {
    return new Promise(resolve => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
      rl._writeToOutput = s => { if (s.includes(question)) process.stdout.write(s) }
      rl.question(question, answer => { rl.close(); process.stdout.write('\n'); resolve(answer) })
    })
  }

  assertConfig()
  const email = String(arg('email') || '').toLowerCase().trim()
  const name = String(arg('name') || 'Super Admin').trim()
  if (!email) { console.error('Usage: npm run create-admin -- --email you@company.com --name "Your Name"'); process.exit(1) }

  const password = process.env.ADMIN_PASSWORD || await askHidden('New admin password (8+ chars, letters and numbers): ')
  try { validatePassword(password) } catch (e) { console.error(e.message); process.exit(1) }

  await mongoose.connect(config.mongoUri)
  const passwordHash = await hashPassword(password)
  const existing = await User.findOne({ email })
  if (existing) {
    existing.role = 'super_admin'
    existing.status = 'active'
    existing.passwordHash = passwordHash
    existing.tokenVersion = (existing.tokenVersion || 0) + 1
    await existing.save()
    console.log(`Updated ${email}: now super admin with the new password.`)
  } else {
    await User.create({ name, email, role: 'super_admin', passwordHash })
    console.log(`Created super admin ${email}.`)
  }
  await mongoose.disconnect()
}

/* ====================================================================================================
 * Start (was the old server.js)
 * ==================================================================================================== */

async function start() {
  assertConfig()
  await checkModelAccess()
  mongoose.set('strictQuery', true)
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 15000 })
  if (await migrateSettings()) console.log('Settings moved to the live RTX 5090 GPU profile')
  await getSettings({ fresh: true })
  const seeded = await seedDemoCatalogue()
  if (seeded) console.log(`Seeded ${seeded} demo garments for guest mode`)

  const server = createApp().listen(config.port, () => {
    console.log(`TryonInteraktv server on :${config.port} · live video try-on · GPU: ${vastConfigured() ? 'Vast.ai' : 'not configured'}`)
  })
  attachRelay(server) // phone <-> server <-> GPU video relay (no Cloudflare needed)
  server.requestTimeout = 16 * 60_000 // a live try-on upload can be slow on mobile data
  startGpuLoop()

  const shutdown = async signal => {
    console.log(`${signal}: shutting down`)
    stopGpuLoop()
    server.close()
    await mongoose.disconnect().catch(() => {})
    process.exit(0)
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('unhandledRejection', e => console.error('[unhandledRejection]', e))
}

// Start the API unless a maintenance command or the test harness is running.
console.log(`[drape] server.js loaded (node ${process.version})`)
const isMain = process.env.DRAPE_NO_START !== '1'
if (isMain) {
  if (process.argv[2] === 'create-admin') await createAdmin()
  else if (process.argv[2] === 'check-model') process.exitCode = await checkModelAccess() ? 0 : 1
  else if (process.argv[2] === 'upload-model-r2') process.exitCode = await uploadModelR2() ? 0 : 1
  else if (process.argv[2] === 'check-r2') process.exitCode = await checkR2() ? 0 : 1
  else await start()
}

export {
  presignV4,
  config,
  assertConfig,
  HttpError,
  httpError,
  sleep,
  isId,
  assertId,
  str,
  escapeRegex,
  EMAIL,
  intIn,
  page,
  sniffImage,
  sniffVideo,
  rateLimit,
  clean,
  buildVideoPrompt,
  User,
  Image,
  CATEGORIES,
  Product,
  CreditRequest,
  Transaction,
  Payment,
  billLive,
  liveDue,
  seal,
  unseal,
  setCashfreeFetch,
  verifyPayment,
  Job,
  BlobDoc,
  GpuServer,
  AutoRentLog,
  KeyStore,
  Settings,
  Audit,
  GuestUsage,
  getSettings,
  clearSettingsCache,
  migrateSettings,
  debitCredits,
  addCredits,
  audit,
  useGuestQuota,
  refundGuestQuota,
  guestUsage,
  hashPassword,
  checkPassword,
  validatePassword,
  signToken,
  requireUser,
  requireOrg,
  requireAdmin,
  optionalUser,
  guestId,
  productImageUrl,
  productJson,
  loadGarmentImage,
  vast,
  vastConfigured,
  setVastClient,
  OFFER_TYPES,
  offerQuery,
  autoRentQuery,
  autoRentCandidates,
  normaliseOffers,
  rentBody,
  turnEnabled,
  iceServers,
  driveEnabled,
  driveAccessToken,
  setDriveTokenImpl,
  setSshImpl,
  setupCommandFor,
  serverBase,
  runSetup,
  autoSetup,
  _resetSetupForTests,
  setWorkerFetch,
  workerKey,
  pushRecent,
  workerRtcOffer,
  touch,
  wake,
  kick,
  inSchedule,
  serverState,
  startServer,
  stopServer,
  autoRent,
  workerByKey,
  workerPush,
  liveServer,
  failJob,
  tick,
  recoverJobs,
  startGpuLoop,
  stopGpuLoop,
  publicStatus,
  managerInfo,
  busyJob,
  _resetForTests,
  _setActivity,
  publicUser,
  imageUpload,
  withUpload,
  saveImage,
  productFields,
  resultToken,
  productFor,
  streamToken,
  attachRelay,
  createApp,
  seedDemoCatalogue,
  LIVE_PAGE,
  createAdmin,
  start,
}
