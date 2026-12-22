/**
 * Live video relay: phone <-> this server (wss, Render's https) <-> GPU worker (ws on its public Vast port).
 * Used when the GPU has no working Cloudflare link (quick tunnels are rate limited on shared Vast IPs).
 * Costs our bandwidth (about 25 Mbit/s per stream) and one extra network hop, but needs no third party.
 *
 *   wss://<api>/api/live/<sessionId>/ws?k=<session key>
 *
 * The phone never learns the GPU address or the stream token: the server signs the token itself.
 */
import crypto from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { Job } from './models.js'
import { getSettings } from './services.js'
import { liveServer, touch, workerKey } from './gpu.js'
import { streamToken } from './routes/live.js'

const PATH = /^\/api\/live\/([a-f0-9]{24})\/ws$/
const MAX_BUFFER = 2 * 1024 * 1024 // above this, drop video frames instead of building up delay
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex')

async function authorise(req) {
  const url = new URL(req.url, 'http://x')
  const m = url.pathname.match(PATH)
  if (!m) return null
  const key = url.searchParams.get('k') || ''
  const job = await Job.findOne({ _id: m[1], kind: 'live' }).select('+liveKeyHash')
  if (!job || key.length < 20) return { status: 404 }
  const a = Buffer.from(sha(key))
  const b = Buffer.from(job.liveKeyHash || sha(''))
  if (!crypto.timingSafeEqual(a, b)) return { status: 404 }
  if (job.status !== 'processing' || !job.startedAt) return { status: 409 } // POST /start first (it charges once)
  const s = await getSettings()
  const end = new Date(new Date(job.startedAt).getTime() + s.liveMinutes * 60_000)
  if (end <= new Date()) return { status: 410 }
  const gpu = await liveServer()
  if (!gpu || !gpu.publicIp || !gpu.workerPort) return { status: 503 }
  return { job, gpu, end }
}

export function attachRelay(httpServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 })
  httpServer.on('upgrade', (req, socket, head) => {
    if (!PATH.test(new URL(req.url, 'http://x').pathname)) return // not ours
    authorise(req).then(auth => {
      if (!auth || auth.status) {
        socket.write(`HTTP/1.1 ${auth?.status || 404} Refused\r\nConnection: close\r\n\r\n`)
        return socket.destroy()
      }
      wss.handleUpgrade(req, socket, head, client => pipe(client, auth))
    }, () => socket.destroy())
  })
  return wss
}

function pipe(client, { job, gpu, end }) {
  const token = streamToken(String(job._id), Math.floor(end.getTime() / 1000), workerKey(gpu))
  const upstream = new WebSocket(`ws://${gpu.publicIp}:${gpu.workerPort}/ws?t=${encodeURIComponent(token)}`, { maxPayload: 8 * 1024 * 1024 })
  const early = [] // phone messages that arrive before the GPU connection is open
  let closed = false
  const closeBoth = (code = 1000, reason = '') => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    try { client.close(code, reason) } catch { /* gone */ }
    try { upstream.close() } catch { /* gone */ }
  }
  const timer = setTimeout(() => {
    try { client.send(JSON.stringify({ type: 'session_timeout', message: 'Your live try-on time is up.' })) } catch { /* gone */ }
    closeBoth(1000, 'time up')
  }, Math.max(1000, end.getTime() - Date.now()))

  client.on('message', (data, isBinary) => {
    touch()
    if (upstream.readyState === WebSocket.CONNECTING) { if (early.length < 50) early.push([data, isBinary]); return }
    if (upstream.readyState !== WebSocket.OPEN) return
    if (isBinary && upstream.bufferedAmount > MAX_BUFFER) return // camera frame: drop rather than lag
    upstream.send(data, { binary: isBinary })
  })
  upstream.on('open', () => { for (const [d, b] of early.splice(0)) upstream.send(d, { binary: b }) })
  upstream.on('message', (data, isBinary) => {
    if (client.readyState !== WebSocket.OPEN) return
    if (isBinary && client.bufferedAmount > MAX_BUFFER) return // output frame: drop rather than lag
    client.send(data, { binary: isBinary })
  })
  client.on('close', () => closeBoth())
  upstream.on('close', () => closeBoth(1011, 'gpu closed'))
  client.on('error', () => closeBoth())
  upstream.on('error', () => closeBoth(1011, 'gpu unreachable'))
}
