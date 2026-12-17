// Drape – AI Virtual Try-On API (organisations, credits, admin, Vast.ai GPU manager)
// Start: npm start   ·   Config: see .env.example   ·   First admin: npm run create-admin
import mongoose from 'mongoose'
import { assertConfig, config } from './src/config.js'
import { createApp, seedDemoCatalogue } from './src/app.js'
import { getSettings } from './src/services.js'
import { startGpuLoop, stopGpuLoop } from './src/gpu.js'
import { providerChain } from './src/providers.js'
import { vastConfigured } from './src/vast.js'

assertConfig()
mongoose.set('strictQuery', true)
await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 15000 })
await getSettings({ fresh: true })
const seeded = await seedDemoCatalogue()
if (seeded) console.log(`Seeded ${seeded} demo garments for guest mode`)

const server = createApp().listen(config.port, () => {
  console.log(`Drape server on :${config.port} · photo AI: ${providerChain().join(' → ') || 'NO KEYS'} · GPU: ${vastConfigured() ? 'Vast.ai' : 'not configured'}`)
})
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
