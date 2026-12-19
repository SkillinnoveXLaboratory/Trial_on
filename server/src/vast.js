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

  async attachSsh(id, key) {
    return this.request('POST', `/api/v0/instances/${encodeURIComponent(id)}/ssh/`, { ssh_key: key })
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

/* ---------- offer search ---------- */
// type: 'ondemand' (pay per hour, stop/start any time) or 'reserved' (same machines, discounted when you prepay).
// all: false = only machines that meet the WearAct rules; true = every rentable single-GPU machine.
export const OFFER_TYPES = ['ondemand', 'reserved']
export function offerQuery(g, { type = 'ondemand', all = false } = {}) {
  const base = {
    limit: all ? 200 : 80,
    type: OFFER_TYPES.includes(type) ? type : 'ondemand',
    verified: { eq: true },
    rentable: { eq: true },
    rented: { eq: false },
    num_gpus: { eq: 1 },
    order: [['dph_total', 'asc']],
  }
  if (all) return base
  return {
    ...base,
    gpu_ram: { gte: Math.round(g.minGpuRamGb * 1000) },
    cpu_ram: { gte: Math.round(g.minCpuRamGb * 950) },
    reliability: { gte: g.minReliability },
    cuda_max_good: { gte: g.minCuda },
    disk_space: { gte: g.diskGb },
    dph_total: { lte: g.maxPricePerHour },
    ...(g.excludeCountries?.length ? { geolocation: { notin: g.excludeCountries } } : {}),
  }
}

// Offers the auto-rent rule may take: WearAct-capable, the configured GPU model(s), inside the price
// range. Most reliable first among equal prices, so a flaky host is not picked just for a cent.
export function autoRentQuery(g) {
  const q = offerQuery(g)
  q.dph_total = { gte: g.minPricePerHour || 0, lte: g.maxPricePerHour }
  if (g.gpuNames?.length) q.gpu_name = { in: g.gpuNames }
  return q
}
export function autoRentCandidates(raw, g, badMachines = new Set()) {
  const names = (g.gpuNames || []).map(n => n.toLowerCase())
  return normaliseOffers(raw, g)
    .filter(o => o.pricePerHour >= (g.minPricePerHour || 0))
    .filter(o => o.machineId == null || !badMachines.has(Number(o.machineId)))
    .filter(o => !names.length || names.some(n => o.gpuName.toLowerCase() === n))
    .sort((a, b) => a.pricePerHour - b.pricePerHour || b.reliability - a.reliability)
}

const countryOf = loc => {
  const m = String(loc || '').match(/,\s*([A-Z]{2})\s*$/) || String(loc || '').match(/^([A-Z]{2})$/)
  return m ? m[1] : ''
}

// Why an offer cannot run WearAct ('' = it can). Checked locally because the API may ignore unknown filters.
function wearactProblem(o, g, excluded) {
  if (o.gpuRamGb < g.minGpuRamGb - 1) return `GPU memory ${o.gpuRamGb} GB < ${g.minGpuRamGb} GB`
  if (o.cpuRamGb < g.minCpuRamGb * 0.95) return `RAM ${o.cpuRamGb} GB < ${g.minCpuRamGb} GB`
  if (o.reliability < g.minReliability) return `Reliability ${(o.reliability * 100).toFixed(1)}% too low`
  if (o.cuda && o.cuda < g.minCuda) return `CUDA ${o.cuda} < ${g.minCuda}`
  if (o.pricePerHour > g.maxPricePerHour) return `Above your price cap $${g.maxPricePerHour}/h`
  if (o.country && excluded.has(o.country)) return `Country ${o.country} is excluded`
  return ''
}

// Clean shape for the admin panel. all=false keeps only WearAct-capable offers; all=true keeps every offer and marks them.
export function normaliseOffers(raw, g, { all = false, type = 'ondemand' } = {}) {
  const excluded = new Set((g.excludeCountries || []).map(x => x.toUpperCase()))
  return raw
    .map(o => {
      const onDemand = Number(o.dph_total || 0)
      const discounted = Number(o.discounted_dph_total || 0)
      const offer = {
        id: o.id ?? o.ask_contract_id,
        machineId: o.machine_id ?? null,
        type,
        gpuName: o.gpu_name || '',
        numGpus: o.num_gpus || 1,
        gpuRamGb: Math.round((o.gpu_ram || 0) / 1024),
        cpuRamGb: Math.round((o.cpu_ram || 0) / 1024),
        cpuName: o.cpu_name || '',
        reliability: Number(o.reliability ?? o.reliability2 ?? 0),
        location: o.geolocation || '',
        country: countryOf(o.geolocation),
        pricePerHour: onDemand,
        // reserved: the price after the prepay discount (Vast gives up to ~40% for 1–3 months prepaid)
        reservedPricePerHour: type === 'reserved' && discounted > 0 && discounted < onDemand ? discounted : null,
        cuda: Number(o.cuda_max_good || 0),
        diskGb: Math.round(o.disk_space || 0),
        inetDownMbps: Math.round(o.inet_down || 0),
        dlperf: Math.round((o.dlperf || 0) * 10) / 10,
        datacenter: !!o.hosting_type || /datacenter/i.test(o.host_type || ''),
        verified: o.verified !== false,
      }
      offer.wearactProblem = wearactProblem(offer, g, excluded)
      offer.wearact = !offer.wearactProblem
      offer.effectivePrice = offer.reservedPricePerHour ?? offer.pricePerHour
      return offer
    })
    .filter(o => o.id && (all || o.wearact))
    .sort((x, y) => x.effectivePrice - y.effectivePrice)
}

// Body for PUT /asks/{id}: worker image + onstart script that installs WearAct and starts the worker.
export function rentBody(g, label) {
  const env = [
    `-p ${g.workerPort}:${g.workerPort}`,
    `-e WORKER_PORT=${g.workerPort}`,
    `-e WORKER_TOKEN=${config.workerToken}`,
    `-e IDLE_STOP_MINUTES=${Math.max(10, g.idleMinutes + 10)}`,
    ...(config.publicUrl ? [`-e DRAPE_SERVER=${config.publicUrl}`] : []),
  ].join(' ')
  return {
    ...(g.templateHash ? { template_hash_id: g.templateHash } : {}),
    image: g.image,
    disk: g.diskGb,
    runtype: 'ssh_direct',
    label,
    env,
    onstart: `curl -fsSL ${g.onstartUrl} -o /root/drape_onstart.sh && bash /root/drape_onstart.sh >> /root/drape_onstart.log 2>&1 &`,
    cancel_unavail: true,
  }
}
