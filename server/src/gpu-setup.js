/**
 * Starts the Drape setup on a GPU that was rented in the Vast.ai console (its own on-start script is not ours).
 * The server adds its own SSH key to the instance through the Vast API, connects over SSH and runs the
 * one-line setup command in the background. No one has to paste anything. The command carries only that
 * GPU's own key (workerKey), never WORKER_TOKEN.
 */
import ssh2 from 'ssh2'
import { config } from './config.js'
import { GpuServer, KeyStore } from './models.js'
import { getSettings } from './services.js'
import { vast } from './vast.js'
import { workerKey } from './gpu.js'

const RETRY_MS = 10 * 60_000 // a GPU that has not reported in this long after a setup run gets another one
const MAX_TRIES = 4
const running = new Set()

let sshImpl = null // tests replace the SSH step
export function setSshImpl(fn) { sshImpl = fn }

async function serverKey() {
  let k = await KeyStore.findById('ssh').lean()
  if (!k) {
    const pair = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'drape-server' })
    await KeyStore.updateOne({ _id: 'ssh' }, { $setOnInsert: { private: pair.private, public: pair.public } }, { upsert: true })
    k = await KeyStore.findById('ssh').lean()
  }
  return k
}

export function setupCommandFor(srv, g, base) {
  const env = `DRAPE_SERVER=${base} VAST_ID=${srv.vastId} WORKER_TOKEN=${workerKey(srv)} WORKER_PORT=${g.workerPort} DRAPE_INSTALL_BOOT=1`
  return `curl -fsSL ${g.onstartUrl} -o /root/drape_onstart.sh && (${env} setsid nohup bash /root/drape_onstart.sh >/dev/null 2>&1 < /dev/null &)`
}

export const serverBase = srv => config.publicUrl || srv.serverUrl || ''

function sshExec({ host, port, privateKey, command }) {
  return new Promise((resolve, reject) => {
    const c = new ssh2.Client()
    const done = (err) => { try { c.end() } catch { /* closed */ } err ? reject(err) : resolve() }
    c.on('ready', () => {
      c.exec(command, (err, stream) => {
        if (err) return done(err)
        let out = ''
        stream.on('data', d => { out += d }).stderr.on('data', d => { out += d })
        stream.on('close', code => (code ? done(new Error(`setup exited with ${code}: ${out.slice(-200)}`)) : done()))
      })
    })
    c.on('error', done)
    c.connect({ host, port, username: 'root', privateKey, readyTimeout: 25_000 })
  })
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function mark(srv, upd) {
  Object.assign(srv, upd)
  await GpuServer.updateOne({ _id: srv._id }, upd)
}

/** Runs the setup on one imported GPU. Never throws; the result is stored in setupState. */
export async function runSetup(srv, { force = false } = {}) {
  const id = String(srv._id)
  if (running.has(id)) return false
  if (!srv.instanceKey || (!force && (srv.setupTries || 0) >= MAX_TRIES)) return false
  const base = serverBase(srv)
  if (!base) { await mark(srv, { setupState: 'failed: the server URL is unknown (set PUBLIC_URL)' }); return false }
  running.add(id)
  try {
    await mark(srv, { setupState: 'connecting', setupAt: new Date(), setupTries: (srv.setupTries || 0) + 1 })
    const g = (await getSettings()).gpu
    const command = setupCommandFor(srv, g, base)
    if (sshImpl) {
      await sshImpl(srv, command)
    } else {
      const key = await serverKey()
      try { await vast().attachSsh(srv.vastId, key.public) } catch (e) { if (!/exist|already/i.test(e.message)) throw e }
      const list = await vast().listInstances()
      const i = list.find(x => Number(x.id) === srv.vastId)
      const host = i?.ssh_host || i?.public_ipaddr
      const port = Number(i?.ssh_port || i?.ports?.['22/tcp']?.[0]?.HostPort || 22)
      if (!host) throw new Error('Vast has no SSH address for this instance yet')
      let last
      for (let n = 0; n < 4; n++) { // a new key takes a few seconds to reach the instance
        try { await sshExec({ host, port, privateKey: key.private, command }); last = null; break } catch (e) { last = e; await sleep(12_000) }
      }
      if (last) throw last
    }
    await mark(srv, { setupState: 'started', setupAt: new Date() })
    console.log(`[gpu] setup started on #${srv.vastId}`)
    return true
  } catch (e) {
    await mark(srv, { setupState: `failed: ${String(e.message).slice(0, 200)}` })
    console.error(`[gpu] setup on #${srv.vastId} failed:`, e.message)
    return false
  } finally {
    running.delete(id)
  }
}

/** Called every tick: an imported GPU that runs but does not report in gets the setup (again). */
export function autoSetup(servers, pushRecent) {
  for (const s of servers) {
    if (!s.instanceKey || !s.enabled || s.lastStatus !== 'running' || s.intendedStatus === 'stopped') continue
    if (s.healthy || pushRecent(s) || running.has(String(s._id))) continue
    if (s.setupAt && Date.now() - new Date(s.setupAt).getTime() < RETRY_MS) continue
    runSetup(s).catch(() => {})
  }
}

export function _resetSetupForTests() { running.clear() }
