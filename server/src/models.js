import mongoose from 'mongoose'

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
export const User = model('User', userSchema)

/* ---------- stored images (garment photos) ---------- */
const imageSchema = new Schema({
  data: { type: Buffer, required: true },
  mime: { type: String, required: true },
  size: Number,
  owner: ref('User', { index: true }),
}, { timestamps: true })
export const Image = model('Image', imageSchema)

/* ---------- garments ---------- */
export const CATEGORIES = ['Shirts', 'Tees', 'Outerwear', 'Formal', 'Women', 'Kids', 'Ethnic', 'Other']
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
export const Product = model('Product', productSchema)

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
export const CreditRequest = model('CreditRequest', creditRequestSchema)

const transactionSchema = new Schema({
  org: ref('User', { required: true, index: true }),
  delta: { type: Number, required: true },
  balanceAfter: { type: Number, required: true },
  kind: { type: String, enum: ['topup', 'adjust', 'welcome', 'tryon_photo', 'tryon_video', 'refund'], required: true, index: true },
  ref: { type: String, default: '' },
  by: ref('User'),
  note: { type: String, maxlength: 300, default: '' },
}, { timestamps: true })
transactionSchema.index({ createdAt: -1 })
export const Transaction = model('Transaction', transactionSchema)

/* ---------- try-on jobs ---------- */
const jobSchema = new Schema({
  org: ref('User', { default: null, index: true }),
  guestId: { type: String, default: '' },
  kind: { type: String, enum: ['photo', 'video'], required: true },
  product: ref('Product'),
  productName: { type: String, default: '' },
  status: { type: String, enum: ['queued', 'starting_gpu', 'processing', 'done', 'failed'], default: 'queued', index: true },
  cost: { type: Number, default: 0 },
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
}, { timestamps: true })
jobSchema.index({ createdAt: -1 })
export const Job = model('Job', jobSchema)

// short-lived binary data (uploaded clips, generated videos). Deleted automatically after 24 h.
const blobSchema = new Schema({
  data: { type: Buffer, required: true },
  mime: { type: String, required: true },
  expireAt: { type: Date, default: () => new Date(Date.now() + 24 * 3600_000) },
})
blobSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 })
export const Blob = model('Blob', blobSchema)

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
  lastStopAt: Date,
  failures: { type: Number, default: 0 },
  createdBy: ref('User'),
}, { timestamps: true })
export const GpuServer = model('GpuServer', gpuServerSchema)

/* ---------- settings (single document) ---------- */
const settingsSchema = new Schema({
  _id: { type: String, default: 'global' },
  creditCostVideo: { type: Number, default: 5, min: 0 },
  welcomeCredits: { type: Number, default: 10, min: 0 },
  guestDailyLimit: { type: Number, default: 5, min: 0 },
  guestEnabled: { type: Boolean, default: true },
  maxVideoSeconds: { type: Number, default: 6, min: 2, max: 15 },
  gpu: {
    power: { type: String, enum: ['auto', 'on', 'off'], default: 'auto' }, // master switch
    autoStart: { type: Boolean, default: true },
    idleMinutes: { type: Number, default: 5, min: 1, max: 240 },
    schedule: {
      enabled: { type: Boolean, default: false },
      days: { type: [Number], default: [1, 2, 3, 4, 5, 6] }, // 0 = Sunday
      start: { type: String, default: '10:00' },
      end: { type: String, default: '21:00' },
      timezone: { type: String, default: 'Asia/Kolkata' },
    },
    maxPricePerHour: { type: Number, default: 0.8 },
    minGpuRamGb: { type: Number, default: 24 },
    minCpuRamGb: { type: Number, default: 64 },
    minReliability: { type: Number, default: 0.99 },
    minCuda: { type: Number, default: 12.8 },
    excludeCountries: { type: [String], default: ['CN', 'HK'] },
    diskGb: { type: Number, default: 60 },
    image: { type: String, default: 'vastai/pytorch:latest' },
    workerPort: { type: Number, default: 8000 },
    onstartUrl: { type: String, default: 'https://raw.githubusercontent.com/SkillinnoveXLaboratory/Trial_on/main/gpu_worker/onstart.sh' },
  },
}, { timestamps: true, minimize: false })
export const Settings = model('Settings', settingsSchema)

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
export const Audit = model('Audit', auditSchema)

/* ---------- guest usage (per device per day) ---------- */
const guestUsageSchema = new Schema({
  key: { type: String, required: true, unique: true }, // `${day}:${deviceId}`
  count: { type: Number, default: 0 },
  expireAt: { type: Date, required: true },
})
guestUsageSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 })
export const GuestUsage = model('GuestUsage', guestUsageSchema)
