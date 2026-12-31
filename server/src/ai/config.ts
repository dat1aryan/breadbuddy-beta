import type { Personality } from './types';

export interface AiConfig {
  apiKeys: string[];
  tier: 'free' | 'paid';
  retentionDays: number;
  models: {
    fast: string;
    reasoning: string;
    live: string;
    liveFallback: string;
  };
  voices: Record<Personality, string>;
  limits: {
    requestTimeoutMs: number;
    maxConcurrentRequests: number;
    userRpmLimit: number;
    globalRpmLimit: number;
    userDailyRequestLimit: number;
    userDailyTokenLimit: number;
    circuitBreakerThreshold: number;
    circuitBreakerCooldownMs: number;
    liveMaxSessionsPerUser: number;
    liveMaxGlobalSessions: number;
    liveSessionMaxMs: number;
    maxAudioBytes: number;
  };
}

function intEnv(name: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseApiKeys(): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  const multi = process.env.GEMINI_API_KEYS || '';
  for (const part of multi.split(',')) {
    const k = part.trim();
    if (k && !seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  }
  const single = (process.env.GEMINI_API_KEY || '').trim();
  if (single && !seen.has(single)) {
    seen.add(single);
    keys.push(single);
  }
  return keys;
}

export function getAiConfig(): AiConfig {
  const tierRaw = (process.env.GEMINI_API_TIER || 'free').trim().toLowerCase();
  const tier: 'free' | 'paid' = tierRaw === 'paid' ? 'paid' : 'free';

  return {
    apiKeys: parseApiKeys(),
    tier,
    retentionDays: intEnv('AI_DATA_RETENTION_DAYS', 30, 1, 365),
    models: {
      fast: (process.env.GEMINI_MODEL_FAST || 'gemini-3.5-flash-lite').trim(),
      reasoning: (process.env.GEMINI_MODEL_REASONING || 'gemini-3.5-flash').trim(),
      live: (process.env.GEMINI_MODEL_LIVE || 'gemini-3.1-flash-live-preview').trim(),
      liveFallback: (
        process.env.GEMINI_MODEL_LIVE_FALLBACK ||
        'gemini-2.5-flash-native-audio-preview-12-2025'
      ).trim(),
    },
    voices: {
      bestie: (process.env.GEMINI_VOICE_BESTIE || 'Puck').trim(),
      professional: (process.env.GEMINI_VOICE_PROFESSIONAL || 'Charon').trim(),
      coach: (process.env.GEMINI_VOICE_COACH || 'Fenrir').trim(),
      calm: (process.env.GEMINI_VOICE_CALM || 'Vindemiatrix').trim(),
    },
    limits: {
      requestTimeoutMs: intEnv('AI_REQUEST_TIMEOUT_MS', 45_000, 2_000, 120_000),
      maxConcurrentRequests: intEnv('AI_MAX_CONCURRENT_REQUESTS', 6, 1, 50),
      userRpmLimit: intEnv('AI_USER_RPM_LIMIT', 15, 1, 200),
      globalRpmLimit: intEnv('AI_GLOBAL_RPM_LIMIT', 45, 1, 1000),
      userDailyRequestLimit: intEnv('AI_USER_DAILY_REQUEST_LIMIT', 150, 1, 10_000),
      userDailyTokenLimit: intEnv('AI_USER_DAILY_TOKEN_LIMIT', 250_000, 1_000, 20_000_000),
      circuitBreakerThreshold: intEnv('AI_CIRCUIT_BREAKER_THRESHOLD', 5, 2, 50),
      circuitBreakerCooldownMs: intEnv('AI_CIRCUIT_BREAKER_COOLDOWN_MS', 30_000, 2_000, 300_000),
      liveMaxSessionsPerUser: intEnv('AI_LIVE_MAX_SESSIONS_PER_USER', 1, 1, 5),
      liveMaxGlobalSessions: intEnv('AI_LIVE_MAX_GLOBAL_SESSIONS', 10, 1, 100),
      liveSessionMaxMs: intEnv('AI_LIVE_SESSION_MAX_MS', 15 * 60 * 1000, 30_000, 60 * 60 * 1000),
      maxAudioBytes: intEnv('AI_MAX_AUDIO_BYTES', 10 * 1024 * 1024, 1024, 18 * 1024 * 1024),
    },
  };
}

export function getAiRetentionDays(): number {
  return getAiConfig().retentionDays;
}

export const CONSENT_VERSION = 'v1';

export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/webm;codecs=opus',
  'audio/mp4',
  'audio/m4a',
  'audio/ogg',
  'audio/ogg;codecs=opus',
  'audio/wav',
  'audio/mp3',
  'audio/mpeg',
  'audio/aac',
  'audio/flac',
]);
