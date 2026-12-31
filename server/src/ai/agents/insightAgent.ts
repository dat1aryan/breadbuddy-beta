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
    text: z.string().min(8).max(260),
    emoji: z.string().min(1).max(8),
    tone: z.enum(['positive', 'caution', 'roast', 'supportive']),
  }),
  daily_motivation: z.object({
    quote: z.string().min(8).max(220),
    tag: z.string().min(2).max(40),
    emoji: z.string().min(1).max(8),
  }),
  dashboard_greeting: z.object({
    greeting: z.string().min(4).max(110),
    subline: z.string().min(6).max(160),
  }),
  money_story: z.object({
    points: z
      .array(
        z.object({
          emoji: z.string().min(1).max(8),
          text: z.string().min(8).max(180),
        }),
      )
      .min(2)
      .max(3),
  }),
  financial_health_tip: z.object({
    description: z.string().min(10).max(220),
    focusAction: z.string().min(6).max(140),
  }),
  safe_spend_nudge: z.object({
    nudge: z.string().min(8).max(180),
    emoji: z.string().min(1).max(8),
  }),
  daily_brief: z.object({
    tagline: z.string().min(6).max(120),
    forecastDesc: z.string().min(10).max(220),
    reflection: z.string().min(10).max(240),
    signOff: z.string().min(4).max(100),
  }),
  budget_status: z.object({
    headline: z.string().min(4).max(80),
    detail: z.string().min(8).max(110),
    status: z.enum(['chill', 'watch', 'alert']),
  }),
  financial_intelligence: z.object({
    insights: z
      .array(
        z.object({
          title: z.string().min(3).max(70),
          detail: z.string().min(8).max(180),
          emoji: z.string().min(1).max(8),
        }),
      )
      .min(1)
      .max(3),
    patterns: z
      .array(
        z.object({
          label: z.string().min(3).max(60),
          detail: z.string().min(8).max(160),
        }),
      )
      .min(1)
      .max(3),
  }),
  chat_welcome: z.object({
    welcomeMessage: z.string().min(10).max(320),
    suggestedPrompts: z.array(z.string().min(4).max(90)).min(3).max(5),
  }),
  goal_coach: z.object({
    headline: z.string().min(4).max(90),
    tip: z.string().min(8).max(220),
    nextStep: z.string().min(6).max(140),
  }),
};

const SLOT_TTL_MS: Record<AmbientSlot, number> = {
  daily_brief: 18 * 60 * 60 * 1000,
  daily_motivation: 12 * 60 * 60 * 1000,
  dashboard_greeting: 4 * 60 * 60 * 1000,
  companion_insight: 60 * 60 * 1000,
  money_story: 60 * 60 * 1000,
  financial_health_tip: 60 * 60 * 1000,
  safe_spend_nudge: 60 * 60 * 1000,
  budget_status: 45 * 60 * 1000,
  financial_intelligence: 60 * 60 * 1000,
  chat_welcome: 2 * 60 * 60 * 1000,
  goal_coach: 60 * 60 * 1000,
};

const SLOT_INSTRUCTIONS: Record<AmbientSlot, string> = {
  companion_insight:
    'companion_insight: { text, emoji, tone } — 1-2 punchy sentences reacting to their live spend pace, top category, or remaining balance.',
  daily_motivation:
    'daily_motivation: { quote, tag, emoji } — A fresh, non-cliche daily money motivation tailored to their current streak/goals/budget.',
  dashboard_greeting:
    'dashboard_greeting: { greeting, subline } — Personalized short greeting using first name + crisp subline about today\'s budget vibe.',
  money_story:
    'money_story: { points: [{ emoji, text }, ...] } — Exactly 3 bite-sized bullet points narrating their real spending story this cycle.',
  financial_health_tip:
    'financial_health_tip: { description, focusAction } — Explain what is driving their current financial health score and give 1 specific next action.',
  safe_spend_nudge:
    'safe_spend_nudge: { nudge, emoji } — Short smart tip referencing their exact daily safe spend and remaining days.',
  daily_brief:
    'daily_brief: { tagline, forecastDesc, reflection, signOff } — Morning/daily check-in brief reflecting real balance, pace, and streak.',
  budget_status:
    'budget_status: { headline, detail, status } — Ultra-short one-liner for a compact budget banner (headline: 4-8 words, max 60 chars; detail: 1 crisp short sentence, max 72 chars — never multi-sentence).',
  financial_intelligence:
    'financial_intelligence: { insights: [{ title, detail, emoji }], patterns: [{ label, detail }] } — 2-3 sharp insights + 2 behavioral spending patterns (weekend spike, 7d trend, category share, renewals).',
  chat_welcome:
    'chat_welcome: { welcomeMessage, suggestedPrompts } — Personalized AI Bro chat opener + 4 specific, high-utility suggested prompts grounded in their actual categories/goals/subs.',
  goal_coach:
    'goal_coach: { headline, tip, nextStep } — Actionable savings goal encouragement referencing their actual active goals (or inviting them to create one if none exist).',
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
      factualSummary: `Spent ${cur}${b.spent.toFixed(0)} of ${cur}${(b.allowance + b.income).toFixed(0)} (${b.budgetPctUsed}%) with ${b.remainingDays} days left (safe daily spend ${cur}${b.safeSpendDaily.toFixed(0)}).`,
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

function sanitizeJsonStrings<T>(val: T): T {
  if (typeof val === 'string') {
    return redactOutputSecrets(val) as unknown as T;
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeJsonStrings(item)) as unknown as T;
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = sanitizeJsonStrings(v);
    }
    return out as T;
  }
  return val;
}

export function invalidateUserAmbient(userId: number): void {
  // Expire cached UI slots immediately so next request reflects fresh ledger data,
  // while preserving dismissed proactive alert rows (`slot LIKE 'alert:%'`)
  db.prepare(
    `UPDATE ai_ambient_insights
     SET expires_at = datetime('now', '-1 second'), updated_at = datetime('now')
     WHERE user_id = ? AND slot NOT LIKE 'alert:%'`,
  ).run(userId);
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
  force = false,
  signal?: AbortSignal,
): Promise<AmbientResponse> {
  const settings = getAiUserSettings(userId);
  const ctx = buildUserFinancialContext(
    userId,
    requestedPersonality ? normalizePersonality(requestedPersonality) : undefined,
    true,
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
  if (!force) {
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
    force,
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
  force: boolean,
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
      !force &&
      row &&
      row.data_fingerprint === ctx.dataFingerprint &&
      Date.parse(row.expires_at) > Date.now();

    if (isFresh && row) {
      try {
        slotsOut[slot] = {
          payload: JSON.parse(row.payload_json),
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

    if (existing && !force && Date.parse(existing.expires_at) > Date.now()) {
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
  if (missingSlots.length > 0 || alertsToGenerate.length > 0) {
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

    const systemInstruction = buildAmbientSystemPrompt(ctx, ctx.behavior.hardshipSignals);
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

      if (gen.ok) {
        const data = sanitizeJsonStrings(gen.data) as Record<string, unknown>;
        const now = Date.now();

        for (const slot of missingSlots) {
          const payload = data[slot];
          const ttl = SLOT_TTL_MS[slot] ?? 60 * 60 * 1000;
          const expiresAt = new Date(now + ttl).toISOString();
          const cooldownUntil = new Date(now + Math.min(ttl, 15 * 60 * 1000)).toISOString();
          const dedupHash = hashDedup(slot, ctx.dataFingerprint);

          upsertStmt.run(
            randomUUID(),
            userId,
            slot,
            personality,
            JSON.stringify(payload),
            ctx.dataFingerprint,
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
            ctx.dataFingerprint,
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
