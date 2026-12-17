import { Image } from './models.js'
import { httpError, sniffImage } from './util.js'

const ALLOWED_HOSTS = /^https:\/\/(images\.unsplash\.com|[a-z0-9.-]+\.(cloudinary\.com|googleusercontent\.com))\//i

// Public URL of a garment image for clients.
export function productImageUrl(p) {
  if (p.image) return `/api/images/${p.image}`
  return p.imageUrl || ''
}

export function productJson(p) {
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
export async function loadGarmentImage(p) {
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

export const toProviderImage = ({ buffer, mime }) => {
  const data = buffer.toString('base64')
  return { mimeType: mime, data, dataUrl: `data:${mime};base64,${data}` }
}
