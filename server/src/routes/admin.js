import { Router } from 'express'
import { Audit, CATEGORIES, CreditRequest, GpuServer, Image, Job, Product, Settings, Transaction, User } from '../models.js'
import { hashPassword, requireAdmin, validatePassword } from '../auth.js'
import { addCredits, audit, clearSettingsCache, getSettings } from '../services.js'
import { productJson } from '../garments.js'
import { publicStatus } from '../gpu.js'
import { productFields, saveImage, withUpload } from './products.js'
import { publicUser } from './auth.js'
import { assertId, EMAIL, escapeRegex, httpError, intIn, page, str } from '../util.js'

const r = Router()
r.use(requireAdmin)

const isSuper = u => u.role === 'super_admin'
const DAY = 86400_000

/* ---------- dashboard ---------- */
r.get('/stats', async (_req, res) => {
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

r.get('/todo', async (_req, res) => {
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
r.get('/users', async (req, res) => {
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

r.get('/users/:id', async (req, res) => {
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

r.post('/users', async (req, res) => {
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

r.put('/users/:id', async (req, res) => {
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

r.delete('/users/:id', async (req, res) => {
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

r.post('/users/:id/credits', async (req, res) => {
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
r.get('/credit-requests', async (req, res) => {
  const { limit, skip, page: p } = page(req)
  const filter = ['pending', 'approved', 'rejected'].includes(req.query.status) ? { status: req.query.status } : {}
  const [requests, total] = await Promise.all([
    CreditRequest.find(filter).sort({ status: -1, createdAt: -1 }).skip(skip).limit(limit).populate('org', 'name orgName email credits').populate('decidedBy', 'name').lean(),
    CreditRequest.countDocuments(filter),
  ])
  res.json({ requests, total, page: p, limit })
})

r.post('/credit-requests/:id/approve', async (req, res) => {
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

r.post('/credit-requests/:id/reject', async (req, res) => {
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
r.get('/transactions', async (req, res) => {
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
r.get('/products', async (req, res) => {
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
r.post('/products', withUpload, async (req, res) => {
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

r.put('/products/:id', withUpload, async (req, res) => {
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

r.delete('/products/:id', async (req, res) => {
  const p = await Product.findByIdAndDelete(assertId(req.params.id))
  if (!p) throw httpError(404, 'Garment not found')
  if (p.image) await Image.deleteOne({ _id: p.image })
  await audit(req, 'product.delete', p._id, { name: p.name, org: p.org })
  res.json({ ok: true })
})

/* ---------- try-on jobs ---------- */
r.get('/jobs', async (req, res) => {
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

/* ---------- settings ---------- */
r.get('/settings', async (_req, res) => {
  res.json({ settings: await getSettings({ fresh: true }), categories: CATEGORIES })
})

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
r.put('/settings', async (req, res) => {
  const b = req.body || {}
  const set = {}
  const n = (k, min, max, label) => { if (b[k] !== undefined) set[k] = intIn(b[k], min, max, label) }
  n('creditCostVideo', 0, 1000, 'Live try-on cost')
  n('welcomeCredits', 0, 100000, 'Welcome credits')
  n('guestDailyLimit', 0, 1000, 'Guest daily limit')
  n('maxVideoSeconds', 2, 15, 'Max clip length')
  n('liveMinutes', 1, 60, 'Live session length')
  if (b.guestEnabled !== undefined) set.guestEnabled = !!b.guestEnabled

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
  }
  const f = (k, min, max, label) => {
    if (g[k] === undefined) return
    const v = Number(g[k])
    if (!Number.isFinite(v) || v < min || v > max) throw httpError(400, `${label} must be between ${min} and ${max}`)
    set[`gpu.${k}`] = v
  }
  f('maxPricePerHour', 0.05, 20, 'Max price per hour')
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
    if (!['auto', 'relay', 'tunnel'].includes(g.streamVia)) throw httpError(400, 'Stream route must be auto, relay or tunnel')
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
  await Settings.updateOne({ _id: 'global' }, { $set: set }, { upsert: true })
  clearSettingsCache()
  await audit(req, 'settings.update', 'global', set)
  res.json({ settings: await getSettings({ fresh: true }) })
})

/* ---------- audit ---------- */
r.get('/audit', async (req, res) => {
  const { limit, skip, page: p } = page(req)
  const [items, total] = await Promise.all([Audit.find().sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), Audit.countDocuments()])
  res.json({ items, total, page: p, limit })
})

export default r
