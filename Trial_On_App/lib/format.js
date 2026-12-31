export const money = n => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`

export const greeting = () => {
  const h = new Date().getHours()
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'
}

export const initials = name => (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0].toUpperCase()).join('') || '?'

export const shortDate = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
export const dateTime = d => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function duration(seconds) {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s}s`
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}

export const TX_LABEL = {
  topup: 'Credits added',
  adjust: 'Adjusted by admin',
  welcome: 'Welcome credits',
  tryon_photo: 'Photo try-on (old)',
  tryon_video: 'Live try-on',
  tryon_live: 'Live try-on',
  purchase: 'Bought online',
  refund: 'Refund',
}
