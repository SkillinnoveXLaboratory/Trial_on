export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:8080').replace(/\/$/, '')

export async function pingServer() {
  try {
    const r = await fetch(`${API_URL}/health`, { signal: AbortSignal.timeout(60000) })
    const j = await r.json()
    return { state: j.configured ? 'online' : 'unconfigured', model: j.model }
  } catch {
    return { state: 'offline' }
  }
}

export async function tryOnRequest({ personImage, garmentImage, garment }) {
  let r
  try {
    r = await fetch(`${API_URL}/api/tryon`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personImage,
        garmentImage,
        garment: { id: garment.id, name: garment.name, type: garment.type, full: !!garment.full },
      }),
      signal: AbortSignal.timeout(120000),
    })
  } catch (e) {
    throw new Error(e.name === 'TimeoutError' ? 'The AI service took too long. Please try again.' : 'Cannot reach the try-on server. Check your internet or the server URL.')
  }
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.image) throw new Error(j.error || `Server error (${r.status})`)
  return j
}

/* ---------- image helpers ---------- */
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('image load failed'))
    img.src = src
  })
}

function drawScaled(img, max, type = 'image/jpeg', q = 0.9) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height
  const s = Math.min(1, max / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.round(w * s); c.height = Math.round(h * s)
  const g = c.getContext('2d')
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height)
  g.drawImage(img, 0, 0, c.width, c.height)
  return c.toDataURL(type, q)
}

export async function urlToDataUrl(url, max = 1024) {
  return drawScaled(await loadImage(url), max)
}

export function fileToDataUrl(file, max = 1024) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = async () => { try { resolve(drawScaled(await loadImage(fr.result), max)) } catch (e) { reject(e) } }
    fr.onerror = reject
    fr.readAsDataURL(file)
  })
}

export async function shrinkDataUrl(dataUrl, max = 520, q = 0.8) {
  try { return drawScaled(await loadImage(dataUrl), max, 'image/jpeg', q) } catch { return dataUrl }
}

export async function dataUrlToFile(dataUrl, name) {
  const blob = await (await fetch(dataUrl)).blob()
  return new File([blob], name, { type: blob.type || 'image/png' })
}

// Offline fallback only: lays the garment over the torso so the flow can be demoed without the API.
export async function compositePreview(personUrl, garmentUrl) {
  const [p, g] = await Promise.all([loadImage(personUrl), loadImage(garmentUrl)])
  const c = document.createElement('canvas')
  c.width = p.naturalWidth; c.height = p.naturalHeight
  const ctx = c.getContext('2d')
  ctx.drawImage(p, 0, 0)
  const W = c.width, H = c.height
  const bw = W * 0.74, bh = H * 0.6, bx = (W - bw) / 2, by = H * 0.42
  const layer = document.createElement('canvas')
  layer.width = W; layer.height = H
  const l = layer.getContext('2d')
  const s = Math.max(bw / g.naturalWidth, bh / g.naturalHeight)
  const gw = g.naturalWidth * s, gh = g.naturalHeight * s
  l.drawImage(g, bx + (bw - gw) / 2, by + (bh - gh) / 2, gw, gh)
  l.globalCompositeOperation = 'destination-in'
  const grad = l.createRadialGradient(W / 2, by + bh * 0.55, bw * 0.2, W / 2, by + bh * 0.55, bw * 0.62)
  grad.addColorStop(0, 'rgba(0,0,0,1)'); grad.addColorStop(1, 'rgba(0,0,0,0)')
  l.fillStyle = grad
  l.fillRect(0, 0, W, H)
  ctx.globalAlpha = 0.95
  ctx.drawImage(layer, 0, 0)
  return c.toDataURL('image/jpeg', 0.9)
}
