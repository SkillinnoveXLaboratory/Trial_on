// Photo try-on: ByteDance Seedream (via Kie.ai) with Google Gemini as fallback.
// person / garment = { mimeType, data (base64), dataUrl }
import { config } from './config.js'
import { buildPrompt, httpError, sleep } from './util.js'

async function generateGemini(person, garment, info) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiKey },
    body: JSON.stringify({
      contents: [{
        role: 'user',
        parts: [
          { text: buildPrompt(info) },
          { inline_data: { mime_type: person.mimeType, data: person.data } },
          { inline_data: { mime_type: garment.mimeType, data: garment.data } },
        ],
      }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
    }),
    signal: AbortSignal.timeout(100_000),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) {
    console.error('[gemini]', r.status, j?.error?.message)
    throw httpError(r.status === 429 ? 429 : 502, r.status === 429 ? 'Google AI quota reached. Please try again later.' : 'The AI service rejected the request. Please try another photo.')
  }
  const parts = j?.candidates?.[0]?.content?.parts || []
  const img = parts.map(p => p.inlineData || p.inline_data).find(d => d?.data)
  if (!img) {
    const reason = j?.promptFeedback?.blockReason || j?.candidates?.[0]?.finishReason
    throw httpError(422, /SAFETY|PROHIBITED/.test(reason || '')
      ? 'The photo could not be processed for safety reasons. Try a different photo.'
      : 'No image was produced. Try a clearer, front-facing photo.')
  }
  return `data:${img.mimeType || img.mime_type || 'image/png'};base64,${img.data}`
}

async function kieCall(path, init = {}, base = config.kieBase) {
  const r = await fetch(`${base}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${config.kieKey}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(30_000),
  })
  const j = await r.json().catch(() => ({}))
  const code = Number(j.code ?? r.status)
  if (!r.ok || (code && code !== 200) || j.success === false) {
    console.error('[kie]', path.split('?')[0], code, j.msg)
    const msg = {
      401: 'Try-on service key is invalid.',
      402: 'Try-on service credits have run out. Please contact support.',
      429: 'The try-on service is busy. Please try again in a few seconds.',
      455: 'The try-on service is under maintenance. Please try again later.',
    }[code] || 'The try-on service rejected the request. Please try another photo.'
    throw httpError(code === 429 ? 429 : 502, msg)
  }
  return j.data
}

async function kieUpload(img, name) {
  const ext = img.mimeType.split('/')[1].replace('jpeg', 'jpg')
  const d = await kieCall('/api/file-base64-upload', {
    method: 'POST',
    body: JSON.stringify({ base64Data: img.dataUrl, uploadPath: 'drape/tryon', fileName: `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}` }),
  }, config.kieUpload)
  if (!d?.downloadUrl) throw httpError(502, 'Could not upload the photo to the try-on service.')
  return d.downloadUrl
}

async function generateKie(person, garment, info) {
  const [personUrl, garmentUrl] = await Promise.all([kieUpload(person, 'person'), kieUpload(garment, 'garment')])
  const task = await kieCall('/api/v1/jobs/createTask', {
    method: 'POST',
    body: JSON.stringify({
      model: config.kieModel,
      input: {
        prompt: buildPrompt(info),
        image_urls: [personUrl, garmentUrl],
        image_size: 'portrait_4_3',
        image_resolution: config.kieResolution,
        max_images: 1,
        nsfw_checker: true,
      },
    }),
  })
  const taskId = task?.taskId
  if (!taskId) throw httpError(502, 'The try-on service did not start the job.')
  const deadline = Date.now() + 100_000
  let wait = 2000
  while (Date.now() < deadline) {
    await sleep(wait)
    wait = Math.min(wait + 500, 4000)
    const d = await kieCall(`/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`)
    if (d?.state === 'success') {
      let urls = []
      try { urls = JSON.parse(d.resultJson || '{}').resultUrls || [] } catch { /* ignore */ }
      if (!urls[0]) throw httpError(502, 'The try-on service returned no image.')
      const img = await fetch(urls[0], { signal: AbortSignal.timeout(30_000) })
      if (!img.ok) throw httpError(502, 'Could not download the generated image.')
      const type = img.headers.get('content-type')?.split(';')[0] || 'image/png'
      return `data:${type};base64,${Buffer.from(await img.arrayBuffer()).toString('base64')}`
    }
    if (d?.state === 'fail') {
      throw httpError(422, /nsfw|sensitive|safety|moderat/i.test(d.failMsg || '')
        ? 'The photo could not be processed for safety reasons. Try a different photo.'
        : 'No image was produced. Try a clearer, front-facing photo.')
    }
  }
  throw Object.assign(new Error('timeout'), { name: 'TimeoutError' })
}

// Test mode: returns the person photo unchanged (no external calls, no cost).
async function generateMock(person) {
  await sleep(20)
  return person.dataUrl
}

const PROVIDERS = {
  kie: { key: () => config.kieKey, model: () => 'seedream-v4-edit (Kie.ai)', run: generateKie },
  gemini: { key: () => config.geminiKey, model: () => config.geminiModel, run: generateGemini },
}

export function providerChain() {
  if (config.mockAi) return ['mock']
  const main = PROVIDERS[config.provider] ? config.provider : 'kie'
  const order = [main, ...Object.keys(PROVIDERS).filter(p => p !== main && config.fallback)]
  return order.filter(p => PROVIDERS[p].key())
}
export const providerModel = p => (p === 'mock' ? 'mock' : PROVIDERS[p]?.model() || '')

export async function generatePhoto(person, garment, info) {
  const chain = providerChain()
  if (!chain.length) throw httpError(503, 'The try-on service is not configured yet. Please contact support.')
  let lastErr
  for (const p of chain) {
    try {
      const image = p === 'mock' ? await generateMock(person) : await PROVIDERS[p].run(person, garment, info)
      return { image, provider: p, model: providerModel(p) }
    } catch (e) {
      lastErr = e
      // a bad photo fails everywhere: don't spend credits on the fallback
      if ([400, 413, 422].includes(e.status) || e.name === 'TimeoutError') break
      console.warn(`[tryon] ${p} failed: ${e.message}`)
    }
  }
  if (lastErr?.name === 'TimeoutError') throw httpError(504, 'The AI service took too long. Please try again.')
  throw lastErr
}
