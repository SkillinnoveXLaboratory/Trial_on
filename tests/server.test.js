// End-to-end API tests: in-memory MongoDB, fake Vast.ai and fake GPU worker.
//   cd server && npm test        (tests the single-file server/server.js)
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac as hmacFor } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// packages are installed in server/node_modules: resolve them from there
const fromServer = createRequire(new URL('../server/package.json', import.meta.url))
const pkg = name => import(pathToFileURL(fromServer.resolve(name)).href)

process.env.NODE_ENV = 'test'
process.env.DRAPE_NO_START = '1' // import server.js without starting it
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123456'
process.env.WORKER_TOKEN = 'worker-token-for-tests-1234567890'
// WORKER_TOKEN for rented GPUs, or an imported GPU's own key (any instance id: the fake worker does not know it)
const validWorkerKey = k => k === process.env.WORKER_TOKEN || /^[a-f0-9]{64}$/.test(k || '')
process.env.MONGOMS_VERSION ??= '7.0.24'

const { MongoMemoryServer } = await pkg('mongodb-memory-server')
const mongoose = (await pkg('mongoose')).default
const mongod = await MongoMemoryServer.create()
process.env.MONGODB_URI = mongod.getUri()

const drape = await import('../server/server.js')
const { createApp, seedDemoCatalogue } = drape
const { User, Job, GpuServer, Product, Image, Settings, Transaction } = drape
const { hashPassword } = drape
const { clearSettingsCache } = drape
const { setVastClient, normaliseOffers } = drape
const gpu = drape // GPU manager exports
const gpuSetup = drape // GPU auto-setup exports
const { attachRelay } = drape
const { config: serverConfig } = drape
const WebSocket = (await pkg('ws')).default // the CommonJS build: WebSocket, with WebSocketServer on it
const { WebSocketServer } = WebSocket
const sshRuns = [] // the SSH step is faked: [vastId, command]
gpuSetup.setSshImpl(async (srv, command) => { sshRuns.push([srv.vastId, command]) })

let server
let base
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)])
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(3000, 1)])

async function api(method, path, { token, body, form, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: form || (body ? JSON.stringify(body) : undefined),
  })
  const type = res.headers.get('content-type') || ''
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer())
  return { status: res.status, data, headers: res.headers }
}
const productForm = (fields, img = PNG) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) f.append(k, String(v))
  if (img) f.append('image', new Blob([img], { type: 'image/png' }), 'g.png')
  return f
}
async function register(email, extra = {}) {
  const r = await api('POST', '/api/auth/register', { body: { name: 'Org Owner', orgName: 'Shop ' + email, email, password: 'secret123', ...extra } })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return r.data
}
async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timeout waiting')
    await new Promise(r => setTimeout(r, 50))
  }
}
async function setSettings(set) {
  await Settings.updateOne({ _id: 'global' }, { $set: set }, { upsert: true })
  clearSettingsCache()
}

let admin
let adminToken

before(async () => {
  await mongoose.connect(process.env.MONGODB_URI)
  await Promise.all(mongoose.modelNames().map(n => mongoose.model(n).init()))
  await seedDemoCatalogue()
  server = createApp().listen(0)
  attachRelay(server)
  base = `http://127.0.0.1:${server.address().port}`
  admin = await User.create({ name: 'Super Admin', email: 'admin@test.dev', role: 'super_admin', passwordHash: await hashPassword('admin1234') })
  const r = await api('POST', '/api/auth/login', { body: { email: 'admin@test.dev', password: 'admin1234', as: 'admin' } })
  assert.equal(r.status, 200)
  adminToken = r.data.token
})

after(async () => {
  server?.close()
  await mongoose.disconnect()
  await mongod.stop()
})

describe('auth', () => {
  test('register gives welcome credits, login, me, wrong password', async () => {
    const reg = await register('a@shop.dev')
    assert.equal(reg.user.role, 'org')
    assert.equal(reg.user.credits, 10)
    assert.equal(reg.user.passwordHash, undefined)
    const dup = await api('POST', '/api/auth/register', { body: { name: 'X Y', orgName: 'Shop', email: 'A@shop.dev', password: 'secret123' } })
    assert.equal(dup.status, 409)
    const weak = await api('POST', '/api/auth/register', { body: { name: 'X Y', orgName: 'Shop', email: 'w@shop.dev', password: 'short' } })
    assert.equal(weak.status, 400)
    const bad = await api('POST', '/api/auth/login', { body: { email: 'a@shop.dev', password: 'nope12345' } })
    assert.equal(bad.status, 401)
    const ok = await api('POST', '/api/auth/login', { body: { email: 'a@shop.dev', password: 'secret123', as: 'org' } })
    assert.equal(ok.status, 200)
    const me = await api('GET', '/api/auth/me', { token: ok.data.token })
    assert.equal(me.data.user.email, 'a@shop.dev')
  })

  test('admin cannot sign in to the app, org cannot sign in to the admin panel', async () => {
    const a = await api('POST', '/api/auth/login', { body: { email: 'admin@test.dev', password: 'admin1234', as: 'org' } })
    assert.equal(a.status, 403)
    const o = await api('POST', '/api/auth/login', { body: { email: 'a@shop.dev', password: 'secret123', as: 'admin' } })
    assert.equal(o.status, 403)
  })

  test('change password signs out other sessions', async () => {
    const { token } = await register('pw@shop.dev')
    const r = await api('POST', '/api/auth/change-password', { token, body: { currentPassword: 'secret123', newPassword: 'newpass123' } })
    assert.equal(r.status, 200)
    assert.equal((await api('GET', '/api/auth/me', { token })).status, 401)
    assert.equal((await api('GET', '/api/auth/me', { token: r.data.token })).status, 200)
  })

  test('tampered token is rejected', async () => {
    const r = await api('GET', '/api/auth/me', { token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad' })
    assert.equal(r.status, 401)
  })
})

describe('organisation catalogue is private', () => {
  test('create, list, edit, delete only own garments', async () => {
    const A = await register('cat-a@shop.dev')
    const B = await register('cat-b@shop.dev')
    const c = await api('POST', '/api/products', { token: A.token, form: productForm({ name: 'Blue Kurta', category: 'Ethnic', type: 'kurta', price: 999, color: '#1144aa' }) })
    assert.equal(c.status, 201, JSON.stringify(c.data))
    const id = c.data.product._id
    assert.match(c.data.product.image, /^\/api\/images\/[a-f0-9]{24}$/)
    const img = await api('GET', c.data.product.image)
    assert.equal(img.status, 200)
    assert.equal(img.headers.get('content-type'), 'image/png')

    assert.equal((await api('GET', '/api/products', { token: A.token })).data.products.length, 1)
    assert.equal((await api('GET', '/api/products', { token: B.token })).data.products.length, 0)
    assert.equal((await api('PUT', `/api/products/${id}`, { token: B.token, form: productForm({ name: 'Hacked' }, null) })).status, 404)
    assert.equal((await api('DELETE', `/api/products/${id}`, { token: B.token })).status, 404)

    const fake = await api('POST', '/api/products', { token: A.token, form: productForm({ name: 'Bad file' }, Buffer.from('<?php echo 1; ?> not an image at all')) })
    assert.equal(fake.status, 400)

    const e = await api('PUT', `/api/products/${id}`, { token: A.token, form: productForm({ name: 'Blue Kurta v2', status: 'hidden' }, null) })
    assert.equal(e.data.product.name, 'Blue Kurta v2')
    assert.equal((await api('DELETE', `/api/products/${id}`, { token: A.token })).status, 200)
    assert.equal(await Image.countDocuments({ owner: A.user._id }), 0)
  })

  test('guest sees the public demo catalogue only', async () => {
    const r = await api('GET', '/api/products/public')
    assert.equal(r.status, 200)
    assert.equal(r.data.products.length, 13)
    assert.ok(r.data.products.every(p => p.org === null))
  })
})

describe('credit requests and admin', () => {
  test('org requests credits, admin approves with an edited amount, cannot approve twice', async () => {
    const A = await register('req@shop.dev')
    const rq = await api('POST', '/api/credits/requests', { token: A.token, body: { amount: 100, note: 'Diwali sale' } })
    assert.equal(rq.status, 201)
    const list = await api('GET', '/api/admin/credit-requests?status=pending', { token: adminToken })
    assert.ok(list.data.requests.some(r => r._id === rq.data.request._id))
    const ap = await api('POST', `/api/admin/credit-requests/${rq.data.request._id}/approve`, { token: adminToken, body: { amount: 80, note: 'Paid via UPI' } })
    assert.equal(ap.status, 200)
    assert.equal(ap.data.balance, 90)
    assert.equal((await api('POST', `/api/admin/credit-requests/${rq.data.request._id}/approve`, { token: adminToken })).status, 409)
    const mine = await api('GET', '/api/credits', { token: A.token })
    assert.equal(mine.data.balance, 90)

    const rq2 = await api('POST', '/api/credits/requests', { token: A.token, body: { amount: 5 } })
    assert.equal((await api('POST', `/api/admin/credit-requests/${rq2.data.request._id}/reject`, { token: adminToken, body: { note: 'Not paid' } })).status, 200)
  })

  test('admin sets an exact balance and can make an account unlimited', async () => {
    const A = await register('unl@shop.dev')
    const id = A.user._id
    const set = await api('POST', `/api/admin/users/${id}/credits`, { token: adminToken, body: { set: 3 } })
    assert.equal(set.data.balance, 3)
    assert.equal((await api('POST', `/api/admin/users/${id}/credits`, { token: adminToken, body: { set: 250 } })).data.balance, 250)
    assert.equal((await api('POST', `/api/admin/users/${id}/credits`, { token: adminToken, body: { set: 250 } })).data.balance, 250) // no change
    assert.equal((await api('POST', `/api/admin/users/${id}/credits`, { token: adminToken, body: { set: -1 } })).status, 400)
    const tx = await Transaction.find({ org: id }).sort({ createdAt: 1 }).lean()
    assert.deepEqual(tx.map(t => t.delta), [10, -7, 247])
    assert.match(tx[2].note, /set to 250/)

    const on = await api('PUT', `/api/admin/users/${id}`, { token: adminToken, body: { unlimitedCredits: true } })
    assert.equal(on.data.user.unlimitedCredits, true)
    assert.equal((await api('GET', '/api/auth/me', { token: A.token })).data.user.unlimitedCredits, true)
    assert.equal((await api('GET', '/api/credits', { token: A.token })).data.unlimited, true)
    assert.equal((await api('PUT', `/api/admin/users/${admin._id}`, { token: adminToken, body: { unlimitedCredits: true } })).status, 400)
  })

  test('org cannot reach admin routes', async () => {
    const A = await register('nope@shop.dev')
    assert.equal((await api('GET', '/api/admin/users', { token: A.token })).status, 403)
    assert.equal((await api('GET', '/api/admin/gpu/overview', { token: A.token })).status, 403)
    assert.equal((await api('GET', '/api/admin/users')).status, 401)
  })

  test('admin manages users: edit, adjust credits, suspend, delete', async () => {
    const A = await register('manage@shop.dev')
    const id = A.user._id
    const search = await api('GET', '/api/admin/users?q=manage@', { token: adminToken })
    assert.equal(search.data.users.length, 1)
    assert.equal((await api('PUT', `/api/admin/users/${id}`, { token: adminToken, body: { orgName: 'Manage Fashions' } })).data.user.orgName, 'Manage Fashions')
    assert.equal((await api('POST', `/api/admin/users/${id}/credits`, { token: adminToken, body: { amount: 25, note: 'bonus' } })).data.balance, 35)
    assert.equal((await api('POST', `/api/admin/users/${id}/credits`, { token: adminToken, body: { amount: -500 } })).status, 400)
    assert.equal((await api('POST', `/api/admin/users/${id}/credits`, { token: adminToken, body: { amount: -5 } })).data.balance, 30)

    await api('POST', '/api/products', { token: A.token, form: productForm({ name: 'To be deleted' }) })
    assert.equal((await api('PUT', `/api/admin/users/${id}`, { token: adminToken, body: { status: 'suspended' } })).status, 200)
    const blocked = await api('GET', '/api/auth/me', { token: A.token })
    assert.equal(blocked.status, 401) // suspension ends the session
    const login = await api('POST', '/api/auth/login', { body: { email: 'manage@shop.dev', password: 'secret123' } })
    assert.equal(login.status, 403)

    const detail = await api('GET', `/api/admin/users/${id}`, { token: adminToken })
    assert.equal(detail.data.products.length, 1)
    assert.equal((await api('DELETE', `/api/admin/users/${id}`, { token: adminToken })).status, 200)
    assert.equal(await Product.countDocuments({ org: id }), 0)
    assert.equal((await api('DELETE', `/api/admin/users/${admin._id}`, { token: adminToken })).status, 400)
  })

  test('settings validation and stats', async () => {
    const bad = await api('PUT', '/api/admin/settings', { token: adminToken, body: { gpu: { schedule: { start: '25:99' } } } })
    assert.equal(bad.status, 400)
    const inj = await api('PUT', '/api/admin/settings', { token: adminToken, body: { gpu: { onstartUrl: 'https://x.dev/a.sh; rm -rf /' } } })
    assert.equal(inj.status, 400)
    const ok = await api('PUT', '/api/admin/settings', { token: adminToken, body: { creditCostVideo: 4, gpu: { idleMinutes: 7, schedule: { enabled: false, days: [1, 2, 3] } } } })
    assert.equal(ok.status, 200)
    assert.equal(ok.data.settings.creditCostVideo, 4)
    assert.equal(ok.data.settings.gpu.idleMinutes, 7)
    const stats = await api('GET', '/api/admin/stats', { token: adminToken })
    assert.equal(stats.status, 200)
    assert.equal(stats.data.weekly.length, 7)
    assert.ok(stats.data.users.byRole.org >= 1)
    await setSettings({ creditCostVideo: 5, 'gpu.idleMinutes': 5 })
  })
})

/* ---------- GPU manager with a fake Vast.ai and fake worker ---------- */
function makeFakeVast() {
  return {
    instances: new Map(),
    calls: [],
    failStart: new Set(),
    async listInstances() { return [...this.instances.values()].map(i => ({ ...i })) },
    async setState(id, state) {
      this.calls.push([state, id])
      if (state === 'running' && this.failStart.has(id)) throw Object.assign(new Error('Vast.ai: machine unavailable'), { status: 502 })
      const i = this.instances.get(id)
      i.intended_status = state
      if (state === 'stopped') i.actual_status = 'exited'
      return { success: true }
    },
    async searchOffers(query) {
      this.lastQuery = query
      return [
        { id: 11, gpu_name: 'RTX 4090', num_gpus: 1, gpu_ram: 24564, cpu_ram: 65536, reliability: 0.998, geolocation: 'Washington, US', dph_total: 0.454, discounted_dph_total: 0.31, cuda_max_good: 13.4, disk_space: 229 },
        { id: 12, gpu_name: 'RTX 4090', num_gpus: 1, gpu_ram: 49152, cpu_ram: 72000, reliability: 0.99, geolocation: 'China, CN', dph_total: 0.3, cuda_max_good: 13.2, disk_space: 400 },
        { id: 13, gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, cpu_ram: 31744, reliability: 0.999, geolocation: 'South Korea, KR', dph_total: 0.517, cuda_max_good: 13, disk_space: 500 },
      ]
    },
    async createInstance(offerId, body) {
      this.calls.push(['create', offerId, body])
      const id = 9000 + offerId
      this.instances.set(id, { id, actual_status: 'loading', intended_status: 'running', gpu_name: 'RTX 4090', num_gpus: 1, gpu_ram: 24564, dph_total: 0.454, public_ipaddr: '10.0.0.1', ports: {} })
      return id
    },
    async destroy(id) { this.instances.delete(id); return { success: true } },
  }
}

describe('GPU manager (Vast.ai)', () => {
  let fake
  let workerReady
  let workerCalls
  let org

  const bootInstance = id => Object.assign(fake.instances.get(id), { actual_status: 'running', public_ipaddr: '10.0.0.' + (id % 250), ports: { '8000/tcp': [{ HostIp: '0.0.0.0', HostPort: String(40000 + (id % 1000)) }] } })
  const startsOf = id => fake.calls.filter(c => c[0] === 'running' && c[1] === id).length
  const stopsOf = id => fake.calls.filter(c => c[0] === 'stopped' && c[1] === id).length
  const videoForm = productId => { const f = new FormData(); f.append('productId', productId); f.append('video', new Blob([MP4], { type: 'video/mp4' }), 'clip.mp4'); return f }

  before(async () => {
    // These tests use a hand-managed pool with the older 4090 rules; auto-rent has its own suite below.
    await setSettings({
      'gpu.autoRent': false, 'gpu.idleMinutes': 5, 'gpu.maxPricePerHour': 0.8, 'gpu.minPricePerHour': 0,
      'gpu.minGpuRamGb': 24, 'gpu.minCpuRamGb': 64, 'gpu.minReliability': 0.99, 'gpu.gpuNames': [],
    })
    fake = makeFakeVast()
    setVastClient(fake)
    workerReady = new Set()
    workerCalls = []
    gpu.setWorkerFetch(async (url, init) => {
      workerCalls.push(url)
      assert.ok(validWorkerKey(init.headers['X-Worker-Token'], url))
      const host = new URL(url).host
      if (url.endsWith('/heartbeat')) return new Response(JSON.stringify({ ready: workerReady.has(host), busy: false }), { headers: { 'content-type': 'application/json' } })
      if (url.endsWith('/tryon')) {
        const form = await new Request('http://x', { method: 'POST', body: init.body }).formData()
        assert.ok(form.get('video'))
        assert.ok(form.get('garment'))
        assert.match(String(form.get('prompt')), /\[image1\]/)
        return new Response(Buffer.alloc(8000, 3), { headers: { 'content-type': 'video/mp4' } })
      }
      return new Response('{}', { status: 404 })
    })
    gpu._resetForTests()
    org = await register('gpu@shop.dev')
    await User.updateOne({ _id: org.user._id }, { credits: 100 })
  })

  test('offers list only shows WearAct-capable machines, cheapest first', async () => {
    const r = await api('GET', '/api/admin/gpu/offers', { token: adminToken })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    assert.deepEqual(r.data.offers.map(o => o.id), [11]) // CN excluded, 31 GB RAM excluded
    const n = normaliseOffers([{ id: 1, gpu_name: 'RTX 5060 Ti', gpu_ram: 16311, cpu_ram: 99999, reliability: 1, geolocation: 'Spain, ES', dph_total: 0.1 }], { minGpuRamGb: 24, minCpuRamGb: 64, minReliability: 0.99, minCuda: 12.8, maxPricePerHour: 1, excludeCountries: [] })
    assert.equal(n.length, 0)
  })

  test('offers can be filtered on-demand / reserved and show every GPU', async () => {
    const res = await api('GET', '/api/admin/gpu/offers?type=reserved', { token: adminToken })
    assert.equal(fake.lastQuery.type, 'reserved')
    assert.equal(res.data.offers[0].reservedPricePerHour, 0.31)
    assert.equal(res.data.offers[0].effectivePrice, 0.31)
    const od = await api('GET', '/api/admin/gpu/offers?type=ondemand', { token: adminToken })
    assert.equal(fake.lastQuery.type, 'ondemand')
    assert.equal(od.data.offers[0].reservedPricePerHour, null)
    const all = await api('GET', '/api/admin/gpu/offers?all=1', { token: adminToken })
    assert.equal(fake.lastQuery.gpu_ram, undefined) // no WearAct filters sent
    assert.deepEqual(all.data.offers.map(o => [o.id, o.wearact]).sort(), [[11, true], [12, false], [13, false]])
    assert.match(all.data.offers.find(o => o.id === 13).wearactProblem, /RAM/)
    assert.equal((await api('GET', '/api/admin/gpu/offers?type=bogus', { token: adminToken })).data.type, 'ondemand')
  })

  test('rent adds the instance to the pool with the worker start script', async () => {
    const r = await api('POST', '/api/admin/gpu/rent', { token: adminToken, body: { offerId: 11, label: 'primary-4090' } })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    const create = fake.calls.find(c => c[0] === 'create')
    assert.match(create[2].env, /-p 8000:8000/)
    assert.match(create[2].env, /WORKER_TOKEN=worker-token-for-tests/)
    assert.match(create[2].onstart, /onstart\.sh/)
    assert.equal(r.data.server.vastId, 9011)
    // simulate first boot finishing, then the idle timer stopping it
    bootInstance(9011)
    fake.instances.get(9011).actual_status = 'exited'
    fake.instances.get(9011).intended_status = 'stopped'
    await GpuServer.updateOne({ vastId: 9011 }, { intendedStatus: 'stopped', lastStatus: 'exited', lastStartAt: new Date(0) })
  })

  test('video job auto-starts the GPU, waits for the model, then finishes', async () => {
    const product = (await api('POST', '/api/products', { token: org.token, form: productForm({ name: 'Silk Saree', category: 'Ethnic', type: 'saree' }) })).data.product
    const st0 = await api('GET', '/api/gpu/status')
    assert.equal(st0.data.state, 'off')

    const sub = await api('POST', '/api/tryon/video', { token: org.token, form: videoForm(product._id) })
    assert.equal(sub.status, 202, JSON.stringify(sub.data))
    assert.equal(sub.data.balance, 95)
    const jobId = sub.data.job._id

    await gpu.tick()
    assert.equal(startsOf(9011), 1)
    let status = await api('GET', `/api/jobs/${jobId}`, { token: org.token })
    assert.equal(status.data.job.status, 'starting_gpu')
    assert.equal(status.data.gpu.state, 'starting')

    bootInstance(9011) // container is up, model still loading
    await gpu.tick()
    assert.equal((await api('GET', `/api/jobs/${jobId}`, { token: org.token })).data.job.status, 'starting_gpu')

    workerReady.add('10.0.0.11:40011') // model loaded
    await gpu.tick()
    const done = await waitFor(async () => {
      const r = await api('GET', `/api/jobs/${jobId}`, { token: org.token })
      return r.data.job.status === 'done' ? r : null
    })
    assert.match(done.data.job.resultUrl, /\/result\?t=/)
    const video = await api('GET', done.data.job.resultUrl)
    assert.equal(video.status, 200)
    assert.equal(video.headers.get('content-type'), 'video/mp4')
    assert.equal(video.data.length, 8000)
    const ranged = await api('GET', done.data.job.resultUrl, { headers: { Range: 'bytes=0-99' } })
    assert.equal(ranged.status, 206)
    assert.equal(ranged.data.length, 100)
    assert.equal((await api('GET', done.data.job.resultUrl.replace(/t=[^&]+/, 't=1.bad'))).status, 403)

    const other = await register('gpu-other@shop.dev')
    assert.equal((await api('GET', `/api/jobs/${jobId}`, { token: other.token })).status, 404)
  })

  test('guests get live video too, limited per device per day', async () => {
    await setSettings({ guestDailyLimit: 2 })
    const pub = (await api('GET', '/api/products/public')).data.products[0]
    const h = { 'X-Device-Id': 'device-test-0001' }
    assert.equal((await api('POST', '/api/tryon/photo', { headers: h, body: {} })).status, 404) // photo try-on is gone
    assert.equal((await api('POST', '/api/gpu/wake', { headers: h })).status, 200)
    const ids = []
    for (let i = 0; i < 2; i++) {
      const r = await api('POST', '/api/tryon/video', { headers: h, form: videoForm(pub._id) })
      assert.equal(r.status, 202, JSON.stringify(r.data))
      assert.equal(r.data.guest.used, i + 1)
      ids.push(r.data.job._id)
    }
    const third = await api('POST', '/api/tryon/video', { headers: h, form: videoForm(pub._id) })
    assert.equal(third.status, 429)
    assert.equal(third.data.code, 'GUEST_LIMIT')
    assert.equal((await api('GET', `/api/jobs/${ids[0]}`, { headers: h })).status, 200)
    const other = { 'X-Device-Id': 'device-test-0002' }
    assert.equal((await api('GET', `/api/jobs/${ids[0]}`, { headers: other })).status, 404) // another device cannot see it
    assert.equal((await api('GET', `/api/jobs/${ids[0]}`, { token: org.token })).status, 404)
    const priv = await Product.findOne({ org: org.user._id })
    assert.equal((await api('POST', '/api/tryon/video', { headers: other, form: videoForm(String(priv._id)) })).status, 404) // guests only use the demo catalogue
    const bad = new FormData(); bad.append('productId', pub._id); bad.append('video', new Blob([PNG], { type: 'video/mp4' }), 'x.mp4')
    assert.equal((await api('POST', '/api/tryon/video', { headers: other, form: bad })).status, 400)
    // the GPU never ran these: a failure gives the try-on back to the device
    await gpu.failJob(await Job.findById(ids[1]), 'test')
    assert.equal((await api('POST', '/api/tryon/video', { headers: h, form: videoForm(pub._id) })).status, 202)
    await Job.updateMany({ org: null }, { status: 'failed', refunded: true })
  })

  test('org try-on is charged, scoped to its own garments and refused without credits', async () => {
    const mine = await Product.findOne({ org: org.user._id })
    const B = await register('gpu-b@shop.dev')
    assert.equal((await api('POST', '/api/tryon/video', { token: B.token, form: videoForm(String(mine._id)) })).status, 404)
    await User.updateOne({ _id: B.user._id }, { credits: 2 })
    const bp = (await api('POST', '/api/products', { token: B.token, form: productForm({ name: 'B Tee' }) })).data.product
    const empty = await api('POST', '/api/tryon/video', { token: B.token, form: videoForm(bp._id) })
    assert.equal(empty.status, 402)
    assert.equal(empty.data.code, 'INSUFFICIENT_CREDITS')
    assert.equal((await User.findById(B.user._id)).credits, 2)
    assert.equal((await api('POST', '/api/tryon/video', { token: adminToken, form: videoForm(bp._id) })).status, 403)

    // unlimited: no credits needed, nothing charged, nothing to refund
    await User.updateOne({ _id: B.user._id }, { credits: 0, unlimitedCredits: true })
    const free = await api('POST', '/api/tryon/video', { token: B.token, form: videoForm(bp._id) })
    assert.equal(free.status, 202, JSON.stringify(free.data))
    assert.equal(free.data.job.cost, 0)
    assert.equal((await User.findById(B.user._id)).credits, 0)
    await gpu.failJob(await Job.findById(free.data.job._id), 'test')
    assert.equal((await User.findById(B.user._id)).credits, 0)
  })

  test('stops the GPU after the idle time with no requests', async () => {
    await gpu.tick()
    assert.equal(stopsOf(9011), 0) // just used: stays on
    gpu._setActivity(Date.now() - 6 * 60_000) // 6 min idle > 5 min limit
    await gpu.tick()
    assert.equal(stopsOf(9011), 1)
    assert.equal((await api('GET', '/api/gpu/status')).data.state, 'off')
  })

  test('fails over to the next GPU when the first cannot start', async () => {
    fake.instances.set(7001, { id: 7001, actual_status: 'exited', intended_status: 'stopped', gpu_name: 'RTX 3090', gpu_ram: 24576, dph_total: 0.21 })
    const imp = await api('POST', '/api/admin/gpu/import', { token: adminToken, body: { vastId: 7001, label: 'backup-3090' } })
    assert.equal(imp.status, 201, JSON.stringify(imp.data))
    fake.failStart.add(9011) // primary's machine was taken by someone else
    workerReady.add('10.0.0.1:40001')

    const product = await Product.findOne({ org: org.user._id })
    const sub = await api('POST', '/api/tryon/video', { token: org.token, form: videoForm(String(product._id)) })
    assert.equal(sub.status, 202)
    await gpu.tick()
    assert.equal(startsOf(9011), 2) // tried the primary again
    assert.equal(startsOf(7001), 1) // then the backup
    bootInstance(7001)
    await gpu.tick()
    await waitFor(async () => (await Job.findById(sub.data.job._id)).status === 'done')
    fake.failStart.clear()
  })

  test('master switch OFF stops everything and refunds waiting jobs', async () => {
    const product = await Product.findOne({ org: org.user._id })
    await GpuServer.updateMany({}, { enabled: false })
    const before = (await User.findById(org.user._id)).credits
    const sub = await api('POST', '/api/tryon/video', { token: org.token, form: videoForm(String(product._id)) })
    assert.equal(sub.status, 503) // nothing enabled → not available, no charge
    assert.equal((await User.findById(org.user._id)).credits, before)
    await GpuServer.updateMany({}, { enabled: true })

    const queued = await api('POST', '/api/tryon/video', { token: org.token, form: videoForm(String(product._id)) })
    assert.equal(queued.status, 202)
    // a running GPU (7001 is still up) – turning power off must stop it and refund the waiting job
    await Job.updateOne({ _id: queued.data.job._id }, { status: 'queued' })
    gpu._setActivity(Date.now())
    const off = await api('POST', '/api/admin/gpu/power', { token: adminToken, body: { power: 'off' } })
    assert.equal(off.status, 200)
    const job = await waitFor(async () => { const j = await Job.findById(queued.data.job._id); return j.status === 'failed' ? j : null })
    assert.equal(job.refunded, true)
    assert.equal((await User.findById(org.user._id)).credits, before)
    assert.ok(stopsOf(7001) >= 1)
    assert.equal((await api('POST', '/api/tryon/video', { token: org.token, form: videoForm(String(product._id)) })).status, 503)
    await api('POST', '/api/admin/gpu/power', { token: adminToken, body: { power: 'auto' } })
  })

  test('working-hours schedule keeps the primary on', async () => {
    const now = new Date()
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(now)
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.find(p => p.type === 'weekday').value)
    assert.equal(gpu.inSchedule({ enabled: true, days: [day], start: '00:00', end: '23:59', timezone: 'Asia/Kolkata' }, now), true)
    assert.equal(gpu.inSchedule({ enabled: true, days: [(day + 1) % 7], start: '00:00', end: '23:59', timezone: 'Asia/Kolkata' }, now), false)
    assert.equal(gpu.inSchedule({ enabled: false, days: [day], start: '00:00', end: '23:59' }, now), false)

    // everything stopped and idle for an hour: outside working hours nothing starts
    for (const i of fake.instances.values()) Object.assign(i, { actual_status: 'exited', intended_status: 'stopped' })
    await GpuServer.updateMany({}, { intendedStatus: 'stopped', lastStatus: 'exited', failures: 0, healthy: false })
    gpu._setActivity(Date.now() - 60 * 60_000)
    const startsBefore = startsOf(9011) + startsOf(7001)
    await gpu.tick()
    assert.equal(startsOf(9011) + startsOf(7001), startsBefore)

    // inside working hours the primary is started even with no customers
    await setSettings({ 'gpu.schedule': { enabled: true, days: [day], start: '00:00', end: '23:59', timezone: 'Asia/Kolkata' } })
    await gpu.tick()
    assert.equal(startsOf(9011) + startsOf(7001), startsBefore + 1)
    assert.equal(fake.calls.at(-1)[1], 9011) // priority 1 is the primary
    await setSettings({ 'gpu.schedule.enabled': false })
  })

  test('admin destroy needs the instance id as confirmation', async () => {
    const srv = await GpuServer.findOne({ vastId: 7001 })
    assert.equal((await api('DELETE', `/api/admin/gpu/servers/${srv._id}`, { token: adminToken, body: {} })).status, 400)
    assert.equal((await api('DELETE', `/api/admin/gpu/servers/${srv._id}`, { token: adminToken, body: { confirm: 7001 } })).status, 200)
    assert.equal(fake.instances.has(7001), false)
  })
})

test('R2 signed links: SigV4 matches the AWS published example', () => {
  const u = drape.presignV4({ host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', region: 'us-east-1', keyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', expires: 86400, now: new Date('2013-05-24T00:00:00Z') })
  assert.equal(u.split('X-Amz-Signature=')[1], 'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404')
})

describe('GPU startup diagnostics', () => {
  let fake
  let id
  before(async () => {
    await GpuServer.deleteMany({})
    await Job.updateMany({ status: { $in: ['queued', 'starting_gpu', 'processing'] } }, { status: 'failed' })
    await setSettings({ 'gpu.power': 'auto', 'gpu.autoRent': true, 'gpu.schedule.enabled': false })
    fake = makeFakeVast()
    setVastClient(fake)
    gpu._resetForTests()
    gpu._setActivity(Date.now() - 10 * 60_000)
    id = 7990
  })

  async function starting(heartbeat) {
    id++
    const started = new Date(Date.now() - 3 * 60_000)
    fake.instances.set(id, {
      id, actual_status: 'running', intended_status: 'running', public_ipaddr: '10.0.0.1',
      ports: { '8000/tcp': [{ HostPort: '41000' }] },
    })
    gpu.setWorkerFetch(heartbeat)
    return GpuServer.create({
      vastId: id, auto: true, enabled: true, lastStatus: 'running', intendedStatus: 'running',
      lastStartAt: started, runningSince: started,
    })
  }

  test('stops an idle GPU with a broken Vast launcher and does not rent another', async () => {
    const srv = await starting(async () => { throw new Error('Empty reply') })
    fake.startupError = async () => 'Vast launcher repeatedly failed: ssh: command not found'
    await gpu.tick()
    const saved = await GpuServer.findById(srv._id)
    assert.equal(saved.intendedStatus, 'stopped')
    assert.match(saved.setupStage, /ssh: command not found/)
    assert.deepEqual(fake.calls, [['stopped', id]])
  })

  test('keeps a GPU that reports download progress even after eight minutes', async () => {
    const srv = await starting(async () => Response.json({ ready: false, loading: true, setup: { stage: 'Downloading from VPS', percent: 40 } }))
    await GpuServer.updateOne({ _id: srv._id }, { runningSince: new Date(Date.now() - 9 * 60_000) })
    await gpu.tick()
    const saved = await GpuServer.findById(srv._id)
    assert.equal(saved.intendedStatus, 'running')
    assert.equal(saved.setupPercent, 40)
    assert.equal(saved.lastStartupCheck, undefined)
  })

  test('first boot past 45 min: kept while the download moves, replaced once it freezes', async () => {
    let pct = 70
    const srv = await starting(async () => Response.json({ ready: false, loading: true, setup: { stage: `Downloading from VPS: ${pct / 10} of 13.6 GB`, percent: pct } }))
    const old = new Date(Date.now() - 50 * 60_000)
    await GpuServer.updateOne({ _id: srv._id }, { lastStartAt: old, runningSince: old, lastWorkerAt: new Date(), setupStage: 'Downloading from VPS: 6.9 of 13.6 GB', setupPercent: 69 })
    await gpu.tick()
    let saved = await GpuServer.findById(srv._id)
    assert.equal(saved.lastStatus, 'running')
    assert.equal(saved.intendedStatus, 'running')
    assert.ok(saved.setupProgressAt)
    // no change for 13 minutes: now it is stuck and gets replaced
    await GpuServer.updateOne({ _id: srv._id }, { setupStage: 'Downloading from VPS: 7 of 13.6 GB', setupPercent: 70, setupProgressAt: new Date(Date.now() - 13 * 60_000) })
    await gpu.tick()
    saved = await GpuServer.findById(srv._id)
    assert.ok(saved.lastStatus === 'destroyed' || saved.intendedStatus === 'stopped') // idle: stopped; with a customer waiting: destroyed and replaced
    assert.match(saved.statusMsg, /stopped at: Downloading from VPS/)
  })
})

/* ---------- live sessions + auto-rent (RTX 5090 profile) ---------- */
describe('Live try-on with auto-rented GPUs', () => {
  let fake
  let org
  let product
  const ready = new Set() // worker hosts whose studio + tunnel are up
  const rtcCalls = [] // WebRTC offers the server forwarded to a worker
  const TUNNEL = host => `https://${host.replace(/[.:]/g, '-')}.trycloudflare.com`
  const boot = id => Object.assign(fake.instances.get(id), { actual_status: 'running', intended_status: 'running', public_ipaddr: `10.1.0.${id % 250}`, ports: { '8000/tcp': [{ HostIp: '0.0.0.0', HostPort: '41000' }] } })
  const hostOf = id => `10.1.0.${id % 250}:41000`
  const creates = () => fake.calls.filter(c => c[0] === 'create')
  const live = (path, key, init = {}) => api(init.method || 'GET', `/api/live${path}${path.includes('?') ? '&' : '?'}k=${encodeURIComponent(key)}`, init)

  before(async () => {
    await GpuServer.deleteMany({})
    await Job.updateMany({ status: { $in: ['queued', 'starting_gpu', 'processing'] } }, { status: 'failed' })
    await setSettings({
      'gpu.power': 'auto', 'gpu.autoRent': true, 'gpu.gpuNames': ['RTX 5090'], 'gpu.minPricePerHour': 0.2, 'gpu.maxPricePerHour': 0.5,
      'gpu.minGpuRamGb': 30, 'gpu.minCpuRamGb': 30, 'gpu.minReliability': 0.98, 'gpu.idleMinutes': 2, 'gpu.schedule.enabled': false,
      creditCostVideo: 5, liveCreditsPerHour: 0, liveMinutes: 5, guestDailyLimit: 1,
    })
    fake = makeFakeVast()
    let next = 500
    fake.searchOffers = async query => {
      fake.lastQuery = query
      return [
        { id: 13, gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, cpu_ram: 31744, reliability: 0.998, geolocation: 'South Korea, KR', dph_total: 0.517, cuda_max_good: 13, disk_space: 500 },
        { id: 14, gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, cpu_ram: 64000, reliability: 0.995, geolocation: 'Texas, US', dph_total: 0.42, cuda_max_good: 13, disk_space: 300 },
        { id: 15, gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, cpu_ram: 64000, reliability: 0.99, geolocation: 'Poland, PL', dph_total: 0.12, cuda_max_good: 13, disk_space: 300 },
        { id: 16, gpu_name: 'RTX 4090', num_gpus: 1, gpu_ram: 24564, cpu_ram: 64000, reliability: 0.999, geolocation: 'Ohio, US', dph_total: 0.3, cuda_max_good: 13, disk_space: 300 },
      ]
    }
    fake.createInstance = async (offerId, body) => {
      const id = ++next
      fake.calls.push(['create', offerId, body, id])
      fake.instances.set(id, { id, actual_status: 'loading', intended_status: 'running', gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, dph_total: 0.42, ports: {} })
      return id
    }
    setVastClient(fake)
    gpu.setWorkerFetch(async (url, init) => {
      const host = new URL(url).host
      assert.ok(validWorkerKey(init.headers['X-Worker-Token'], url))
      if (new URL(url).pathname === '/rtc/offer') {
        rtcCalls.push(JSON.parse(init.body))
        return new Response(JSON.stringify({ sdp: 'v=0 fake answer', type: 'answer' }), { headers: { 'content-type': 'application/json' } })
      }
      const up = ready.has(host)
      return new Response(JSON.stringify({ ready: up, loading: !up, active: 0, live_url: up ? TUNNEL(host) : '' }), { headers: { 'content-type': 'application/json' } })
    })
    gpu._resetForTests()
    org = await register('live@shop.dev')
    await User.updateOne({ _id: org.user._id }, { credits: 20 })
    product = (await api('POST', '/api/products', { token: org.token, form: productForm({ name: 'Linen Kurta', category: 'Ethnic', type: 'kurta' }) })).data.product
  })

  test('the live page is served over the API host', async () => {
    const r = await fetch(`${base}/live`)
    assert.equal(r.status, 200)
    assert.match(await r.text(), /Live try-on/)
  })

  test('a live session with an empty pool auto-rents the cheapest matching GPU', async () => {
    assert.equal((await api('GET', '/api/gpu/status')).data.state, 'off') // empty pool but auto-rent is on
    const r = await api('POST', '/api/live', { token: org.token, body: { productId: product._id } })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.ok(r.data.session.key.length >= 30)
    assert.match(r.data.session.path, /^\/live#s=[a-f0-9]{24}&k=/)
    assert.equal((await User.findById(org.user._id)).credits, 20) // nothing charged before the stream starts

    await gpu.tick()
    assert.equal(creates().length, 1)
    assert.equal(creates()[0][1], 14) // 0.12 below the range, 0.517 above it, 4090 not an allowed model
    assert.deepEqual(fake.lastQuery.gpu_name, { in: ['RTX 5090'] })
    assert.deepEqual(fake.lastQuery.dph_total, { gte: 0.2, lte: 0.5 })
    assert.match(creates()[0][2].onstart, /onstart\.sh/)
    const srv = await GpuServer.findOne({ vastId: creates()[0][3] })
    assert.equal(srv.auto, true)
    const st = (await api('GET', '/api/gpu/status')).data
    assert.equal(st.state, 'starting')
    assert.ok(st.etaSeconds > 600) // a new machine installs WearAct first

    await gpu.tick()
    assert.equal(creates().length, 1) // one rent only while it boots
  })

  let waiting = []
  test('the page waits, then gets a signed stream address and is charged once', async () => {
    // the customer from the test above steps away for now (one GPU: an earlier waiting customer would go first)
    waiting = (await Job.find({ kind: 'live', status: 'queued' }).select('_id').lean()).map(j => j._id)
    await Job.updateMany({ _id: { $in: waiting } }, { lastPingAt: new Date(Date.now() - 5 * 60_000) })
    const s = (await api('POST', '/api/live', { token: org.token, body: { productId: product._id } })).data.session
    assert.equal((await api('GET', `/api/live/${s.id}?k=wrong-key-wrong-key-wrong`)).status, 404)
    let st = await live(`/${s.id}`, s.key)
    assert.equal(st.status, 200)
    assert.equal(st.data.status, 'queued')
    assert.equal(st.data.ready, false)
    assert.equal(st.data.product.name, 'Linen Kurta')
    const early = await live(`/${s.id}/start`, s.key, { method: 'POST' })
    assert.equal(early.status, 409)
    assert.equal(early.data.code, 'GPU_NOT_READY')

    const id = creates()[0][3]
    boot(id)
    ready.add(hostOf(id))
    await gpu.tick()
    st = await live(`/${s.id}`, s.key)
    assert.equal(st.data.ready, true)

    const garment = await fetch(`${base}/api/live/${s.id}/garment?k=${encodeURIComponent(s.key)}`)
    assert.equal(garment.status, 200)
    assert.match(garment.headers.get('content-type'), /^image\//)

    const go = await live(`/${s.id}/start`, s.key, { method: 'POST' })
    assert.equal(go.status, 200, JSON.stringify(go.data))
    assert.equal(go.data.balance, 15)
    assert.match(go.data.prompt, /\[image1\]/)
    const url = new URL(go.data.ws)
    assert.equal(url.protocol, 'wss:')
    assert.equal(url.host, TUNNEL(hostOf(id)).slice(8))
    const [sid, exp, sig] = url.searchParams.get('t').split('.')
    assert.equal(sid, String(s.id))
    assert.ok(Number(exp) * 1000 > Date.now() + 4 * 60_000)
    const { createHmac } = await import('node:crypto')
    assert.equal(sig, createHmac('sha256', process.env.WORKER_TOKEN).update(`${sid}.${exp}`).digest('base64url'))

    const again = await live(`/${s.id}/start`, s.key, { method: 'POST' }) // reconnect: free
    assert.equal(again.status, 200)
    assert.equal((await User.findById(org.user._id)).credits, 15)
    assert.equal((await Transaction.find({ org: org.user._id, kind: 'tryon_live' })).length, 1)

    assert.equal((await live(`/${s.id}/end`, s.key, { method: 'POST' })).status, 200)
    assert.equal((await Job.findById(s.id)).status, 'done')
    assert.equal((await live(`/${s.id}/start`, s.key, { method: 'POST' })).status, 410)
  })

  test('credits and guest limits are checked before a session opens', async () => {
    await User.updateOne({ _id: org.user._id }, { credits: 2 })
    const poor = await api('POST', '/api/live', { token: org.token, body: { productId: product._id } })
    assert.equal(poor.status, 402)
    assert.equal(poor.data.code, 'INSUFFICIENT_CREDITS')
    await User.updateOne({ _id: org.user._id }, { credits: 20 })

    const pub = (await api('GET', '/api/products/public')).data.products[0]
    const h = { 'X-Device-Id': 'live-device-0001' }
    const g = (await api('POST', '/api/live', { headers: h, body: { productId: pub._id } })).data.session
    const go = await live(`/${g.id}/start`, g.key, { method: 'POST' })
    assert.equal(go.status, 200, JSON.stringify(go.data))
    assert.deepEqual(go.data.guest, { used: 1, limit: 1 })
    const second = await api('POST', '/api/live', { headers: h, body: { productId: pub._id } })
    assert.equal(second.status, 429)
    assert.equal(second.data.code, 'GUEST_LIMIT')
    await live(`/${g.id}/end`, g.key, { method: 'POST' })
  })

  test('stops after 2 idle minutes, and replaces a GPU that cannot resume', async () => {
    await Job.updateMany({ _id: { $in: waiting } }, { lastPingAt: new Date() }) // the customer who stepped away is back, still waiting
    const first = creates()[0][3]
    // a page that is still open keeps the GPU on…
    gpu._setActivity(Date.now() - 3 * 60_000)
    await gpu.tick()
    assert.equal(fake.calls.filter(c => c[0] === 'stopped' && c[1] === first).length, 0)
    // …once it stops pinging (app closed), 2 idle minutes stop the GPU
    await Job.updateMany({ kind: 'live', status: 'queued' }, { lastPingAt: new Date(Date.now() - 5 * 60_000) })
    gpu._setActivity(Date.now() - 3 * 60_000)
    await gpu.tick()
    assert.equal(fake.calls.filter(c => c[0] === 'stopped' && c[1] === first).length, 1)

    // the machine's GPU was rented by someone else while we were stopped
    fake.failStart.add(first)
    ready.clear()
    const s = (await api('POST', '/api/live', { token: org.token, body: { productId: product._id } })).data.session
    await gpu.tick()
    assert.equal((await GpuServer.findOne({ vastId: first })).lastStatus, 'destroyed')
    assert.equal(fake.instances.has(first), false)
    assert.equal(creates().length, 2) // a fresh one with the same rules
    const second = creates()[1][3]
    boot(second)
    ready.add(hostOf(second))
    await gpu.tick()
    assert.equal((await live(`/${s.id}`, s.key)).data.ready, true)
    await live(`/${s.id}/end`, s.key, { method: 'POST' })
  })

  test('admin can tune the auto-rent rules', async () => {
    const bad = await api('PUT', '/api/admin/settings', { token: adminToken, body: { gpu: { minPricePerHour: 0.6, maxPricePerHour: 0.5 } } })
    assert.equal(bad.status, 400)
    const ok = await api('PUT', '/api/admin/settings', { token: adminToken, body: { liveMinutes: 8, gpu: { gpuNames: 'RTX 5090, RTX 4090', minPricePerHour: 0.25, autoRent: true } } })
    assert.equal(ok.status, 200, JSON.stringify(ok.data))
    assert.deepEqual(ok.data.settings.gpu.gpuNames, ['RTX 5090', 'RTX 4090'])
    assert.equal(ok.data.settings.liveMinutes, 8)
    assert.equal((await api('PUT', '/api/admin/settings', { token: adminToken, body: { gpu: { gpuNames: ['RTX;rm -rf'] } } })).status, 400)
    const ov = await api('GET', '/api/admin/gpu/overview', { token: adminToken })
    assert.equal(ov.data.servers.every(s => s.auto), true)
  })

  test('without a Cloudflare link the phone streams through our relay to the GPU', async () => {
    const gpuWs = new WebSocketServer({ port: 0 })
    await new Promise(r => gpuWs.on('listening', r))
    const port = gpuWs.address().port
    let gotToken = ''
    gpuWs.on('connection', (ws, req) => {
      gotToken = new URL(req.url, 'http://x').searchParams.get('t')
      ws.on('message', (data, isBinary) => {
        if (!isBinary && JSON.parse(String(data)).type === 'start') { ws.send(JSON.stringify({ type: 'started' })); ws.send(Buffer.from('frame-1')) }
      })
    })
    fake.instances.set(8800, { id: 8800, actual_status: 'running', intended_status: 'running', gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, dph_total: 0.45, public_ipaddr: '127.0.0.1', ports: { '8000/tcp': [{ HostIp: '0.0.0.0', HostPort: String(port) }] } })
    ready.add(`127.0.0.1:${port}`)
    await GpuServer.create({ vastId: 8800, label: 'relay-test', enabled: true, priority: 0, lastStatus: 'running', intendedStatus: 'running', healthy: true, publicIp: '127.0.0.1', workerPort: port, liveUrl: '' })
    try {
      const sess = (await api('POST', '/api/live', { token: org.token, body: { productId: product._id } })).data.session
      const go = await live(`/${sess.id}/start`, sess.key, { method: 'POST' })
      assert.equal(go.status, 200, JSON.stringify(go.data))
      assert.equal(go.data.via, 'relay')
      const url = new URL(go.data.ws)
      assert.equal(url.pathname, `/api/live/${sess.id}/ws`) // our server, not the GPU address
      assert.ok(!go.data.ws.includes(String(port)))

      const phone = new WebSocket(go.data.ws)
      const got = []
      await new Promise((resolve, reject) => {
        phone.on('open', () => phone.send(JSON.stringify({ type: 'start', source: 'camera' })))
        phone.on('message', (d, bin) => { got.push(bin ? String(d) : JSON.parse(String(d)).type); if (got.length === 2) resolve() })
        phone.on('error', reject)
        setTimeout(() => reject(new Error('relay timeout')), 4000)
      })
      phone.close()
      assert.deepEqual(got, ['started', 'frame-1'])
      const [sid, exp, sig] = gotToken.split('.')
      assert.equal(sid, String(sess.id))
      assert.equal(sig, hmacFor('sha256', process.env.WORKER_TOKEN).update(`${sid}.${exp}`).digest('base64url'))

      const bad = new WebSocket(`${base.replace('http', 'ws')}/api/live/${sess.id}/ws?k=wrong-key-wrong-key-wrong-key`)
      await new Promise(resolve => { bad.on('error', resolve); bad.on('open', () => assert.fail('wrong key was let through')) })
      await live(`/${sess.id}/end`, sess.key, { method: 'POST' })
    } finally {
      await GpuServer.deleteOne({ vastId: 8800 })
      fake.instances.delete(8800)
      gpuWs.close()
    }
  })

  test('WebRTC: /start hands out TURN credentials and /rtc forwards the offer to the GPU', async () => {
    const offer = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'
    await GpuServer.create({ vastId: 8801, label: 'rtc-test', enabled: true, priority: 0, lastStatus: 'running', intendedStatus: 'running', healthy: true, publicIp: '10.9.9.9', workerPort: 41999, liveUrl: '' })
    try {
      const off = (await api('POST', '/api/live', { token: org.token, body: { productId: product._id } })).data.session
      const go0 = await live(`/${off.id}/start`, off.key, { method: 'POST' })
      assert.equal(go0.status, 200, JSON.stringify(go0.data))
      assert.equal(go0.data.rtc, undefined) // no TURN configured: WebRTC stays off
      assert.equal((await live(`/${off.id}/rtc`, off.key, { method: 'POST', body: { type: 'offer', sdp: offer } })).status, 404)
      await live(`/${off.id}/end`, off.key, { method: 'POST' })

      Object.assign(serverConfig, { turnUrls: ['turn:203.0.113.5:3478?transport=udp'], turnSecret: 'turn-secret-for-tests-123' })
      const s = (await api('POST', '/api/live', { token: org.token, body: { productId: product._id } })).data.session
      assert.equal((await live(`/${s.id}/rtc`, s.key, { method: 'POST', body: { type: 'offer', sdp: offer } })).status, 409) // not started yet
      const go = await live(`/${s.id}/start`, s.key, { method: 'POST' })
      assert.equal(go.status, 200, JSON.stringify(go.data))
      const turn = go.data.rtc.iceServers.find(x => x.username)
      assert.deepEqual(turn.urls, ['turn:203.0.113.5:3478?transport=udp'])
      assert.equal(turn.credential, hmacFor('sha1', 'turn-secret-for-tests-123').update(turn.username).digest('base64'))
      assert.ok(Number(turn.username.split(':')[0]) > Date.now() / 1000)
      assert.ok(!JSON.stringify(go.data).includes('turn-secret-for-tests')) // the secret never leaves the server

      const ans = await live(`/${s.id}/rtc`, s.key, { method: 'POST', body: { type: 'offer', sdp: offer } })
      assert.equal(ans.status, 200, JSON.stringify(ans.data))
      assert.deepEqual(ans.data, { sdp: 'v=0 fake answer', type: 'answer' })
      const sent = rtcCalls.at(-1)
      assert.equal(sent.sdp, offer)
      const [sid, exp, sig] = sent.t.split('.')
      assert.equal(sid, String(s.id))
      assert.equal(sig, hmacFor('sha256', process.env.WORKER_TOKEN).update(`${sid}.${exp}`).digest('base64url'))
      assert.ok(sent.ice_servers.some(x => x.credential))
      assert.equal((await live(`/${s.id}/rtc`, 'wrong-key-wrong-key-wrong', { method: 'POST', body: { type: 'offer', sdp: offer } })).status, 404)
      assert.equal((await live(`/${s.id}/rtc`, s.key, { method: 'POST', body: { type: 'answer', sdp: offer } })).status, 400)
      await live(`/${s.id}/end`, s.key, { method: 'POST' })
    } finally {
      Object.assign(serverConfig, { turnUrls: [], turnSecret: '' })
      await GpuServer.deleteOne({ vastId: 8801 })
    }
  })

  test('the customer can switch garments during a live session without a new charge', async () => {
    const second = (await api('POST', '/api/products', { token: org.token, form: productForm({ name: 'Silk Saree', category: 'Ethnic', type: 'saree' }) })).data.product
    const other = await register('other-shop@shop.dev')
    const foreign = (await api('POST', '/api/products', { token: other.token, form: productForm({ name: 'Not Yours', category: 'Ethnic', type: 'kurta' }) })).data.product
    const s = (await api('POST', '/api/live', { token: org.token, body: { productId: product._id } })).data.session
    const list = await live(`/${s.id}/garments`, s.key)
    assert.equal(list.status, 200)
    const ids = list.data.garments.map(g => String(g._id))
    assert.ok(ids.includes(String(second._id)) && ids.includes(String(product._id)))
    assert.ok(!ids.includes(String(foreign._id))) // only this shop's garments
    assert.equal((await fetch(`${base}/api/live/${s.id}/garments/${second._id}/image?k=${encodeURIComponent(s.key)}`)).status, 200)
    assert.equal((await fetch(`${base}/api/live/${s.id}/garments/${foreign._id}/image?k=${encodeURIComponent(s.key)}`)).status, 404)
    assert.equal((await live(`/${s.id}/garment`, s.key, { method: 'POST', body: { productId: foreign._id } })).status, 404)
    assert.equal((await live(`/${s.id}/garments`, 'wrong-key-wrong-key-wrong')).status, 404)
    const credits = (await User.findById(org.user._id)).credits
    const sw = await live(`/${s.id}/garment`, s.key, { method: 'POST', body: { productId: second._id } })
    assert.equal(sw.status, 200, JSON.stringify(sw.data))
    assert.equal(sw.data.name, 'Silk Saree')
    assert.ok(sw.data.prompt.length > 10)
    assert.equal(String((await Job.findById(s.id)).product), String(second._id))
    assert.equal((await User.findById(org.user._id)).credits, credits) // switching is free
    await live(`/${s.id}/end`, s.key, { method: 'POST' })
  })

  test('a GPU rented in the Vast console works after import + setup command, without an open port', async () => {
    fake.instances.set(9001, { id: 9001, actual_status: 'running', intended_status: 'running', gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, dph_total: 0.5, ports: {}, public_ipaddr: '1.2.3.4' })
    const imp = await api('POST', '/api/admin/gpu/import', { token: adminToken, body: { vastId: 9001 } })
    assert.equal(imp.status, 201, JSON.stringify(imp.data))
    const cmd = imp.data.setup
    assert.match(cmd, /VAST_ID=9001 /)
    assert.match(cmd, /DRAPE_SERVER=https?:\/\//)
    assert.match(cmd, /DRAPE_INSTALL_BOOT=1/)
    assert.ok(!cmd.includes(process.env.WORKER_TOKEN)) // only this GPU's own key
    const key = cmd.match(/WORKER_TOKEN=([a-f0-9]{64})/)[1]
    assert.equal(key, hmacFor('sha256', process.env.WORKER_TOKEN).update('gpu:9001').digest('hex'))
    assert.equal((await api('GET', `/api/admin/gpu/servers/${imp.data.server._id}/setup`, { token: adminToken })).data.setup, cmd)
    await waitFor(async () => (await GpuServer.findOne({ vastId: 9001 })).setupState === 'started') // install started by itself over SSH
    assert.deepEqual(sshRuns.filter(x => x[0] === 9001).map(x => x[1]), [cmd])

    const push = (k, body) => fetch(`${base}/api/gpu/worker`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-worker-token': k }, body: JSON.stringify(body) })
    assert.equal((await push(process.env.WORKER_TOKEN, { vast_id: 9001, ready: true })).status, 401) // wrong key for this GPU
    assert.equal((await push(key, { vast_id: 9002, ready: true })).status, 401) // unknown GPU
    // Drive model copy: off -> 404, wrong key -> 401, on -> folder + short-lived token (never the key file)
    const src = (k, body) => fetch(`${base}/api/gpu/model-source`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-worker-token': k }, body: JSON.stringify(body) })
    assert.equal((await src(key, { vast_id: 9001 })).status, 404)
    Object.assign(serverConfig, { driveFolderId: 'folder123', driveKeyFile: '/nonexistent/sa.json' })
    drape.setDriveTokenImpl(async () => ({ token: 'ya29.test-token', expiresAt: Date.now() + 3600_000 }))
    try {
      assert.equal((await src(process.env.WORKER_TOKEN, { vast_id: 9001 })).status, 401)
      const ms = await src(key, { vast_id: 9001 })
      assert.equal(ms.status, 200)
      const msj = await ms.json()
      assert.equal(msj.folder_id, 'folder123')
      assert.equal(msj.access_token, 'ya29.test-token')
      assert.ok(Date.parse(msj.expiry) > Date.now())
      assert.ok(!JSON.stringify(msj).includes('sa.json'))
    } finally {
      Object.assign(serverConfig, { driveFolderId: '', driveKeyFile: '' })
      drape.setDriveTokenImpl(null)
    }

    const mid = await push(key, { vast_id: 9001, ready: false, loading: true, setup: { stage: 'Downloading the model: 12.0 of ~30 GB', percent: 50 } })
    assert.equal(mid.status, 200)
    const prog = (await api('GET', '/api/admin/gpu/overview', { token: adminToken })).data.servers.find(x => x.vastId === 9001)
    assert.equal(prog.setupPercent, 50)
    assert.match(prog.setupStage, /12\.0 of/)
    const ok = await push(key, { vast_id: 9001, ready: true, live_url: 'https://abc-def.trycloudflare.com' })
    assert.equal(ok.status, 200)
    assert.ok((await ok.json()).stop_after_seconds > 0)
    let srv = await GpuServer.findOne({ vastId: 9001 })
    assert.equal(srv.healthy, true)
    assert.equal(srv.liveUrl, 'https://abc-def.trycloudflare.com')
    await gpu.tick() // no port: the server does not try to reach it and keeps it healthy
    srv = await GpuServer.findOne({ vastId: 9001 })
    assert.equal(srv.healthy, true)
  })
})

/* ---------- GPU pool: one live customer per GPU, "Add GPU" ---------- */
describe('GPU pool with several GPUs', () => {
  let fake
  let org
  let product
  let offers
  const ready = new Set()
  const TUNNEL = host => `https://${host.replace(/[.:]/g, '-')}.trycloudflare.com`
  const boot = id => Object.assign(fake.instances.get(id), { actual_status: 'running', intended_status: 'running', public_ipaddr: `10.2.0.${id % 250}`, ports: { '8000/tcp': [{ HostIp: '0.0.0.0', HostPort: '42000' }] } })
  const hostOf = id => `10.2.0.${id % 250}:42000`
  const creates = () => fake.calls.filter(c => c[0] === 'create')
  const live = (path, key, init = {}) => api(init.method || 'GET', `/api/live${path}${path.includes('?') ? '&' : '?'}k=${encodeURIComponent(key)}`, init)
  const open = async () => (await api('POST', '/api/live', { token: org.token, body: { productId: product._id } })).data.session

  before(async () => {
    await GpuServer.deleteMany({})
    await Job.updateMany({ status: { $in: ['queued', 'starting_gpu', 'processing'] } }, { status: 'failed' })
    await setSettings({
      'gpu.power': 'auto', 'gpu.autoRent': true, 'gpu.gpuNames': ['RTX 5090'], 'gpu.minPricePerHour': 0.3, 'gpu.maxPricePerHour': 0.41,
      'gpu.minGpuRamGb': 30, 'gpu.minCpuRamGb': 30, 'gpu.minReliability': 0.98, 'gpu.idleMinutes': 2, 'gpu.schedule.enabled': false,
      'gpu.poolSize': 1, 'gpu.fallbackMaxPrice': 1, creditCostVideo: 0, liveCreditsPerHour: 0, liveMinutes: 5, guestDailyLimit: 5,
    })
    fake = makeFakeVast()
    let next = 700
    offers = [
      { id: 31, gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, cpu_ram: 64000, reliability: 0.995, geolocation: 'Texas, US', dph_total: 0.39, cuda_max_good: 13, disk_space: 300, dlperf: 200 },
      { id: 32, gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, cpu_ram: 64000, reliability: 0.995, geolocation: 'Japan, JP', dph_total: 0.36, cuda_max_good: 13, disk_space: 300, dlperf: 200 },
    ]
    fake.searchOffers = async query => {
      fake.lastQuery = query
      return offers
    }
    fake.createInstance = async (offerId, body) => {
      const id = ++next
      fake.calls.push(['create', offerId, body, id])
      fake.instances.set(id, { id, actual_status: 'loading', intended_status: 'running', gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, dph_total: 0.4, ports: {} })
      return id
    }
    setVastClient(fake)
    gpu.setWorkerFetch(async url => {
      const host = new URL(url).host
      const up = ready.has(host)
      return new Response(JSON.stringify({ ready: up, loading: !up, active: 0, live_url: up ? TUNNEL(host) : '' }), { headers: { 'content-type': 'application/json' } })
    })
    gpu._resetForTests()
    org = await register('pool@shop.dev')
    product = (await api('POST', '/api/products', { token: org.token, form: productForm({ name: 'Pool Shirt', category: 'Shirts', type: 'shirt' }) })).data.product
  })

  test('validates the pool size and refuses Add GPU while switched off', async () => {
    assert.equal((await api('PUT', '/api/admin/settings', { token: adminToken, body: { gpu: { poolSize: 11 } } })).status, 400)
    assert.equal((await api('PUT', '/api/admin/settings', { token: adminToken, body: { gpu: { poolSize: 0 } } })).status, 400)
    assert.equal((await api('PUT', '/api/admin/settings', { token: adminToken, body: { gpu: { fallbackMaxPrice: 9 } } })).status, 400)
    assert.equal((await api('POST', '/api/gpu/add'.replace('/api/', '/api/admin/'), {})).status, 401)
    await setSettings({ 'gpu.power': 'off' })
    const off = await api('POST', '/api/admin/gpu/add', { token: adminToken })
    assert.equal(off.status, 409)
    assert.equal(off.data.code, 'GPU_OFF')
    await setSettings({ 'gpu.power': 'auto' })
  })

  test('Add GPU rents the cheapest offer in the rules and raises the pool size', async () => {
    const r = await api('POST', '/api/admin/gpu/add', { token: adminToken })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.equal(r.data.fallback, false)
    assert.equal(r.data.poolSize, 2)
    assert.equal(creates().at(-1)[1], 32) // $0.36 beats $0.39
    assert.deepEqual(fake.lastQuery.dph_total, { gte: 0.3, lte: 0.41 })
  })

  test('with nothing inside the rules, Add GPU takes the best available GPU under the fallback cap', async () => {
    offers = [
      { id: 41, gpu_name: 'RTX A6000', num_gpus: 1, gpu_ram: 49140, cpu_ram: 64000, reliability: 0.99, geolocation: 'Ohio, US', dph_total: 0.45, cuda_max_good: 13, disk_space: 300, dlperf: 90 },
      { id: 42, gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, cpu_ram: 64000, reliability: 0.99, geolocation: 'Spain, ES', dph_total: 0.55, cuda_max_good: 13, disk_space: 300, dlperf: 200 },
      { id: 43, gpu_name: 'H100 SXM', num_gpus: 1, gpu_ram: 81559, cpu_ram: 128000, reliability: 0.99, geolocation: 'Utah, US', dph_total: 1.9, cuda_max_good: 13, disk_space: 300, dlperf: 400 },
    ]
    const orig = fake.searchOffers
    fake.searchOffers = async query => { // honour the price filter like Vast does
      fake.lastQuery = query
      return offers.filter(o => o.dph_total >= (query.dph_total?.gte ?? 0) && o.dph_total <= (query.dph_total?.lte ?? 99) && (!query.gpu_name || query.gpu_name.in.includes(o.gpu_name)))
    }
    const r = await api('POST', '/api/admin/gpu/add', { token: adminToken })
    fake.searchOffers = orig
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.equal(r.data.fallback, true)
    assert.equal(creates().at(-1)[1], 42) // your model (RTX 5090) first, the $1.90 H100 is above the cap
    assert.equal(r.data.poolSize, 3)
  })

  test('two customers stream on two different GPUs; a third waits for a free one', async () => {
    const ids = creates().map(c => c[3])
    assert.equal(ids.length, 2)
    for (const id of ids.slice(0, 2)) { boot(id); ready.add(hostOf(id)) }
    await gpu.tick()
    await gpu.tick()
    const a = await open()
    const b = await open()
    const c = await open()
    assert.equal((await live(`/${a.id}`, a.key)).data.ready, true)
    assert.equal((await live(`/${b.id}`, b.key)).data.ready, true)
    assert.equal((await live(`/${c.id}`, c.key)).data.ready, false) // first come, first served: two GPUs, two earlier customers
    const ga = await live(`/${a.id}/start`, a.key, { method: 'POST' })
    const gb = await live(`/${b.id}/start`, b.key, { method: 'POST' })
    assert.equal(ga.status, 200, JSON.stringify(ga.data))
    assert.equal(gb.status, 200, JSON.stringify(gb.data))
    assert.notEqual(new URL(ga.data.ws).host, new URL(gb.data.ws).host) // one customer per GPU
    const gc = await live(`/${c.id}/start`, c.key, { method: 'POST' })
    assert.equal(gc.status, 409)
    const st = (await api('GET', '/api/gpu/status')).data
    assert.equal(st.state, 'busy')
    assert.ok(st.etaSeconds > 200) // until the first 5-minute session ends
    // a reconnect stays on its own GPU
    assert.equal(new URL((await live(`/${a.id}/start`, a.key, { method: 'POST' })).data.ws).host, new URL(ga.data.ws).host)
    // the first customer leaves: the waiting one gets that GPU
    await live(`/${a.id}/end`, a.key, { method: 'POST' })
    assert.equal((await live(`/${c.id}`, c.key)).data.ready, true)
    const gc2 = await live(`/${c.id}/start`, c.key, { method: 'POST' })
    assert.equal(gc2.status, 200)
    assert.equal(new URL(gc2.data.ws).host, new URL(ga.data.ws).host)
    await live(`/${b.id}/end`, b.key, { method: 'POST' })
    await live(`/${c.id}/end`, c.key, { method: 'POST' })
  })

  test('lowering the pool size stops the idle GPUs above it', async () => {
    await setSettings({ 'gpu.power': 'on', 'gpu.poolSize': 1 })
    const before = fake.calls.filter(x => x[0] === 'stopped').length
    await gpu.tick()
    assert.equal(fake.calls.filter(x => x[0] === 'stopped').length, before + 1)
    await setSettings({ 'gpu.power': 'auto' })
  })

  test('rent-and-destroy schedule: rents before the start, destroys auto GPUs after the end', async () => {
    const bad = await api('PUT', '/api/admin/settings', { token: adminToken, body: { gpu: { schedule: { leadMinutes: 200 } } } })
    assert.equal(bad.status, 400)
    for (const s of await GpuServer.find({ lastStatus: { $ne: 'destroyed' } })) { await fake.destroy?.(s.vastId); await GpuServer.updateOne({ _id: s._id }, { lastStatus: 'destroyed' }) }
    const hhmm = d => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d)
    const soon = new Date(Date.now() + 10 * 60_000) // opens in 10 min, lead 20 min: rent now
    const ok = await api('PUT', '/api/admin/settings', { token: adminToken, body: { gpu: { poolSize: 1, schedule: { enabled: true, days: [0, 1, 2, 3, 4, 5, 6], start: hhmm(soon), end: hhmm(new Date(Date.now() + 70 * 60_000)), rentAndDestroy: true, leadMinutes: 20 } } } })
    assert.equal(ok.status, 200, JSON.stringify(ok.data))
    assert.equal(ok.data.settings.gpu.schedule.rentAndDestroy, true)
    offers = [{ id: 33, gpu_name: 'RTX 5090', num_gpus: 1, gpu_ram: 32607, cpu_ram: 64000, reliability: 0.995, geolocation: 'Japan, JP', dph_total: 0.38, cuda_max_good: 13, disk_space: 300, dlperf: 200 }]
    const made = creates().length
    gpu._resetForTests()
    await gpu.tick()
    assert.equal(creates().length, made + 1)
    const rented = await GpuServer.findOne({ lastStatus: { $ne: 'destroyed' }, auto: true }).sort({ createdAt: -1 })
    assert.ok(rented)
    // after the shop hours (and the idle wait), the auto GPU is destroyed, not stopped
    await setSettings({ 'gpu.schedule.start': hhmm(new Date(Date.now() - 120 * 60_000)), 'gpu.schedule.end': hhmm(new Date(Date.now() - 60 * 60_000)) })
    gpu._setActivity(Date.now() - 10 * 60_000)
    await gpu.tick()
    assert.equal((await GpuServer.findById(rented._id)).lastStatus, 'destroyed')
    await setSettings({ 'gpu.schedule.enabled': false, 'gpu.schedule.rentAndDestroy': false })
  })
})

describe('Per-minute live billing and Cashfree credit purchases', () => {
  let org
  const orders = new Map()
  const cf = []
  before(async () => {
    org = await register('buyer@shop.dev')
    await User.updateOne({ _id: org.user._id }, { credits: 10, phone: '' })
    drape.setCashfreeFetch(async (url, init) => {
      const u = new URL(url)
      cf.push([init.method, u.pathname, init.headers])
      if (init.headers['x-client-secret'] !== 'cfsk_test_secret_123456') return new Response(JSON.stringify({ message: 'authentication Failed' }), { status: 401 })
      if (init.method === 'POST' && u.pathname.endsWith('/orders')) {
        const b = JSON.parse(init.body)
        orders.set(b.order_id, { order_id: b.order_id, order_amount: b.order_amount, order_status: 'ACTIVE' })
        return new Response(JSON.stringify({ cf_order_id: 77, order_id: b.order_id, payment_session_id: 'session_abc', order_status: 'ACTIVE', body: b }), { status: 200 })
      }
      const id = decodeURIComponent(u.pathname.split('/').pop())
      const o = orders.get(id)
      return o ? new Response(JSON.stringify(o), { status: 200 }) : new Response(JSON.stringify({ message: 'order not found' }), { status: 404 })
    })
  })
  after(() => drape.setCashfreeFetch(null))

  test('billLive charges 100 credits an hour per started minute and ends the session when credits run out', async () => {
    assert.equal(drape.liveDue(1, 100), 2)
    assert.equal(drape.liveDue(60, 100), 100)
    const t0 = Date.now() - 2.5 * 60_000 // 3rd minute running
    const job = await Job.create({ org: org.user._id, kind: 'live', status: 'processing', ratePerHour: 100, startedAt: new Date(t0), lastPingAt: new Date() })
    assert.equal(await drape.billLive(job, { minutes: 30 }), true)
    assert.equal((await Job.findById(job._id)).cost, 5) // ceil(3 * 100 / 60)
    assert.equal((await User.findById(org.user._id)).credits, 5)
    assert.equal(await drape.billLive(await Job.findById(job._id), { minutes: 30 }), true) // same minute: nothing more
    assert.equal((await User.findById(org.user._id)).credits, 5)
    const tx = await Transaction.find({ org: org.user._id, kind: 'tryon_live', ref: String(job._id) })
    assert.equal(tx.length, 1)
    assert.equal(tx[0].delta, -5)
    // 10 minutes in, only 5 credits left: ends
    await Job.updateOne({ _id: job._id }, { startedAt: new Date(Date.now() - 9.5 * 60_000) })
    assert.equal(await drape.billLive(await Job.findById(job._id), { minutes: 30 }), false)
    const ended = await Job.findById(job._id)
    assert.equal(ended.status, 'done')
    assert.match(ended.error, /credits ran out/)
    assert.equal((await User.findById(org.user._id)).credits, 5)
  })

  test('a live session needs credits for the first minute at the per-hour price', async () => {
    await setSettings({ liveCreditsPerHour: 100, 'gpu.power': 'auto' })
    await User.updateOne({ _id: org.user._id }, { credits: 1 })
    const product = (await api('POST', '/api/products', { token: org.token, form: productForm({ name: 'Billing Kurta', category: 'Ethnic', type: 'kurta' }) })).data.product
    const r = await api('POST', '/api/live', { token: org.token, body: { productId: product._id } })
    assert.equal(r.status, 402)
    assert.match(r.data.error, /100 credits per hour/)
    const c = await api('GET', '/api/credits', { token: org.token })
    assert.equal(c.data.costs.livePerHour, 100)
    assert.equal(c.data.payments.enabled, false)
  })

  test('Cashfree keys: saved encrypted, never sent back, validated, and tested', async () => {
    assert.equal((await api('PUT', '/api/admin/settings', { token: adminToken, body: { payments: { enabled: true } } })).status, 400) // no keys yet
    assert.equal((await api('PUT', '/api/admin/settings', { token: adminToken, body: { payments: { packs: [5] } } })).status, 400)
    assert.equal((await api('PUT', '/api/admin/settings', { token: adminToken, body: { payments: { mode: 'live' } } })).status, 400)
    assert.equal((await api('PUT', '/api/admin/settings', { token: org.token, body: { payments: { appId: 'TEST123456' } } })).status, 403)
    const ok = await api('PUT', '/api/admin/settings', { token: adminToken, body: { payments: { appId: 'TEST123456', secret: 'cfsk_test_secret_123456', mode: 'sandbox', enabled: true, packs: [500, 2000, 5000, 10000] } } })
    assert.equal(ok.status, 200, JSON.stringify(ok.data))
    const text = JSON.stringify(ok.data)
    assert.ok(!text.includes('cfsk_test_secret_123456') && !text.includes('secretEnc'))
    assert.equal(ok.data.settings.payments.secretSet, true)
    assert.equal(ok.data.settings.payments.secretHint, '3456')
    const raw = await Settings.findById('global').lean()
    assert.ok(raw.payments.secretEnc.startsWith('v1.') && !raw.payments.secretEnc.includes('cfsk'))
    const got = await api('GET', '/api/admin/settings', { token: adminToken })
    assert.ok(!JSON.stringify(got.data).includes('secretEnc'))
    const test1 = await api('POST', '/api/admin/payments/test', { token: adminToken })
    assert.equal(test1.status, 200, JSON.stringify(test1.data))
    assert.equal(test1.data.ok, true)
  })

  test('buying a pack: order, checkout link, credits added once when paid, webhook checked', async () => {
    await User.updateOne({ _id: org.user._id }, { credits: 0 })
    assert.equal((await api('POST', '/api/payments/orders', { token: org.token, body: { amount: 700, phone: '9876543210' } })).status, 400)
    const nophone = await api('POST', '/api/payments/orders', { token: org.token, body: { amount: 500 } })
    assert.equal(nophone.data.code, 'PHONE_NEEDED')
    const o = await api('POST', '/api/payments/orders', { token: org.token, body: { amount: 500, phone: '+91 98765 43210' } })
    assert.equal(o.status, 201, JSON.stringify(o.data))
    assert.match(o.data.orderId, /^drp_[a-f0-9]{24}$/)
    assert.match(o.data.payUrl, /\/pay#s=session_abc&o=drp_/)
    assert.equal((await User.findById(org.user._id)).phone, '9876543210')
    const post = cf.find(c => c[0] === 'POST')
    assert.equal(post[2]['x-client-id'], 'TEST123456')
    assert.match(post[1], /^\/pg\/orders$/)

    let st = await api('GET', `/api/payments/orders/${o.data.orderId}`, { token: org.token })
    assert.equal(st.data.status, 'created')
    assert.equal(st.data.balance, 0)
    // someone else cannot read it
    const other = await register('other-buyer@shop.dev')
    assert.equal((await api('GET', `/api/payments/orders/${o.data.orderId}`, { token: other.token })).status, 404)

    // webhook with a wrong signature is refused
    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: o.data.orderId } } })
    const badHook = await api('POST', '/api/payments/cashfree/webhook', { body: JSON.parse(body), headers: { 'x-webhook-timestamp': '1', 'x-webhook-signature': 'nope' } })
    assert.equal(badHook.status, 401)

    orders.get(o.data.orderId).order_status = 'PAID'
    const ts = String(Date.now())
    const sig = hmacFor('sha256', 'cfsk_test_secret_123456').update(ts + body).digest('base64')
    const hook = await fetch(base + '/api/payments/cashfree/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-timestamp': ts, 'x-webhook-signature': sig }, body })
    assert.equal(hook.status, 200)
    assert.equal((await User.findById(org.user._id)).credits, 500)
    // the return page and the app check again: no double credit
    const page = await fetch(`${base}/pay/done?order_id=${o.data.orderId}`)
    assert.match(await page.text(), /Payment successful/)
    st = await api('GET', `/api/payments/orders/${o.data.orderId}`, { token: org.token })
    assert.equal(st.data.status, 'paid')
    assert.equal(st.data.balance, 500)
    assert.equal((await Transaction.find({ org: org.user._id, kind: 'purchase' })).length, 1)

    const list = await api('GET', '/api/admin/payments', { token: adminToken })
    assert.equal(list.status, 200)
    assert.equal(list.data.month.amount, 500)
    const payPage = await fetch(base + '/pay')
    assert.match(await payPage.text(), /mode: 'sandbox'/)
  })

  test('an order paid with the wrong amount adds nothing', async () => {
    const o = await api('POST', '/api/payments/orders', { token: org.token, body: { amount: 2000 } })
    assert.equal(o.status, 201)
    Object.assign(orders.get(o.data.orderId), { order_status: 'PAID', order_amount: 1 })
    const before = (await User.findById(org.user._id)).credits
    const st = await api('GET', `/api/payments/orders/${o.data.orderId}`, { token: org.token })
    assert.equal(st.data.status, 'failed')
    assert.equal((await User.findById(org.user._id)).credits, before)
  })

  test('Vast credit and burn rate for the panel', async () => {
    const fakeV = { async currentUser() { return { credit: 42.567 } }, async listInstances() { return [] } }
    setVastClient(fakeV)
    const r = await api('GET', '/api/admin/gpu/credit?fresh=1', { token: adminToken })
    assert.equal(r.status, 200)
    assert.equal(r.data.credit, 42.57)
    assert.equal((await api('GET', '/api/admin/gpu/credit', { token: org.token })).status, 403)
  })

  test('Vast API key set from the panel: validated, hidden, blocked while GPUs are rented', async () => {
    setVastClient({ async currentUser() { return { credit: 5 } }, async listInstances() { return [] } })
    const bad = await api('PUT', '/api/admin/gpu/key', { token: adminToken, body: { key: 'short' } })
    assert.equal(bad.status, 400)
    assert.equal((await api('PUT', '/api/admin/gpu/key', { token: org.token, body: { key: 'a'.repeat(64) } })).status, 403)
    await GpuServer.deleteMany({})
    const key = 'k'.repeat(60) + 'WXYZ'
    const ok = await api('PUT', '/api/admin/gpu/key', { token: adminToken, body: { key } })
    assert.equal(ok.status, 200)
    assert.equal(ok.data.source, 'panel')
    assert.equal(ok.data.hint, 'WXYZ')
    const raw = await Settings.collection.findOne({ _id: 'global' })
    assert.ok(raw.vast.keyEnc && !raw.vast.keyEnc.includes(key))
    const view = await api('GET', '/api/admin/settings', { token: adminToken })
    assert.ok(!JSON.stringify(view.data).includes('keyEnc'))
    await GpuServer.create({ label: 'old', vastId: 8899, lastStatus: 'running' })
    const blocked = await api('PUT', '/api/admin/gpu/key', { token: adminToken, body: { key: 'n'.repeat(64) } })
    assert.equal(blocked.status, 409)
    const forced = await api('PUT', '/api/admin/gpu/key', { token: adminToken, body: { key: 'n'.repeat(64), force: true } })
    assert.equal(forced.status, 200)
    const off = await api('DELETE', '/api/admin/gpu/key', { token: adminToken })
    assert.notEqual(off.data.source, 'panel')
    await GpuServer.deleteMany({})
  })
})
