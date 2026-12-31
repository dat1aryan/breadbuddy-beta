import { createHash } from 'node:crypto';
import {
  GoogleGenAI,
  ThinkingLevel,
  type Content,
  type FunctionDeclaration,
  type GenerateContentConfig,
  type GenerateContentResponse,
  type LiveConnectConfig,
  type LiveCallbacks,
  type Part,
} from '@google/genai';
import { z } from 'zod';
import { db } from '../db/database';
import { day } from '../ledger';
import { ALLOWED_AUDIO_MIME_TYPES, CONSENT_VERSION, getAiConfig, getAiRetentionDays } from './config';
import type {
  AiErrorCode,
  AiStatusResponse,
  AiUserSettings,
  GeminiResult,
  GeminiUsage,
} from './types';

export type CredentialHealth = 'active' | 'invalid' | 'degraded';

interface CredentialState {
  key: string;
  fingerprint: string;
  health: CredentialHealth;
  lastErrorCode: number | null;
  lastErrorAt: number | null;
  cooldownUntil: number;
  consecutiveErrors: number;
}

export interface GeminiGenerateParams {
  userId: number;
  endpoint: string;
  tier?: 'fast' | 'reasoning';
  model?: string;
  systemInstruction?: string;
  contents: Content[] | string | Part[];
  temperature?: number;
  maxOutputTokens?: number;
  responseMimeType?: string;
  responseJsonSchema?: Record<string, unknown>;
  functionDeclarations?: FunctionDeclaration[];
  thinkingLevel?: ThinkingLevel;
  signal?: AbortSignal;
  allowModelFallback?: boolean;
}

export interface GeminiToolResponseData {
  text: string;
  functionCalls: Array<{ id?: string; name: string; args: Record<string, unknown> }>;
  modelContent?: Content;
}

export interface GeminiStreamChunk {
  text?: string;
  functionCalls?: Array<{ id?: string; name: string; args: Record<string, unknown> }>;
  modelContent?: Content;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export interface GeminiTransport {
  generateContent(params: {
    apiKey: string;
    model: string;
    contents: Content[] | string | Part[];
    config: GenerateContentConfig;
    signal?: AbortSignal;
  }): Promise<GenerateContentResponse>;
  generateContentStream(params: {
    apiKey: string;
    model: string;
    contents: Content[] | string | Part[];
    config: GenerateContentConfig;
    signal?: AbortSignal;
  }): Promise<AsyncIterable<GenerateContentResponse>>;
}

// ---------------------------------------------------------------------------
// Internal Manager State
// ---------------------------------------------------------------------------

let customTransport: GeminiTransport | null = null;
const sdkClients = new Map<string, GoogleGenAI>();
const liveSdkClients = new Map<string, GoogleGenAI>();

let credentialStates: CredentialState[] = [];
let credentialConfigSignature = '';
let activeCredentialIndex = 0;

let circuitState: 'closed' | 'open' | 'half_open' = 'closed';
let circuitConsecutiveFailures = 0;
let circuitOpenUntil = 0;

let inFlightCount = 0;
const waitQueue: Array<() => void> = [];

const globalRpmTimestamps: number[] = [];
const userRpmTimestamps = new Map<number, number[]>();

export function setGeminiTransportForTesting(transport: GeminiTransport | null): void {
  customTransport = transport;
}

export function resetGeminiClientStateForTesting(): void {
  credentialStates = [];
  credentialConfigSignature = '';
  activeCredentialIndex = 0;
  circuitState = 'closed';
  circuitConsecutiveFailures = 0;
  circuitOpenUntil = 0;
  inFlightCount = 0;
  waitQueue.length = 0;
  globalRpmTimestamps.length = 0;
  userRpmTimestamps.clear();
  sdkClients.clear();
  liveSdkClients.clear();
}

function fingerprintKey(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 10);
}

function syncCredentials(): CredentialState[] {
  const keys = getAiConfig().apiKeys;
  const sig = keys.map(fingerprintKey).join(',');
  if (sig !== credentialConfigSignature) {
    const prevByFp = new Map(credentialStates.map((c) => [c.fingerprint, c]));
    credentialStates = keys.map((key) => {
      const fp = fingerprintKey(key);
      const existing = prevByFp.get(fp);
      return (
        existing ?? {
          key,
          fingerprint: fp,
          health: 'active',
          lastErrorCode: null,
          lastErrorAt: null,
          cooldownUntil: 0,
          consecutiveErrors: 0,
        }
      );
    });
    credentialConfigSignature = sig;
    if (activeCredentialIndex >= credentialStates.length) {
      activeCredentialIndex = 0;
    }
  }
  return credentialStates;
}

function getSdkClient(apiKey: string): GoogleGenAI {
  let client = sdkClients.get(apiKey);
  if (!client) {
    client = new GoogleGenAI({ apiKey });
    sdkClients.set(apiKey, client);
  }
  return client;
}

function getLiveSdkClient(apiKey: string): GoogleGenAI {
  let client = liveSdkClients.get(apiKey);
  if (!client) {
    // @google/genai v3+ defaults to v1; Live API requires v1beta
    client = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
    liveSdkClients.set(apiKey, client);
  }
  return client;
}

const defaultTransport: GeminiTransport = {
  async generateContent({ apiKey, model, contents, config, signal }) {
    const ai = getSdkClient(apiKey);
    const mergedConfig: GenerateContentConfig = signal
      ? { ...config, abortSignal: signal }
      : config;
    return ai.models.generateContent({
      model,
      contents: contents as never,
      config: mergedConfig,
    });
  },
  async generateContentStream({ apiKey, model, contents, config, signal }) {
    const ai = getSdkClient(apiKey);
    const mergedConfig: GenerateContentConfig = signal
      ? { ...config, abortSignal: signal }
      : config;
    return ai.models.generateContentStream({
      model,
      contents: contents as never,
      config: mergedConfig,
    });
  },
};

function getTransport(): GeminiTransport {
  return customTransport ?? defaultTransport;
}

// ---------------------------------------------------------------------------
// Error Classification (Strict 401/403 vs 429 Non-Circumvention)
// ---------------------------------------------------------------------------

interface ClassifiedError {
  httpStatus: number | null;
  code: AiErrorCode;
  isInvalidKey: boolean;
  isRateLimit: boolean;
  isTransient: boolean;
  isModelNotFound: boolean;
  retryAfterMs?: number;
  message: string;
}

function classifyError(err: unknown): ClassifiedError {
  if (err && typeof err === 'object') {
    const anyErr = err as {
      status?: number;
      statusCode?: number;
      code?: number | string;
      message?: string;
      name?: string;
      cause?: { status?: number; code?: string };
      retryAfterMs?: number;
    };
    const msg = String(anyErr.message ?? '');
    const lower = msg.toLowerCase();
    const status =
      typeof anyErr.status === 'number'
        ? anyErr.status
        : typeof anyErr.statusCode === 'number'
          ? anyErr.statusCode
          : typeof anyErr.code === 'number'
            ? anyErr.code
            : typeof anyErr.cause?.status === 'number'
              ? anyErr.cause.status
              : null;

    if (anyErr.name === 'AbortError' || lower.includes('aborted')) {
      return {
        httpStatus: null,
        code: 'ABORTED',
        isInvalidKey: false,
        isRateLimit: false,
        isTransient: false,
        isModelNotFound: false,
        message: 'Request aborted',
      };
    }

    if (lower.includes('timeout') || lower.includes('timed out')) {
      return {
        httpStatus: 504,
        code: 'TIMEOUT',
        isInvalidKey: false,
        isRateLimit: false,
        isTransient: true,
        isModelNotFound: false,
        message: 'Gemini request timed out',
      };
    }

    // 429 RESOURCE_EXHAUSTED — NEVER rotate keys!
    if (
      status === 429 ||
      lower.includes('429') ||
      lower.includes('resource_exhausted') ||
      lower.includes('quota') ||
      lower.includes('rate limit')
    ) {
      const retryMatch = msg.match(/retry\s*(?:in|after)\s*(\d+(?:\.\d+)?)\s*s/i);
      const retryAfterMs = anyErr.retryAfterMs ?? (retryMatch ? Math.ceil(Number(retryMatch[1]) * 1000) : 15_000);
      return {
        httpStatus: 429,
        code: 'RATE_LIMITED',
        isInvalidKey: false,
        isRateLimit: true,
        isTransient: false,
        isModelNotFound: false,
        retryAfterMs: Math.min(60_000, Math.max(2_000, retryAfterMs)),
        message: 'Gemini rate limit reached (429 RESOURCE_EXHAUSTED)',
      };
    }

    // 401/403 Invalid / Revoked API Key — eligible for failover to next authorized key
    if (
      status === 401 ||
      status === 403 ||
      lower.includes('api_key_invalid') ||
      lower.includes('api key not valid') ||
      lower.includes('permission_denied') ||
      lower.includes('unauthenticated')
    ) {
      return {
        httpStatus: status ?? 401,
        code: 'ALL_KEYS_INVALID',
        isInvalidKey: true,
        isRateLimit: false,
        isTransient: false,
        isModelNotFound: false,
        message: 'Gemini API credential rejected (401/403)',
      };
    }

    if (status === 404 || lower.includes('not_found') || lower.includes('not found')) {
      return {
        httpStatus: 404,
        code: 'MODEL_ERROR',
        isInvalidKey: false,
        isRateLimit: false,
        isTransient: false,
        isModelNotFound: true,
        message: 'Requested Gemini model unavailable (404)',
      };
    }

    if (
      (status !== null && status >= 500) ||
      lower.includes('503') ||
      lower.includes('502') ||
      lower.includes('500') ||
      lower.includes('unavailable') ||
      lower.includes('econnreset') ||
      lower.includes('fetch failed')
    ) {
      return {
        httpStatus: status ?? 503,
        code: 'MODEL_ERROR',
        isInvalidKey: false,
        isRateLimit: false,
        isTransient: true,
        isModelNotFound: false,
        message: 'Gemini upstream temporarily unavailable',
      };
    }

    return {
      httpStatus: status,
      code: 'MODEL_ERROR',
      isInvalidKey: false,
      isRateLimit: false,
      isTransient: false,
      isModelNotFound: false,
      message: msg.slice(0, 200) || 'Gemini request failed',
    };
  }

  return {
    httpStatus: null,
    code: 'MODEL_ERROR',
    isInvalidKey: false,
    isRateLimit: false,
    isTransient: false,
    isModelNotFound: false,
    message: 'Unknown Gemini error',
  };
}

// ---------------------------------------------------------------------------
// Rate Limits, Daily Quota, Concurrency Semaphore & Circuit Breaker
// ---------------------------------------------------------------------------

function pruneSlidingWindow(arr: number[], now: number, windowMs = 60_000): void {
  const cutoff = now - windowMs;
  while (arr.length > 0 && arr[0] < cutoff) {
    arr.shift();
  }
}

function checkRpmLimits(userId: number): { ok: true } | { ok: false; retryAfterMs: number } {
  const config = getAiConfig();
  const now = Date.now();
  pruneSlidingWindow(globalRpmTimestamps, now);
  if (globalRpmTimestamps.length >= config.limits.globalRpmLimit) {
    const oldest = globalRpmTimestamps[0] ?? now;
    return { ok: false, retryAfterMs: Math.max(1_000, 60_000 - (now - oldest)) };
  }

  let userArr = userRpmTimestamps.get(userId);
  if (!userArr) {
    userArr = [];
    userRpmTimestamps.set(userId, userArr);
  }
  pruneSlidingWindow(userArr, now);
  if (userArr.length >= config.limits.userRpmLimit) {
    const oldest = userArr[0] ?? now;
    return { ok: false, retryAfterMs: Math.max(1_000, 60_000 - (now - oldest)) };
  }

  globalRpmTimestamps.push(now);
  userArr.push(now);
  return { ok: true };
}

export function getUserDailyUsage(userId: number): { requestsToday: number; tokensToday: number } {
  const today = day();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens
       FROM ai_usage_ledger
       WHERE user_id = ? AND day = ? AND status = 'ok'`,
    )
    .get(userId, today) as { requests: number; tokens: number } | undefined;
  return {
    requestsToday: row?.requests ?? 0,
    tokensToday: row?.tokens ?? 0,
  };
}

function recordUsage(
  userId: number,
  endpoint: string,
  model: string,
  usage: GeminiUsage,
  latencyMs: number,
  status: string,
): void {
  try {
    db.prepare(
      `INSERT INTO ai_usage_ledger (user_id, day, endpoint, model, input_tokens, output_tokens, total_tokens, latency_ms, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      userId,
      day(),
      endpoint,
      model,
      usage.inputTokens,
      usage.outputTokens,
      usage.totalTokens,
      Math.max(0, Math.round(latencyMs)),
      status,
    );
  } catch {
    // Never break user flow if ledger insert hits transient lock or user deleted mid-flight
  }
}

async function acquireConcurrencySlot(signal?: AbortSignal): Promise<boolean> {
  const max = getAiConfig().limits.maxConcurrentRequests;
  if (inFlightCount < max) {
    inFlightCount++;
    return true;
  }
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      const idx = waitQueue.indexOf(grant);
      if (idx !== -1) waitQueue.splice(idx, 1);
      resolve(false);
    };
    const grant = () => {
      signal?.removeEventListener('abort', onAbort);
      inFlightCount++;
      resolve(true);
    };
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    waitQueue.push(grant);
  });
}

function releaseConcurrencySlot(): void {
  inFlightCount = Math.max(0, inFlightCount - 1);
  const next = waitQueue.shift();
  if (next) next();
}

function checkCircuitBreaker(): { ok: true } | { ok: false; retryAfterMs: number } {
  const now = Date.now();
  if (circuitState === 'open') {
    if (now >= circuitOpenUntil) {
      circuitState = 'half_open';
      return { ok: true };
    }
    return { ok: false, retryAfterMs: Math.max(1_000, circuitOpenUntil - now) };
  }
  return { ok: true };
}

function onUpstreamSuccess(cred: CredentialState): void {
  cred.health = 'active';
  cred.consecutiveErrors = 0;
  cred.cooldownUntil = 0;
  circuitConsecutiveFailures = 0;
  circuitState = 'closed';
  circuitOpenUntil = 0;
}

function onUpstreamFailure(cred: CredentialState, classified: ClassifiedError): void {
  const config = getAiConfig();
  const now = Date.now();
  cred.lastErrorCode = classified.httpStatus;
  cred.lastErrorAt = now;
  cred.consecutiveErrors++;

  if (classified.isInvalidKey) {
    cred.health = 'invalid';
    return;
  }

  if (classified.isRateLimit) {
    cred.health = 'degraded';
    cred.cooldownUntil = now + (classified.retryAfterMs ?? 15_000);
    return;
  }

  if (classified.isTransient) {
    cred.health = 'degraded';
    circuitConsecutiveFailures++;
    if (
      circuitState === 'half_open' ||
      circuitConsecutiveFailures >= config.limits.circuitBreakerThreshold
    ) {
      circuitState = 'open';
      circuitOpenUntil = now + config.limits.circuitBreakerCooldownMs;
    }
  }
}

/**
 * Selects the current authorized credential.
 * - Fails over across configured keys ONLY when a key is marked `invalid` (401/403).
 * - NEVER rotates away from a key because of 429 rate-limit cooldown (ToS §2(d) compliance).
 */
function selectCredential():
  | { ok: true; cred: CredentialState; index: number }
  | { ok: false; code: AiErrorCode; reason: string; retryAfterMs?: number } {
  const creds = syncCredentials();
  if (creds.length === 0) {
    return {
      ok: false,
      code: 'UNCONFIGURED',
      reason: 'No GEMINI_API_KEY or GEMINI_API_KEYS configured on server.',
    };
  }

  // If current active credential is invalid (401/403), scan for the next non-invalid key
  let idx = activeCredentialIndex % creds.length;
  if (creds[idx].health === 'invalid') {
    let found = -1;
    for (let offset = 1; offset < creds.length; offset++) {
      const candidate = (idx + offset) % creds.length;
      if (creds[candidate].health !== 'invalid') {
        found = candidate;
        break;
      }
    }
    if (found === -1) {
      return {
        ok: false,
        code: 'ALL_KEYS_INVALID',
        reason: 'All configured Gemini API credentials failed authentication (401/403).',
      };
    }
    activeCredentialIndex = found;
    idx = found;
  }

  const cred = creds[idx];
  const now = Date.now();
  // Strict non-circumvention: if the active credential is in 429 cooldown, respect it instead of rotating!
  if (cred.cooldownUntil > now) {
    return {
      ok: false,
      code: 'RATE_LIMITED',
      reason: 'Active Gemini credential is in rate-limit cooldown (429 non-circumvention policy).',
      retryAfterMs: cred.cooldownUntil - now,
    };
  }

  return { ok: true, cred, index: idx };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createTimeoutController(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void; wasTimedOut: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Gemini request timed out'));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('Aborted'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function extractUsage(res: GenerateContentResponse): GeminiUsage {
  const meta = res.usageMetadata;
  const inputTokens = meta?.promptTokenCount ?? 0;
  const outputTokens = meta?.candidatesTokenCount ?? 0;
  const totalTokens = meta?.totalTokenCount ?? inputTokens + outputTokens;
  return { inputTokens, outputTokens, totalTokens };
}

function buildConfig(params: GeminiGenerateParams): GenerateContentConfig {
  const config: GenerateContentConfig = {};
  if (params.systemInstruction) {
    config.systemInstruction = params.systemInstruction;
  }
  if (typeof params.temperature === 'number') {
    config.temperature = params.temperature;
  }
  if (typeof params.maxOutputTokens === 'number') {
    config.maxOutputTokens = params.maxOutputTokens;
  }
  if (params.responseMimeType) {
    config.responseMimeType = params.responseMimeType;
  }
  if (params.responseJsonSchema) {
    config.responseJsonSchema = params.responseJsonSchema;
  }
  if (params.functionDeclarations && params.functionDeclarations.length > 0) {
    config.tools = [{ functionDeclarations: params.functionDeclarations }];
  }
  const effectiveThinkingLevel =
    params.thinkingLevel ?? (params.tier === 'reasoning' ? ThinkingLevel.LOW : undefined);
  if (effectiveThinkingLevel) {
    config.thinkingConfig = { thinkingLevel: effectiveThinkingLevel };
  }
  return config;
}

function logUpstreamError(
  endpoint: string,
  model: string,
  classified: { code: AiErrorCode; httpStatus: number | null; message: string },
): void {
  if (classified.code === 'ABORTED') return;
  console.warn('[ai/gemini]', {
    endpoint,
    model,
    code: classified.code,
    httpStatus: classified.httpStatus,
    message: classified.message,
  });
}

// ---------------------------------------------------------------------------
// Core Execution Loop with Non-Circumvention & Model Fallback
// ---------------------------------------------------------------------------

async function executePreflight(
  userId: number,
): Promise<{ ok: true } | { ok: false; code: AiErrorCode; reason: string; retryAfterMs?: number }> {
  const config = getAiConfig();

  const cb = checkCircuitBreaker();
  if (!cb.ok) {
    return {
      ok: false,
      code: 'CIRCUIT_OPEN',
      reason: 'Gemini circuit breaker is open due to recent upstream errors.',
      retryAfterMs: cb.retryAfterMs,
    };
  }

  const rpm = checkRpmLimits(userId);
  if (!rpm.ok) {
    return {
      ok: false,
      code: 'RATE_LIMITED',
      reason: 'Local rate limit reached. Slow down briefly.',
      retryAfterMs: rpm.retryAfterMs,
    };
  }

  const daily = getUserDailyUsage(userId);
  if (
    daily.requestsToday >= config.limits.userDailyRequestLimit ||
    daily.tokensToday >= config.limits.userDailyTokenLimit
  ) {
    return {
      ok: false,
      code: 'QUOTA_EXCEEDED',
      reason: 'Daily AI budget reached for this account.',
    };
  }

  return { ok: true };
}

export async function generateWithTools(
  params: GeminiGenerateParams,
): Promise<GeminiResult<GeminiToolResponseData>> {
  const pre = await executePreflight(params.userId);
  if (!pre.ok) return pre;

  const acquired = await acquireConcurrencySlot(params.signal);
  if (!acquired) {
    return { ok: false, code: 'ABORTED', reason: 'Request cancelled while waiting for slot.' };
  }

  const config = getAiConfig();
  const primaryModel =
    params.model ?? (params.tier === 'fast' ? config.models.fast : config.models.reasoning);
  const canFallbackToFast =
    params.allowModelFallback !== false && primaryModel !== config.models.fast;

  let currentModel = primaryModel;
  let degradedModel = false;
  const maxKeyFailovers = Math.max(1, syncCredentials().length);
  let keyAttempts = 0;

  try {
    while (keyAttempts < maxKeyFailovers) {
      const sel = selectCredential();
      if (!sel.ok) return sel;
      const cred = sel.cred;

      let transientRetries = 0;
      const maxTransientRetries = 2;

      while (true) {
        const started = Date.now();
        const timeout = createTimeoutController(config.limits.requestTimeoutMs, params.signal);
        try {
          const response = await getTransport().generateContent({
            apiKey: cred.key,
            model: currentModel,
            contents: params.contents,
            config: buildConfig(params),
            signal: timeout.signal,
          });
          timeout.cleanup();

          onUpstreamSuccess(cred);
          const latencyMs = Date.now() - started;
          const usage = extractUsage(response);
          recordUsage(params.userId, params.endpoint, currentModel, usage, latencyMs, 'ok');

          const functionCalls = (response.functionCalls ?? []).map((fc) => ({
            id: fc.id,
            name: fc.name ?? '',
            args: (fc.args ?? {}) as Record<string, unknown>,
          }));
          const text = response.text ?? '';
          const modelContent = response.candidates?.[0]?.content;

          return {
            ok: true,
            data: { text, functionCalls, modelContent },
            model: currentModel,
            usage,
            latencyMs,
            degradedModel,
          };
        } catch (err) {
          const timedOut = timeout.wasTimedOut();
          timeout.cleanup();
          const classified = timedOut
            ? {
                httpStatus: 504,
                code: 'TIMEOUT' as AiErrorCode,
                isInvalidKey: false,
                isRateLimit: false,
                isTransient: true,
                isModelNotFound: false,
                message: 'Gemini request timed out',
              }
            : classifyError(err);

          const latencyMs = Date.now() - started;
          recordUsage(
            params.userId,
            params.endpoint,
            currentModel,
            { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            latencyMs,
            classified.code.toLowerCase(),
          );

          if (classified.code === 'ABORTED') {
            return { ok: false, code: 'ABORTED', reason: classified.message, model: currentModel };
          }

          logUpstreamError(params.endpoint, currentModel, classified);

          // Case 1: 401/403 invalid API key -> mark invalid and failover to next configured credential
          if (classified.isInvalidKey) {
            onUpstreamFailure(cred, classified);
            keyAttempts++;
            break; // re-enter outer loop to select next non-invalid key
          }

          // Case 2: 429 RESOURCE_EXHAUSTED -> NEVER rotate keys!
          // Try same-credential REASONING -> FAST fallback once; otherwise apply cooldown & return error
          if (classified.isRateLimit) {
            if (canFallbackToFast && !degradedModel) {
              currentModel = config.models.fast;
              degradedModel = true;
              const jitterMs = 250 + Math.floor(Math.random() * 350);
              try {
                await sleep(jitterMs, params.signal);
              } catch {
                return { ok: false, code: 'ABORTED', reason: 'Aborted during backoff.' };
              }
              continue;
            }
            onUpstreamFailure(cred, classified);
            return {
              ok: false,
              code: 'RATE_LIMITED',
              reason: classified.message,
              retryAfterMs: classified.retryAfterMs,
              model: currentModel,
            };
          }

          // Case 3: 404 model unavailable -> fall back to FAST model on same credential
          if (classified.isModelNotFound && canFallbackToFast && !degradedModel) {
            currentModel = config.models.fast;
            degradedModel = true;
            continue;
          }

          // Case 4: Transient 5xx / timeout -> bounded exponential backoff + jitter
          if (classified.isTransient && transientRetries < maxTransientRetries) {
            transientRetries++;
            const backoffMs = 300 * Math.pow(2, transientRetries - 1) + Math.floor(Math.random() * 250);
            try {
              await sleep(backoffMs, params.signal);
            } catch {
              return { ok: false, code: 'ABORTED', reason: 'Aborted during retry backoff.' };
            }
            continue;
          }

          onUpstreamFailure(cred, classified);
          return {
            ok: false,
            code: classified.code,
            reason: classified.message,
            retryAfterMs: classified.retryAfterMs,
            model: currentModel,
          };
        }
      }
    }

    return {
      ok: false,
      code: 'ALL_KEYS_INVALID',
      reason: 'All configured Gemini API credentials failed authentication.',
    };
  } finally {
    releaseConcurrencySlot();
  }
}

export async function generateText(
  params: Omit<GeminiGenerateParams, 'functionDeclarations'>,
): Promise<GeminiResult<string>> {
  const res = await generateWithTools(params);
  if (!res.ok) return res;
  return {
    ...res,
    data: res.data.text,
  };
}

export async function generateJson<T>(
  params: Omit<GeminiGenerateParams, 'functionDeclarations' | 'responseMimeType' | 'responseJsonSchema'> & {
    schema: z.ZodType<T>;
  },
): Promise<GeminiResult<T>> {
  const jsonSchema = z.toJSONSchema(params.schema) as Record<string, unknown>;
  // Gemini responseJsonSchema dislikes top-level $schema property in some endpoints
  delete jsonSchema.$schema;

  const res = await generateWithTools({
    ...params,
    responseMimeType: 'application/json',
    responseJsonSchema: jsonSchema,
  });
  if (!res.ok) return res;

  try {
    const cleaned = res.data.text
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const raw = JSON.parse(cleaned);
    const parsed = params.schema.safeParse(raw);
    if (!parsed.success) {
      return {
        ok: false,
        code: 'INVALID_RESPONSE',
        reason: `Gemini JSON failed schema validation: ${parsed.error.issues[0]?.message ?? 'invalid'}`,
        model: res.model,
      };
    }
    return {
      ...res,
      data: parsed.data,
    };
  } catch {
    return {
      ok: false,
      code: 'INVALID_RESPONSE',
      reason: 'Gemini returned malformed JSON.',
      model: res.model,
    };
  }
}

export async function streamWithTools(
  params: GeminiGenerateParams,
  onTextDelta: (delta: string) => void,
): Promise<GeminiResult<GeminiToolResponseData>> {
  const pre = await executePreflight(params.userId);
  if (!pre.ok) return pre;

  const acquired = await acquireConcurrencySlot(params.signal);
  if (!acquired) {
    return { ok: false, code: 'ABORTED', reason: 'Request cancelled while waiting for slot.' };
  }

  const config = getAiConfig();
  const primaryModel =
    params.model ?? (params.tier === 'fast' ? config.models.fast : config.models.reasoning);
  const canFallbackToFast =
    params.allowModelFallback !== false && primaryModel !== config.models.fast;

  let currentModel = primaryModel;
  let degradedModel = false;
  const maxKeyFailovers = Math.max(1, syncCredentials().length);
  let keyAttempts = 0;

  try {
    while (keyAttempts < maxKeyFailovers) {
      const sel = selectCredential();
      if (!sel.ok) return sel;
      const cred = sel.cred;

      const started = Date.now();
      const timeout = createTimeoutController(config.limits.requestTimeoutMs, params.signal);
      let emittedAnyText = false;

      try {
        const stream = await getTransport().generateContentStream({
          apiKey: cred.key,
          model: currentModel,
          contents: params.contents,
          config: buildConfig(params),
          signal: timeout.signal,
        });

        let fullText = '';
        const collectedCalls: Array<{ id?: string; name: string; args: Record<string, unknown> }> = [];
        const collectedParts: Part[] = [];
        let lastUsage: GeminiUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

        for await (const chunk of stream) {
          if (timeout.signal.aborted) {
            throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
          }
          const delta = chunk.text ?? '';
          if (delta) {
            emittedAnyText = true;
            fullText += delta;
            onTextDelta(delta);
          }
          if (chunk.functionCalls && chunk.functionCalls.length > 0) {
            for (const fc of chunk.functionCalls) {
              collectedCalls.push({
                id: fc.id,
                name: fc.name ?? '',
                args: (fc.args ?? {}) as Record<string, unknown>,
              });
            }
          }
          const parts = chunk.candidates?.[0]?.content?.parts;
          if (parts && parts.length > 0) {
            collectedParts.push(...parts);
          }
          if (chunk.usageMetadata) {
            lastUsage = extractUsage(chunk);
          }
        }

        timeout.cleanup();
        onUpstreamSuccess(cred);
        const latencyMs = Date.now() - started;
        recordUsage(params.userId, params.endpoint, currentModel, lastUsage, latencyMs, 'ok');

        const modelContent: Content | undefined =
          collectedParts.length > 0 ? { role: 'model', parts: collectedParts } : undefined;

        return {
          ok: true,
          data: {
            text: fullText,
            functionCalls: collectedCalls,
            modelContent,
          },
          model: currentModel,
          usage: lastUsage,
          latencyMs,
          degradedModel,
        };
      } catch (err) {
        const timedOut = timeout.wasTimedOut();
        timeout.cleanup();
        const classified = timedOut
          ? {
              httpStatus: 504,
              code: 'TIMEOUT' as AiErrorCode,
              isInvalidKey: false,
              isRateLimit: false,
              isTransient: true,
              isModelNotFound: false,
              message: 'Gemini stream timed out',
            }
          : classifyError(err);

        const latencyMs = Date.now() - started;
        recordUsage(
          params.userId,
          params.endpoint,
          currentModel,
          { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          latencyMs,
          classified.code.toLowerCase(),
        );

        if (classified.code === 'ABORTED') {
          return { ok: false, code: 'ABORTED', reason: classified.message, model: currentModel };
        }

        logUpstreamError(params.endpoint, currentModel, classified);

        if (classified.isInvalidKey && !emittedAnyText) {
          onUpstreamFailure(cred, classified);
          keyAttempts++;
          continue;
        }

        if (classified.isRateLimit) {
          if (canFallbackToFast && !degradedModel && !emittedAnyText) {
            currentModel = config.models.fast;
            degradedModel = true;
            continue;
          }
          onUpstreamFailure(cred, classified);
          return {
            ok: false,
            code: 'RATE_LIMITED',
            reason: classified.message,
            retryAfterMs: classified.retryAfterMs,
            model: currentModel,
          };
        }

        if (
          (classified.isModelNotFound ||
            classified.code === 'TIMEOUT' ||
            classified.isTransient) &&
          canFallbackToFast &&
          !degradedModel &&
          !emittedAnyText
        ) {
          currentModel = config.models.fast;
          degradedModel = true;
          continue;
        }

        onUpstreamFailure(cred, classified);
        return {
          ok: false,
          code: classified.code,
          reason: classified.message,
          retryAfterMs: classified.retryAfterMs,
          model: currentModel,
        };
      }
    }

    return {
      ok: false,
      code: 'ALL_KEYS_INVALID',
      reason: 'All configured Gemini API credentials failed authentication.',
    };
  } finally {
    releaseConcurrencySlot();
  }
}

export async function transcribeAudio(
  userId: number,
  audioBase64: string,
  mimeType: string,
  signal?: AbortSignal,
): Promise<GeminiResult<string>> {
  const normalizedMime = mimeType.trim().toLowerCase();
  const baseMime = normalizedMime.split(';')[0].trim();
  if (!ALLOWED_AUDIO_MIME_TYPES.has(normalizedMime) && !ALLOWED_AUDIO_MIME_TYPES.has(baseMime)) {
    return {
      ok: false,
      code: 'INVALID_RESPONSE',
      reason: `Unsupported audio MIME type: ${mimeType}`,
    };
  }

  const approxBytes = Math.floor((audioBase64.length * 3) / 4);
  if (approxBytes <= 0 || approxBytes > getAiConfig().limits.maxAudioBytes) {
    return {
      ok: false,
      code: 'INVALID_RESPONSE',
      reason: 'Audio payload is empty or exceeds maximum allowed size.',
    };
  }

  const res = await generateText({
    userId,
    endpoint: 'voice_transcribe',
    tier: 'fast',
    temperature: 0,
    maxOutputTokens: 512,
    signal,
    contents: [
      {
        inlineData: {
          mimeType: baseMime,
          data: audioBase64,
        },
      },
      {
        text: 'Transcribe the spoken audio accurately into plain text. Return ONLY the transcript with punctuation. Do not add commentary, timestamps, or formatting. If there is no intelligible speech, return an empty string.',
      },
    ],
  });

  if (!res.ok) return res;
  return {
    ...res,
    data: res.data.trim(),
  };
}

/**
 * Connects a Gemini Live API session using the dedicated v1beta client.
 * Respects 401/403 failover and 429 non-circumvention, and falls back from
 * GEMINI_MODEL_LIVE -> GEMINI_MODEL_LIVE_FALLBACK on model 404/unsupported.
 */
export async function connectLiveGeminiSession(params: {
  userId: number;
  config: LiveConnectConfig;
  callbacks: LiveCallbacks;
}): Promise<
  | { ok: true; session: Awaited<ReturnType<GoogleGenAI['live']['connect']>>; model: string }
  | { ok: false; code: AiErrorCode; reason: string; retryAfterMs?: number }
> {
  const pre = await executePreflight(params.userId);
  if (!pre.ok) return pre;

  const cfg = getAiConfig();
  const modelsToTry = [cfg.models.live];
  if (cfg.models.liveFallback && cfg.models.liveFallback !== cfg.models.live) {
    modelsToTry.push(cfg.models.liveFallback);
  }

  const maxKeyFailovers = Math.max(1, syncCredentials().length);
  let keyAttempts = 0;

  while (keyAttempts < maxKeyFailovers) {
    const sel = selectCredential();
    if (!sel.ok) return sel;
    const cred = sel.cred;
    const liveAi = getLiveSdkClient(cred.key);

    for (const model of modelsToTry) {
      const started = Date.now();
      try {
        const session = await liveAi.live.connect({
          model,
          config: params.config,
          callbacks: params.callbacks,
        });
        onUpstreamSuccess(cred);
        recordUsage(
          params.userId,
          'voice_live_connect',
          model,
          { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          Date.now() - started,
          'ok',
        );
        return { ok: true, session, model };
      } catch (err) {
        const classified = classifyError(err);
        recordUsage(
          params.userId,
          'voice_live_connect',
          model,
          { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          Date.now() - started,
          classified.code.toLowerCase(),
        );
        if (classified.isInvalidKey) {
          onUpstreamFailure(cred, classified);
          keyAttempts++;
          break;
        }
        if (classified.isModelNotFound) {
          continue; // try liveFallback model
        }
        onUpstreamFailure(cred, classified);
        return {
          ok: false,
          code: classified.code,
          reason: classified.message,
          retryAfterMs: classified.retryAfterMs,
        };
      }
    }
  }

  return {
    ok: false,
    code: 'MODEL_ERROR',
    reason: 'Unable to establish Gemini Live API session.',
  };
}

// ---------------------------------------------------------------------------
// Settings helper (read-only mirror for status endpoint so no circular import)
// ---------------------------------------------------------------------------

function readUserSettingsForStatus(userId: number): AiUserSettings {
  const row = db
    .prepare('SELECT * FROM ai_user_settings WHERE user_id = ?')
    .get(userId) as
    | {
        user_id: number;
        consent_accepted: number;
        consent_version: string;
        consent_accepted_at: string | null;
        memory_enabled: number;
        ambient_enabled: number;
        voice_enabled: number;
        retention_days: number;
        preferred_voice: string | null;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    return {
      userId,
      consentAccepted: false,
      consentVersion: CONSENT_VERSION,
      consentAcceptedAt: null,
      memoryEnabled: true,
      ambientEnabled: true,
      voiceEnabled: true,
      retentionDays: getAiRetentionDays(),
      preferredVoice: null,
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    userId: row.user_id,
    consentAccepted: row.consent_accepted === 1,
    consentVersion: row.consent_version,
    consentAcceptedAt: row.consent_accepted_at,
    memoryEnabled: row.memory_enabled === 1,
    ambientEnabled: row.ambient_enabled === 1,
    voiceEnabled: row.voice_enabled === 1,
    retentionDays: getAiRetentionDays(),
    preferredVoice: row.preferred_voice,
    updatedAt: row.updated_at,
  };
}

export function getAiStatus(userId: number): AiStatusResponse {
  const cfg = getAiConfig();
  const creds = syncCredentials();
  const settings = readUserSettingsForStatus(userId);
  const usage = getUserDailyUsage(userId);

  const activeKeys = creds.filter((c) => c.health === 'active').length;
  const invalidKeys = creds.filter((c) => c.health === 'invalid').length;
  const degradedKeys = creds.filter((c) => c.health === 'degraded').length;
  const configured = creds.length > 0 && invalidKeys < creds.length;

  const activeCred = creds[activeCredentialIndex % Math.max(1, creds.length)];
  const cooldownUntil =
    activeCred && activeCred.cooldownUntil > Date.now()
      ? new Date(activeCred.cooldownUntil).toISOString()
      : null;

  return {
    enabled: configured && settings.consentAccepted,
    configured,
    tier: cfg.tier,
    voiceEnabled: configured && settings.consentAccepted && settings.voiceEnabled,
    models: { ...cfg.models },
    voices: { ...cfg.voices },
    consentRequired: !settings.consentAccepted,
    settings,
    quota: {
      requestsToday: usage.requestsToday,
      maxRequestsPerDay: cfg.limits.userDailyRequestLimit,
      tokensToday: usage.tokensToday,
      maxTokensPerDay: cfg.limits.userDailyTokenLimit,
    },
    health: {
      totalKeys: creds.length,
      activeKeys,
      invalidKeys,
      degradedKeys,
      circuitState,
      cooldownUntil,
    },
  };
}
