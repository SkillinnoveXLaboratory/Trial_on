// All configuration comes from the environment (Render → Environment, or server/.env locally).
// Never hard-code secrets here.
try { process.loadEnvFile?.('.env') } catch { /* no .env file: real env vars are used */ }

const env = process.env
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v))

export const config = {
  port: num(env.PORT, 8080),
  isTest: env.NODE_ENV === 'test',
  isProd: env.NODE_ENV === 'production',
  mongoUri: env.MONGODB_URI || '',
  jwtSecret: env.JWT_SECRET || '',
  jwtDays: num(env.JWT_DAYS, 30),
  allowedOrigins: (env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim()).filter(Boolean),
  publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),

  // photo try-on providers
  provider: (env.PROVIDER || (env.KIE_API_KEY ? 'kie' : 'gemini')).toLowerCase(),
  fallback: env.FALLBACK !== 'off',
  kieKey: env.KIE_API_KEY || '',
  kieModel: env.KIE_MODEL || 'bytedance/seedream-v4-edit',
  kieResolution: env.KIE_RESOLUTION || '1K',
  kieBase: env.KIE_BASE_URL || 'https://api.kie.ai',
  kieUpload: env.KIE_UPLOAD_URL || 'https://kieai.redpandaai.co',
  geminiKey: env.GEMINI_API_KEY || '',
  geminiModel: env.GEMINI_MODEL || 'gemini-3.1-flash-lite-image',
  mockAi: env.MOCK_AI === '1',

  // limits
  maxImageBytes: num(env.MAX_IMAGE_MB, 8) * 1024 * 1024,
  maxVideoBytes: num(env.MAX_VIDEO_MB, 12) * 1024 * 1024,
  legacyRatePerHour: num(env.RATE_LIMIT_PER_HOUR, 30),
  legacyDailyLimit: num(env.DAILY_LIMIT, 400),

  // GPU (Vast.ai) – the key never leaves the server
  vastKey: env.VAST_API_KEY || '',
  vastBase: (env.VAST_BASE_URL || 'https://console.vast.ai').replace(/\/+$/, ''),
  workerToken: env.WORKER_TOKEN || '',
  gpuTickMs: num(env.GPU_TICK_MS, 15000),
}

export function assertConfig() {
  const missing = []
  if (!config.mongoUri) missing.push('MONGODB_URI')
  if (!config.jwtSecret || config.jwtSecret.length < 32) missing.push('JWT_SECRET (at least 32 characters)')
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
}
