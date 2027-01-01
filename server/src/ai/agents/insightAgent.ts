import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../db/database';
import { day } from '../../ledger';
import { generateJson } from '../geminiClient';
import { normalizePersonality } from '../personalities';
import {
  ALL_AMBIENT_SLOTS,
  type AiErrorCode,
  type AmbientResponse,
  type AmbientSlot,
  type AmbientSlotResult,
  type Personality,
  type ProactiveAlert,
  type UserFinancialContext,
} from '../types';
import { buildUserFinancialContext, getAiUserSettings } from './contextAgent';
import { buildAmbientSystemPrompt } from './personalityAgent';
import { redactOutputSecrets } from './safetyAgent';

// ---------------------------------------------------------------------------
// Per-slot Zod Schemas & TTL Configuration
// ---------------------------------------------------------------------------

const slotSchemas: Record<AmbientSlot, z.ZodTypeAny> = {
  companion_insight: z.object({
    text: z.string().min(8).max(200),
    emoji: z.string().min(1).max(8),
    tone: z.enum(['positive', 'caution', 'roast', 'supportive']),
  }),
  daily_motivation: z.object({
    quote: z.string().min(8).max(145),
    tag: z.string().min(2).max(36),
    emoji: z.string().min(1).max(8),
  }),
  dashboard_greeting: z.object({
    greeting: z.string().min(4).max(60),
    subline: z.string().min(6).max(100),
  }),
  money_story: z.object({
    points: z
      .array(
        z.object({
          emoji: z.string().min(1).max(8),
          text: z.string().min(8).max(170),
        }),
      )
      .min(2)
      .max(3),
  }),
  financial_health_tip: z.object({
    description: z.string().min(10).max(165),
    focusAction: z.string().min(6).max(115),
  }),
  safe_spend_nudge: z.object({
    nudge: z.string().min(8).max(125),
    emoji: z.string().min(1).max(8),
  }),
  daily_brief: z.object({
    tagline: z.string().min(6).max(80),
    forecastDesc: z.string().min(10).max(130),
    reflection: z.string().min(10).max(200),
    signOff: z.string().min(4).max(64),
  }),
  budget_status: z.object({
    headline: z.string().min(4).max(60),
    detail: z.string().min(8).max(100),
    status: z.enum(['chill', 'watch', 'alert']),
  }),
  financial_intelligence: z.object({
    insights: z
      .array(
        z.object({
          title: z.string().min(3).max(50),
          detail: z.string().min(8).max(230),
          emoji: z.string().min(1).max(8),
        }),
      )
      .min(1)
      .max(3),
    patterns: z
      .array(
        z.object({
          label: z.string().min(3).max(50),
          detail: z.string().min(8).max(210),
        }),
      )
      .min(1)
      .max(3),
  }),
  chat_welcome: z.object({
    welcomeMessage: z.string().min(10).max(210),
    suggestedPrompts: z.array(z.string().min(4).max(72)).min(3).max(5),
  }),
  goal_coach: z.object({
    headline: z.string().min(4).max(70),
    tip: z.string().min(8).max(170),
    nextStep: z.string().min(6).max(110),
  }),
};

// SQLite keeps a single payload per user, tone and slot until its inputs change.
const PERSISTED = '9999-12-31T00:00:00.000Z';
const dependencies: Record<AmbientSlot, (keyof UserFinancialContext['domains'])[]> = {
  dashboard_greeting: ['profile','budget'],
  daily_motivation: ['goals','profile'],
  companion_insight: ['ledger','budget','bills'],
  money_story: ['ledger','budget'],
  financial_health_tip: ['budget','ledger'],
  safe_spend_nudge: ['budget','bills'],
  budget_status: ['budget'],
  financial_intelligence: ['budget','ledger','bills','goals'],
  chat_welcome: ['profile','budget','goals'],
  daily_brief: ['budget','ledger','bills','goals'],
  goal_coach: ['goals','budget'],
};
function revision(ctx:UserFinancialContext,slot:AmbientSlot) {
  return hashDedup((slot === 'chat_welcome' ? 'v5:' : 'v4:') + slot, dependencies[slot].map(k=>ctx.domains[k]).join('|'));
}

const SLOT_INSTRUCTIONS: Record<AmbientSlot, string> = {
  companion_insight:
    'companion_insight: { text, emoji, tone } — 1-2 natural complete sentences (70-160 chars) surfacing a forward-looking opportunity, renewal watch, or distinct habit not covered by Health, Safe Spend, or Motivation. Never use ellipses.',
  daily_motivation:
    'daily_motivation: { quote, tag, emoji } — quote: 1 fresh, motivating complete sentence (45-110 chars) tied specifically to their saving goals and future payoff (not spending pace); tag: 2-3 words. Never use ellipses.',
  dashboard_greeting:
    'dashboard_greeting: { greeting, subline } — greeting: 2-4 words; subline: 1 punchy mood check on overall budget vibe (35-75 chars, 1 fitting emoji, no greeting word, complete thought, no ellipsis).',
  money_story:
    'money_story: { points: [{ emoji, text }, ...] } — Exactly 3 distinct, natural single-sentence chapters (55-130 chars each): 1) main spending category, 2) secondary habit or recurring bill pattern, 3) current cycle momentum. Complete sentences, no ellipses.',
  financial_health_tip:
    'financial_health_tip: { description, focusAction } — description: 1 crisp complete sentence (55-125 chars) explaining the main risk or strength behind their current financial health without repeating numeric scores; focusAction: 1 short distinct habit (35-85 chars). No ellipses.',
  safe_spend_nudge:
    'safe_spend_nudge: { nudge, emoji } — nudge: 1 practical, everyday discretionary spending tip for today (45-95 chars, complete sentence, no calculated daily amounts, no ellipses).',
  daily_brief:
    'daily_brief: { tagline, forecastDesc, reflection, signOff } — tagline: crisp 4-8 word sub-label (25-58 chars); forecastDesc: 1 weather-matched pace sentence (35-95 chars); reflection: 1-2 personal complete sentences looking ahead to the nearest goal or renewal (60-155 chars); signOff: short persona sign-off (12-42 chars). Complete thoughts, no ellipses.',
  budget_status:
    'budget_status: { headline, detail, status } — Compact one-liner banner: headline 3-6 words (18-48 chars, complete thought, zero ellipsis); detail 1 crisp sentence (30-78 chars). Never use ellipses.',
  financial_intelligence:
    'financial_intelligence: { insights: [{ title, detail, emoji }], patterns: [{ label, detail }] } — Top 3 distinct, ranked, actionable insights covering different angles (biggest spending lever, recurring bill or goal opportunity, behavioral trend): title 2-4 words (max 40 chars); detail 1-2 complete, natural, actionable sentences (85-185 chars) explaining what stands out and the best concrete move. Include 1 distinct behavioral pattern (detail: 75-165 chars). No ellipses.',
  chat_welcome:
    'chat_welcome: { welcomeMessage, suggestedPrompts } — welcomeMessage is displayed directly below "Hey [First Name]" as a concise supporting line (55-140 chars, 1-2 natural complete sentences) unique to the active personality. NEVER start with a greeting, NEVER repeat the user\'s name, and NEVER mention BreadBuddy\'s creator or founder. suggestedPrompts: 4 short prompts (20-56 chars each) grounded in their categories, goals, or bills. No ellipses.',
  goal_coach:
    'goal_coach: { headline, tip, nextStep } — headline max 55 chars; tip: 1 actionable complete sentence (60-135 chars); nextStep: 1 crisp next move (35-85 chars). No ellipses.',
};

// ---------------------------------------------------------------------------
// Analytical Highlights (shared with Orchestrator & Proactive Alerts)
// ---------------------------------------------------------------------------

export interface AnalyticalHighlight {
  key: string;
  severity: 'info' | 'warning' | 'celebration';
  title: string;
  factualSummary: string;
  emoji: string;
  actionHint?: string;
}

export function computeAnalyticalHighlights(ctx: UserFinancialContext): AnalyticalHighlight[] {
  const b = ctx.behavior;
  const cur = b.currency;
  const highlights: AnalyticalHighlight[] = [];

  // 1. High burn / tight runway
  if (b.allowance > 0 && b.budgetPctUsed >= 85) {
    highlights.push({
      key: `budget_crunch_${b.month}_${Math.floor(b.budgetPctUsed / 5) * 5}`,
      severity: 'warning',
      title: b.remaining <= 0 ? 'Budget Limit Reached' : 'Budget Pace Running Hot',
      factualSummary: `Spent ${cur}${b.spent.toFixed(0)} of ${cur}${(b.allowance + b.income).toFixed(0)} (${b.budgetPctUsed}%).`,
      emoji: b.remaining <= 0 ? '🚨' : '🔥',
      actionHint: 'Ask AI Bro to review top categories or tighten daily spend.',
    });
  }

  // 2. 7-day spending spike anomaly
  if (b.prev7dSpend > 0 && b.spendTrendPct >= 35 && b.recent7dSpend > 0) {
    highlights.push({
      key: `weekly_spike_${day()}`,
      severity: 'warning',
      title: '7-Day Spend Spike',
      factualSummary: `Last 7 days spending (${cur}${b.recent7dSpend.toFixed(0)}) is up ${b.spendTrendPct}% compared to the prior 7 days (${cur}${b.prev7dSpend.toFixed(0)}).`,
      emoji: '📈',
      actionHint: 'Check recent transactions in AI Bro.',
    });
  }

  // 3. Weekend spike pattern
  if (b.weekendSpikeRatio >= 1.6 && b.weekendAvgSpend > 0 && b.weekdayAvgSpend > 0) {
    highlights.push({
      key: `weekend_spike_${b.month}`,
      severity: 'info',
      title: 'Weekend Spend Pattern',
      factualSummary: `Weekend daily spending averages ${cur}${b.weekendAvgSpend.toFixed(0)} vs ${cur}${b.weekdayAvgSpend.toFixed(0)} on weekdays (${b.weekendSpikeRatio}x).`,
      emoji: '🪩',
    });
  }

  // 4. Upcoming subscription renewal within 3 days
  const urgentRenewal = b.upcomingRenewals.find((r) => r.daysUntil <= 3);
  if (urgentRenewal) {
    highlights.push({
      key: `renewal_${urgentRenewal.name.toLowerCase().slice(0, 20)}_${urgentRenewal.nextDueDate}`,
      severity: 'warning',
      title: `Renewal Due ${urgentRenewal.daysUntil === 0 ? 'Today' : `in ${urgentRenewal.daysUntil}d`}`,
      factualSummary: `${urgentRenewal.name} (${cur}${urgentRenewal.amount.toFixed(0)}) renews on ${urgentRenewal.nextDueDate}.`,
      emoji: '🔔',
      actionHint: 'Review or pause unused subscriptions.',
    });
  }

  // 5. Goal nearing completion (>= 75%)
  const nearGoal = b.goalsSummary.find((g) => g.pct >= 75 && g.pct < 100);
  if (nearGoal) {
    const left = Math.max(0, nearGoal.target - nearGoal.current);
    highlights.push({
      key: `goal_near_${nearGoal.id}_${Math.floor(nearGoal.pct / 5) * 5}`,
      severity: 'celebration',
      title: 'Goal Almost Complete',
      factualSummary: `"${nearGoal.title}" is ${nearGoal.pct}% funded — only ${cur}${left.toFixed(0)} left to hit ${cur}${nearGoal.target.toFixed(0)}.`,
      emoji: '🎯',
      actionHint: 'Ask AI Bro to fund this goal.',
    });
  }

  // 6. Streak celebration
  if (b.streakDays >= 7 && (b.streakDays === 7 || b.streakDays === 14 || b.streakDays % 10 === 0)) {
    highlights.push({
      key: `streak_milestone_${b.streakDays}`,
      severity: 'celebration',
      title: `${b.streakDays}-Day Streak!`,
      factualSummary: `Active ${b.streakDays}-day tracking streak at Level ${b.level} (${b.totalXp} XP).`,
      emoji: '⚡',
    });
  }

  return highlights.slice(0, 4);
}

export function buildInsightBriefForOrchestrator(ctx: UserFinancialContext): string {
  const highlights = computeAnalyticalHighlights(ctx);
  if (highlights.length === 0) {
    return 'No major spending anomalies detected right now; spending pace looks steady.';
  }
  return highlights
    .map((h) => `- [${h.severity.toUpperCase()}] ${h.title}: ${h.factualSummary}`)
    .join('\n');
}

// ---------------------------------------------------------------------------
// Cache Table Helpers
// ---------------------------------------------------------------------------

interface AmbientRow {
  id: string;
  user_id: number;
  slot: string;
  personality: string;
  payload_json: string;
  data_fingerprint: string;
  dedup_hash: string;
  dismissed: number;
  cooldown_until: string;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

function hashDedup(slot: string, key: string): string {
  return createHash('sha256').update(`${slot}:${key}`).digest('hex').slice(0, 16);
}

// Slot-aware copy budgets preserving complete sentences without ellipses.
const SLOT_COPY_LIMITS: Partial<Record<AmbientSlot, Record<string, number>>> = {
  dashboard_greeting: { greeting: 48, subline: 84 },
  financial_health_tip: { description: 145, focusAction: 100 },
  safe_spend_nudge: { nudge: 110 },
  daily_motivation: { quote: 125, tag: 32 },
  money_story: { text: 150 },
  companion_insight: { text: 180 },
  daily_brief: { tagline: 68, forecastDesc: 115, reflection: 175, signOff: 52 },
  budget_status: { headline: 54, detail: 90 },
  financial_intelligence: { title: 44, detail: 210, label: 44 },
  chat_welcome: { welcomeMessage: 185 },
  goal_coach: { headline: 60, tip: 150, nextStep: 95 },
};

const copyLimits: Record<string, number> = {
  greeting: 48, subline: 88, quote: 90, text: 120, description: 140,
  focusAction: 84, nudge: 86, tagline: 70, forecastDesc: 156, reflection: 160,
  signOff: 56, headline: 40, detail: 96, title: 48, label: 42,
  welcomeMessage: 130, tip: 130, nextStep: 80,
};

const NON_PROSE_FIELDS = new Set(['greeting', 'tag', 'tagline', 'headline', 'title', 'label', 'signOff']);
const DANGLING_CONNECTORS = /\s+(?:and|or|but|the|a|an|to|for|of|with|in|on|at)$/i;

function trimCleanNoEllipsis(text: string, limit: number, addPeriod: boolean): string {
  const prefix = text.slice(0, Math.max(1, limit - (addPeriod ? 1 : 0)));
  const wordEnd = prefix.lastIndexOf(' ');
  let trimmed = (wordEnd > 10 ? prefix.slice(0, wordEnd) : prefix.replace(/[\uD800-\uDBFF]$/, ''))
    .replace(/[,;:\-—–]+$/u, '')
    .trim();
  while (DANGLING_CONNECTORS.test(trimmed)) {
    trimmed = trimmed.replace(DANGLING_CONNECTORS, '').replace(/[,;:\-—–]+$/u, '').trim();
  }
  if (!trimmed) return text.slice(0, limit).trim();
  if (addPeriod && !/[.!?]$/u.test(trimmed)) {
    return `${trimmed}.`;
  }
  return trimmed;
}

export function compactCopy(value: string, field: string, slot?: AmbientSlot): string {
  const limit = (slot ? SLOT_COPY_LIMITS[slot]?.[field] : undefined) ?? copyLimits[field];
  if (typeof limit !== 'number') return value;
  const line = value
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/(?:\.{2,}|…)+$/gu, '')
    .trim();
  if (line.length <= limit) return line;

  // Prefer the last complete sentence boundary within limit (decimals like 42.50 are never split).
  let bestEnd = -1;
  const boundaryRe = /[.!?](?=\s|$)/gu;
  let match: RegExpExecArray | null;
  while ((match = boundaryRe.exec(line)) !== null) {
    const endIdx = match.index + 1;
    if (endIdx <= limit) {
      bestEnd = endIdx;
    } else {
      break;
    }
  }
  if (bestEnd >= 12) {
    return line.slice(0, bestEnd).trim();
  }

  // Soft grace cap: keep the first complete sentence intact rather than clipping mid-thought.
  const softLimit = Math.round(limit * 1.25);
  boundaryRe.lastIndex = 0;
  const firstSentence = boundaryRe.exec(line);
  if (firstSentence) {
    const firstEnd = firstSentence.index + 1;
    if (firstEnd >= 12 && firstEnd <= softLimit) {
      return line.slice(0, firstEnd).trim();
    }
  }

  // Last resort for runaway text: trim cleanly at a word boundary without ellipses.
  return trimCleanNoEllipsis(line, limit, !NON_PROSE_FIELDS.has(field));
}

export function cleanChatWelcomeMessage(value: string, firstName?: string): string {
  const withoutCreator = value
    .replace(/\s+/gu, ' ')
    .trim()
    .split(/(?<=[.!?])\s+/u)
    .filter((s) => !/\b(?:aryan\s+pankaj\s+kumar|founded\s+by|created\s+by|creator|founder|\bapk\b)\b/i.test(s))
    .join(' ')
    .trim();

  const escapedName = firstName
    ? firstName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    : '';
  const nameAlt = escapedName ? `(?:${escapedName}|bestie|there|friend|champ)` : `(?:bestie|there|friend|champ)`;
  const greetingPrefix = new RegExp(
    `^(?:hey+|hi+|hello+|yo+|sup|welcome(?:\\s+back)?|good\\s+(?:morning|afternoon|evening|night))(?:\\s+${nameAlt})?(?:[,!.:—–-]+\\s*|\\s+)`,
    'i',
  );

  let cleaned = withoutCreator;
  for (let i = 0; i < 2; i++) {
    const next = cleaned.replace(greetingPrefix, '').trim();
    if (next === cleaned) break;
    cleaned = next;
  }

  if (escapedName) {
    cleaned = cleaned
      .replace(new RegExp(`^${escapedName}[,!.:—–-]*\\s+`, 'i'), '')
      .replace(new RegExp(`,\\s*${escapedName}(?=[.!?]|$)`, 'gi'), '')
      .trim();
  }

  cleaned = cleaned.replace(/^[,;:—–-]+\s*/, '').trim();
  if (!cleaned) {
    return withoutCreator || 'Ready to check your spending, goals, or upcoming bills whenever you are.';
  }
  return cleaned.replace(/^([a-z])/, (_, ch: string) => ch.toUpperCase());
}

function cleanPromptText(raw: string): string {
  const cleaned = redactOutputSecrets(raw)
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/(?:\.{2,}|…)+$/gu, '')
    .trim();
  return cleaned.length <= 64 ? cleaned : trimCleanNoEllipsis(cleaned, 64, false);
}

function sanitizeJsonStrings<T>(val: T, slot?: AmbientSlot): T {
  if (typeof val === 'string') {
    return redactOutputSecrets(val) as unknown as T;
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeJsonStrings(item, slot)) as unknown as T;
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (typeof v === 'string') {
        out[k] = compactCopy(redactOutputSecrets(v), k, slot);
      } else if (k === 'suggestedPrompts' && Array.isArray(v)) {
        out[k] = v.map((item) => (typeof item === 'string' ? cleanPromptText(item) : item));
      } else {
        out[k] = sanitizeJsonStrings(v, slot);
      }
    }
    return out as T;
  }
  return val;
}

export function dismissProactiveAlert(userId: number, alertId: string): boolean {
  const res = db
    .prepare(
      `UPDATE ai_ambient_insights
       SET dismissed = 1, updated_at = datetime('now')
       WHERE user_id = ? AND id = ? AND slot LIKE 'alert:%'`,
    )
    .run(userId, alertId);
  return res.changes > 0;
}

// ---------------------------------------------------------------------------
// Main Batched Ambient Insights + Proactive Alerts Service
// ---------------------------------------------------------------------------

export function parseRequestedSlots(raw?: string | string[]): AmbientSlot[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',').map((s) => s.trim())
      : [];
  const validSet = new Set<string>(ALL_AMBIENT_SLOTS);
  const deduped: AmbientSlot[] = [];
  for (const item of list) {
    if (validSet.has(item) && !deduped.includes(item as AmbientSlot)) {
      deduped.push(item as AmbientSlot);
    }
  }
  return deduped.length > 0 ? deduped : ['companion_insight', 'dashboard_greeting'];
}

const inFlightAmbientBatches = new Map<string, Promise<AmbientResponse>>();

export async function getAmbientInsights(
  userId: number,
  requestedSlots: AmbientSlot[],
  requestedPersonality?: Personality | string,
  _force = false,
  signal?: AbortSignal,
  readOnly = false,
  snapshot?: UserFinancialContext,
): Promise<AmbientResponse> {
  const settings = getAiUserSettings(userId);
  const ctx = snapshot ?? buildUserFinancialContext(
    userId,
    requestedPersonality ? normalizePersonality(requestedPersonality) : undefined,
    false,
  );
  const personality = ctx.personality;
  const nowIso = new Date().toISOString();

  const slotsOut: Partial<Record<AmbientSlot, AmbientSlotResult>> = {};
  const missingSlots: AmbientSlot[] = [];

  if (!settings.consentAccepted || !settings.ambientEnabled) {
    const code: AiErrorCode = !settings.consentAccepted ? 'CONSENT_REQUIRED' : 'MODEL_ERROR';
    for (const slot of requestedSlots) {
      slotsOut[slot] = {
        payload: null,
        cached: false,
        generatedAt: nowIso,
        expiresAt: nowIso,
        fallbackUsed: true,
        unavailableCode: code,
      };
    }
    return { slots: slotsOut, alerts: [] };
  }

  const dedupBatchKey = `${userId}:${personality}:${ctx.dataFingerprint}`;
  if (!readOnly) {
    const inflight = inFlightAmbientBatches.get(dedupBatchKey);
    if (inflight) {
      try {
        await inflight;
      } catch {
        // Proceed to read cache / fallback normally
      }
    }
  }

  return getAmbientInsightsInternal(
    userId,
    requestedSlots,
    ctx,
    personality,
    nowIso,
    dedupBatchKey,
    readOnly,
    signal,
  );
}

async function getAmbientInsightsInternal(
  userId: number,
  requestedSlots: AmbientSlot[],
  ctx: UserFinancialContext,
  personality: Personality,
  nowIso: string,
  dedupBatchKey: string,
  readOnly: boolean,
  signal?: AbortSignal,
): Promise<AmbientResponse> {
  const slotsOut: Partial<Record<AmbientSlot, AmbientSlotResult>> = {};
  const missingSlots: AmbientSlot[] = [];

  // 1. Check cache for each requested slot
  const selectStmt = db.prepare(
    `SELECT * FROM ai_ambient_insights WHERE user_id = ? AND slot = ? AND personality = ?`,
  );

  for (const slot of requestedSlots) {
    const row = selectStmt.get(userId, slot, personality) as AmbientRow | undefined;
    const isFresh =
      row && row.data_fingerprint === revision(ctx,slot);

    if (isFresh && row) {
      try {
        const cachedPayload = sanitizeJsonStrings(JSON.parse(row.payload_json), slot) as Record<string, unknown>;
        if (slot === 'chat_welcome' && typeof cachedPayload?.welcomeMessage === 'string') {
          cachedPayload.welcomeMessage = cleanChatWelcomeMessage(cachedPayload.welcomeMessage, ctx.firstName);
        }
        slotsOut[slot] = {
          payload: cachedPayload,
          cached: true,
          generatedAt: row.updated_at,
          expiresAt: row.expires_at,
          fallbackUsed: false,
        };
        continue;
      } catch {
        // corrupt cache entry -> regenerate
      }
    }
    missingSlots.push(slot);
  }

  // 2. Determine active non-dismissed proactive alert highlights
  const highlights = computeAnalyticalHighlights(ctx);
  const alertsToGenerate: AnalyticalHighlight[] = [];
  const cachedAlerts: ProactiveAlert[] = [];

  for (const h of highlights) {
    const alertSlot = `alert:${h.key}`;
    const dedupHash = hashDedup(alertSlot, h.key);
    const existing = db
      .prepare(
        `SELECT * FROM ai_ambient_insights WHERE user_id = ? AND slot = ? AND personality = ?`,
      )
      .get(userId, alertSlot, personality) as AmbientRow | undefined;

    if (existing?.dismissed === 1) continue;

    if (existing && existing.data_fingerprint === hashDedup(alertSlot,h.factualSummary)) {
      try {
        const parsed = JSON.parse(existing.payload_json) as Omit<ProactiveAlert, 'id'>;
        cachedAlerts.push({ id: existing.id, ...parsed });
        continue;
      } catch {
        // regenerate
      }
    }
    // Check if dismissed under any personality for same dedupHash
    const dismissedAny = db
      .prepare(
        `SELECT 1 FROM ai_ambient_insights WHERE user_id = ? AND dedup_hash = ? AND dismissed = 1 LIMIT 1`,
      )
      .get(userId, dedupHash);
    if (dismissedAny) continue;

    alertsToGenerate.push(h);
  }

  // 3. Batch-generate all missing UI slots + any new proactive alert copy in ONE Gemini JSON call
  if (!readOnly && missingSlots.length > 0) {
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const slot of missingSlots) {
      shape[slot] = slotSchemas[slot];
    }
    if (alertsToGenerate.length > 0) {
      shape.alerts = z
        .array(
          z.object({
            key: z.string(),
            title: z.string().min(3).max(70),
            message: z.string().min(8).max(200),
          }),
        )
        .max(alertsToGenerate.length);
    }

    const batchSchema = z.object(shape);
    const slotGuide = missingSlots.map((s) => `- ${SLOT_INSTRUCTIONS[s]}`).join('\n');
    const alertGuide =
      alertsToGenerate.length > 0
        ? `\nPROACTIVE ALERTS TO PHRASE IN PERSONALITY (return under "alerts" array keeping each exact "key"):\n${alertsToGenerate
            .map((h) => `- key="${h.key}" (${h.severity}): ${h.factualSummary}`)
            .join('\n')}`
        : '';

    const systemInstruction = buildAmbientSystemPrompt(ctx, ctx.behavior.hardshipSignals, missingSlots);
    const prompt = `Generate ONLY the requested JSON fields grounded in the user's real snapshot:\n${slotGuide}${alertGuide}`;

    const runBatch = async (): Promise<AmbientResponse> => {
      const gen = await generateJson({
        userId,
        endpoint: 'ambient_batch',
        tier: 'fast',
        temperature: 0.55,
        maxOutputTokens: Math.min(2048, 220 * (missingSlots.length + alertsToGenerate.length) + 200),
        signal,
        schema: batchSchema,
        systemInstruction,
        contents: prompt,
      });

      const upsertStmt = db.prepare(
        `INSERT INTO ai_ambient_insights (
          id, user_id, slot, personality, payload_json, data_fingerprint,
          dedup_hash, dismissed, cooldown_until, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, datetime('now'), datetime('now'))
        ON CONFLICT(user_id, slot, personality) DO UPDATE SET
          payload_json = excluded.payload_json,
          data_fingerprint = excluded.data_fingerprint,
          dedup_hash = excluded.dedup_hash,
          cooldown_until = excluded.cooldown_until,
          expires_at = excluded.expires_at,
          updated_at = datetime('now')`,
      );

      // Never publish a generation that raced a write or consent withdrawal.
      const latest = getAiUserSettings(userId);
      if (!latest.consentAccepted || !latest.ambientEnabled ||
          buildUserFinancialContext(userId,personality,false).dataFingerprint !== ctx.dataFingerprint) {
        return { slots: {}, alerts: [] };
      }
      if (gen.ok) {
        const rawData = gen.data as Record<string, unknown>;
        const data: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rawData)) {
          data[k] = k === 'alerts'
            ? sanitizeJsonStrings(v)
            : sanitizeJsonStrings(v, k as AmbientSlot);
        }
        const now = Date.now();

        for (const slot of missingSlots) {
          const payload = data[slot];
          if (
            slot === 'chat_welcome' &&
            payload &&
            typeof payload === 'object' &&
            typeof (payload as { welcomeMessage?: unknown }).welcomeMessage === 'string'
          ) {
            const cw = payload as { welcomeMessage: string };
            cw.welcomeMessage = cleanChatWelcomeMessage(cw.welcomeMessage, ctx.firstName);
          }
          // Dynamic amounts, scores and dates belong in deterministic UI fields.
          if (slot === 'financial_health_tip' && /\d|\b(?:perfect|hundred)\b/i.test(JSON.stringify(payload))) {
            const tip = payload as {description:string;focusAction:string};
            if (/\d|\b(?:perfect|hundred)\b/i.test(tip.description)) {
              if (/\d|\b(?:perfect|hundred)\b/i.test(tip.focusAction)) {
                slotsOut[slot] = {payload:null,cached:false,generatedAt:nowIso,expiresAt:nowIso,fallbackUsed:true,unavailableCode:'MODEL_ERROR'};
                continue;
              }
              tip.description = tip.focusAction;
            }
            tip.focusAction = tip.description;
          }
          const expiresAt = PERSISTED;
          const cooldownUntil = nowIso;
          const dedupHash = hashDedup(slot, ctx.dataFingerprint);

          upsertStmt.run(
            randomUUID(),
            userId,
            slot,
            personality,
            JSON.stringify(payload),
            revision(ctx,slot),
            dedupHash,
            cooldownUntil,
            expiresAt,
          );

          slotsOut[slot] = {
            payload,
            cached: false,
            generatedAt: new Date(now).toISOString(),
            expiresAt,
            fallbackUsed: false,
          };
        }

        const generatedAlerts = Array.isArray(data.alerts)
          ? (data.alerts as Array<{ key: string; title: string; message: string }>)
          : [];
        const byKey = new Map(generatedAlerts.map((a) => [a.key, a]));

        for (const h of alertsToGenerate) {
          const phrased = byKey.get(h.key);
          if (!phrased) continue;
          const alertSlot = `alert:${h.key}`;
          const dedupHash = hashDedup(alertSlot, h.key);
          const expiresAt = new Date(now + 12 * 60 * 60 * 1000).toISOString();
          const cooldownUntil = new Date(now + 4 * 60 * 60 * 1000).toISOString();

          const alertPayload: Omit<ProactiveAlert, 'id'> = {
            slot: alertSlot,
            severity: h.severity,
            title: phrased.title,
            message: phrased.message,
            emoji: h.emoji,
            actionHint: h.actionHint,
            createdAt: new Date(now).toISOString(),
          };

          const existingRow = db
            .prepare(
              'SELECT id FROM ai_ambient_insights WHERE user_id = ? AND slot = ? AND personality = ?',
            )
            .get(userId, alertSlot, personality) as { id: string } | undefined;
          const id = existingRow?.id ?? randomUUID();

          upsertStmt.run(
            id,
            userId,
            alertSlot,
            personality,
            JSON.stringify(alertPayload),
            hashDedup(alertSlot,h.factualSummary),
            dedupHash,
            cooldownUntil,
            expiresAt,
          );

          cachedAlerts.push({ id, ...alertPayload });
        }
      } else {
        // Honest unavailable response — NEVER fabricate fake Gemini insights
        for (const slot of missingSlots) {
          slotsOut[slot] = {
            payload: null,
            cached: false,
            generatedAt: nowIso,
            expiresAt: nowIso,
            fallbackUsed: true,
            unavailableCode: gen.code,
          };
        }
      }

      return {
        slots: slotsOut,
        alerts: cachedAlerts.slice(0, 4),
      };
    };

    const batchPromise = runBatch();
    inFlightAmbientBatches.set(dedupBatchKey, batchPromise);
    try {
      return await batchPromise;
    } finally {
      if (inFlightAmbientBatches.get(dedupBatchKey) === batchPromise) {
        inFlightAmbientBatches.delete(dedupBatchKey);
      }
    }
  }

  return {
    slots: slotsOut,
    alerts: cachedAlerts.slice(0, 4),
  };
}
