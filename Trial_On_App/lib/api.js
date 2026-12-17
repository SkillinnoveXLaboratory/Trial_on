import Constants from 'expo-constants'

// Set per build in app.json → expo.extra.apiBaseUrl
export const API_URL = String(Constants.expoConfig?.extra?.apiBaseUrl || '').replace(/\/+$/, '')

let deviceId = ''
let onSessionEnded = null
export function setDeviceId(id) { deviceId = id }
export function setSessionEndedHandler(fn) { onSessionEnded = fn }

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

export async function request(path, { method = 'GET', token, body, form, timeout = 45000 } = {}) {
  if (!API_URL) throw new ApiError('The app is missing its server address (expo.extra.apiBaseUrl).', 0)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  let res
  try {
    res = await fetch(API_URL + path, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(deviceId ? { 'X-Device-Id': deviceId } : {}),
      },
      body: form || (body ? JSON.stringify(body) : undefined),
      signal: controller.signal,
    })
  } catch (e) {
    if (e?.name === 'AbortError') throw new ApiError('The server is taking too long. It may be waking up, please try again.', 0, 'TIMEOUT')
    throw new ApiError("Can't reach the server. Check your internet connection and try again.", 0, 'OFFLINE')
  } finally {
    clearTimeout(timer)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new ApiError(data.error || data.message || `Request failed (${res.status})`, res.status, data.code)
    if ((res.status === 401 || data.code === 'ACCOUNT_SUSPENDED') && token && onSessionEnded) onSessionEnded(err)
    throw err
  }
  return data
}

export const absUrl = path => (!path ? '' : /^https?:\/\//.test(path) ? path : API_URL + path)

// Card thumbnails: Unsplash demo images get a 4:5 crop; uploaded images are served as stored.
export function garmentThumb(p, w = 420) {
  const url = absUrl(p?.image)
  if (url.includes('images.unsplash.com')) {
    return url.replace(/([?&])w=\d+/, `$1w=${w}`).replace(/([?&])h=\d+/, `$1h=${Math.round(w * 1.25)}`)
  }
  return url
}

export async function pingServer() {
  try {
    const h = await request('/health', { timeout: 60000 })
    return { state: h.configured ? 'online' : 'unconfigured', model: h.model, gpu: h.gpu }
  } catch {
    return { state: 'offline' }
  }
}
