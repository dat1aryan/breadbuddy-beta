import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../db/database';
import {
  budgetWindow,
  cycleKey,
  day,
  entries,
  get as kvGet,
  goals,
  summary,
} from '../../ledger';
import { calendarDay, normalizeSubscription, type Subscription } from '../../recurrence';
import { settleSubscriptions, subscriptionKey } from '../../subscriptions';
import { CONSENT_VERSION, getAiRetentionDays } from '../config';
import { generateJson } from '../geminiClient';
import { normalizePersonality } from '../personalities';
import type {
  AiMemory,
  AiMemoryCategory,
  AiUserSettings,
  AiUserSettingsPatch,
  BehavioralProfile,
  Personality,
  UserFinancialContext,
} from '../types';
import { fenceUntrustedText, stripPii } from './safetyAgent';

// ---------------------------------------------------------------------------
// AI User Settings CRUD
// ---------------------------------------------------------------------------

interface SettingsRow {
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

function mapSettingsRow(row: SettingsRow): AiUserSettings {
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

const lastPrunedAtByUser = new Map<number, number>();
const LAZY_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export function maybePruneUserAiData(userId: number): void {
  const now = Date.now();
  const prev = lastPrunedAtByUser.get(userId) ?? 0;
  if (now - prev < LAZY_PRUNE_INTERVAL_MS) return;
  lastPrunedAtByUser.set(userId, now);
  try {
    pruneExpiredAiData(userId);
  } catch {
    // Non-fatal during read path
  }
}

export function getAiUserSettings(userId: number): AiUserSettings {
  maybePruneUserAiData(userId);
  const existing = db
    .prepare('SELECT * FROM ai_user_settings WHERE user_id = ?')
    .get(userId) as SettingsRow | undefined;

  if (existing) return mapSettingsRow(existing);

  const retentionDays = getAiRetentionDays();

  // Lazily create default settings row for existing user
  try {
    db.prepare(
      `INSERT OR IGNORE INTO ai_user_settings (user_id, consent_accepted, consent_version, retention_days)
       VALUES (?, 0, ?, ?)`,
    ).run(userId, CONSENT_VERSION, retentionDays);
  } catch {
    // If user doesn't exist yet in FK context, return in-memory defaults
  }

  const created = db
    .prepare('SELECT * FROM ai_user_settings WHERE user_id = ?')
    .get(userId) as SettingsRow | undefined;
  if (created) return mapSettingsRow(created);

  return {
    userId,
    consentAccepted: false,
    consentVersion: CONSENT_VERSION,
    consentAcceptedAt: null,
    memoryEnabled: true,
    ambientEnabled: true,
    voiceEnabled: true,
    retentionDays,
    preferredVoice: null,
    updatedAt: new Date().toISOString(),
  };
}

export function updateAiUserSettings(
  userId: number,
  patch: AiUserSettingsPatch,
): AiUserSettings {
  const current = getAiUserSettings(userId);
  const consentAccepted =
    patch.consentAccepted !== undefined ? patch.consentAccepted : current.consentAccepted;
  const consentAcceptedAt =
    patch.consentAccepted === true && !current.consentAcceptedAt
      ? new Date().toISOString()
      : patch.consentAccepted === false
        ? null
        : current.consentAcceptedAt;
  const memoryEnabled =
    patch.memoryEnabled !== undefined ? patch.memoryEnabled : current.memoryEnabled;
  const ambientEnabled =
    patch.ambientEnabled !== undefined ? patch.ambientEnabled : current.ambientEnabled;
  const voiceEnabled =
    patch.voiceEnabled !== undefined ? patch.voiceEnabled : current.voiceEnabled;
  const retentionDays = getAiRetentionDays();
  const preferredVoice =
    patch.preferredVoice !== undefined
      ? patch.preferredVoice && patch.preferredVoice.trim()
        ? patch.preferredVoice.trim().slice(0, 32)
        : null
      : current.preferredVoice;

  db.prepare(
    `INSERT INTO ai_user_settings (
      user_id, consent_accepted, consent_version, consent_accepted_at,
      memory_enabled, ambient_enabled, voice_enabled, retention_days, preferred_voice, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET
      consent_accepted = excluded.consent_accepted,
      consent_version = excluded.consent_version,
      consent_accepted_at = excluded.consent_accepted_at,
      memory_enabled = excluded.memory_enabled,
      ambient_enabled = excluded.ambient_enabled,
      voice_enabled = excluded.voice_enabled,
      retention_days = excluded.retention_days,
      preferred_voice = excluded.preferred_voice,
      updated_at = datetime('now')`,
  ).run(
    userId,
    consentAccepted ? 1 : 0,
    CONSENT_VERSION,
    consentAcceptedAt,
    memoryEnabled ? 1 : 0,
    ambientEnabled ? 1 : 0,
    voiceEnabled ? 1 : 0,
    retentionDays,
    preferredVoice,
  );

  return getAiUserSettings(userId);
}

// ---------------------------------------------------------------------------
// Persistent AI Memories CRUD & Privacy-Safe Extraction
// ---------------------------------------------------------------------------

interface MemoryRow {
  id: string;
  user_id: number;
  category: AiMemoryCategory;
  key: string;
  summary: string;
  confidence: number;
  source: 'inferred' | 'explicit' | 'system';
  last_reinforced_at: string;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapMemoryRow(row: MemoryRow): AiMemory {
  return {
    id: row.id,
    userId: row.user_id,
    category: row.category,
    key: row.key,
    summary: row.summary,
    confidence: row.confidence,
    source: row.source,
    lastReinforcedAt: row.last_reinforced_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const MEMORY_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'user', 'prefers', 'prefer',
  'like', 'likes', 'want', 'wants', 'saving', 'save', 'goal', 'goals', 'budget',
  'money', 'spending', 'spend', 'often', 'usually', 'always', 'never', 'really',
  'their', 'about', 'into', 'after', 'before', 'when', 'more', 'less', 'than',
  'they', 'them', 'has', 'have', 'are', 'was', 'were', 'not', 'but',
]);

function memoryTokens(text: string): Set<string> {
  const parts = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !MEMORY_STOPWORDS.has(tok));
  return new Set(parts);
}

function tokenOverlapRatio(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const tok of a) {
    if (b.has(tok)) shared++;
  }
  return shared / Math.min(a.size, b.size);
}

function tokenJaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const tok of a) {
    if (b.has(tok)) shared++;
  }
  const union = a.size + b.size - shared;
  return union > 0 ? shared / union : 0;
}

export function listMemories(userId: number, limit = 40): AiMemory[] {
  maybePruneUserAiData(userId);
  const rows = db
    .prepare(
      `SELECT * FROM ai_memories
       WHERE user_id = ?
         AND (expires_at IS NULL OR expires_at > datetime('now'))
       ORDER BY confidence DESC, last_reinforced_at DESC
       LIMIT ?`,
    )
    .all(userId, limit) as MemoryRow[];
  return rows.map(mapMemoryRow);
}

export function upsertMemory(
  userId: number,
  entry: {
    category: AiMemoryCategory;
    key: string;
    summary: string;
    confidence?: number;
    source?: 'inferred' | 'explicit' | 'system';
  },
): AiMemory {
  const retentionDays = getAiRetentionDays();
  const cleanKey = entry.key
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  const cleanSummary = stripPii(entry.summary).replace(/\s+/g, ' ').trim().slice(0, 220);
  const conf = Math.max(0.2, Math.min(1, entry.confidence ?? 0.78));
  const expiresAt = new Date(
    Date.now() + retentionDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  // 1. Exact (user_id, category, key) match
  let existing = db
    .prepare(
      'SELECT * FROM ai_memories WHERE user_id = ? AND category = ? AND key = ?',
    )
    .get(userId, entry.category, cleanKey) as MemoryRow | undefined;

  // 2. Semantic/key deduplication to prevent duplicate or contradictory facts
  if (!existing) {
    const newKeyTokens = memoryTokens(cleanKey);
    const newSummaryTokens = memoryTokens(cleanSummary);
    const candidates = db
      .prepare(
        `SELECT * FROM ai_memories
         WHERE user_id = ?
           AND (expires_at IS NULL OR expires_at > datetime('now'))`,
      )
      .all(userId) as MemoryRow[];

    let bestScore = 0;
    for (const cand of candidates) {
      const candKeyTokens = memoryTokens(cand.key);
      const candSummaryTokens = memoryTokens(cand.summary);
      const keyOverlap = tokenOverlapRatio(newKeyTokens, candKeyTokens);
      const summarySim = tokenJaccardSimilarity(newSummaryTokens, candSummaryTokens);
      const sameCategory = cand.category === entry.category;

      const isDuplicateOrUpdate = sameCategory
        ? keyOverlap >= 0.5 || summarySim >= 0.55
        : keyOverlap >= 0.75 || (keyOverlap >= 0.5 && summarySim >= 0.4);

      if (isDuplicateOrUpdate) {
        const score = Math.max(keyOverlap, summarySim) + (sameCategory ? 0.1 : 0);
        if (score > bestScore) {
          bestScore = score;
          existing = cand;
        }
      }
    }
  }

  if (existing) {
    const boostedConf = Math.min(1, Math.max(existing.confidence, conf) + 0.05);
    db.prepare(
      `UPDATE ai_memories
       SET summary = ?, confidence = ?, source = ?, last_reinforced_at = datetime('now'),
           expires_at = ?, updated_at = datetime('now')
       WHERE id = ? AND user_id = ?`,
    ).run(cleanSummary, boostedConf, entry.source ?? existing.source, expiresAt, existing.id, userId);

    const updated = db
      .prepare('SELECT * FROM ai_memories WHERE id = ? AND user_id = ?')
      .get(existing.id, userId) as MemoryRow;
    return mapMemoryRow(updated);
  }

  const id = randomUUID();
  db.prepare(
    `INSERT INTO ai_memories (
      id, user_id, category, key, summary, confidence, source,
      last_reinforced_at, expires_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, datetime('now'), datetime('now'))`,
  ).run(
    id,
    userId,
    entry.category,
    cleanKey || `mem_${id.slice(0, 8)}`,
    cleanSummary,
    conf,
    entry.source ?? 'inferred',
    expiresAt,
  );

  // Cap stored memories per user to 50 highest-confidence / freshest items
  db.prepare(
    `DELETE FROM ai_memories
     WHERE user_id = ?
       AND id NOT IN (
         SELECT id FROM ai_memories
         WHERE user_id = ?
         ORDER BY confidence DESC, last_reinforced_at DESC
         LIMIT 50
       )`,
  ).run(userId, userId);

  const inserted = db
    .prepare('SELECT * FROM ai_memories WHERE id = ? AND user_id = ?')
    .get(id, userId) as MemoryRow;
  return mapMemoryRow(inserted);
}

export function deleteMemory(userId: number, memoryId: string): boolean {
  const res = db
    .prepare('DELETE FROM ai_memories WHERE id = ? AND user_id = ?')
    .run(memoryId, userId);
  return res.changes > 0;
}

export function clearMemories(userId: number): number {
  const res = db.prepare('DELETE FROM ai_memories WHERE user_id = ?').run(userId);
  return res.changes;
}

export function pruneExpiredAiData(userId: number): {
  memoriesDeleted: number;
  conversationsDeleted: number;
} {
  const retentionDays = getAiRetentionDays();
  const cutoff = `-${retentionDays} days`;

  // Strictly AI-only tables — NEVER touch users, transactions, goals, budgets, or subscriptions.
  const memRes = db
    .prepare(
      `DELETE FROM ai_memories
       WHERE user_id = ?
         AND ((expires_at IS NOT NULL AND expires_at <= datetime('now'))
              OR updated_at < datetime('now', ?))`,
    )
    .run(userId, cutoff);

  const convRes = db
    .prepare(
      `DELETE FROM ai_conversations
       WHERE user_id = ? AND updated_at < datetime('now', ?)`,
    )
    .run(userId, cutoff);

  db.prepare(
    `DELETE FROM ai_ambient_insights
     WHERE user_id = ? AND expires_at < datetime('now', '-2 days')`,
  ).run(userId);

  db.prepare(
    `DELETE FROM ai_pending_actions
     WHERE user_id = ? AND status != 'pending' AND created_at < datetime('now', ?)`,
  ).run(userId, cutoff);

  return {
    memoriesDeleted: memRes.changes,
    conversationsDeleted: convRes.changes,
  };
}

/**
 * Global scheduled cleanup across all accounts for the fixed AI_DATA_RETENTION_DAYS policy.
 * Deletes ONLY expired AI data; financial records are never touched.
 */
export function pruneAllExpiredAiData(): {
  memoriesDeleted: number;
  conversationsDeleted: number;
  ambientDeleted: number;
  actionsDeleted: number;
} {
  const retentionDays = getAiRetentionDays();
  const cutoff = `-${retentionDays} days`;

  const memRes = db
    .prepare(
      `DELETE FROM ai_memories
       WHERE (expires_at IS NOT NULL AND expires_at <= datetime('now'))
          OR updated_at < datetime('now', ?)`,
    )
    .run(cutoff);

  const convRes = db
    .prepare(
      `DELETE FROM ai_conversations
       WHERE updated_at < datetime('now', ?)`,
    )
    .run(cutoff);

  const ambientRes = db
    .prepare(
      `DELETE FROM ai_ambient_insights
       WHERE expires_at < datetime('now', '-2 days')`,
    )
    .run();

  const actionsRes = db
    .prepare(
      `DELETE FROM ai_pending_actions
       WHERE status != 'pending' AND created_at < datetime('now', ?)`,
    )
    .run(cutoff);

  return {
    memoriesDeleted: memRes.changes,
    conversationsDeleted: convRes.changes,
    ambientDeleted: ambientRes.changes,
    actionsDeleted: actionsRes.changes,
  };
}

const memoryExtractionSchema = z.object({
  memories: z
    .array(
      z.object({
        category: z.enum(['habit', 'goal_context', 'preference', 'pattern', 'trigger', 'fact']),
        key: z.string().min(2).max(60),
        summary: z.string().min(5).max(180),
        confidence: z.number().min(0.4).max(1),
      }),
    )
    .max(3),
});

/**
 * Privacy-safe background memory extractor.
 * Only extracts durable budgeting preferences, habits, goals, and triggers —
 * NEVER stores PII (emails, phone numbers, legal names, passwords, account numbers).
 */
export async function extractAndUpsertMemories(
  userId: number,
  userText: string,
  assistantText: string,
  signal?: AbortSignal,
): Promise<AiMemory[]> {
  const settings = getAiUserSettings(userId);
  if (!settings.consentAccepted || !settings.memoryEnabled) return [];
  if (userText.trim().length < 14) return [];

  const sanitizedUser = stripPii(userText).slice(0, 600);
  const sanitizedAssistant = stripPii(assistantText).slice(0, 400);
  const existingMemories = listMemories(userId, 20);
  const existingBlock =
    existingMemories.length > 0
      ? `\nEXISTING MEMORIES (reuse the EXACT same category and key to update or correct an existing fact — NEVER create duplicates or contradictions):\n${existingMemories
          .map((m) => `- ${m.category}:${m.key} => ${fenceUntrustedText(m.summary, 120)}`)
          .join('\n')}`
      : '';

  const res = await generateJson({
    userId,
    endpoint: 'memory_extract',
    tier: 'fast',
    temperature: 0.1,
    maxOutputTokens: 280,
    signal,
    schema: memoryExtractionSchema,
    systemInstruction: `Extract ONLY durable, non-sensitive personal finance memories from the user's message (habits, recurring triggers, savings priorities, budgeting preferences, financial goals).
STRICT PRIVACY RULES:
- NEVER store emails, phone numbers, legal full names, addresses, bank/card/UPI numbers, passwords, or secrets.
- Return an empty array [] if there is nothing genuinely durable and useful to remember (e.g., greetings or one-off balance checks).
- Reuse an existing category and key if the user is updating or correcting a previously saved fact.
- Use concise snake_case keys (e.g., "weekend_delivery_trigger", "saving_for_laptop", "prefers_short_replies").${existingBlock}`,
    contents: `User message: ${fenceUntrustedText(sanitizedUser, 600)}\nAssistant reply: ${fenceUntrustedText(sanitizedAssistant, 400)}`,
  });

  if (!res.ok || res.data.memories.length === 0) return [];

  const saved: AiMemory[] = [];
  for (const item of res.data.memories) {
    if (!item.key.trim() || !item.summary.trim()) continue;
    saved.push(
      upsertMemory(userId, {
        category: item.category,
        key: item.key,
        summary: item.summary,
        confidence: item.confidence,
        source: 'inferred',
      }),
    );
  }
  return saved;
}

// ---------------------------------------------------------------------------
// Authorized Financial Context & Behavioral Profiling
// ---------------------------------------------------------------------------

function parseKvJson<T>(userId: number, key: string, fallback: T): T {
  const raw = kvGet(userId, key)?.value;
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function monthlyEquivalent(sub: Subscription): number {
  const amt = Number(sub.amount || sub.cost || 0);
  if (!Number.isFinite(amt) || amt <= 0) return 0;
  switch (sub.frequency) {
    case 'weekly':
      return (amt * 52) / 12;
    case 'every_2_weeks':
      return (amt * 26) / 12;
    case 'monthly':
      return amt;
    case 'every_2_months':
      return amt / 2;
    case 'quarterly':
      return amt / 3;
    case 'every_6_months':
      return amt / 6;
    case 'yearly':
      return amt / 12;
    case 'custom': {
      const iv = Math.max(1, Number(sub.interval || 1));
      return sub.intervalType === 'days' ? (amt * 30) / iv : amt / iv;
    }
    default:
      return amt;
  }
}

function daysBetween(fromYmd: string, toYmd: string): number {
  const a = Date.parse(fromYmd + 'T00:00:00Z');
  const b = Date.parse(toYmd + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.round((b - a) / 86_400_000);
}

export function buildUserFinancialContext(
  userId: number,
  overridePersonality?: Personality,
  includeMemories = true,
): UserFinancialContext {
  maybePruneUserAiData(userId);
  // Ensure due subscriptions are settled into the ledger before reading
  try {
    settleSubscriptions.immediate(userId);
  } catch {
    // Non-fatal if user has no subscriptions
  }

  const userRow = db
    .prepare('SELECT id, name, monthly_allowance, currency, vibe FROM users WHERE id = ?')
    .get(userId) as
    | { id: number; name: string; monthly_allowance: number; currency: string; vibe: string }
    | undefined;

  if (!userRow) {
    throw new Error(`User ${userId} not found`);
  }

  // Data minimization: expose ONLY first name to the model, never full legal name or email
  const firstName =
    stripPii(userRow.name || 'Friend')
      .trim()
      .split(/\s+/)[0]
      ?.slice(0, 32) || 'Friend';

  const prefs = parseKvJson<{ aiBroPersonality?: string }>(
    userId,
    `breadbuddy_prefs_${userId}`,
    {},
  );
  const personality = normalizePersonality(overridePersonality ?? prefs.aiBroPersonality);

  const profileData = parseKvJson<{
    primaryGoal?: string;
    favoriteGoal?: string;
    country?: string;
  }>(userId, `breadbuddy_profile_${userId}`, {});

  const sum = summary(userId);
  const allEntries = entries(userId);
  const allGoals = goals(userId);

  const rawSubs = parseKvJson<Partial<Subscription>[]>(userId, subscriptionKey(userId), []);
  const subs = Array.isArray(rawSubs) ? rawSubs.map((s) => normalizeSubscription(s)) : [];

  const cycleStart = kvGet(userId, cycleKey(userId))?.value;
  const now = new Date();
  const todayStr = day(now);
  let remainingDays: number;
  let elapsedDays: number;

  if (cycleStart && Number.isFinite(Date.parse(cycleStart))) {
    const win = budgetWindow(cycleStart, now);
    remainingDays = Math.max(1, win.remaining);
    elapsedDays = Math.max(1, 30 - remainingDays + 1);
  } else {
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    remainingDays = Math.max(1, daysInMonth - now.getDate() + 1);
    elapsedDays = Math.max(1, now.getDate());
  }

  const income = Math.round((sum.remaining + sum.spent - sum.allowance) * 100) / 100;
  const totalBudget = Math.max(0, sum.allowance + income);
  const budgetPctUsed =
    totalBudget > 0 ? Math.round((sum.spent / totalBudget) * 1000) / 10 : sum.spent > 0 ? 100 : 0;
  const safeSpendDaily = Math.max(0, Math.floor(sum.remaining / remainingDays));
  const dailyBurnAvg = sum.spent / elapsedDays;
  const projectedMonthEndSpend =
    Math.round((sum.spent + dailyBurnAvg * Math.max(0, remainingDays - 1)) * 100) / 100;
  const daysUntilZero =
    dailyBurnAvg > 0 && sum.remaining > 0 ? Math.floor(sum.remaining / dailyBurnAvg) : null;

  // Weekend vs weekday and 7d vs prev-7d trends across last 30 days
  const expenses = allEntries.filter((t) => t.type === 'expense');
  const weekendByDay = new Map<string, number>();
  const weekdayByDay = new Map<string, number>();
  let recent7dSpend = 0;
  let prev7dSpend = 0;

  for (const tx of expenses) {
    const ageDays = daysBetween(tx.date, todayStr);
    if (ageDays >= 0 && ageDays < 7) recent7dSpend += tx.amount;
    else if (ageDays >= 7 && ageDays < 14) prev7dSpend += tx.amount;

    if (ageDays >= 0 && ageDays <= 30) {
      const dow = new Date(tx.date + 'T12:00:00Z').getUTCDay();
      if (dow === 0 || dow === 6) {
        weekendByDay.set(tx.date, (weekendByDay.get(tx.date) ?? 0) + tx.amount);
      } else {
        weekdayByDay.set(tx.date, (weekdayByDay.get(tx.date) ?? 0) + tx.amount);
      }
    }
  }

  const weekendAvgSpend =
    weekendByDay.size > 0
      ? Math.round(
          ([...weekendByDay.values()].reduce((a, b) => a + b, 0) / weekendByDay.size) * 100,
        ) / 100
      : 0;
  const weekdayAvgSpend =
    weekdayByDay.size > 0
      ? Math.round(
          ([...weekdayByDay.values()].reduce((a, b) => a + b, 0) / weekdayByDay.size) * 100,
        ) / 100
      : 0;
  const weekendSpikeRatio =
    weekdayAvgSpend > 0 ? Math.round((weekendAvgSpend / weekdayAvgSpend) * 100) / 100 : 1;
  const spendTrendPct =
    prev7dSpend > 0
      ? Math.round(((recent7dSpend - prev7dSpend) / prev7dSpend) * 1000) / 10
      : recent7dSpend > 0
        ? 100
        : 0;

  // Subscriptions
  const activeSubs = subs.filter((s) => s.status === 'active');
  const monthlySubscriptionsTotal =
    Math.round(activeSubs.reduce((acc, s) => acc + monthlyEquivalent(s), 0) * 100) / 100;
  const calToday = calendarDay(now);
  const upcomingRenewals = activeSubs
    .map((s) => ({
      name: stripPii(s.name).slice(0, 60),
      amount: s.amount,
      nextDueDate: s.nextDueDate,
      daysUntil: daysBetween(calToday, s.nextDueDate),
    }))
    .filter((r) => r.daysUntil >= 0 && r.daysUntil <= 14)
    .sort((a, b) => a.daysUntil - b.daysUntil)
    .slice(0, 6);

  // Goals
  const activeGoals = allGoals.filter((g) => !g.archived);
  const totalGoalSaved =
    Math.round(activeGoals.reduce((acc, g) => acc + g.current_amount, 0) * 100) / 100;
  const totalGoalTarget =
    Math.round(activeGoals.reduce((acc, g) => acc + g.target_amount, 0) * 100) / 100;
  const goalsSummary = activeGoals.slice(0, 8).map((g) => ({
    id: g.id,
    title: stripPii(g.title).slice(0, 80),
    current: g.current_amount,
    target: g.target_amount,
    pct: g.target_amount > 0 ? Math.min(100, Math.round((g.current_amount / g.target_amount) * 100)) : 0,
    targetDate: g.target_date,
  }));

  // Gamification
  const xpObj = parseKvJson<{ totalXp?: number; level?: number; currentLevelXp?: number; xp?: number }>(userId, `breadbuddy_xp_${userId}`, {});
  const levelRaw = kvGet(userId, `breadbuddy_level_${userId}`)?.value;
  const level = Math.max(1, Number(xpObj.level) || Number.parseInt(levelRaw || '1', 10) || 1);
  const streakObj = parseKvJson<{ currentStreak?: number; longestStreak?: number }>(
    userId,
    `breadbuddy_streak_${userId}`,
    {},
  );
  const achievements = parseKvJson<Array<{ unlocked?: boolean }>>(
    userId,
    `breadbuddy_achievements_${userId}`,
    [],
  );
  const achievementsUnlocked = Array.isArray(achievements)
    ? achievements.filter((a) => a && a.unlocked).length
    : 0;

  const financialHealthScore = sum.allowance > 0
    ? Math.max(0, Math.min(100, Math.round(100 - 100 * sum.spent / sum.allowance)))
    : 0;

  const hardshipSignals =
    (totalBudget > 0 && sum.remaining <= 0) ||
    (totalBudget > 0 && budgetPctUsed >= 95 && remainingDays >= 5);

  const topCategories = sum.byCategory.slice(0, 6).map((c) => ({
    category: c.category,
    total: c.total,
    pct: sum.spent > 0 ? Math.round((c.total / sum.spent) * 1000) / 10 : 0,
    count: c.count,
    emoji: c.emoji,
  }));

  const recentTransactions = [...allEntries]
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, 12)
    .map((t) => ({
      id: t.id,
      type: t.type,
      amount: t.amount,
      category: t.category,
      title: stripPii(t.title || t.category).slice(0, 80),
      date: t.date,
    }));

  const settings = getAiUserSettings(userId);
  const memories = includeMemories && settings.memoryEnabled ? listMemories(userId, 20) : [];

  const behavior: BehavioralProfile = {
    month: sum.month,
    currency: sum.currency,
    allowance: sum.allowance,
    spent: sum.spent,
    remaining: sum.remaining,
    income: Math.round(income * 100) / 100,
    budgetPctUsed,
    remainingDays,
    safeSpendDaily,
    projectedMonthEndSpend,
    daysUntilZero,
    topCategories,
    weekendAvgSpend,
    weekdayAvgSpend,
    weekendSpikeRatio,
    recent7dSpend: Math.round(recent7dSpend * 100) / 100,
    prev7dSpend: Math.round(prev7dSpend * 100) / 100,
    spendTrendPct,
    activeSubscriptionsCount: activeSubs.length,
    monthlySubscriptionsTotal,
    upcomingRenewals,
    activeGoalsCount: activeGoals.length,
    totalGoalSaved,
    totalGoalTarget,
    goalsSummary,
    streakDays: streakObj.currentStreak ?? 0,
    longestStreak: streakObj.longestStreak ?? 0,
    level,
    currentLevelXp: Number(xpObj.currentLevelXp ?? xpObj.xp) || 0,
    totalXp: xpObj.totalXp ?? 0,
    achievementsUnlocked,
    transactionCount: allEntries.length,
    financialHealthScore,
    hardshipSignals,
  };

  // Domain revisions are independent of wall time, XP and record serialization order.
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const domains = {
    budget: hash([sum.currency, sum.allowance, sum.remaining, sum.spent,
      cycleStart ? budgetWindow(cycleStart, now).start : sum.month]),
    ledger: hash(allEntries.map(t => [t.id,t.date,t.type,t.amount,t.category,t.title,t.created_at]).sort()),
    goals: hash(activeGoals.map(g => [g.id,g.title,g.current_amount,g.target_amount,g.target_date]).sort()),
    bills: hash(activeSubs.map(s => [s.id,s.name,s.amount,s.frequency,s.nextDueDate]).sort()),
    profile: hash([firstName,profileData.primaryGoal]),
  };
  const dataFingerprint = hash(domains);

  const activeSubscriptions = activeSubs.slice(0, 12).map((s) => ({
    id: s.id,
    name: stripPii(s.name).slice(0, 60),
    amount: s.amount,
    frequency: s.frequency,
    status: s.status,
    nextDueDate: s.nextDueDate,
  }));

  return {
    userId,
    firstName,
    personality,
    vibe: userRow.vibe || 'toast',
    currency: userRow.currency || '₹',
    profileSummary: {
      primaryGoal: profileData.primaryGoal ? stripPii(profileData.primaryGoal).slice(0, 100) : undefined,
      favoriteGoal: profileData.favoriteGoal ? stripPii(profileData.favoriteGoal).slice(0, 100) : undefined,
      country: profileData.country ? stripPii(profileData.country).slice(0, 50) : undefined,
    },
    behavior,
    recentTransactions,
    activeSubscriptions,
    memories,
    domains,
    dataFingerprint,
  };
}

/**
 * Renders an anonymized, <user_data>-fenced financial snapshot for Gemini prompts.
 */
export function formatFinancialContextForPrompt(ctx: UserFinancialContext): string {
  const b = ctx.behavior;
  const cur = b.currency;
  const catLines =
    b.topCategories.length > 0
      ? b.topCategories
          .map((c) => `  - ${c.category}: ${cur}${c.total.toFixed(2)} (${c.pct}%, ${c.count} tx)`)
          .join('\n')
      : '  - None recorded this cycle yet.';

  const goalLines =
    b.goalsSummary.length > 0
      ? b.goalsSummary
          .map(
            (g) =>
              `  - [id:${g.id}] ${fenceUntrustedText(g.title, 60)}: ${cur}${g.current.toFixed(2)} / ${cur}${g.target.toFixed(2)} (${g.pct}%)${g.targetDate ? ` target ${g.targetDate}` : ''}`,
          )
          .join('\n')
      : '  - No active savings goals yet.';

  const subscriptionLines =
    ctx.activeSubscriptions && ctx.activeSubscriptions.length > 0
      ? ctx.activeSubscriptions
          .map(
            (s) =>
              `  - [id:${s.id}] ${fenceUntrustedText(s.name, 50)}: ${cur}${s.amount.toFixed(2)} (${s.frequency}, ${s.status}, next ${s.nextDueDate})`,
          )
          .join('\n')
      : '  - No active subscriptions.';

  const renewalLines =
    b.upcomingRenewals.length > 0
      ? b.upcomingRenewals
          .map(
            (r) =>
              `  - ${fenceUntrustedText(r.name, 50)}: ${cur}${r.amount.toFixed(2)} due ${r.nextDueDate} (in ${r.daysUntil}d)`,
          )
          .join('\n')
      : '  - None due in the next 14 days.';

  const recentLines =
    ctx.recentTransactions.length > 0
      ? ctx.recentTransactions
          .slice(0, 8)
          .map(
            (t) =>
              `  - [id:${t.id}] [${t.date}] ${t.type} ${cur}${t.amount.toFixed(2)} (${t.category}) ${fenceUntrustedText(t.title, 60)}`,
          )
          .join('\n')
      : '  - No transactions yet.';

  const memLines =
    ctx.memories.length > 0
      ? ctx.memories
          .slice(0, 10)
          .map((m) => `  - (${m.category}) ${fenceUntrustedText(m.summary, 140)}`)
          .join('\n')
      : '  - None saved yet.';

  return `AUTHORITATIVE FINANCIAL SNAPSHOT (User first name: ${fenceUntrustedText(ctx.firstName, 32)}, Period: ${b.month}):
- Currency: ${cur}
- Monthly Allowance: ${cur}${b.allowance.toFixed(2)} | Extra Income: ${cur}${b.income.toFixed(2)}
- Spent this cycle: ${cur}${b.spent.toFixed(2)} (${b.budgetPctUsed}% of budget)
- Remaining balance: ${cur}${b.remaining.toFixed(2)}
- Days remaining in cycle: ${b.remainingDays} | Today's Safe Spend: ${cur}${b.safeSpendDaily.toFixed(2)}/day
- Projected cycle-end spend: ${cur}${b.projectedMonthEndSpend.toFixed(2)}${b.daysUntilZero !== null ? ` | Est. days until zero at current burn: ${b.daysUntilZero}` : ''}
- Last 7d spend: ${cur}${b.recent7dSpend.toFixed(2)} vs prior 7d: ${cur}${b.prev7dSpend.toFixed(2)} (${b.spendTrendPct >= 0 ? '+' : ''}${b.spendTrendPct}%)
- Weekend daily avg: ${cur}${b.weekendAvgSpend.toFixed(2)} vs Weekday avg: ${cur}${b.weekdayAvgSpend.toFixed(2)} (${b.weekendSpikeRatio}x)
- Active subscriptions: ${b.activeSubscriptionsCount} (~${cur}${b.monthlySubscriptionsTotal.toFixed(2)}/mo)
- Level ranks by minimum level: 1 Bread Beginner, 5 Dough Explorer, 10 Toast Tactician, 20 Crust Commander, 35 Bakery Boss, 50 Bread Legend.
- Streak ranks by minimum consecutive days: 3 Spark, 7 On Fire, 14 Unstoppable, 30 Iron Will, 100 Century Legend.
- Current level progress: ${b.currentLevelXp ?? 0}/${b.level * 100} XP. Next level needs ${Math.max(0,b.level * 100 - (b.currentLevelXp ?? 0))} more XP. Distinguish next level from next rank.
- Gamification: Level ${b.level} (${b.totalXp} XP), Streak ${b.streakDays}d (best ${b.longestStreak}d), ${b.achievementsUnlocked} achievements, Health Score ${b.financialHealthScore}/100

TOP SPENDING CATEGORIES:
${catLines}

ACTIVE SAVINGS GOALS:
${goalLines}

ACTIVE SUBSCRIPTIONS:
${subscriptionLines}

UPCOMING RENEWALS (14 DAYS):
${renewalLines}

RECENT TRANSACTIONS:
${recentLines}

USER MEMORIES (background preferences/habits):
${memLines}`;
}
