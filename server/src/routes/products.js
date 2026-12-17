import { Router } from 'express'
import multer from 'multer'
import { CATEGORIES, Image, Product } from '../models.js'
import { requireOrg } from '../auth.js'
import { productJson } from '../garments.js'
import { assertId, httpError, sniffImage, str } from '../util.js'

const MAX_IMAGE = 6 * 1024 * 1024
export const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE, files: 1, fields: 20 },
}).single('image')

// multer errors → clear messages
export const withUpload = (req, res, next) => imageUpload(req, res, err => {
  if (!err) return next()
  if (err.code === 'LIMIT_FILE_SIZE') return next(httpError(413, 'Image is too large (max 6 MB)'))
  next(httpError(400, 'Could not read the uploaded image'))
})

export async function saveImage(file, owner) {
  if (!file) return null
  const mime = sniffImage(file.buffer)
  if (!mime) throw httpError(400, 'Please upload a JPEG, PNG or WebP photo')
  return Image.create({ data: file.buffer, mime, size: file.size, owner })
}

// Shared field parsing for org and admin garment forms.
export function productFields(body, { partial = false } = {}) {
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

const r = Router()

// Guest mode: the public demo catalogue.
r.get('/public', async (_req, res) => {
  const items = await Product.find({ org: null, status: 'active' }).sort({ createdAt: 1 }).lean()
  res.set('Cache-Control', 'public, max-age=60')
  res.json({ products: items.map(productJson), categories: CATEGORIES })
})

// Organisation catalogue (only ever the signed-in organisation's own items).
r.get('/', requireOrg, async (req, res) => {
  const filter = { org: req.user._id }
  if (req.query.status === 'active') filter.status = 'active'
  const items = await Product.find(filter).sort({ createdAt: -1 }).limit(500).lean()
  res.json({ products: items.map(productJson), categories: CATEGORIES })
})

r.post('/', requireOrg, withUpload, async (req, res) => {
  if (!req.file) throw httpError(400, 'Please add a photo of the garment')
  const fields = productFields(req.body || {})
  const count = await Product.countDocuments({ org: req.user._id })
  if (count >= 500) throw httpError(400, 'You have reached the limit of 500 garments')
  const img = await saveImage(req.file, req.user._id)
  const p = await Product.create({ ...fields, org: req.user._id, image: img._id })
  res.status(201).json({ product: productJson(p) })
})

r.put('/:id', requireOrg, withUpload, async (req, res) => {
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

r.delete('/:id', requireOrg, async (req, res) => {
  const p = await Product.findOneAndDelete({ _id: assertId(req.params.id), org: req.user._id })
  if (!p) throw httpError(404, 'Garment not found')
  if (p.image) await Image.deleteOne({ _id: p.image })
  res.json({ ok: true })
})

export default r
