// Drape – AI Virtual Try-On API (organisations, credits, admin, Vast.ai GPU manager)
// Start: npm start   ·   Config: see .env.example   ·   First admin: npm run create-admin
import mongoose from 'mongoose'
import { assertConfig, config } from './src/config.js'
import { createApp, seedDemoCatalogue } from './src/app.js'
import { getSettings, migrateSettings } from './src/services.js'
import { startGpuLoop, stopGpuLoop } from './src/gpu.js'
import { vastConfigured } from './src/vast.js'
import { attachRelay } from './src/relay.js'

assertConfig()
mongoose.set('strictQuery', true)
await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 15000 })
if (await migrateSettings()) console.log('Settings moved to the live RTX 5090 GPU profile')
await getSettings({ fresh: true })
const seeded = await seedDemoCatalogue()
if (seeded) console.log(`Seeded ${seeded} demo garments for guest mode`)

const server = createApp().listen(config.port, () => {
  console.log(`Drape server on :${config.port} · live video try-on · GPU: ${vastConfigured() ? 'Vast.ai' : 'not configured'}`)
})
attachRelay(server) // phone <-> server <-> GPU video relay (no Cloudflare needed)
server.requestTimeout = 16 * 60_000 // a live try-on upload can be slow on mobile data
startGpuLoop()

const shutdown = async signal => {
  console.log(`${signal}: shutting down`)
  stopGpuLoop()
  server.close()
  await mongoose.disconnect().catch(() => {})
  process.exit(0)
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('unhandledRejection', e => console.error('[unhandledRejection]', e))
