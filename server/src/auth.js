import jwt from 'jsonwebtoken'
import bcrypt from 'bcryptjs'
import { config } from './config.js'
import { User } from './models.js'
import { httpError } from './util.js'

const BCRYPT_COST = config.isTest ? 4 : 11
// Used to keep login timing the same whether or not the email exists.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_COST)

export const hashPassword = pw => bcrypt.hash(pw, BCRYPT_COST)
export const checkPassword = (pw, hash) => bcrypt.compare(pw, hash || DUMMY_HASH)

export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 128) throw httpError(400, 'Password must be 8 to 128 characters')
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw httpError(400, 'Password must contain letters and numbers')
  return pw
}

export function signToken(user) {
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
export const requireUser = (...roles) => async (req, _res, next) => {
  try {
    const user = await userFromRequest(req)
    if (!user) throw httpError(401, 'Please sign in.', 'AUTH_REQUIRED')
    if (roles.length && !roles.includes(user.role)) throw httpError(403, 'You do not have access to this.', 'FORBIDDEN')
    req.user = user
    next()
  } catch (e) { next(e) }
}
export const requireOrg = requireUser('org')
export const requireAdmin = requireUser('admin', 'super_admin')

// Guest or signed-in: sets req.user when a valid token is sent, otherwise continues as guest.
export const optionalUser = async (req, _res, next) => {
  try {
    req.user = await userFromRequest(req)
    next()
  } catch (e) { next(e) }
}

// Stable guest id from the app (random UUID kept on the device). Falls back to IP.
export function guestId(req) {
  const id = String(req.get('x-device-id') || '').trim()
  return /^[A-Za-z0-9-]{8,64}$/.test(id) ? `d:${id}` : `ip:${req.ip}`
}
