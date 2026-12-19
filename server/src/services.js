// Settings cache, credits ledger, audit log, guest limits.
import { Audit, GuestUsage, Settings, Transaction, User } from './models.js'
import { httpError } from './util.js'

/* ---------- settings ---------- */
let cached = null
let cachedAt = 0
export async function getSettings({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cachedAt < 10_000) return cached
  let s = await Settings.findById('global').lean()
  if (!s) s = (await Settings.create({ _id: 'global' })).toObject()
  cached = s
  cachedAt = Date.now()
  return s
}
export function clearSettingsCache() { cached = null }

// One-time move of a stored settings document to the live RTX 5090 profile (auto-rent, $0.2-0.5/h,
// 2-minute auto-stop). Reads the raw document: Mongoose would fill in the new default and hide the gap.
export async function migrateSettings() {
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

/* ---------- credits (atomic; never goes below zero) ---------- */
export async function debitCredits(orgId, cost, kind, ref = '') {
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

export async function addCredits(orgId, amount, kind, { by, note = '', ref = '' } = {}) {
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
export function audit(req, action, target = '', details) {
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
export async function useGuestQuota(guest, limit) {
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
export async function refundGuestQuota(guest) {
  const day = new Date().toISOString().slice(0, 10)
  await GuestUsage.updateOne({ key: `${day}:${guest}`, count: { $gt: 0 } }, { $inc: { count: -1 } })
}
export async function guestUsage(guest) {
  const day = new Date().toISOString().slice(0, 10)
  return (await GuestUsage.findOne({ key: `${day}:${guest}` }).lean())?.count || 0
}
