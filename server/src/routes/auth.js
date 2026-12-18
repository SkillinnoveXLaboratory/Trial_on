import { Router } from 'express'
import { User } from '../models.js'
import { checkPassword, hashPassword, requireUser, signToken, validatePassword } from '../auth.js'
import { addCredits, getSettings } from '../services.js'
import { EMAIL, httpError, rateLimit, str } from '../util.js'

const r = Router()
const loginLimit = rateLimit({ windowMs: 15 * 60_000, max: 10, key: req => `${req.ip}:${String(req.body?.email || '').toLowerCase()}`, message: 'Too many sign-in attempts. Please wait 15 minutes.' })
const registerLimit = rateLimit({ windowMs: 60 * 60_000, max: 5, message: 'Too many accounts created from this network. Please try later.' })

export const publicUser = u => ({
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

r.post('/register', registerLimit, async (req, res) => {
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

r.post('/login', loginLimit, async (req, res) => {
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

r.get('/me', requireUser(), async (req, res) => {
  res.json({ user: publicUser(req.user) })
})

r.put('/me', requireUser(), async (req, res) => {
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

r.post('/change-password', requireUser(), rateLimit({ windowMs: 15 * 60_000, max: 8 }), async (req, res) => {
  const user = await User.findById(req.user._id).select('+passwordHash')
  if (!(await checkPassword(String(req.body?.currentPassword || ''), user.passwordHash))) throw httpError(400, 'Current password is incorrect')
  validatePassword(req.body?.newPassword)
  user.passwordHash = await hashPassword(req.body.newPassword)
  user.tokenVersion = (user.tokenVersion || 0) + 1 // signs out every other device
  await user.save()
  res.json({ ok: true, token: signToken(user) })
})

r.post('/logout-all', requireUser(), async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } })
  res.json({ ok: true })
})

export default r
