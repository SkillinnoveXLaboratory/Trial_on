// Vast.ai REST client. Docs: https://docs.vast.ai/api-reference
//   search offers   POST   /api/v0/bundles
//   rent an offer   PUT    /api/v0/asks/{offerId}          → { success, new_contract }
//   list instances  GET    /api/v1/instances (cursor: next_token / after_token)
//   start / stop    PUT    /api/v0/instances/{id}          body { state: 'running' | 'stopped' }
//   destroy         DELETE /api/v0/instances/{id}
// Calls are serialised and spaced out because Vast rate-limits per endpoint (429).
import { config } from './config.js'
import { httpError, sleep } from './util.js'

const MIN_GAP_MS = 1100

class VastClient {
  constructor(key, base) {
    this.key = key
    this.base = base
    this.chain = Promise.resolve()
    this.last = 0
  }

  request(method, path, body) {
    const run = async () => {
      for (let attempt = 0; ; attempt++) {
        const wait = this.last + MIN_GAP_MS - Date.now()
        if (wait > 0) await sleep(wait)
        this.last = Date.now()
        let r
        try {
          r = await fetch(`${this.base}${path}`, {
            method,
            headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(30_000),
          })
        } catch (e) {
          if (attempt < 2) { await sleep(1500 * (attempt + 1)); continue }
          throw httpError(502, `Could not reach Vast.ai (${e.name === 'TimeoutError' ? 'timeout' : 'network error'})`)
        }
        const j = await r.json().catch(() => ({}))
        if (r.status === 429 && attempt < 3) { await sleep(2000 * (attempt + 1)); continue }
        if (!r.ok || j.success === false) {
          const msg = j.msg || j.error || j.detail || `HTTP ${r.status}`
          console.error('[vast]', method, path.split('?')[0], r.status, msg)
          const status = r.status === 401 || r.status === 403 ? 502 : r.status === 404 || r.status === 410 ? 404 : 502
          throw httpError(status, r.status === 401 ? 'Vast.ai API key is invalid.' : `Vast.ai: ${msg}`)
        }
        return j
      }
    }
    const p = this.chain.then(run, run)
    this.chain = p.catch(() => {})
    return p
  }

  async searchOffers(query) {
    const j = await this.request('POST', '/api/v0/bundles', query)
    const offers = j.offers
    return Array.isArray(offers) ? offers : offers ? [offers] : []
  }

  async listInstances() {
    try {
      const out = []
      let token = null
      for (let i = 0; i < 20; i++) {
        const qs = new URLSearchParams({ limit: '25' })
        if (token) qs.set('after_token', token)
        const j = await this.request('GET', `/api/v1/instances?${qs}`)
        out.push(...(j.instances || []))
        token = j.next_token
        if (!token) break
      }
      return out
    } catch (e) {
      if (e.status !== 404) throw e
      const j = await this.request('GET', '/api/v0/instances/') // older endpoint
      return j.instances || []
    }
  }

  async createInstance(offerId, body) {
    const j = await this.request('PUT', `/api/v0/asks/${encodeURIComponent(offerId)}`, body)
    const id = Number(j.new_contract)
    if (!id) throw httpError(502, 'Vast.ai did not return the new instance id')
    return id
  }

  setState(id, state) {
    return this.request('PUT', `/api/v0/instances/${encodeURIComponent(id)}`, { state })
  }

  destroy(id) {
    return this.request('DELETE', `/api/v0/instances/${encodeURIComponent(id)}`)
  }
}

let override = null
let client = null
export function vast() {
  if (override) return override
  if (!config.vastKey) throw httpError(503, 'VAST_API_KEY is not set on the server.', 'VAST_NOT_CONFIGURED')
  if (!client) client = new VastClient(config.vastKey, config.vastBase)
  return client
}
export const vastConfigured = () => !!override || !!config.vastKey
export function setVastClient(fake) { override = fake } // tests only

/* ---------- WearAct-capable offer filter ---------- */
export function offerQuery(g) {
  return {
    limit: 80,
    type: 'ondemand',
    verified: { eq: true },
    rentable: { eq: true },
    rented: { eq: false },
    num_gpus: { eq: 1 },
    gpu_ram: { gte: Math.round(g.minGpuRamGb * 1000) },
    cpu_ram: { gte: Math.round(g.minCpuRamGb * 950) },
    reliability: { gte: g.minReliability },
    cuda_max_good: { gte: g.minCuda },
    disk_space: { gte: g.diskGb },
    dph_total: { lte: g.maxPricePerHour },
    ...(g.excludeCountries?.length ? { geolocation: { notin: g.excludeCountries } } : {}),
    order: [['dph_total', 'asc']],
  }
}

const countryOf = loc => {
  const m = String(loc || '').match(/,\s*([A-Z]{2})\s*$/) || String(loc || '').match(/^([A-Z]{2})$/)
  return m ? m[1] : ''
}

// Double-checks every rule locally (the API may ignore unknown filters) and returns a clean shape.
export function normaliseOffers(raw, g) {
  const excluded = new Set((g.excludeCountries || []).map(s => s.toUpperCase()))
  return raw
    .map(o => ({
      id: o.id ?? o.ask_contract_id,
      gpuName: o.gpu_name || '',
      numGpus: o.num_gpus || 1,
      gpuRamGb: Math.round((o.gpu_ram || 0) / 1024),
      cpuRamGb: Math.round((o.cpu_ram || 0) / 1024),
      cpuName: o.cpu_name || '',
      reliability: Number(o.reliability ?? o.reliability2 ?? 0),
      location: o.geolocation || '',
      country: countryOf(o.geolocation),
      pricePerHour: Number(o.dph_total || 0),
      cuda: Number(o.cuda_max_good || 0),
      diskGb: Math.round(o.disk_space || 0),
      inetDownMbps: Math.round(o.inet_down || 0),
      dlperf: Math.round((o.dlperf || 0) * 10) / 10,
      datacenter: !!o.hosting_type || /datacenter/i.test(o.host_type || ''),
      verified: o.verified !== false,
    }))
    .filter(o => o.id
      && o.gpuRamGb >= g.minGpuRamGb - 1
      && o.cpuRamGb >= g.minCpuRamGb * 0.95
      && o.reliability >= g.minReliability
      && (!o.cuda || o.cuda >= g.minCuda)
      && o.pricePerHour <= g.maxPricePerHour
      && !(o.country && excluded.has(o.country)))
    .sort((a, b) => a.pricePerHour - b.pricePerHour)
}

// Body for PUT /asks/{id}: worker image + onstart script that installs WearAct and starts the worker.
export function rentBody(g, label) {
  const env = [
    `-p ${g.workerPort}:${g.workerPort}`,
    `-e WORKER_PORT=${g.workerPort}`,
    `-e WORKER_TOKEN=${config.workerToken}`,
    `-e IDLE_STOP_MINUTES=${Math.max(10, g.idleMinutes + 10)}`,
  ].join(' ')
  return {
    image: g.image,
    disk: g.diskGb,
    runtype: 'ssh_direct',
    label,
    env,
    onstart: `curl -fsSL ${g.onstartUrl} -o /root/drape_onstart.sh && bash /root/drape_onstart.sh >> /root/drape_onstart.log 2>&1 &`,
    cancel_unavail: true,
  }
}
