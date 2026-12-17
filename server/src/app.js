import express from 'express'
import cors from 'cors'
import mongoose from 'mongoose'
import { config } from './config.js'
import { Image, Product } from './models.js'
import { generatePhoto, providerChain, providerModel } from './providers.js'
import { publicStatus } from './gpu.js'
import authRoutes from './routes/auth.js'
import productRoutes from './routes/products.js'
import creditRoutes from './routes/credits.js'
import tryonRoutes from './routes/tryon.js'
import adminRoutes from './routes/admin.js'
import gpuAdminRoutes from './routes/gpu-admin.js'
import { assertId, httpError, parseDataUrl, rateLimit } from './util.js'

export function createApp() {
  const app = express()
  app.set('trust proxy', 1) // Render / Vercel sit behind one proxy
  app.disable('x-powered-by')

  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      ...(config.isProd ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    })
    next()
  })

  // Native apps send no Origin header; browsers (admin panel, PWA) must be on the allow-list.
  app.use(cors({
    origin: (origin, cb) => {
      if (!origin || config.allowedOrigins.includes('*') || config.allowedOrigins.includes(origin)) return cb(null, true)
      cb(httpError(403, 'Origin not allowed'))
    },
    maxAge: 600,
  }))
  app.use(express.json({ limit: `${Math.ceil((config.maxImageBytes * 2 * 1.4) / 1048576) + 1}mb` }))

  /* ---------- health ---------- */
  app.get('/', (_req, res) => res.json({ name: 'drape-tryon-server', ok: true }))
  app.get('/health', async (_req, res) => {
    const db = mongoose.connection.readyState === 1
    const chain = providerChain()
    let gpu = { state: 'unknown' }
    if (db) gpu = await publicStatus().catch(() => ({ state: 'unknown' }))
    res.status(db ? 200 : 503).json({
      ok: db,
      db,
      configured: chain.length > 0,
      provider: chain[0] || null,
      model: chain[0] ? providerModel(chain[0]) : null,
      fallback: chain.slice(1),
      gpu: gpu.state,
    })
  })

  /* ---------- stored garment images ---------- */
  app.get('/api/images/:id', async (req, res) => {
    const id = assertId(req.params.id, 'image id')
    const etag = `"${id}"`
    if (req.get('if-none-match') === etag) return res.status(304).end()
    const img = await Image.findById(id).lean()
    if (!img) throw httpError(404, 'Image not found')
    res.set({ 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=31536000, immutable', ETag: etag })
    res.end(Buffer.from(img.data.buffer ?? img.data))
  })

  app.use('/api/auth', authRoutes)
  app.use('/api/products', productRoutes)
  app.use('/api/credits', creditRoutes)
  app.use('/api/admin/gpu', gpuAdminRoutes)
  app.use('/api/admin', adminRoutes)

  /* ---------- legacy endpoint used by the PWA prototype (guest, IP limited) ---------- */
  const legacyLimit = rateLimit({ windowMs: 3600_000, max: config.legacyRatePerHour, message: 'Too many try-ons from this device. Please wait a while.' })
  app.post('/api/tryon', legacyLimit, async (req, res) => {
    const started = Date.now()
    const person = parseDataUrl(req.body?.personImage, 'personImage', config.maxImageBytes)
    const garment = parseDataUrl(req.body?.garmentImage, 'garmentImage', config.maxImageBytes)
    const out = await generatePhoto(person, garment, req.body?.garment || {})
    res.json({ ...out, ms: Date.now() - started })
  })

  app.use('/api', tryonRoutes)

  app.use((_req, _res, next) => next(httpError(404, 'Not found')))

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The upload is too large' })
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' })
    if (err.name === 'ValidationError') return res.status(400).json({ error: Object.values(err.errors)[0]?.message || 'Invalid data' })
    if (err.name === 'CastError') return res.status(400).json({ error: 'Invalid id' })
    const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500
    if (status === 500) console.error(`[${req.method} ${req.path}]`, err.stack || err.message)
    else if (status > 500) console.warn(`[${req.method} ${req.path}] ${status} ${err.message}`)
    res.status(status).json({ error: status === 500 ? 'Something went wrong on our side. Please try again.' : err.message, ...(err.code ? { code: err.code } : {}) })
  })
  return app
}

// Demo catalogue for guest mode (same garments as the prototype). Only inserted when empty.
const U = id => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=600&h=750&q=80`
const DEMO = [
  ['Chambray Dot Shirt', 'Drape Basics', 'Shirts', 'shirt', 1499, '#5b6f8c', 'New', '1596755094514-f87e34085b2c'],
  ['Classic White Oxford', 'Drape Formal', 'Shirts', 'shirt', 1799, '#f4f4f2', '', '1598033129183-c4f50c736f10'],
  ['Mustard Check Flannel', 'Northwood', 'Shirts', 'shirt', 1699, '#b8902f', 'Trending', '1607345366928-199ea26cfe3e'],
  ['Noir Graphic Tee', 'Street Lab', 'Tees', 't-shirt', 799, '#111111', '', '1583743814966-8936f5b7be1a'],
  ['Sand Print Tee', 'Street Lab', 'Tees', 't-shirt', 899, '#d9d0c1', '', '1576566588028-4147f3842f27'],
  ['Crest Black Tee', 'Drape Basics', 'Tees', 't-shirt', 749, '#1b1b1b', '', '1618354691373-d851c5c3a990'],
  ['Cloud Sweatshirt', 'Drape Basics', 'Outerwear', 'sweatshirt', 1299, '#f7f7f7', '', '1620799140408-edc6dcb6d633'],
  ['Heather Grey Hoodie', 'Northwood', 'Outerwear', 'hoodie', 1999, '#9ca3af', '', '1556821840-3a63f95609a7'],
  ['Rust Bomber Jacket', 'Northwood', 'Outerwear', 'bomber jacket', 2999, '#b8643f', 'Bestseller', '1591047139829-d91aecb6caea'],
  ['Biker Leather Jacket', 'Moto Co.', 'Outerwear', 'leather jacket', 5499, '#0f0f0f', '', '1551028719-00167b16eac5'],
  ['Windowpane Suit Blazer', 'Drape Formal', 'Formal', 'suit blazer with waistcoat, shirt and tie', 6999, '#3d5a8a', '', '1594938298603-c8148c4dae35'],
  ['Scarlet Evening Gown', 'Maison Rouge', 'Women', 'full-length evening dress', 4499, '#c21d2b', '', '1595777457583-95e059d581b8', true],
  ['Crochet Fringe Poncho', 'Maison Rouge', 'Women', 'crochet poncho top', 1599, '#efe6cf', '', '1434389677669-e08b4cac3105'],
]
export async function seedDemoCatalogue() {
  if (await Product.exists({ org: null })) return 0
  await Product.insertMany(DEMO.map(([name, brand, category, type, price, color, tag, img, fullOutfit]) => ({
    org: null, name, brand, category, type, price, color, tag, imageUrl: U(img), fullOutfit: !!fullOutfit,
  })))
  return DEMO.length
}
