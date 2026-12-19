import { Router } from 'express'
import { config } from '../config.js'
import { GpuServer, Settings } from '../models.js'
import { requireAdmin } from '../auth.js'
import { audit, clearSettingsCache, getSettings } from '../services.js'
import { normaliseOffers, OFFER_TYPES, offerQuery, rentBody, vast, vastConfigured } from '../vast.js'
import { busyJob, kick, managerInfo, workerKey, publicStatus, serverState, startServer, stopServer, tick, touch } from '../gpu.js'
import { assertId, httpError, intIn, str } from '../util.js'
import { runSetup, serverBase, setupCommandFor } from '../gpu-setup.js'

const r = Router()
r.use(requireAdmin)

const view = s => ({
  _id: s._id,
  vastId: s.vastId,
  label: s.label,
  gpuName: s.gpuName,
  numGpus: s.numGpus,
  gpuRamGb: s.gpuRamGb,
  cpuRamGb: s.cpuRamGb,
  location: s.location,
  pricePerHour: s.pricePerHour,
  enabled: s.enabled,
  priority: s.priority,
  vastStatus: s.lastStatus,
  intendedStatus: s.intendedStatus,
  statusMsg: s.statusMsg,
  state: serverState(s),
  healthy: s.healthy,
  busyJob: busyJob(s._id),
  publicIp: s.publicIp,
  workerPort: s.workerPort,
  lastHealthyAt: s.lastHealthyAt,
  lastStartAt: s.lastStartAt,
  lastStopAt: s.lastStopAt,
  failures: s.failures,
  auto: !!s.auto,
  liveUrl: s.liveUrl || '',
  instanceKey: !!s.instanceKey,
  lastPushAt: s.lastPushAt || null,
  setupState: s.setupState || '',
  setupStage: s.setupStage || '',
  setupPercent: s.setupPercent || 0,
  createdAt: s.createdAt,
})

async function serverOr404(id) {
  const s = await GpuServer.findById(assertId(id))
  if (!s) throw httpError(404, 'GPU server not found')
  return s
}

r.get('/overview', async (_req, res) => {
  const [settings, servers, status] = await Promise.all([getSettings({ fresh: true }), GpuServer.find().sort({ priority: 1, createdAt: 1 }), publicStatus()])
  res.json({
    configured: vastConfigured(),
    workerTokenSet: !!config.workerToken,
    status,
    manager: managerInfo(),
    gpu: settings.gpu,
    servers: servers.filter(s => s.lastStatus !== 'destroyed').map(view),
    removed: servers.filter(s => s.lastStatus === 'destroyed').map(view),
  })
})

// Live refresh from Vast now (instead of waiting for the next tick).
r.post('/refresh', async (_req, res) => {
  touch()
  await tick()
  const servers = await GpuServer.find().sort({ priority: 1, createdAt: 1 })
  res.json({ servers: servers.filter(s => s.lastStatus !== 'destroyed').map(view), status: await publicStatus(), manager: managerInfo() })
})

// Offers cheapest first. ?type=ondemand|reserved  ?all=1 shows every GPU (WearAct-capable ones are marked).
r.get('/offers', async (req, res) => {
  const s = await getSettings({ fresh: true })
  const g = { ...s.gpu }
  if (req.query.maxPrice) g.maxPricePerHour = Math.min(20, Math.max(0.05, Number(req.query.maxPrice) || g.maxPricePerHour))
  const type = OFFER_TYPES.includes(req.query.type) ? req.query.type : 'ondemand'
  const all = req.query.all === '1' || req.query.all === 'true'
  const raw = await vast().searchOffers(offerQuery(g, { type, all }))
  let offers = normaliseOffers(raw, g, { all, type })
  const gpu = str(req.query.gpu, 40).toLowerCase()
  if (gpu) offers = offers.filter(o => o.gpuName.toLowerCase().includes(gpu))
  res.json({
    type,
    all,
    offers: offers.slice(0, all ? 150 : 60),
    rules: { minGpuRamGb: g.minGpuRamGb, minCpuRamGb: g.minCpuRamGb, minReliability: g.minReliability, minCuda: g.minCuda, maxPricePerHour: g.maxPricePerHour, excludeCountries: g.excludeCountries, diskGb: g.diskGb },
  })
})

r.post('/rent', async (req, res) => {
  if (!config.workerToken || config.workerToken.length < 24) throw httpError(400, 'Set WORKER_TOKEN (24+ random characters) on the server before renting a GPU.')
  const offerId = intIn(req.body?.offerId, 1, Number.MAX_SAFE_INTEGER, 'Offer id')
  const s = await getSettings({ fresh: true })
  const label = str(req.body?.label, 60) || `drape-gpu-${Date.now().toString(36)}`
  // re-check the offer is still free (the admin chose it from the list, which may show offers outside the saved rules)
  const offers = normaliseOffers(await vast().searchOffers({ ...offerQuery(s.gpu, { all: true }), id: { eq: offerId } }), s.gpu, { all: true })
  // Vast's search may not honour the id filter: if the offer is not found, rent anyway and let Vast refuse it if it is gone.
  const offer = offers.find(o => Number(o.id) === offerId) || { gpuName: str(req.body?.gpuName, 40), gpuRamGb: Number(req.body?.gpuRamGb) || 0, numGpus: 1, pricePerHour: Number(req.body?.pricePerHour) || 0, location: str(req.body?.location, 80) }
  if (offer.gpuRamGb && offer.gpuRamGb < 24) throw httpError(400, `${offer.gpuName} has ${offer.gpuRamGb} GB of GPU memory. Live try-on needs 24 GB or more.`)
  if (/V100|P100|P40|K80|T4\b|M60|Titan/i.test(offer.gpuName)) throw httpError(400, `${offer.gpuName} is too old for live try-on (no bf16 support). Pick an RTX 5090, RTX 4090 or newer.`)
  let vastId
  try { vastId = await vast().createInstance(offerId, rentBody(s.gpu, label)) } catch (e) {
    throw httpError(409, `Vast.ai could not rent this offer (it may have just been taken): ${String(e.message).slice(0, 200)}. Refresh the list and pick another.`)
  }
  const count = await GpuServer.countDocuments({ lastStatus: { $ne: 'destroyed' } })
  const srv = await GpuServer.create({
    vastId, label, gpuName: offer.gpuName, numGpus: offer.numGpus, gpuRamGb: offer.gpuRamGb, cpuRamGb: offer.cpuRamGb,
    location: offer.location, pricePerHour: offer.pricePerHour, priority: count + 1, enabled: true,
    intendedStatus: 'running', lastStatus: 'loading', lastStartAt: new Date(), createdBy: req.user._id,
  })
  await audit(req, 'gpu.rent', vastId, { offerId, gpu: offer.gpuName, price: offer.pricePerHour })
  touch()
  kick()
  res.status(201).json({ server: view(srv) })
})

// Add an instance that was rented by hand in the Vast console.
r.post('/import', async (req, res) => {
  const vastId = intIn(req.body?.vastId, 1, Number.MAX_SAFE_INTEGER, 'Instance id')
  if (await GpuServer.exists({ vastId, lastStatus: { $ne: 'destroyed' } })) throw httpError(409, 'This instance is already in the pool')
  const list = await vast().listInstances()
  const i = list.find(x => Number(x.id) === vastId)
  if (!i) throw httpError(404, 'No instance with this id on your Vast account')
  const count = await GpuServer.countDocuments({ lastStatus: { $ne: 'destroyed' } })
  await GpuServer.deleteOne({ vastId, lastStatus: 'destroyed' })
  const srv = await GpuServer.create({
    vastId, label: str(req.body?.label, 60) || i.label || `vast-${vastId}`, gpuName: i.gpu_name || '', numGpus: i.num_gpus || 1,
    gpuRamGb: i.gpu_ram ? Math.round(i.gpu_ram / 1024) : undefined, cpuRamGb: i.cpu_ram ? Math.round(i.cpu_ram / 1024) : undefined,
    location: i.geolocation || '', pricePerHour: i.dph_total || 0, priority: count + 1,
    lastStatus: i.actual_status || 'unknown', intendedStatus: i.intended_status || '', createdBy: req.user._id, instanceKey: true,
    serverUrl: config.publicUrl || `https://${req.get('host')}`, sshHost: i.ssh_host, sshPort: i.ssh_port,
  })
  if (srv.lastStatus === 'running') runSetup(srv).catch(() => {}) // starts the install by itself (SSH)
  await audit(req, 'gpu.import', vastId)
  res.status(201).json({ server: view(srv), setup: await setupCommand(req, srv) })
})

async function setupCommand(req, srv) {
  return setupCommandFor(srv, (await getSettings()).gpu, serverBase(srv) || `https://${req.get('host')}`)
}

r.get('/servers/:id/setup', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (!s.instanceKey) throw httpError(400, 'This GPU was rented by the server and sets itself up.')
  await audit(req, 'gpu.setup_command', s.vastId)
  res.json({ setup: await setupCommand(req, s) })
})

r.post('/servers/:id/setup/run', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (!s.instanceKey) throw httpError(400, 'This GPU was rented by the server and sets itself up.')
  if (s.lastStatus !== 'running') throw httpError(409, 'Start the GPU first: it must be running on Vast.ai.')
  await audit(req, 'gpu.setup_run', s.vastId)
  const ok = await runSetup(s, { force: true })
  res.json({ ok, server: view(s) })
})

r.put('/servers/:id', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (req.body?.label !== undefined) s.label = str(req.body.label, 60)
  if (req.body?.enabled !== undefined) s.enabled = !!req.body.enabled
  if (req.body?.priority !== undefined) s.priority = intIn(req.body.priority, 1, 100, 'Priority')
  if (req.body?.resetFailures) s.failures = 0
  await s.save()
  await audit(req, 'gpu.update', s.vastId, req.body)
  res.json({ server: view(s) })
})

r.post('/servers/:id/start', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (s.lastStatus === 'destroyed') throw httpError(400, 'This server was destroyed on Vast')
  s.failures = 0
  await s.save()
  await startServer(s, `admin ${req.user.name}`)
  touch()
  await audit(req, 'gpu.start', s.vastId)
  res.json({ server: view(s) })
})

r.post('/servers/:id/stop', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (busyJob(s._id) && !req.body?.force) throw httpError(409, 'This GPU is making a try-on video right now. Stop anyway?', 'GPU_BUSY')
  await stopServer(s, `admin ${req.user.name}`)
  await audit(req, 'gpu.stop', s.vastId)
  res.json({ server: view(s) })
})

r.delete('/servers/:id', async (req, res) => {
  const s = await serverOr404(req.params.id)
  if (req.body?.confirm !== s.vastId && Number(req.query.confirm) !== s.vastId) throw httpError(400, 'Confirm by sending the instance id')
  if (s.lastStatus !== 'destroyed') {
    try { await vast().destroy(s.vastId) } catch (e) { if (e.status !== 404) throw e }
  }
  await GpuServer.deleteOne({ _id: s._id })
  await audit(req, 'gpu.destroy', s.vastId)
  res.json({ ok: true })
})

// Master switch for working hours: auto (on demand), on (keep one GPU running), off (stop all, no live try-on).
r.post('/power', async (req, res) => {
  const power = req.body?.power
  if (!['auto', 'on', 'off'].includes(power)) throw httpError(400, 'Power must be auto, on or off')
  await Settings.updateOne({ _id: 'global' }, { $set: { 'gpu.power': power } }, { upsert: true })
  clearSettingsCache()
  touch()
  await audit(req, 'gpu.power', power)
  await tick() // apply now: start the primary or stop everything
  res.json({ power, status: await publicStatus() })
})

export default r
