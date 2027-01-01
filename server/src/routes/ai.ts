import { Router, type Response } from 'express';
import { z } from 'zod';
import { get as kvGet } from '../ledger';
import { authMiddleware, type AuthedRequest } from '../middleware/auth';
import { cancelAction, confirmAction } from '../ai/agents/actionAgent';
import { expireStaleActions, listPendingActions } from '../ai/actionService';
import {
  buildUserFinancialContext,
  clearMemories,
  deleteMemory,
  getAiUserSettings,
  listMemories,
  maybePruneUserAiData,
  updateAiUserSettings,
} from '../ai/agents/contextAgent';
import {
  dismissProactiveAlert,
  getAmbientInsights,
} from '../ai/agents/insightAgent';
import {
  clearAllConversations,
  createConversation,
  deleteConversation,
  getConversation,
  getConversationMessages,
  listConversations,
  recordActionResolutionMessage,
  runChatTurn,
  streamChatTurn,
} from '../ai/agents/orchestrator';
import { ALLOWED_AUDIO_MIME_TYPES, getAiConfig } from '../ai/config';
import { getAiStatus, transcribeAudio } from '../ai/geminiClient';
import {
  ALL_AMBIENT_SLOTS,
  PERSONALITIES,
  type AiErrorCode,
  type AmbientSlot,
  type Personality,
} from '../ai/types';

const router = Router();
router.use(authMiddleware);

// ── Helpers ───────────────────────────────────────────────────────────

const personalityEnum = z.enum(PERSONALITIES);

function getUserDefaultPersonality(userId: number): Personality {
  try {
    const raw = kvGet(userId, `breadbuddy_prefs_${userId}`)?.value;
    if (raw) {
      const parsed = JSON.parse(raw) as { aiBroPersonality?: string };
      if (
        parsed.aiBroPersonality &&
        (PERSONALITIES as readonly string[]).includes(parsed.aiBroPersonality)
      ) {
        return parsed.aiBroPersonality as Personality;
      }
    }
  } catch {
    // fallback to bestie
  }
  return 'bestie';
}

function requireConsent(userId: number, res: Response): boolean {
  const settings = getAiUserSettings(userId);
  if (!settings.consentAccepted) {
    res.status(403).json({
      error:
        'Please enable AI Bro in the AI Bro chat before using AI features.',
      code: 'CONSENT_REQUIRED' satisfies AiErrorCode,
    });
    return false;
  }
  return true;
}

function httpStatusForAiError(code?: AiErrorCode): number {
  switch (code) {
    case 'CONSENT_REQUIRED':
      return 403;
    case 'RATE_LIMITED':
    case 'QUOTA_EXCEEDED':
      return 429;
    case 'UNCONFIGURED':
    case 'ALL_KEYS_INVALID':
    case 'CIRCUIT_OPEN':
      return 503;
    case 'TIMEOUT':
      return 504;
    case 'INVALID_RESPONSE':
    case 'SAFETY_BLOCKED':
      return 400;
    default:
      return 502;
  }
}

function parseSlotsParam(raw: unknown): AmbientSlot[] {
  const validSet = new Set<string>(ALL_AMBIENT_SLOTS);
  if (typeof raw === 'string' && raw.trim()) {
    const unique: AmbientSlot[] = [];
    for (const part of raw.split(',')) {
      const s = part.trim();
      if (validSet.has(s) && !unique.includes(s as AmbientSlot)) {
        unique.push(s as AmbientSlot);
      }
    }
    if (unique.length > 0) return unique;
  } else if (Array.isArray(raw)) {
    const unique: AmbientSlot[] = [];
    for (const item of raw) {
      if (typeof item === 'string' && validSet.has(item.trim())) {
        const s = item.trim() as AmbientSlot;
        if (!unique.includes(s)) unique.push(s);
      }
    }
    if (unique.length > 0) return unique;
  }
  return ['companion_insight', 'daily_motivation', 'dashboard_greeting'];
}

// ── 1. Status & Settings (Always allowed, no consent gate) ────────────

router.get('/status', async (req: AuthedRequest, res, next) => {
  try {
    const id = req.userId!;
    const tone = personalityEnum.safeParse(req.query.personality);
    const ctx = buildUserFinancialContext(id, tone.success ? tone.data : undefined, false);
    const status = getAiStatus(id);
    const b = ctx.behavior;
    const metrics = {
      score:b.financialHealthScore, trend:b.spendTrendPct, previous:b.prev7dSpend,
      allowance:b.allowance, spent:b.spent, remaining:b.remaining, days:b.remainingDays,
      safeSpend:b.safeSpendDaily, used:b.budgetPctUsed, count:b.transactionCount,
    };
    const cached = status.settings.consentAccepted && status.settings.ambientEnabled
      ? await getAmbientInsights(id,[...ALL_AMBIENT_SLOTS],ctx.personality,false,undefined,true,ctx)
      : undefined;
    res.set('Cache-Control','no-store').json({...status, metrics, cached, tone:ctx.personality});
  } catch (error) { next(error); }
});

router.get('/settings', (req: AuthedRequest, res) => {
  res.json({ settings: getAiUserSettings(req.userId!) });
});

const patchSettingsSchema = z.object({
  consentAccepted: z.boolean().optional(),
  memoryEnabled: z.boolean().optional(),
  ambientEnabled: z.boolean().optional(),
  voiceEnabled: z.boolean().optional(),
  preferredVoice: z.union([z.string().trim().min(1).max(32), z.null()]).optional(),
});

router.patch('/settings', (req: AuthedRequest, res) => {
  const parsed = patchSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid AI settings payload.',
      details: parsed.error.flatten(),
    });
  }
  const settings = updateAiUserSettings(req.userId!, parsed.data);
  res.json({ settings });
});

// ── 2. Conversations (Read/Delete always allowed) ─────────────────────

router.get('/conversations', (req: AuthedRequest, res) => {
  maybePruneUserAiData(req.userId!);
  const conversations = listConversations(req.userId!);
  res.json({ conversations });
});

const createConversationSchema = z.object({
  personality: personalityEnum.optional(),
  title: z.string().trim().min(1).max(120).optional(),
});

router.post('/conversations', (req: AuthedRequest, res) => {
  const parsed = createConversationSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid conversation options.' });
  }
  const conversation = createConversation(req.userId!, {
    personality: parsed.data.personality ?? getUserDefaultPersonality(req.userId!),
    title: parsed.data.title,
  });
  res.status(201).json({ conversation });
});

router.get('/conversations/:id/messages', (req: AuthedRequest, res) => {
  expireStaleActions(req.userId!);
  const data = getConversationMessages(req.userId!, req.params.id);
  if (!data) {
    return res.status(404).json({ error: 'Conversation not found.' });
  }
  res.json(data);
});

router.delete('/conversations/:id', (req: AuthedRequest, res) => {
  const deleted = deleteConversation(req.userId!, req.params.id);
  if (!deleted) {
    return res.status(404).json({ error: 'Conversation not found.' });
  }
  res.json({ ok: true });
});

router.delete('/conversations', (req: AuthedRequest, res) => {
  const deletedCount = clearAllConversations(req.userId!);
  res.json({ ok: true, deletedCount });
});

// ── 3. Chat & Streaming Chat (Consent Required) ───────────────────────

const chatBodySchema = z.object({
  conversationId: z.string().trim().min(1).max(100).optional(),
  message: z.string().trim().min(1).max(2000),
  personality: personalityEnum.optional(),
  inputMode: z.enum(['text', 'voice_note']).optional().default('text'),
});

router.post('/chat', async (req: AuthedRequest, res) => {
  const userId = req.userId!;
  if (!requireConsent(userId, res)) return;

  const parsed = chatBodySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Message must be between 1 and 2000 characters.',
      details: parsed.error.flatten(),
    });
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const response = await runChatTurn(userId, {
      ...parsed.data,
      personality: parsed.data.personality ?? getUserDefaultPersonality(userId),
      signal: controller.signal,
    });
    if (!res.writableEnded) {
      res.json(response);
    }
  } catch (err) {
    if (!res.writableEnded) {
      const message = err instanceof Error ? err.message : 'Unable to process AI chat turn.';
      res.status(500).json({ error: message });
    }
  }
});

router.post('/chat/stream', async (req: AuthedRequest, res) => {
  const userId = req.userId!;
  if (!requireConsent(userId, res)) return;

  const parsed = chatBodySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Message must be between 1 and 2000 characters.',
      details: parsed.error.flatten(),
    });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  });

  const emit = (event: string, data: Record<string, unknown>) => {
    if (res.writableEnded || controller.signal.aborted) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    await streamChatTurn(
      userId,
      {
        ...parsed.data,
        personality: parsed.data.personality ?? getUserDefaultPersonality(userId),
        signal: controller.signal,
      },
      emit,
    );
  } catch (err) {
    if (!controller.signal.aborted) {
      const message = err instanceof Error ? err.message : 'Stream interrupted unexpectedly.';
      emit('error', { error: message, code: 'MODEL_ERROR' });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

// ── 4. Bound Action Confirmation & Cancellation ───────────────────────

router.get('/actions/pending', (req: AuthedRequest, res) => {
  const conversationId =
    typeof req.query.conversationId === 'string' && req.query.conversationId.trim()
      ? req.query.conversationId.trim()
      : undefined;
  const actions = listPendingActions(req.userId!, conversationId);
  res.json({ actions });
});

const confirmActionSchema = z.object({
  argsHash: z.string().trim().min(1).max(128),
});

router.post('/actions/:id/confirm', (req: AuthedRequest, res) => {
  const parsed = confirmActionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'argsHash is required to confirm this action.' });
  }

  const userId = req.userId!;
  const outcome = confirmAction(userId, req.params.id, parsed.data.argsHash);
  if (!outcome.ok) {
    const status =
      outcome.code === 'NOT_FOUND'
        ? 404
        : outcome.code === 'ALREADY_RESOLVED' || outcome.code === 'EXPIRED'
          ? 409
          : outcome.code === 'ARGS_MISMATCH'
            ? 400
            : 422;
    return res.status(status).json({
      ok: false,
      code: outcome.code,
      error: outcome.error,
      ...(outcome.action ? { action: outcome.action } : {}),
    });
  }

  let assistantMessage = outcome.assistantMessage;
  if (!assistantMessage && outcome.action?.conversationId) {
    const conv = getConversation(userId, outcome.action.conversationId);
    const personality = conv?.personality ?? getUserDefaultPersonality(userId);
    assistantMessage = recordActionResolutionMessage(
      userId,
      outcome.action.conversationId,
      personality,
      outcome.action.summary,
      true,
    );
  }

  res.json({
    ...outcome,
    ...(assistantMessage ? { assistantMessage } : {}),
  });
});

router.post('/actions/:id/cancel', (req: AuthedRequest, res) => {
  const userId = req.userId!;
  const outcome = cancelAction(userId, req.params.id);
  if (!outcome.ok) {
    const status = outcome.code === 'NOT_FOUND' ? 404 : 409;
    return res.status(status).json({
      ok: false,
      code: outcome.code,
      error: outcome.error,
      ...(outcome.action ? { action: outcome.action } : {}),
    });
  }

  let assistantMessage = outcome.assistantMessage;
  if (!assistantMessage && outcome.action?.conversationId) {
    const conv = getConversation(userId, outcome.action.conversationId);
    const personality = conv?.personality ?? getUserDefaultPersonality(userId);
    assistantMessage = recordActionResolutionMessage(
      userId,
      outcome.action.conversationId,
      personality,
      outcome.action.summary,
      false,
    );
  }

  res.json({
    ...outcome,
    ...(assistantMessage ? { assistantMessage } : {}),
  });
});

// ── 5. Ambient Insights & Proactive Alerts ────────────────────────────

router.get('/ambient', async (req: AuthedRequest, res) => {
  const userId = req.userId!;
  if (!requireConsent(userId, res)) return;

  const settings = getAiUserSettings(userId);
  if (!settings.ambientEnabled) {
    return res.json({ slots: {}, alerts: [], disabled: true });
  }

  const slots = parseSlotsParam(req.query.slots);
  const rawPersonality =
    typeof req.query.personality === 'string' ? req.query.personality.trim().toLowerCase() : '';
  const personality: Personality = (PERSONALITIES as readonly string[]).includes(rawPersonality)
    ? (rawPersonality as Personality)
    : getUserDefaultPersonality(userId);
  const force = req.query.force === 'true' || req.query.force === '1';

  try {
    const result = await getAmbientInsights(userId, slots, personality, force);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to generate ambient insights.';
    res.status(500).json({ error: message });
  }
});

router.post('/ambient/alerts/:id/dismiss', (req: AuthedRequest, res) => {
  dismissProactiveAlert(req.userId!, req.params.id);
  res.json({ ok: true });
});

const refreshAmbientSchema = z.object({
  slots: z.array(z.string()).optional(),
  personality: personalityEnum.optional(),
});

router.post('/ambient/refresh', async (req: AuthedRequest, res) => {
  const userId = req.userId!;
  if (!requireConsent(userId, res)) return;

  const parsed = refreshAmbientSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid ambient refresh parameters.' });
  }

  const settings = getAiUserSettings(userId);
  if (!settings.ambientEnabled) {
    return res.json({ ok: true, slots: {}, alerts: [], disabled: true });
  }

  if (parsed.data.slots && parsed.data.slots.length > 0) {
    const slots = parseSlotsParam(parsed.data.slots);
    const personality = parsed.data.personality ?? getUserDefaultPersonality(userId);
    const result = await getAmbientInsights(userId, slots, personality, true);
    return res.json({ ok: true, ...result });
  }

  res.json({ ok: true, invalidated: true });
});

// ── 6. Persistent Memories (Always readable/deletable) ────────────────

router.get('/memories', (req: AuthedRequest, res) => {
  const memories = listMemories(req.userId!);
  res.json({ memories });
});

router.delete('/memories/:id', (req: AuthedRequest, res) => {
  const deleted = deleteMemory(req.userId!, req.params.id);
  if (!deleted) {
    return res.status(404).json({ error: 'Memory not found.' });
  }
  res.json({ ok: true });
});

router.delete('/memories', (req: AuthedRequest, res) => {
  const deletedCount = clearMemories(req.userId!);
  res.json({ ok: true, deletedCount });
});

// ── 7. Voice-to-Text Transcription (Consent + Size/MIME Validation) ───

const transcribeSchema = z.object({
  audioBase64: z.string().trim().min(1),
  mimeType: z.string().trim().min(1).max(80),
  conversationId: z.string().trim().min(1).max(100).optional(),
  personality: personalityEnum.optional(),
  autoSend: z.boolean().optional().default(false),
});

router.post('/voice/transcribe', async (req: AuthedRequest, res) => {
  const userId = req.userId!;
  if (!requireConsent(userId, res)) return;

  const settings = getAiUserSettings(userId);
  if (!settings.voiceEnabled) {
    return res.status(403).json({
      error: 'Voice features are disabled in your AI Bro settings.',
      code: 'VOICE_DISABLED',
    });
  }

  const parsed = transcribeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Valid audioBase64 and mimeType are required.',
      details: parsed.error.flatten(),
    });
  }

  const normalizedMime = parsed.data.mimeType.toLowerCase().trim();
  const baseMime = normalizedMime.split(';')[0].trim();
  if (!ALLOWED_AUDIO_MIME_TYPES.has(normalizedMime) && !ALLOWED_AUDIO_MIME_TYPES.has(baseMime)) {
    return res.status(400).json({
      error: `Unsupported audio MIME type "${parsed.data.mimeType}".`,
      code: 'UNSUPPORTED_MIME',
    });
  }

  // Strip optional data URL prefix and validate actual decoded byte size
  const rawBase64 = parsed.data.audioBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!rawBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(rawBase64)) {
    return res.status(400).json({ error: 'Invalid base64 audio encoding.' });
  }

  const decoded = Buffer.from(rawBase64, 'base64');
  const maxBytes = getAiConfig().limits.maxAudioBytes;
  if (decoded.byteLength === 0) {
    return res.status(400).json({ error: 'Audio recording is empty.' });
  }
  if (decoded.byteLength > maxBytes) {
    return res.status(413).json({
      error: `Audio recording exceeds the maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      code: 'AUDIO_TOO_LARGE',
    });
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  const result = await transcribeAudio(userId, rawBase64, normalizedMime, controller.signal);
  if (!result.ok) {
    return res.status(httpStatusForAiError(result.code)).json({
      error: result.reason,
      code: result.code,
      ...(result.retryAfterMs ? { retryAfterMs: result.retryAfterMs } : {}),
    });
  }

  const transcript = result.data.trim();
  if (parsed.data.autoSend && transcript) {
    const chatResponse = await runChatTurn(userId, {
      conversationId: parsed.data.conversationId,
      message: transcript,
      personality: parsed.data.personality ?? getUserDefaultPersonality(userId),
      inputMode: 'voice_note',
      signal: controller.signal,
    });
    return res.json({ transcript, chatResponse });
  }

  res.json({ transcript });
});

export default router;
