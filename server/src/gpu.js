// GPU manager: keeps Vast.ai GPU servers on only when needed.
//
//  • Auto start  – a live try-on (or the app opening the live screen) starts the highest-priority enabled server.
//                  If it fails or Vast reports it exited/offline, the next server in the pool is tried (failover).
//  • Auto stop   – no request for `idleMinutes` (default 5) and outside working hours → stop.
//  • Working hours schedule and a master switch (auto / on / off) set from the Admin Panel.
//  • Heartbeat   – every tick tells each running worker when to stop itself, so a GPU is never left running
//                  if this server sleeps or crashes (Render free tier sleeps after 15 min).
import { config } from './config.js'
import { Blob as BlobDoc, GpuServer, Job, Product } from './models.js'
import { addCredits, getSettings, refundGuestQuota } from './services.js'
import { vast, vastConfigured } from './vast.js'
import { loadGarmentImage } from './garments.js'
import { buildVideoPrompt, httpError } from './util.js'

const DEAD = new Set(['exited', 'offline', 'unknown', 'destroyed'])
const START_GRACE_MS = 3 * 60_000 // Vast may still report "exited" just after a start command
const START_TIMEOUT_MS = 25 * 60_000 // first boot on a new machine installs WearAct + weights (~10 min)
const JOB_WAIT_MS = 30 * 60_000
const JOB_RUN_MS = 15 * 60_000
const WAKE_HOLD_MS = 3 * 60_000
const BOOT_ETA_S = 210

const state = {
  lastActivity: Date.now(),
  wakeAt: 0,
  busy: new Map(), // serverId -> jobId
  lastRefresh: 0,
  ticking: false,
  timer: null,
  lastError: '',
  lastTickAt: 0,
}

/* ---------- worker HTTP (overridable in tests) ---------- */
let workerFetchImpl = (url, init) => fetch(url, init)
export function setWorkerFetch(fn) { workerFetchImpl = fn } // tests only

function workerFetch(srv, path, init = {}, timeout = 6000) {
  if (!srv.publicIp || !srv.workerPort) return Promise.reject(new Error('Worker address unknown'))
  return workerFetchImpl(`http://${srv.publicIp}:${srv.workerPort}${path}`, {
    ...init,
    headers: { 'X-Worker-Token': config.workerToken, ...(init.headers || {}) },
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
      })
      if (srv.lastStatus !== 'running') srv.healthy = false
    }
    await srv.save()
  }
  state.lastRefresh = Date.now()
  return servers
}

async function heartbeat(srv, stopAfterSeconds) {
  try {
    const r = await workerFetch(srv, '/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stop_after_seconds: stopAfterSeconds }),
    })
    const j = await r.json().catch(() => ({}))
    srv.healthy = r.ok && j.ready === true
  } catch {
    srv.healthy = false
  }
  if (srv.healthy) { srv.lastHealthyAt = new Date(); srv.failures = 0 }
  await GpuServer.updateOne({ _id: srv._id }, { healthy: srv.healthy, lastHealthyAt: srv.lastHealthyAt, failures: srv.failures })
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

// Make sure one enabled server is ready or starting; fail over to the next on errors.
async function ensureOne(servers, why) {
  const pool = servers
    .filter(s => s.enabled && s.lastStatus !== 'destroyed')
    .sort((a, b) => a.priority - b.priority || a.pricePerHour - b.pricePerHour)
  if (!pool.length) { state.lastError = 'No enabled GPU server in the pool'; return }

  // Starting for too long, or Vast says it died: count a failure and move on.
  for (const s of pool) {
    const st = serverState(s)
    const stuck = st === 'starting' && s.lastStartAt && Date.now() - new Date(s.lastStartAt).getTime() > START_TIMEOUT_MS
    if (st === 'offline' || stuck) {
      s.failures = (s.failures || 0) + 1
      s.statusMsg = stuck ? 'Did not become ready in time' : `Vast reports ${s.lastStatus}`
      await GpuServer.updateOne({ _id: s._id }, { failures: s.failures, statusMsg: s.statusMsg })
      try { await stopServer(s, 'failover') } catch { /* already down */ }
      s.intendedStatus = 'stopped'
    }
  }
  if (pool.some(s => ['ready', 'busy', 'starting'].includes(serverState(s)))) return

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
    }
  }
  state.lastError = 'No GPU server could be started. Check the pool in the Admin Panel.'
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
      await failJob(job, networkError ? 'The GPU server stopped responding. Your credits were refunded.' : e.message)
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
      if (Date.now() - new Date(job.createdAt).getTime() > JOB_WAIT_MS) await failJob(job, 'No GPU server became ready in time. Your credits were refunded.')
    }
    pending = pending.filter(j => Date.now() - new Date(j.createdAt).getTime() <= JOB_WAIT_MS)

    const usable = servers.filter(s => s.enabled && s.lastStatus !== 'destroyed')
    if (!usable.length || !vastConfigured()) {
      for (const job of pending) await failJob(job, 'Live try-on is not available right now. Your credits were refunded.')
      if (servers.length && vastConfigured() && Date.now() - state.lastRefresh > 60_000) await refresh(settings)
      return
    }

    const active = servers.some(s => s.intendedStatus === 'running' || s.lastStatus === 'running')
    if (active || pending.length || Date.now() - state.wakeAt < WAKE_HOLD_MS || Date.now() - state.lastRefresh > 60_000) {
      servers = await refresh(settings)
    }

    const schedOn = inSchedule(g.schedule)
    const idleFor = Date.now() - state.lastActivity
    const idleLimit = g.idleMinutes * 60_000
    const demand = pending.length > 0 || Date.now() - state.wakeAt < WAKE_HOLD_MS
    const forcedOn = g.power === 'on' || (g.power === 'auto' && schedOn)
    const shouldStart = g.power !== 'off' && (forcedOn || (demand && g.autoStart))
    const shouldKeep = shouldStart || (g.power === 'auto' && idleFor < idleLimit) || state.busy.size > 0

    // heartbeat: tell each running worker when to stop itself if it hears nothing more from us
    const stopAfter = forcedOn ? 3600 : Math.max(120, Math.round((idleLimit - idleFor) / 1000) + 300)
    for (const s of servers.filter(x => x.lastStatus === 'running')) await heartbeat(s, stopAfter)

    if (g.power === 'off') {
      for (const job of pending) await failJob(job, 'Live try-on is switched off right now. Your credits were refunded.')
      pending = []
    } else if (shouldStart) {
      await ensureOne(servers, forcedOn ? (g.power === 'on' ? 'switched on' : 'working hours') : 'customer request')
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
        if ((st === 'ready' || st === 'starting' || (st === 'offline' && s.intendedStatus === 'running')) && !state.busy.has(String(s._id))) {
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
    else await failJob(job, 'The server restarted during your try-on. Your credits were refunded.')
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
  if (!servers.length || !vastConfigured()) return { state: 'unavailable', queue }
  if (settings.gpu.power === 'off') return { state: 'switched_off', queue }
  const states = servers.map(serverState)
  if (states.includes('ready')) return { state: 'ready', queue, etaSeconds: 0 }
  if (states.includes('busy')) return { state: 'busy', queue, etaSeconds: 40 * Math.max(1, queue) }
  if (states.includes('starting')) {
    const latest = servers.filter(s => serverState(s) === 'starting').map(s => new Date(s.lastStartAt || Date.now()).getTime()).sort((a, b) => b - a)[0]
    const elapsed = (Date.now() - latest) / 1000
    return { state: 'starting', queue, etaSeconds: Math.max(20, Math.round(BOOT_ETA_S - elapsed)) }
  }
  return { state: 'off', queue, etaSeconds: BOOT_ETA_S }
}

export function managerInfo() {
  return {
    lastActivity: new Date(state.lastActivity),
    lastTickAt: state.lastTickAt ? new Date(state.lastTickAt) : null,
    lastRefresh: state.lastRefresh ? new Date(state.lastRefresh) : null,
    busy: state.busy.size,
    lastError: state.lastError,
    loopRunning: !!state.timer,
  }
}
export function busyJob(serverId) { return state.busy.get(String(serverId)) || null }
export function _resetForTests() { state.busy.clear(); state.lastActivity = Date.now(); state.wakeAt = 0; state.lastRefresh = 0; state.lastError = '' }
export function _setActivity(ms) { state.lastActivity = ms; state.wakeAt = Math.min(state.wakeAt, ms) }
