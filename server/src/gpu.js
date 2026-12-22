// GPU manager: keeps Vast.ai GPU servers on only when needed.
//
//  • Auto start  – a live try-on (or the app opening the live screen) starts the highest-priority enabled server.
//                  If it fails or Vast reports it exited/offline, the next server in the pool is tried (failover).
//  • Auto rent   – if no server in the pool can start (none yet, or the machine's GPU was taken while stopped),
//                  the cheapest offer matching the GPU rules (default RTX 5090, $0.2–0.5/h) is rented. An
//                  auto-rented server that fails is destroyed and replaced. A machine that failed is skipped for 6 hours.
//  • Auto stop   – no request for `idleMinutes` (default 2) and outside working hours → stop.
//  • Working hours schedule and a master switch (auto / on / off) set from the Admin Panel.
//  • Heartbeat   – every tick tells each running worker when to stop itself, so a GPU is never left running
//                  if this server sleeps or crashes (Render free tier sleeps after 15 min).
import crypto from 'node:crypto'
import { config } from './config.js'
import { AutoRentLog, Blob as BlobDoc, GpuServer, Job, Product } from './models.js'
import { addCredits, getSettings, refundGuestQuota } from './services.js'
import { autoRentCandidates, autoRentQuery, rentBody, vast, vastConfigured } from './vast.js'
import { loadGarmentImage } from './garments.js'
import { buildVideoPrompt, httpError } from './util.js'
import { autoSetup } from './gpu-setup.js'

const DEAD = new Set(['exited', 'offline', 'unknown', 'destroyed'])
const START_GRACE_MS = 3 * 60_000 // Vast may still report "exited" just after a start command
const START_TIMEOUT_MS = 45 * 60_000 // first boot on a new machine installs WearAct + weights (~15 min)
const PULL_TIMEOUT_MS = 15 * 60_000 // Vast "loading" (image download) on a new machine
const RESUME_TIMEOUT_MS = 8 * 60_000 // a server that was ready before loads in ~2.5 min; longer = its GPU is gone
const LIVE_PING_MS = 60_000 // a live page pings every ~20 s; older = the customer left
const JOB_WAIT_MS = 30 * 60_000
const JOB_RUN_MS = 15 * 60_000
const WAKE_HOLD_MS = 3 * 60_000
const BOOT_ETA_S = 180 // stopped server → model loaded
const NEW_BOOT_ETA_S = 1500 // freshly rented server: install + 23 GB of weights

const state = {
  lastActivity: Date.now(),
  wakeAt: 0,
  busy: new Map(), // serverId -> jobId
  lastRefresh: 0,
  ticking: false,
  timer: null,
  lastError: '',
  lastTickAt: 0,
  renting: false,
}

/* ---------- worker HTTP (overridable in tests) ---------- */
let workerFetchImpl = (url, init) => fetch(url, init)
export function setWorkerFetch(fn) { workerFetchImpl = fn } // tests only

// The key a worker trusts: WORKER_TOKEN for GPUs we rented, a per-instance key derived from it for imported
// ones (their setup command shows the key, so a leak exposes one GPU, never WORKER_TOKEN itself).
export function workerKey(srv) {
  if (!srv.instanceKey) return config.workerToken
  return crypto.createHmac('sha256', config.workerToken).update(`gpu:${srv.vastId}`).digest('hex')
}
// Install / load progress the worker reports: { stage, percent }
function progressOf(j, ready) {
  if (ready) return { setupStage: 'Ready', setupPercent: 100, setupTries: 0 }
  const p = j?.setup || {}
  return { setupStage: String(p.stage || (j?.loading ? 'Loading the model' : '')).slice(0, 120), setupPercent: Math.max(0, Math.min(99, Math.round(Number(p.percent) || 0))) }
}
export const pushRecent = srv => srv.lastPushAt && Date.now() - new Date(srv.lastPushAt).getTime() < 60_000

function workerFetch(srv, path, init = {}, timeout = 6000) {
  if (!srv.publicIp || !srv.workerPort) return Promise.reject(new Error('Worker address unknown'))
  return workerFetchImpl(`http://${srv.publicIp}:${srv.workerPort}${path}`, {
    ...init,
    headers: { 'X-Worker-Token': workerKey(srv), ...(init.headers || {}) },
    signal: AbortSignal.timeout(timeout),
  })
}

/* ---------- helpers ---------- */
export function touch() { state.lastActivity = Date.now() }

export function wake() {
  touch()
  state.wakeAt = Date.now()
  kick()
}

export function kick() {
  if (!state.timer) return // loop not running (tests call tick() directly)
  setImmediate(() => tick().catch(e => console.error('[gpu] tick', e.message)))
}

export function inSchedule(s, now = new Date()) {
  if (!s?.enabled) return false
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: s.timezone || 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)
  const get = t => parts.find(p => p.type === t)?.value
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))
  const mins = (Number(get('hour')) % 24) * 60 + Number(get('minute'))
  const toMin = hhmm => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return h * 60 + (m || 0) }
  const a = toMin(s.start)
  const b = toMin(s.end)
  if (!(s.days || []).includes(day)) return false
  return a <= b ? mins >= a && mins < b : mins >= a || mins < b
}

// off | starting | ready | busy | offline | destroyed
export function serverState(srv) {
  if (srv.lastStatus === 'destroyed') return 'destroyed'
  if (state.busy.has(String(srv._id))) return 'busy'
  if (srv.intendedStatus === 'stopped') return 'off' // stop requested; Vast may report "running" for a few more seconds
  const sinceStart = srv.lastStartAt ? Date.now() - new Date(srv.lastStartAt).getTime() : Infinity
  if (srv.lastStatus === 'running') return srv.healthy ? 'ready' : 'starting' // container up, model loading
  if (srv.intendedStatus === 'running') {
    if (DEAD.has(srv.lastStatus) && sinceStart > START_GRACE_MS) return 'offline'
    return 'starting'
  }
  if (['loading', 'created', 'scheduling'].includes(srv.lastStatus)) return 'starting'
  return 'off'
}

/* ---------- Vast sync ---------- */
async function refresh(settings) {
  const servers = await GpuServer.find()
  if (!servers.length || !vastConfigured()) return servers
  let list
  try {
    list = await vast().listInstances()
    state.lastError = ''
  } catch (e) {
    state.lastError = e.message
    return servers
  }
  const byId = new Map(list.map(i => [Number(i.id), i]))
  for (const srv of servers) {
    const i = byId.get(srv.vastId)
    if (!i) {
      if (Date.now() - new Date(srv.createdAt || 0).getTime() < 3 * 60_000) continue // just rented: Vast may not list it yet
      Object.assign(srv, { lastStatus: 'destroyed', intendedStatus: '', healthy: false, publicIp: '', workerPort: 0 })
    } else {
      const port = i.ports?.[`${settings.gpu.workerPort}/tcp`]?.[0]?.HostPort
      Object.assign(srv, {
        lastStatus: i.actual_status || i.cur_state || 'unknown',
        intendedStatus: i.intended_status || '',
        statusMsg: String(i.status_msg || '').slice(0, 300),
        publicIp: i.public_ipaddr || '',
        workerPort: port ? Number(port) : 0,
        gpuName: i.gpu_name || srv.gpuName,
        numGpus: i.num_gpus || srv.numGpus,
        gpuRamGb: i.gpu_ram ? Math.round(i.gpu_ram / 1024) : srv.gpuRamGb,
        cpuRamGb: i.cpu_ram ? Math.round(i.cpu_ram / 1024) : srv.cpuRamGb,
        location: i.geolocation || srv.location,
        pricePerHour: i.dph_total ?? srv.pricePerHour,
        sshHost: i.ssh_host || srv.sshHost,
        sshPort: i.ssh_port || srv.sshPort,
      })
      if (srv.lastStatus !== 'running') { srv.healthy = false; srv.liveUrl = '' }
    }
    await srv.save()
  }
  state.lastRefresh = Date.now()
  return servers
}

async function heartbeat(srv, stopAfterSeconds) {
  if (!srv.workerPort && pushRecent(srv)) return // no open port: the worker reports in itself (workerPush)
  try {
    const r = await workerFetch(srv, '/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stop_after_seconds: stopAfterSeconds, steps: state.steps === 1 ? 1 : 2 }),
    })
    const j = await r.json().catch(() => ({}))
    srv.healthy = r.ok && j.ready === true
    srv.liveUrl = /^https:\/\/[a-z0-9.-]+$/i.test(j.live_url || '') ? j.live_url : ''
    Object.assign(srv, progressOf(j, srv.healthy))
    if (j.active > 0) touch() // someone is streaming right now
  } catch {
    if (pushRecent(srv)) return
    srv.healthy = false
  }
  if (srv.healthy) { srv.lastHealthyAt = new Date(); srv.failures = 0 }
  await GpuServer.updateOne({ _id: srv._id }, { healthy: srv.healthy, lastHealthyAt: srv.lastHealthyAt, failures: srv.failures, liveUrl: srv.liveUrl || '', setupStage: srv.setupStage || '', setupPercent: srv.setupPercent || 0 })
}

export async function startServer(srv, why = 'manual') {
  await vast().setState(srv.vastId, 'running')
  Object.assign(srv, { intendedStatus: 'running', lastStartAt: new Date(), statusMsg: '' })
  await GpuServer.updateOne({ _id: srv._id }, { intendedStatus: 'running', lastStartAt: srv.lastStartAt })
  console.log(`[gpu] start #${srv.vastId} (${why})`)
}

export async function stopServer(srv, why = 'manual') {
  await vast().setState(srv.vastId, 'stopped')
  Object.assign(srv, { intendedStatus: 'stopped', healthy: false, lastStopAt: new Date() })
  await GpuServer.updateOne({ _id: srv._id }, { intendedStatus: 'stopped', healthy: false, lastStopAt: srv.lastStopAt })
  console.log(`[gpu] stop #${srv.vastId} (${why})`)
}

// An auto-rented server that failed is not worth keeping (its disk still costs money): destroy it.
async function retire(s, reason) {
  try { await vast().destroy(s.vastId) } catch (e) { if (e.status !== 404) { state.lastError = e.message; return false } }
  Object.assign(s, { lastStatus: 'destroyed', intendedStatus: '', healthy: false, liveUrl: '', statusMsg: reason.slice(0, 300) })
  await GpuServer.updateOne({ _id: s._id }, { lastStatus: 'destroyed', intendedStatus: '', healthy: false, liveUrl: '', statusMsg: s.statusMsg })
  await AutoRentLog.updateOne({ vastId: s.vastId }, { failed: true, reason: reason.slice(0, 300) })
  state.lastError = `Replaced auto GPU #${s.vastId} (machine ${s.machineId || "?"}): ${reason}`.slice(0, 300)
  console.log(`[gpu] destroyed auto server #${s.vastId}: ${reason}`)
  return true
}

// Rent the cheapest offer matching the auto-rent rules and add it to the pool.
export async function autoRent(g, why = 'no GPU could start') {
  if (state.renting) return null
  if (!config.workerToken || config.workerToken.length < 24) { state.lastError = 'Auto-rent needs WORKER_TOKEN (24+ characters) on the server'; return null }
  const since = new Date(Date.now() - 6 * 3600_000)
  state.renting = true
  try {
    const bad = new Set((await AutoRentLog.find({ failed: true, createdAt: { $gt: since } }).lean()).map(x => x.machineId).filter(Boolean))
    const offers = autoRentCandidates(await vast().searchOffers(autoRentQuery(g)), g, bad)
    if (!offers.length) { state.lastError = `No ${g.gpuNames?.join(' / ') || 'GPU'} offer between $${g.minPricePerHour} and $${g.maxPricePerHour}/h right now`; return null }
    for (const offer of offers.slice(0, 3)) { // the cheapest may be taken a second before us
      const label = `drape-auto-${Date.now().toString(36)}`
      let vastId
      try { vastId = await vast().createInstance(offer.id, rentBody(g, label)) } catch (e) { state.lastError = e.message; continue }
      await AutoRentLog.create({ vastId, machineId: offer.machineId })
      const srv = await GpuServer.create({
        vastId, label, auto: true, machineId: offer.machineId, gpuName: offer.gpuName, numGpus: offer.numGpus, gpuRamGb: offer.gpuRamGb, cpuRamGb: offer.cpuRamGb,
        location: offer.location, pricePerHour: offer.pricePerHour, priority: 50, enabled: true,
        intendedStatus: 'running', lastStatus: 'loading', lastStartAt: new Date(),
      })
      console.log(`[gpu] auto-rented #${vastId} ${offer.gpuName} $${offer.pricePerHour}/h ${offer.location} (${why})`)
      state.lastError = ''
      return srv
    }
    return null
  } finally {
    state.renting = false
  }
}

// Make sure one enabled server is ready or starting; fail over to the next on errors, rent one if none can start.
async function ensureOne(servers, why, g) {
  let pool = servers
    .filter(s => s.enabled && s.lastStatus !== 'destroyed')
    .sort((a, b) => a.priority - b.priority || a.pricePerHour - b.pricePerHour)

  // Starting for too long, or Vast says it died: count a failure and move on.
  for (const s of pool) {
    const st = serverState(s)
    const limit = s.lastHealthyAt ? RESUME_TIMEOUT_MS : START_TIMEOUT_MS
    const since = s.lastStartAt ? Date.now() - new Date(s.lastStartAt).getTime() : 0
    // A new machine still downloading the Docker image after 15 min has a slow link: try another one.
    const slowPull = s.auto && !s.lastHealthyAt && ['loading', 'created', 'scheduling'].includes(s.lastStatus) && since > PULL_TIMEOUT_MS
    const stuck = (st === 'starting' && since > limit) || slowPull
    if (st === 'offline' || stuck) {
      s.failures = (s.failures || 0) + 1
      s.statusMsg = slowPull ? 'Docker image download too slow on this machine' : stuck ? 'Did not become ready in time' : `Vast reports ${s.lastStatus}${s.statusMsg ? ': ' + s.statusMsg : ''}`.slice(0, 300)
      await GpuServer.updateOne({ _id: s._id }, { failures: s.failures, statusMsg: s.statusMsg })
      if (s.auto && g?.autoRent) { await retire(s, s.statusMsg); continue }
      try { await stopServer(s, 'failover') } catch { /* already down */ }
      s.intendedStatus = 'stopped'
    }
  }
  pool = pool.filter(s => s.lastStatus !== 'destroyed')
  if (state.renting || pool.some(s => ['ready', 'busy', 'starting'].includes(serverState(s)))) return

  const recentFail = s => (s.failures || 0) >= 2 && s.lastStartAt && Date.now() - new Date(s.lastStartAt).getTime() < 30 * 60_000
  const candidates = [...pool.filter(s => !recentFail(s)), ...pool.filter(recentFail)]
  for (const s of candidates) {
    try {
      await startServer(s, why)
      return
    } catch (e) {
      s.failures = (s.failures || 0) + 1
      s.statusMsg = e.message.slice(0, 300)
      await GpuServer.updateOne({ _id: s._id }, { failures: s.failures, statusMsg: s.statusMsg })
      state.lastError = e.message
      if (s.auto && g?.autoRent) await retire(s, `Could not start: ${e.message}`) // its GPU was taken while stopped
    }
  }
  if (g?.autoRent) {
    if (await autoRent(g, why)) return
  } else {
    state.lastError = pool.length ? 'No GPU server could be started. Check the pool in the Admin Panel.' : 'No enabled GPU server in the pool'
  }
}

// A worker reporting in itself (POST /api/gpu/worker): needed when the GPU has no open port (rented in the Vast console).
export async function workerPush(vastId, token, body = {}) {
  const srv = await GpuServer.findOne({ vastId, lastStatus: { $ne: 'destroyed' } })
  if (!srv || !config.workerToken) return null
  const want = Buffer.from(workerKey(srv))
  const got = Buffer.from(String(token || ''))
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null
  const ready = body.ready === true && srv.lastStatus === 'running'
  const liveUrl = ready && /^https:\/\/[a-z0-9.-]+$/i.test(body.live_url || '') ? body.live_url : ''
  const upd = { healthy: ready, liveUrl, lastPushAt: new Date(), ...progressOf(body, ready), ...(ready ? { lastHealthyAt: new Date(), failures: 0 } : {}) }
  await GpuServer.updateOne({ _id: srv._id }, upd)
  if (Number(body.active) > 0) touch()
  const steps = (await getSettings()).gpu.denoiseSteps === 1 ? 1 : 2 // from the settings, so a server restart cannot flip it
  return { stop_after_seconds: srv.intendedStatus === 'stopped' ? 60 : (state.stopAfter || 900), steps }
}

// A ready server for a live session (healthy worker with a public tunnel).
export async function liveServer() {
  // reachable through its Cloudflare link (liveUrl) or through our relay (public IP + port)
  const servers = await GpuServer.find({ enabled: true, lastStatus: 'running', healthy: true }).sort({ priority: 1 }).lean()
  return servers.find(s => s.liveUrl || (s.publicIp && s.workerPort)) || null
}

// Live customers waiting for, or streaming on, a GPU (their page pinged in the last minute).
async function liveDemand() {
  const since = new Date(Date.now() - LIVE_PING_MS)
  await Job.updateMany( // pages that went away: close their sessions
    { kind: 'live', status: { $in: ['queued', 'processing'] }, lastPingAt: { $lt: new Date(Date.now() - 10 * 60_000) } },
    [{ $set: { status: { $cond: [{ $eq: ['$status', 'processing'] }, 'done', 'failed'] }, finishedAt: '$$NOW', error: { $cond: [{ $eq: ['$status', 'processing'] }, '', 'Left before the GPU was ready'] } } }],
  )
  return Job.exists({ kind: 'live', status: { $in: ['queued', 'processing'] }, lastPingAt: { $gte: since } })
}

/* ---------- jobs ---------- */
export async function failJob(job, message) {
  const res = await Job.updateOne({ _id: job._id, status: { $ne: 'failed' } }, { status: 'failed', error: String(message).slice(0, 300), finishedAt: new Date() })
  if (!res.modifiedCount) return
  const claim = await Job.updateOne({ _id: job._id, refunded: false }, { refunded: true })
  if (claim.modifiedCount) {
    if (job.org && job.cost) await addCredits(job.org, job.cost, 'refund', { ref: String(job._id), note: 'Try-on failed' }).catch(e => console.error('[gpu] refund', e.message))
    else if (!job.org && job.guestId) await refundGuestQuota(job.guestId).catch(() => {})
  }
  if (job.input) await BlobDoc.deleteOne({ _id: job.input }).catch(() => {})
}

async function runJob(job, srv) {
  const sid = String(srv._id)
  state.busy.set(sid, String(job._id))
  touch()
  try {
    await Job.updateOne({ _id: job._id }, { status: 'processing', gpuServer: srv._id, startedAt: new Date(), $inc: { attempts: 1 } })
    const [input, product, settings] = await Promise.all([BlobDoc.findById(job.input), Product.findById(job.product).lean(), getSettings()])
    if (!input) throw httpError(410, 'The recorded clip expired. Please record again.')
    if (!product) throw httpError(404, 'This garment was deleted.')
    const garment = await loadGarmentImage(product)
    const form = new FormData()
    form.append('video', new Blob([input.data], { type: input.mime }), 'input.mp4')
    form.append('garment', new Blob([garment.buffer], { type: garment.mime }), `garment.${garment.mime.split('/')[1]}`)
    form.append('prompt', buildVideoPrompt(product))
    form.append('garment_key', `${product._id}-${new Date(product.updatedAt || 0).getTime()}`)
    form.append('max_seconds', String(settings.maxVideoSeconds))
    const r = await workerFetch(srv, '/tryon', { method: 'POST', body: form }, JOB_RUN_MS)
    if (!r.ok) {
      const j = await r.json().catch(() => ({}))
      throw httpError(r.status === 400 || r.status === 422 ? 422 : 502, String(j.detail || j.error || 'The GPU worker could not make the video.'))
    }
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length < 1000) throw httpError(502, 'The GPU worker returned an empty video.')
    const out = await BlobDoc.create({ data: buf, mime: 'video/mp4' })
    await Job.updateOne({ _id: job._id }, { status: 'done', result: out._id, finishedAt: new Date(), ms: Date.now() - new Date(job.createdAt).getTime() })
    await BlobDoc.deleteOne({ _id: job.input }).catch(() => {})
  } catch (e) {
    const networkError = !e.status
    if (networkError) await GpuServer.updateOne({ _id: srv._id }, { healthy: false })
    const fresh = await Job.findById(job._id).lean()
    if (networkError && (fresh?.attempts || 0) < 2) {
      await Job.updateOne({ _id: job._id }, { status: 'queued' }) // worker went away: retry on the next ready GPU
    } else {
      await failJob(job, networkError ? 'The GPU server stopped responding.' : e.message)
    }
  } finally {
    state.busy.delete(sid)
    touch()
    kick()
  }
}

/* ---------- main loop ---------- */
export async function tick() {
  if (state.ticking) return
  state.ticking = true
  state.lastTickAt = Date.now()
  try {
    const settings = await getSettings()
    const g = settings.gpu
    let servers = await GpuServer.find()
    let pending = await Job.find({ kind: 'video', status: { $in: ['queued', 'starting_gpu'] } }).sort({ createdAt: 1 })

    for (const job of pending) {
      if (Date.now() - new Date(job.createdAt).getTime() > JOB_WAIT_MS) await failJob(job, 'No GPU server became ready in time.')
    }
    pending = pending.filter(j => Date.now() - new Date(j.createdAt).getTime() <= JOB_WAIT_MS)

    const live = await liveDemand()
    if (live) touch()
    const usable = servers.filter(s => s.enabled && s.lastStatus !== 'destroyed')
    const canRent = g.autoRent && g.power !== 'off' && vastConfigured()
    if ((!usable.length && !canRent) || !vastConfigured()) {
      for (const job of pending) await failJob(job, 'Live try-on is not available right now.')
      if (servers.length && vastConfigured() && Date.now() - state.lastRefresh > 60_000) await refresh(settings)
      return
    }

    const active = servers.some(s => s.intendedStatus === 'running' || s.lastStatus === 'running')
    if (active || pending.length || live || Date.now() - state.wakeAt < WAKE_HOLD_MS || Date.now() - state.lastRefresh > 60_000) {
      servers = await refresh(settings)
    }

    const schedOn = inSchedule(g.schedule)
    const idleFor = Date.now() - state.lastActivity
    const idleLimit = g.idleMinutes * 60_000
    const demand = pending.length > 0 || !!live || Date.now() - state.wakeAt < WAKE_HOLD_MS
    const forcedOn = g.power === 'on' || (g.power === 'auto' && schedOn)
    const shouldStart = g.power !== 'off' && (forcedOn || (demand && g.autoStart))
    const shouldKeep = shouldStart || (g.power === 'auto' && idleFor < idleLimit) || state.busy.size > 0

    // heartbeat: tell each running worker when to stop itself if it hears nothing more from us
    const stopAfter = forcedOn ? 3600 : Math.max(120, Math.round((idleLimit - idleFor) / 1000) + 300)
    state.stopAfter = stopAfter
    state.steps = g.denoiseSteps === 1 ? 1 : 2
    autoSetup(servers, pushRecent)
    for (const s of servers.filter(x => x.lastStatus === 'running')) await heartbeat(s, stopAfter)

    if (g.power === 'off') {
      for (const job of pending) await failJob(job, 'Live try-on is switched off right now.')
      pending = []
    } else if (shouldStart) {
      await ensureOne(servers, forcedOn ? (g.power === 'on' ? 'switched on' : 'working hours') : 'customer request', g)
    }

    // dispatch waiting jobs to free ready servers
    for (const job of pending) {
      const free = servers.find(s => s.enabled && serverState(s) === 'ready')
      if (free) {
        runJob(job, free).catch(e => console.error('[gpu] job', e.message))
      } else if (job.status === 'queued') {
        await Job.updateOne({ _id: job._id, status: 'queued' }, { status: 'starting_gpu' })
      }
    }

    // idle stop
    if (!shouldKeep) {
      for (const s of servers) {
        const st = serverState(s)
        // A GPU still in its first setup (never healthy) is left to finish: stopping it mid-install wastes it.
        const firstBoot = g.power !== 'off' && st === 'starting' && !s.lastHealthyAt
        if (!firstBoot && (st === 'ready' || st === 'starting' || (st === 'offline' && s.intendedStatus === 'running')) && !state.busy.has(String(s._id))) {
          try { await stopServer(s, g.power === 'off' ? 'switched off' : `idle ${Math.round(idleFor / 60000)} min`) } catch (e) { state.lastError = e.message }
        }
      }
    }
  } finally {
    state.ticking = false
  }
}

// After a restart: jobs that were mid-flight go back to the queue (or fail and refund after 2 tries).
export async function recoverJobs() {
  const stuck = await Job.find({ kind: 'video', status: 'processing' })
  for (const job of stuck) {
    if ((job.attempts || 0) < 2) await Job.updateOne({ _id: job._id }, { status: 'queued' })
    else await failJob(job, 'The server restarted during your try-on.')
  }
}

export function startGpuLoop() {
  if (state.timer) return
  recoverJobs().catch(e => console.error('[gpu] recover', e.message))
  state.timer = setInterval(() => tick().catch(e => console.error('[gpu] tick', e.message)), config.gpuTickMs)
  state.timer.unref?.()
}
export function stopGpuLoop() { clearInterval(state.timer); state.timer = null }

/* ---------- status for app and admin ---------- */
export async function publicStatus() {
  const settings = await getSettings()
  const servers = await GpuServer.find({ enabled: true, lastStatus: { $ne: 'destroyed' } }).lean()
  const queue = await Job.countDocuments({ kind: 'video', status: { $in: ['queued', 'starting_gpu', 'processing'] } })
  const canRent = settings.gpu.autoRent && vastConfigured()
  if ((!servers.length && !canRent) || !vastConfigured()) return { state: 'unavailable', queue }
  if (settings.gpu.power === 'off') return { state: 'switched_off', queue }
  if (state.renting) return { state: 'starting', queue, etaSeconds: NEW_BOOT_ETA_S }
  const states = servers.map(serverState)
  if (states.includes('ready')) return { state: 'ready', queue, etaSeconds: 0 }
  if (states.includes('busy')) return { state: 'busy', queue, etaSeconds: 40 * Math.max(1, queue) }
  if (states.includes('starting')) {
    const starting = servers.filter(s => serverState(s) === 'starting')
      .map(s => ({ at: new Date(s.lastStartAt || Date.now()).getTime(), eta: s.lastHealthyAt ? BOOT_ETA_S : NEW_BOOT_ETA_S }))
      .sort((a, b) => b.at - a.at)[0]
    const elapsed = (Date.now() - starting.at) / 1000
    return { state: 'starting', queue, etaSeconds: Math.max(60, Math.round(starting.eta - elapsed)) }
  }
  // off: a stopped server resumes in ~3 min; with none left, a new one is rented (~15 min)
  return { state: 'off', queue, etaSeconds: servers.some(s => s.lastHealthyAt) ? BOOT_ETA_S : NEW_BOOT_ETA_S }
}

export function managerInfo() {
  return {
    lastActivity: new Date(state.lastActivity),
    lastTickAt: state.lastTickAt ? new Date(state.lastTickAt) : null,
    lastRefresh: state.lastRefresh ? new Date(state.lastRefresh) : null,
    busy: state.busy.size,
    lastError: state.lastError,
    renting: state.renting,
    loopRunning: !!state.timer,
  }
}
export function busyJob(serverId) { return state.busy.get(String(serverId)) || null }
export function _resetForTests() { state.busy.clear(); state.lastActivity = Date.now(); state.wakeAt = 0; state.lastRefresh = 0; state.lastError = ''; state.renting = false }
export function _setActivity(ms) { state.lastActivity = ms; state.wakeAt = Math.min(state.wakeAt, ms) }
