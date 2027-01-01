import { Type, type FunctionDeclaration, type Schema } from '@google/genai';
import { z } from 'zod';
import { db } from '../db/database';
import {
  budgetWindow,
  cents,
  cycleKey,
  day,
  entries,
  get,
  goalKey,
  goals,
  ledgerKey,
  money,
  newExpense,
  positiveMoney,
  profile,
  put,
  summary,
  validValue,
  type Entry,
  type Goal,
} from '../ledger';
import {
  calendarDay,
  nextOnOrAfter,
  normalizeSubscription,
  renew,
  validDay,
  validSubscription,
  type Subscription,
} from '../recurrence';
import { settleSubscriptions, subscriptionKey } from '../subscriptions';
import type {
  AiMemory,
  MutationHint,
  Personality,
  RiskLevel,
  ToolDefinition,
} from './types';

// ── Shared helpers & schemas ──────────────────────────────────────────

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const SUPPORTED_CURRENCIES = ['₹', '$', '€', '£', '¥', '₩'] as const;
const SUB_FREQUENCIES = [
  'weekly',
  'every_2_weeks',
  'monthly',
  'every_2_months',
  'quarterly',
  'every_6_months',
  'yearly',
  'custom',
] as const;
const SUB_STATUSES = ['active', 'paused', 'cancelled', 'archived'] as const;
const PERSONALITIES = ['bestie', 'professional', 'coach', 'calm'] as const;

const CATEGORY_EMOJIS: Record<string, string> = {
  food: '🍕',
  transport: '🛺',
  shopping: '👟',
  entertainment: '🎉',
  bills: '📺',
  healthcare: '🏥',
  education: '📚',
  salary: '💸',
  parents: '🏠',
  freelance: '💻',
  investment: '📈',
  savings: '🎯',
  miscellaneous: '✨',
  sustenance: '🍱',
  munchies: '🍕',
  vibes: '🎉',
  drip: '👟',
  commute: '🛺',
  subs: '📺',
  academia: '📚',
  oops: '🫠',
  other: '✨',
};

const monthSchema = z
  .string()
  .trim()
  .regex(MONTH_RE, 'Month must be in YYYY-MM format');

const dateSchema = z
  .string()
  .trim()
  .refine((v) => validDay(v), 'Date must be a valid YYYY-MM-DD calendar date');

const nullableDateSchema = z
  .union([dateSchema, z.null()])
  .optional();

function lookupStoredCategoryEmoji(userId: number, category: string): string | undefined {
  const key = category.trim().toLowerCase();
  if (!key) return undefined;
  const raw = get(userId, `breadbuddy_categories_${userId}`)?.value;
  if (!raw) return undefined;
  const parsed = safeJsonParse<Array<{ value?: string; label?: string; emoji?: string }>>(raw, []);
  if (!Array.isArray(parsed)) return undefined;
  const match = parsed.find(
    (c) =>
      c &&
      typeof c === 'object' &&
      ((typeof c.value === 'string' && c.value.trim().toLowerCase() === key) ||
        (typeof c.label === 'string' && c.label.trim().toLowerCase() === key)),
  );
  return typeof match?.emoji === 'string' && match.emoji.trim() ? match.emoji.trim() : undefined;
}

function emojiForCategory(category: string): string {
  const key = category.trim().toLowerCase();
  return Object.hasOwn(CATEGORY_EMOJIS, key) ? CATEGORY_EMOJIS[key] : '✨';
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatAmount(amount: number, currency: string): string {
  const formatted = Number.isInteger(amount)
    ? amount.toLocaleString('en-US')
    : amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${currency}${formatted}`;
}

function uniqueNumericId(existingIds: Iterable<number>): number {
  const used = new Set(existingIds);
  let id = Date.now();
  while (used.has(id)) id++;
  return id;
}

function safeJsonParse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function readSubscriptions(userId: number): Subscription[] {
  const stored = get(userId, subscriptionKey(userId));
  if (!stored) return [];
  const parsed = safeJsonParse<Subscription[]>(stored.value, []);
  return Array.isArray(parsed) ? parsed : [];
}

function monthlyEquivalent(sub: Subscription): number {
  const amt = sub.amount ?? sub.cost ?? 0;
  switch (sub.frequency) {
    case 'weekly':
      return round2((amt * 52) / 12);
    case 'every_2_weeks':
      return round2((amt * 26) / 12);
    case 'monthly':
      return round2(amt);
    case 'every_2_months':
      return round2(amt / 2);
    case 'quarterly':
      return round2(amt / 3);
    case 'every_6_months':
      return round2(amt / 6);
    case 'yearly':
      return round2(amt / 12);
    case 'custom': {
      const interval = Math.max(1, Number(sub.interval || 1));
      if (sub.intervalType === 'days') {
        return round2((amt * 30.4375) / interval);
      }
      return round2(amt / interval);
    }
    default:
      return round2(amt);
  }
}

function daysBetween(fromYmd: string, toYmd: string): number {
  const a = Date.parse(fromYmd + 'T00:00:00Z');
  const b = Date.parse(toYmd + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

function getCycleMetadata(userId: number, requestedMonth?: string, now = new Date()) {
  const reset = !requestedMonth ? get(userId, cycleKey(userId))?.value : undefined;
  if (reset && Number.isFinite(Date.parse(reset))) {
    const win = budgetWindow(reset, now);
    const remainingDays = Math.max(1, win.remaining);
    const elapsedDays = Math.max(1, 30 - win.remaining + 1);
    return {
      isCustomCycle: true,
      cycleStart: new Date(win.start).toISOString(),
      cycleEnd: new Date(win.end).toISOString(),
      remainingDays,
      elapsedDays,
      totalDays: 30,
      windowStartMs: win.start,
      windowEndMs: win.end,
    };
  }

  const targetMonth = requestedMonth ?? day(now).slice(0, 7);
  const [y, m] = targetMonth.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const todayStr = day(now);
  const isCurrentMonth = targetMonth === todayStr.slice(0, 7);
  const currentDayNum = isCurrentMonth ? now.getDate() : daysInMonth;
  const remainingDays = isCurrentMonth ? Math.max(1, daysInMonth - currentDayNum + 1) : 0;
  const elapsedDays = Math.max(1, currentDayNum);

  return {
    isCustomCycle: false,
    cycleStart: `${targetMonth}-01`,
    cycleEnd: `${targetMonth}-${String(daysInMonth).padStart(2, '0')}`,
    remainingDays,
    elapsedDays,
    totalDays: daysInMonth,
    windowStartMs: Date.UTC(y, m - 1, 1),
    windowEndMs: Date.UTC(y, m, 1),
  };
}

function entriesInScope(userId: number, requestedMonth?: string, now = new Date()): Entry[] {
  const list = entries(userId);
  const reset = !requestedMonth ? get(userId, cycleKey(userId))?.value : undefined;
  if (reset && Number.isFinite(Date.parse(reset))) {
    const win = budgetWindow(reset, now);
    return list.filter(
      (t) => Date.parse(t.created_at) >= win.start && Date.parse(t.created_at) < win.end,
    );
  }
  const month = requestedMonth ?? day(now).slice(0, 7);
  return list.filter((t) => t.date.startsWith(month));
}

function findRecentDuplicateTransaction(
  list: Entry[],
  candidate: { type: 'expense' | 'income'; amount: number; title: string; date: string },
  windowMs = 120_000,
): Entry | undefined {
  const nowMs = Date.now();
  const normalizedTitle = candidate.title.trim().toLowerCase();
  const candidateCents = cents(candidate.amount);
  return list.find((e) => {
    if (e.type !== candidate.type) return false;
    if (cents(e.amount) !== candidateCents) return false;
    if (e.date !== candidate.date) return false;
    if (e.title.trim().toLowerCase() !== normalizedTitle) return false;
    const createdMs = Date.parse(e.created_at);
    return Number.isFinite(createdMs) && Math.abs(nowMs - createdMs) <= windowMs;
  });
}

function csvEscape(value: string | number | null | undefined): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function findByNumericId<T extends { id: number }>(list: T[], rawId: number): T | undefined {
  const exact = list.find((item) => item.id === rawId);
  if (exact) return exact;

  const rawTrunc = Math.trunc(rawId);
  const candidates = list.filter(
    (item) => Math.abs(item.id - rawId) < 1 || Math.trunc(item.id) === rawTrunc,
  );
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    let best = candidates[0];
    let bestDiff = Math.abs(best.id - rawId);
    for (let i = 1; i < candidates.length; i++) {
      const diff = Math.abs(candidates[i].id - rawId);
      if (diff < bestDiff) {
        best = candidates[i];
        bestDiff = diff;
      }
    }
    if (bestDiff <= 0.05) return best;
  }
  return undefined;
}

function resolveGoalMatch(
  list: Goal[],
  args: { goalId?: number; goalTitle?: string },
): Goal | undefined {
  if (args.goalId !== undefined) {
    const byId = findByNumericId(list, args.goalId);
    if (byId) return byId;
  }
  if (args.goalTitle) {
    const needle = args.goalTitle.trim().toLowerCase();
    const exact = list.find((g) => g.title.trim().toLowerCase() === needle);
    if (exact) return exact;
    return list.find((g) => g.title.trim().toLowerCase().includes(needle));
  }
  return undefined;
}

function resolveTransactionMatch(
  list: Entry[],
  args: { transactionId?: number; title?: string; latest?: boolean },
): Entry | undefined {
  if (args.transactionId !== undefined) {
    const byId = findByNumericId(list, args.transactionId);
    if (byId) return byId;
  }
  const newestFirst = [...list].sort(
    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
  );
  if (args.latest) {
    return newestFirst[0];
  }
  if (args.title) {
    const needle = args.title.trim().toLowerCase();
    const exact = newestFirst.find((t) => t.title.trim().toLowerCase() === needle);
    if (exact) return exact;
    return newestFirst.find(
      (t) =>
        t.title.trim().toLowerCase().includes(needle) ||
        t.category.trim().toLowerCase().includes(needle),
    );
  }
  return undefined;
}

function resolveSubscriptionMatch(
  list: Subscription[],
  args: { subscriptionId?: number; subscriptionName?: string },
): Subscription | undefined {
  if (args.subscriptionId !== undefined) {
    const byId = findByNumericId(list, args.subscriptionId);
    if (byId) return byId;
  }
  if (args.subscriptionName) {
    const needle = args.subscriptionName.trim().toLowerCase();
    const exact = list.find((s) => s.name.trim().toLowerCase() === needle);
    if (exact) return exact;
    return list.find((s) => s.name.trim().toLowerCase().includes(needle));
  }
  return undefined;
}

function formatZodError(err: z.ZodError): string {
  return err.issues
    .map((i) => {
      const path = i.path.length ? `${i.path.join('.')}: ` : '';
      return `${path}${i.message}`;
    })
    .join('; ');
}

// ── Zod schemas for all 23 tools ─────────────────────────────────────

const getFinancialSummarySchema = z.object({
  month: monthSchema.optional(),
});

const listTransactionsSchema = z.object({
  type: z.enum(['all', 'expense', 'income']).optional().default('all'),
  category: z.string().trim().min(1).max(40).optional(),
  month: monthSchema.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  limit: z.number().int().min(1).max(50).optional().default(20),
});

const getSpendingAnalyticsSchema = z.object({
  month: monthSchema.optional(),
});

const listGoalsSchema = z.object({
  includeArchived: z.boolean().optional().default(false),
});

const listSubscriptionsSchema = z.object({
  status: z.enum(['all', ...SUB_STATUSES]).optional().default('all'),
});

const getProfileAndProgressSchema = z.object({});

const checkAffordabilitySchema = z.object({
  amount: positiveMoney,
  itemName: z.string().trim().min(1).max(100).optional(),
  category: z.string().trim().min(1).max(40).optional(),
});

const generateReportSchema = z.object({
  period: z
    .enum(['current_cycle', 'month', 'last_30_days'])
    .optional()
    .default('current_cycle'),
  month: monthSchema.optional(),
});

const exportDataSnapshotSchema = z.object({
  format: z.enum(['json', 'csv_summary']).optional().default('json'),
});

const listAiMemoriesSchema = z.object({});

// WRITE schemas (13)

const addTransactionSchema = z.object({
  type: z.enum(['expense', 'income']),
  amount: positiveMoney,
  category: z.string().trim().min(1).max(40),
  title: z.string().trim().min(1).max(120),
  date: dateSchema.optional(),
  paymentMethod: z.string().trim().min(1).max(40).optional(),
  description: z.string().trim().max(200).optional(),
});

const updateTransactionSchema = z
  .object({
    transactionId: z.number().finite().optional(),
    matchTitle: z.string().trim().min(1).max(120).optional(),
    latest: z.boolean().optional(),
    amount: positiveMoney.optional(),
    category: z.string().trim().min(1).max(40).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    date: dateSchema.optional(),
    description: z.string().trim().max(200).optional(),
  })
  .refine(
    (d) => d.transactionId !== undefined || d.matchTitle !== undefined || d.latest === true,
    'Provide transactionId, matchTitle, or latest: true to identify the transaction.',
  )
  .refine(
    (d) =>
      d.amount !== undefined ||
      d.category !== undefined ||
      d.title !== undefined ||
      d.date !== undefined ||
      d.description !== undefined,
    'At least one field to update must be provided.',
  );

const deleteTransactionSchema = z
  .object({
    transactionId: z.number().finite().optional(),
    title: z.string().trim().min(1).max(120).optional(),
    latest: z.boolean().optional(),
  })
  .refine(
    (d) => d.transactionId !== undefined || d.title !== undefined || d.latest === true,
    'Provide transactionId, title, or latest: true to identify the transaction.',
  );

const updateAllowanceSchema = z.object({
  monthlyAllowance: money,
  currency: z.enum(SUPPORTED_CURRENCIES).optional(),
});

const startNewBudgetCycleSchema = z.object({});

const createGoalSchema = z.object({
  title: z.string().trim().min(1).max(100),
  targetAmount: positiveMoney,
  emoji: z.string().trim().min(1).max(8).optional(),
  targetDate: nullableDateSchema,
});

const fundGoalSchema = z
  .object({
    goalId: z.number().finite().optional(),
    goalTitle: z.string().trim().min(1).max(100).optional(),
    amount: positiveMoney,
  })
  .refine(
    (d) => d.goalId !== undefined || d.goalTitle !== undefined,
    'Either goalId or goalTitle is required.',
  );

const updateGoalSchema = z
  .object({
    goalId: z.number().finite().optional(),
    goalTitle: z.string().trim().min(1).max(100).optional(),
    title: z.string().trim().min(1).max(100).optional(),
    targetAmount: positiveMoney.optional(),
    emoji: z.string().trim().min(1).max(8).optional(),
    targetDate: nullableDateSchema,
    archived: z.boolean().optional(),
  })
  .refine(
    (d) => d.goalId !== undefined || d.goalTitle !== undefined,
    'Either goalId or goalTitle is required.',
  )
  .refine(
    (d) =>
      d.title !== undefined ||
      d.targetAmount !== undefined ||
      d.emoji !== undefined ||
      d.targetDate !== undefined ||
      d.archived !== undefined,
    'At least one field to update must be provided.',
  );

const deleteGoalSchema = z
  .object({
    goalId: z.number().finite().optional(),
    goalTitle: z.string().trim().min(1).max(100).optional(),
  })
  .refine(
    (d) => d.goalId !== undefined || d.goalTitle !== undefined,
    'Either goalId or goalTitle is required.',
  );

const createSubscriptionSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    amount: positiveMoney,
    frequency: z.enum(SUB_FREQUENCIES),
    category: z.string().trim().min(1).max(40).optional(),
    emoji: z.string().trim().min(1).max(8).optional(),
    nextDueDate: dateSchema.optional(),
    interval: z.number().int().min(1).max(3650).optional(),
    intervalType: z.enum(['days', 'months']).optional(),
    reminderEnabled: z.boolean().optional().default(true),
  })
  .refine(
    (d) => d.frequency !== 'custom' || (d.interval !== undefined && d.intervalType !== undefined),
    'Custom frequency requires both interval and intervalType.',
  );

const updateSubscriptionSchema = z
  .object({
    subscriptionId: z.number().finite().optional(),
    subscriptionName: z.string().trim().min(1).max(80).optional(),
    status: z.enum(SUB_STATUSES).optional(),
    amount: positiveMoney.optional(),
    name: z.string().trim().min(1).max(80).optional(),
    reminderEnabled: z.boolean().optional(),
  })
  .refine(
    (d) => d.subscriptionId !== undefined || d.subscriptionName !== undefined,
    'Either subscriptionId or subscriptionName is required.',
  )
  .refine(
    (d) =>
      d.status !== undefined ||
      d.amount !== undefined ||
      d.name !== undefined ||
      d.reminderEnabled !== undefined,
    'At least one field to update must be provided.',
  );

const deleteSubscriptionSchema = z
  .object({
    subscriptionId: z.number().finite().optional(),
    subscriptionName: z.string().trim().min(1).max(80).optional(),
  })
  .refine(
    (d) => d.subscriptionId !== undefined || d.subscriptionName !== undefined,
    'Either subscriptionId or subscriptionName is required.',
  );

const updateAiPersonalitySchema = z.object({
  personality: z.enum(PERSONALITIES),
});

// ── Internal Registry Types ───────────────────────────────────────────

export interface PreparedWriteAction {
  operation: string;
  validatedArgs: Record<string, unknown>;
  riskLevel: Exclude<RiskLevel, 'read'>;
  summary: string;
  preview: Record<string, unknown>;
}

export interface ExecutedWriteResult {
  result: Record<string, unknown>;
  mutated: MutationHint;
}

interface InternalToolSpec {
  name: string;
  label: string;
  description: string;
  riskLevel: RiskLevel;
  isWrite: boolean;
  zodSchema: z.ZodTypeAny;
  geminiParameters?: Schema;
  executeRead?: (userId: number, args: any) => Record<string, unknown>;
  prepareWrite?: (
    userId: number,
    args: any,
  ) => {
    summary: string;
    preview: Record<string, unknown>;
    normalizedArgs?: Record<string, unknown>;
  };
  executeWrite?: (userId: number, args: any) => ExecutedWriteResult;
}

// ── All 23 Tools Implementation ───────────────────────────────────────

const TOOLS_LIST: InternalToolSpec[] = [
  // ── 10 READ TOOLS ──────────────────────────────────────────────────
  {
    name: 'get_financial_summary',
    label: 'Checking budget summary',
    description:
      'Get the user financial summary for the current budget cycle or a specific YYYY-MM month, including allowance, spent, remaining balance, daily safe spend, remaining days, category totals, and recent transactions.',
    riskLevel: 'read',
    isWrite: false,
    zodSchema: getFinancialSummarySchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        month: {
          type: Type.STRING,
          description: 'Optional month in YYYY-MM format. Omit for the active budget cycle.',
        },
      },
    },
    executeRead: (userId, args: z.infer<typeof getFinancialSummarySchema>) => {
      settleSubscriptions.immediate(userId);
      const sum = summary(userId, args.month);
      const cycle = getCycleMetadata(userId, args.month);
      const scoped = entriesInScope(userId, args.month);
      const otherIncome =
        scoped
          .filter((t) => t.type === 'income' && t.category !== 'parents')
          .reduce((acc, t) => acc + cents(t.amount), 0) / 100;
      const safeSpendDaily =
        cycle.remainingDays > 0 && sum.remaining > 0
          ? Math.floor(sum.remaining / cycle.remainingDays)
          : 0;
      const totalInflow = round2(sum.allowance + otherIncome);
      const budgetPctUsed =
        totalInflow > 0 ? round2((sum.spent / totalInflow) * 100) : sum.spent > 0 ? 100 : 0;

      return {
        ...sum,
        income: round2(otherIncome),
        totalInflow,
        budgetPctUsed,
        remainingDays: cycle.remainingDays,
        elapsedDays: cycle.elapsedDays,
        safeSpendDaily,
        budgetWindow: {
          isCustomCycle: cycle.isCustomCycle,
          start: cycle.cycleStart,
          end: cycle.cycleEnd,
          totalDays: cycle.totalDays,
        },
      };
    },
  },

  {
    name: 'list_transactions',
    label: 'Checking transactions',
    description:
      'List and filter user transactions (expenses and/or income) by type, category, YYYY-MM month, or search query.',
    riskLevel: 'read',
    isWrite: false,
    zodSchema: listTransactionsSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        type: {
          type: Type.STRING,
          enum: ['all', 'expense', 'income'],
          description: 'Filter by transaction type (default: all).',
        },
        category: {
          type: Type.STRING,
          description: 'Optional category filter (e.g. food, transport, bills, savings).',
        },
        month: {
          type: Type.STRING,
          description: 'Optional month filter in YYYY-MM format.',
        },
        search: {
          type: Type.STRING,
          description: 'Optional search string matched against title, description, or category.',
        },
        limit: {
          type: Type.INTEGER,
          description: 'Maximum number of transactions to return (1 to 50, default 20).',
        },
      },
    },
    executeRead: (userId, args: z.infer<typeof listTransactionsSchema>) => {
      settleSubscriptions.immediate(userId);
      let list = entries(userId);
      if (args.type !== 'all') {
        list = list.filter((t) => t.type === args.type);
      }
      if (args.category) {
        const catNeedle = args.category.toLowerCase();
        list = list.filter((t) => t.category.toLowerCase().includes(catNeedle));
      }
      if (args.month) {
        list = list.filter((t) => t.date.startsWith(args.month!));
      }
      if (args.search) {
        const q = args.search.toLowerCase();
        list = list.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            (t.description ?? '').toLowerCase().includes(q) ||
            (t.notes ?? '').toLowerCase().includes(q) ||
            t.category.toLowerCase().includes(q),
        );
      }
      const sorted = [...list].sort(
        (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
      );
      const sliced = sorted.slice(0, args.limit).map((t) => ({
        id: t.id,
        type: t.type,
        amount: t.amount,
        currency: t.currency,
        category: t.category,
        title: t.title,
        description: t.description ?? null,
        date: t.date,
        time: t.time,
        paymentMethod: t.paymentMethod,
        emoji: t.emoji,
        goalId: t.goalId ?? null,
        isRenewal: Boolean(t.renewalKey),
      }));
      return {
        currency: profile(userId).currency,
        totalMatching: sorted.length,
        returned: sliced.length,
        transactions: sliced,
      };
    },
  },

  {
    name: 'get_spending_analytics',
    label: 'Analyzing spending patterns',
    description:
      'Compute deep spending analytics: category breakdown percentages, top merchants, weekend vs weekday average spend, 7-day trend, projected end-of-cycle burn, and projected zero-balance date.',
    riskLevel: 'read',
    isWrite: false,
    zodSchema: getSpendingAnalyticsSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        month: {
          type: Type.STRING,
          description: 'Optional YYYY-MM month. Omit for active budget cycle.',
        },
      },
    },
    executeRead: (userId, args: z.infer<typeof getSpendingAnalyticsSchema>) => {
      settleSubscriptions.immediate(userId);
      const now = new Date();
      const sum = summary(userId, args.month);
      const cycle = getCycleMetadata(userId, args.month, now);
      const scoped = entriesInScope(userId, args.month, now);
      const expenses = scoped.filter((t) => t.type === 'expense');

      const totalSpentCents = expenses.reduce((acc, e) => acc + cents(e.amount), 0);
      const categoryBreakdown = sum.byCategory.map((c) => ({
        ...c,
        pct: totalSpentCents > 0 ? round2((cents(c.total) / totalSpentCents) * 100) : 0,
      }));

      // Top merchants / titles
      const merchantMap = new Map<string, { title: string; totalCents: number; count: number; category: string }>();
      for (const e of expenses) {
        const key = e.title.trim().toLowerCase() || e.category.toLowerCase();
        const curr = merchantMap.get(key) ?? {
          title: e.title || e.category,
          totalCents: 0,
          count: 0,
          category: e.category,
        };
        curr.totalCents += cents(e.amount);
        curr.count += 1;
        merchantMap.set(key, curr);
      }
      const topMerchants = [...merchantMap.values()]
        .sort((a, b) => b.totalCents - a.totalCents)
        .slice(0, 5)
        .map((m) => ({
          title: m.title,
          category: m.category,
          total: m.totalCents / 100,
          count: m.count,
        }));

      // Weekend vs weekday daily averages (across days that had spending)
      const weekendByDay = new Map<string, number>();
      const weekdayByDay = new Map<string, number>();
      for (const e of expenses) {
        const d = new Date(e.date + 'T00:00:00Z');
        const dow = d.getUTCDay();
        const target = dow === 0 || dow === 6 ? weekendByDay : weekdayByDay;
        target.set(e.date, (target.get(e.date) ?? 0) + cents(e.amount));
      }
      const weekendTotal = [...weekendByDay.values()].reduce((a, b) => a + b, 0);
      const weekdayTotal = [...weekdayByDay.values()].reduce((a, b) => a + b, 0);
      const weekendAvgDaily = weekendByDay.size ? round2(weekendTotal / 100 / weekendByDay.size) : 0;
      const weekdayAvgDaily = weekdayByDay.size ? round2(weekdayTotal / 100 / weekdayByDay.size) : 0;
      const weekendSpikeRatio =
        weekdayAvgDaily > 0 ? round2(weekendAvgDaily / weekdayAvgDaily) : weekendAvgDaily > 0 ? 2 : 1;

      // 7-day vs previous 7-day trend across full ledger
      const allExpenses = entries(userId).filter((t) => t.type === 'expense');
      const todayYmd = day(now);
      let recent7dCents = 0;
      let prev7dCents = 0;
      for (const e of allExpenses) {
        const ageDays = daysBetween(e.date, todayYmd);
        if (ageDays >= 0 && ageDays < 7) recent7dCents += cents(e.amount);
        else if (ageDays >= 7 && ageDays < 14) prev7dCents += cents(e.amount);
      }
      const recent7dSpend = recent7dCents / 100;
      const prev7dSpend = prev7dCents / 100;
      const spendTrendPct =
        prev7dCents > 0
          ? round2(((recent7dCents - prev7dCents) / prev7dCents) * 100)
          : recent7dCents > 0
            ? 100
            : 0;

      const dailyBurnRate = round2(sum.spent / Math.max(1, cycle.elapsedDays));
      const projectedEndSpend = round2(dailyBurnRate * cycle.totalDays);
      let daysUntilZero: number | null = null;
      let projectedZeroDate: string | null = null;
      if (sum.remaining <= 0) {
        daysUntilZero = 0;
        projectedZeroDate = todayYmd;
      } else if (dailyBurnRate > 0) {
        daysUntilZero = Math.floor(sum.remaining / dailyBurnRate);
        const zeroMs = now.getTime() + daysUntilZero * 86_400_000;
        projectedZeroDate = day(new Date(zeroMs));
      }

      return {
        month: sum.month,
        currency: sum.currency,
        spent: sum.spent,
        remaining: sum.remaining,
        allowance: sum.allowance,
        transactionCount: expenses.length,
        categoryBreakdown,
        topMerchants,
        weekendAvgDaily,
        weekdayAvgDaily,
        weekendSpikeRatio,
        recent7dSpend,
        prev7dSpend,
        spendTrendPct,
        dailyBurnRate,
        projectedMonthEndSpend: projectedEndSpend,
        daysUntilZero,
        projectedZeroDate,
        remainingDays: cycle.remainingDays,
        safeSpendDaily:
          cycle.remainingDays > 0 && sum.remaining > 0
            ? Math.floor(sum.remaining / cycle.remainingDays)
            : 0,
      };
    },
  },

  {
    name: 'list_goals',
    label: 'Checking savings goals',
    description: 'List the user savings goals with current amount, target amount, completion percentage, and remaining needed.',
    riskLevel: 'read',
    isWrite: false,
    zodSchema: listGoalsSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        includeArchived: {
          type: Type.BOOLEAN,
          description: 'Whether to include completed/archived goals (default: false).',
        },
      },
    },
    executeRead: (userId, args: z.infer<typeof listGoalsSchema>) => {
      const all = goals(userId);
      const filtered = args.includeArchived ? all : all.filter((g) => !g.archived);
      const enriched = filtered.map((g) => {
        const remainingNeeded = Math.max(0, (cents(g.target_amount) - cents(g.current_amount)) / 100);
        const progressPct =
          g.target_amount > 0 ? Math.min(100, round2((g.current_amount / g.target_amount) * 100)) : 0;
        return {
          id: g.id,
          title: g.title,
          emoji: g.emoji,
          currentAmount: g.current_amount,
          targetAmount: g.target_amount,
          remainingNeeded,
          progressPct,
          targetDate: g.target_date,
          archived: g.archived,
          isComplete: g.current_amount >= g.target_amount,
        };
      });
      const totalSaved = enriched.reduce((acc, g) => acc + cents(g.currentAmount), 0) / 100;
      const totalTarget = enriched.reduce((acc, g) => acc + cents(g.targetAmount), 0) / 100;
      return {
        currency: profile(userId).currency,
        count: enriched.length,
        totalSaved,
        totalTarget,
        goals: enriched,
      };
    },
  },

  {
    name: 'list_subscriptions',
    label: 'Checking subscriptions',
    description:
      'Settle any due recurring renewals and list the user subscriptions with monthly cost equivalent and days until next billing date.',
    riskLevel: 'read',
    isWrite: false,
    zodSchema: listSubscriptionsSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        status: {
          type: Type.STRING,
          enum: ['all', ...SUB_STATUSES],
          description: 'Filter subscriptions by status (default: all).',
        },
      },
    },
    executeRead: (userId, args: z.infer<typeof listSubscriptionsSchema>) => {
      settleSubscriptions.immediate(userId);
      const todayYmd = day();
      const all = readSubscriptions(userId).map((s) => normalizeSubscription(s, todayYmd));
      const filtered = args.status === 'all' ? all : all.filter((s) => s.status === args.status);
      const items = filtered.map((s) => ({
        id: s.id,
        name: s.name,
        emoji: s.emoji,
        amount: s.amount,
        category: s.category,
        status: s.status,
        frequency: s.frequency,
        interval: s.interval ?? null,
        intervalType: s.intervalType ?? null,
        nextDueDate: s.nextDueDate,
        daysUntilDue: daysBetween(todayYmd, s.nextDueDate),
        monthlyEquivalent: monthlyEquivalent(s),
        reminderEnabled: s.reminderEnabled,
      }));
      const totalMonthlyActive = round2(
        all
          .filter((s) => s.status === 'active')
          .reduce((acc, s) => acc + monthlyEquivalent(s), 0),
      );
      return {
        currency: profile(userId).currency,
        count: items.length,
        totalMonthlyActive,
        subscriptions: items,
      };
    },
  },

  {
    name: 'get_profile_and_progress',
    label: 'Checking profile & progress',
    description:
      'Retrieve the user non-PII financial preferences, active AI personality, XP, level, streak, and unlocked achievements.',
    riskLevel: 'read',
    isWrite: false,
    zodSchema: getProfileAndProgressSchema,
    executeRead: (userId) => {
      const userRow = db
        .prepare(
          'SELECT monthly_allowance, currency, vibe, fidget_score, is_onboarded, created_at FROM users WHERE id = ?',
        )
        .get(userId) as
        | {
            monthly_allowance: number;
            currency: string;
            vibe: string;
            fidget_score: number;
            is_onboarded: number;
            created_at: string;
          }
        | undefined;

      const profileKv = safeJsonParse<Record<string, unknown>>(
        get(userId, `breadbuddy_profile_${userId}`)?.value,
        {},
      );
      const prefsKv = safeJsonParse<Record<string, unknown>>(
        get(userId, `breadbuddy_prefs_${userId}`)?.value,
        {},
      );
      const xpKv = safeJsonParse<{ level?: number; totalXp?: number; currentLevelXp?: number; xp?: number }>(
        get(userId, `breadbuddy_xp_${userId}`)?.value,
        {},
      );
      const levelRaw = get(userId, `breadbuddy_level_${userId}`)?.value;
      const streakKv = safeJsonParse<{
        currentStreak?: number;
        longestStreak?: number;
        lastActiveDate?: string;
      }>(get(userId, `breadbuddy_streak_${userId}`)?.value, {});
      const achievementsKv = safeJsonParse<
        Array<{ id?: string; title?: string; unlocked?: boolean; unlockedAt?: string }>
      >(get(userId, `breadbuddy_achievements_${userId}`)?.value, []);

      const unlocked = Array.isArray(achievementsKv)
        ? achievementsKv.filter((a) => a.unlocked || a.unlockedAt)
        : [];

      return {
        monthlyAllowance: userRow?.monthly_allowance ?? 0,
        currency: userRow?.currency ?? '₹',
        vibe: userRow?.vibe ?? 'toast',
        isOnboarded: Boolean(userRow?.is_onboarded),
        fidgetScore: userRow?.fidget_score ?? 0,
        preferences: {
          aiBroPersonality: (prefsKv.aiBroPersonality as Personality) || 'bestie',
          themePreference: prefsKv.themePreference ?? null,
          dateFormat: prefsKv.dateFormat ?? null,
        },
        profileHighlights: {
          primaryGoal: typeof profileKv.primaryGoal === 'string' ? profileKv.primaryGoal : null,
          favoriteGoal: typeof profileKv.favoriteGoal === 'string' ? profileKv.favoriteGoal : null,
          country: typeof profileKv.country === 'string' ? profileKv.country : null,
          preferredPaymentMethods: Array.isArray(profileKv.preferredPaymentMethods)
            ? profileKv.preferredPaymentMethods
            : [],
        },
        progress: {
          level: Math.max(1, Number(xpKv.level) || Number(levelRaw) || 1),
          totalXp: Number(xpKv.totalXp || 0),
          currentLevelXp: Number(xpKv.currentLevelXp ?? xpKv.xp ?? 0),
          currentStreak: Number(streakKv.currentStreak || 0),
          longestStreak: Number(streakKv.longestStreak || 0),
          lastActiveDate: streakKv.lastActiveDate ?? null,
          achievementsUnlocked: unlocked.length,
          achievementsTotal: Array.isArray(achievementsKv) ? achievementsKv.length : 0,
          unlockedTitles: unlocked
            .slice(0, 10)
            .map((a) => a.title || a.id)
            .filter(Boolean),
        },
      };
    },
  },

  {
    name: 'check_affordability',
    label: 'Checking affordability',
    description:
      'Run a deterministic affordability check for a purchase amount against remaining budget, daily safe spend, upcoming subscription renewals in this cycle, and active savings goals.',
    riskLevel: 'read',
    isWrite: false,
    zodSchema: checkAffordabilitySchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        amount: {
          type: Type.NUMBER,
          description: 'Purchase amount to evaluate (must be > 0).',
        },
        itemName: {
          type: Type.STRING,
          description: 'Optional name of the item or experience.',
        },
        category: {
          type: Type.STRING,
          description: 'Optional spending category.',
        },
      },
      required: ['amount'],
    },
    executeRead: (userId, args: z.infer<typeof checkAffordabilitySchema>) => {
      settleSubscriptions.immediate(userId);
      const sum = summary(userId);
      const cycle = getCycleMetadata(userId);
      const todayYmd = day();
      const subs = readSubscriptions(userId)
        .map((s) => normalizeSubscription(s, todayYmd))
        .filter((s) => s.status === 'active');

      const upcomingRenewals = subs
        .map((s) => ({
          name: s.name,
          amount: s.amount,
          nextDueDate: s.nextDueDate,
          daysUntil: daysBetween(todayYmd, s.nextDueDate),
        }))
        .filter((r) => r.daysUntil >= 0 && r.daysUntil <= cycle.remainingDays);

      const upcomingRenewalsCents = upcomingRenewals.reduce((acc, r) => acc + cents(r.amount), 0);
      const activeGoals = goals(userId).filter((g) => !g.archived && g.current_amount < g.target_amount);
      const totalGoalRemaining =
        activeGoals.reduce((acc, g) => acc + Math.max(0, cents(g.target_amount) - cents(g.current_amount)), 0) /
        100;

      const remainingCents = cents(sum.remaining);
      const purchaseCents = cents(args.amount);
      const remainingAfterCents = remainingCents - purchaseCents;
      const remainingAfterRenewalsCents = remainingAfterCents - upcomingRenewalsCents;

      const safeSpendDailyBefore =
        cycle.remainingDays > 0 && remainingCents > 0
          ? Math.floor(remainingCents / 100 / cycle.remainingDays)
          : 0;
      const safeSpendDailyAfter =
        cycle.remainingDays > 0 && remainingAfterCents > 0
          ? Math.floor(remainingAfterCents / 100 / cycle.remainingDays)
          : 0;

      let verdict: 'comfortable' | 'tight' | 'risky' | 'unaffordable';
      const reasons: string[] = [];

      if (remainingAfterCents < 0) {
        verdict = 'unaffordable';
        reasons.push(
          `Exceeds remaining cycle budget by ${formatAmount(Math.abs(remainingAfterCents) / 100, sum.currency)}.`,
        );
      } else if (remainingAfterRenewalsCents < 0) {
        verdict = 'risky';
        reasons.push(
          `Leaves ${formatAmount(remainingAfterCents / 100, sum.currency)}, which does not cover ${formatAmount(upcomingRenewalsCents / 100, sum.currency)} in upcoming renewals this cycle.`,
        );
      } else if (
        args.amount <= Math.max(safeSpendDailyBefore * 1.5, 1) &&
        remainingAfterRenewalsCents >= cents(sum.allowance) * 0.2
      ) {
        verdict = 'comfortable';
        reasons.push(
          `Fits comfortably within your remaining balance and keeps daily safe spend at ${formatAmount(safeSpendDailyAfter, sum.currency)}/day.`,
        );
      } else if (remainingAfterRenewalsCents >= cents(sum.allowance) * 0.08) {
        verdict = 'tight';
        reasons.push(
          `Affordable, but lowers your daily safe spend from ${formatAmount(safeSpendDailyBefore, sum.currency)} to ${formatAmount(safeSpendDailyAfter, sum.currency)} for the next ${cycle.remainingDays} days.`,
        );
      } else {
        verdict = 'risky';
        reasons.push(
          `Leaves a very thin cushion (${formatAmount(remainingAfterRenewalsCents / 100, sum.currency)} after upcoming bills) with ${cycle.remainingDays} days left.`,
        );
      }

      if (upcomingRenewals.length > 0) {
        reasons.push(
          `${upcomingRenewals.length} upcoming subscription renewal(s) totaling ${formatAmount(upcomingRenewalsCents / 100, sum.currency)} are due before cycle end.`,
        );
      }

      return {
        itemName: args.itemName ?? null,
        category: args.category ?? null,
        amount: args.amount,
        currency: sum.currency,
        verdict,
        reasons,
        remainingBefore: sum.remaining,
        remainingAfter: remainingAfterCents / 100,
        upcomingRenewalsTotal: upcomingRenewalsCents / 100,
        upcomingRenewals,
        remainingAfterRenewals: remainingAfterRenewalsCents / 100,
        remainingDays: cycle.remainingDays,
        safeSpendDailyBefore,
        safeSpendDailyAfter,
        activeGoalsCount: activeGoals.length,
        activeGoalsRemainingTotal: totalGoalRemaining,
      };
    },
  },

  {
    name: 'generate_report',
    label: 'Generating financial report',
    description:
      'Generate a structured financial report for the current budget cycle, a specific month (YYYY-MM), or the last 30 days.',
    riskLevel: 'read',
    isWrite: false,
    zodSchema: generateReportSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        period: {
          type: Type.STRING,
          enum: ['current_cycle', 'month', 'last_30_days'],
          description: 'Report timeframe (default: current_cycle).',
        },
        month: {
          type: Type.STRING,
          description: 'Required when period is "month" (YYYY-MM).',
        },
      },
    },
    executeRead: (userId, args: z.infer<typeof generateReportSchema>) => {
      settleSubscriptions.immediate(userId);
      const prof = profile(userId);
      const now = new Date();
      let list: Entry[];
      let label: string;

      if (args.period === 'last_30_days') {
        const cutoff = now.getTime() - 30 * 86_400_000;
        list = entries(userId).filter((t) => Date.parse(t.created_at) >= cutoff);
        label = 'Last 30 Days';
      } else if (args.period === 'month') {
        const targetMonth = args.month ?? day(now).slice(0, 7);
        list = entries(userId).filter((t) => t.date.startsWith(targetMonth));
        label = targetMonth;
      } else {
        list = entriesInScope(userId, undefined, now);
        label = 'Current Budget Cycle';
      }

      let allowanceCents = cents(prof.monthly_allowance);
      let incomeCents = 0;
      let spentCents = 0;
      let savingsCents = 0;
      const catTotals = new Map<string, { category: string; totalCents: number; count: number; emoji: string }>();

      for (const t of list) {
        const amt = cents(t.amount);
        if (t.type === 'income') {
          if (t.category === 'parents') allowanceCents += amt;
          else incomeCents += amt;
        } else {
          spentCents += amt;
          if (t.category === 'savings' || t.goalId !== undefined) savingsCents += amt;
          const prev = catTotals.get(t.category) ?? {
            category: t.category,
            totalCents: 0,
            count: 0,
            emoji: t.emoji || emojiForCategory(t.category),
          };
          prev.totalCents += amt;
          prev.count += 1;
          catTotals.set(t.category, prev);
        }
      }

      const totalInflowCents = allowanceCents + incomeCents;
      const remainingCents = totalInflowCents - spentCents;
      const savingsRatePct =
        totalInflowCents > 0
          ? round2(((savingsCents + Math.max(0, remainingCents)) / totalInflowCents) * 100)
          : 0;

      const topCategories = [...catTotals.values()]
        .sort((a, b) => b.totalCents - a.totalCents)
        .slice(0, 6)
        .map((c) => ({
          category: c.category,
          emoji: c.emoji,
          total: c.totalCents / 100,
          count: c.count,
          pct: spentCents > 0 ? round2((c.totalCents / spentCents) * 100) : 0,
        }));

      const activeGoals = goals(userId).filter((g) => !g.archived);
      const activeSubs = readSubscriptions(userId)
        .map((s) => normalizeSubscription(s))
        .filter((s) => s.status === 'active');

      return {
        period: args.period,
        label,
        currency: prof.currency,
        allowance: allowanceCents / 100,
        income: incomeCents / 100,
        spent: spentCents / 100,
        remaining: remainingCents / 100,
        savingsContributions: savingsCents / 100,
        savingsRatePct,
        transactionCount: list.length,
        topCategories,
        goalsSummary: {
          activeCount: activeGoals.length,
          totalSaved: activeGoals.reduce((acc, g) => acc + cents(g.current_amount), 0) / 100,
          totalTarget: activeGoals.reduce((acc, g) => acc + cents(g.target_amount), 0) / 100,
        },
        subscriptionsSummary: {
          activeCount: activeSubs.length,
          monthlyEquivalent: round2(activeSubs.reduce((acc, s) => acc + monthlyEquivalent(s), 0)),
        },
      };
    },
  },

  {
    name: 'export_data_snapshot',
    label: 'Preparing data snapshot',
    description:
      'Generate a sanitized (PII-free) financial snapshot payload and download metadata in JSON or CSV summary format.',
    riskLevel: 'read',
    isWrite: false,
    zodSchema: exportDataSnapshotSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        format: {
          type: Type.STRING,
          enum: ['json', 'csv_summary'],
          description: 'Export format: "json" or "csv_summary" (default: json).',
        },
      },
    },
    executeRead: (userId, args: z.infer<typeof exportDataSnapshotSchema>) => {
      settleSubscriptions.immediate(userId);
      const todayYmd = day();
      const sum = summary(userId);
      const allTx = [...entries(userId)].sort(
        (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
      );
      const allGoals = goals(userId);
      const allSubs = readSubscriptions(userId).map((s) => normalizeSubscription(s, todayYmd));

      const recentTx = allTx.slice(0, 200).map((t) => ({
        id: t.id,
        date: t.date,
        type: t.type,
        category: t.category,
        title: t.title,
        amount: t.amount,
        currency: t.currency,
        paymentMethod: t.paymentMethod,
      }));

      const generatedAt = new Date().toISOString();

      if (args.format === 'csv_summary') {
        const header = 'date,type,category,title,amount,currency,paymentMethod';
        const lines = recentTx.map((t) =>
          [
            csvEscape(t.date),
            csvEscape(t.type),
            csvEscape(t.category),
            csvEscape(t.title),
            csvEscape(t.amount),
            csvEscape(t.currency),
            csvEscape(t.paymentMethod),
          ].join(','),
        );
        const csvContent = [header, ...lines].join('\n');
        return {
          format: 'csv_summary',
          mimeType: 'text/csv',
          filename: `breadbuddy-snapshot-${todayYmd}.csv`,
          generatedAt,
          truncated: allTx.length > recentTx.length,
          counts: {
            transactions: allTx.length,
            includedTransactions: recentTx.length,
            goals: allGoals.length,
            subscriptions: allSubs.length,
          },
          summary: {
            month: sum.month,
            currency: sum.currency,
            allowance: sum.allowance,
            spent: sum.spent,
            remaining: sum.remaining,
          },
          csv: csvContent,
        };
      }

      return {
        format: 'json',
        mimeType: 'application/json',
        filename: `breadbuddy-snapshot-${todayYmd}.json`,
        generatedAt,
        truncated: allTx.length > recentTx.length,
        counts: {
          transactions: allTx.length,
          includedTransactions: recentTx.length,
          goals: allGoals.length,
          subscriptions: allSubs.length,
        },
        snapshot: {
          summary: {
            month: sum.month,
            currency: sum.currency,
            allowance: sum.allowance,
            spent: sum.spent,
            remaining: sum.remaining,
            byCategory: sum.byCategory,
          },
          transactions: recentTx,
          goals: allGoals.map((g) => ({
            id: g.id,
            title: g.title,
            currentAmount: g.current_amount,
            targetAmount: g.target_amount,
            targetDate: g.target_date,
            archived: g.archived,
          })),
          subscriptions: allSubs.map((s) => ({
            id: s.id,
            name: s.name,
            amount: s.amount,
            frequency: s.frequency,
            status: s.status,
            nextDueDate: s.nextDueDate,
          })),
        },
      };
    },
  },

  {
    name: 'list_ai_memories',
    label: 'Checking AI memories',
    description: 'List active personalized memories AI Bro remembers about the user financial habits and preferences.',
    riskLevel: 'read',
    isWrite: false,
    zodSchema: listAiMemoriesSchema,
    executeRead: (userId) => {
      const rows = db
        .prepare(
          `SELECT id, user_id, category, key, summary, confidence, source,
                  last_reinforced_at, expires_at, created_at, updated_at
           FROM ai_memories
           WHERE user_id = ? AND (expires_at IS NULL OR expires_at > datetime('now'))
           ORDER BY updated_at DESC
           LIMIT 50`,
        )
        .all(userId) as Array<{
        id: string;
        user_id: number;
        category: AiMemory['category'];
        key: string;
        summary: string;
        confidence: number;
        source: AiMemory['source'];
        last_reinforced_at: string;
        expires_at: string | null;
        created_at: string;
        updated_at: string;
      }>;

      const memories = rows.map((r) => ({
        id: r.id,
        category: r.category,
        key: r.key,
        summary: r.summary,
        confidence: r.confidence,
        source: r.source,
        updatedAt: r.updated_at,
      }));
      return { count: memories.length, memories };
    },
  },

  // ── 13 WRITE TOOLS (ALWAYS CONFIRMATION_REQUIRED) ──────────────────
  {
    name: 'add_transaction',
    label: 'Preparing new transaction',
    description:
      'Propose adding a new expense or income transaction to the user ledger. Requires explicit user confirmation.',
    riskLevel: 'medium',
    isWrite: true,
    zodSchema: addTransactionSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        type: {
          type: Type.STRING,
          enum: ['expense', 'income'],
          description: 'Whether this is an expense or income.',
        },
        amount: {
          type: Type.NUMBER,
          description: 'Positive amount with at most 2 decimal places.',
        },
        category: {
          type: Type.STRING,
          description:
            'Category such as food, transport, shopping, entertainment, bills, healthcare, education, salary, parents, freelance, investment, savings, miscellaneous.',
        },
        title: {
          type: Type.STRING,
          description: 'Short merchant or item title (1-120 chars).',
        },
        date: {
          type: Type.STRING,
          description: 'Optional YYYY-MM-DD date (defaults to today).',
        },
        paymentMethod: {
          type: Type.STRING,
          description: 'Optional payment method (Cash, UPI / Card, Bank Transfer, Other).',
        },
        description: {
          type: Type.STRING,
          description: 'Optional short note or description (max 200 chars).',
        },
      },
      required: ['type', 'amount', 'category', 'title'],
    },
    prepareWrite: (userId, args: z.infer<typeof addTransactionSchema>) => {
      const prof = profile(userId);
      const txDate = args.date ?? day();
      const duplicate = findRecentDuplicateTransaction(entries(userId), {
        type: args.type,
        amount: args.amount,
        title: args.title,
        date: txDate,
      });
      const verb = args.type === 'income' ? 'Add income' : 'Log expense';
      const summaryText = `${verb}: ${formatAmount(args.amount, prof.currency)} for "${args.title}" (${args.category})${duplicate ? ' — ⚠️ similar entry logged within 2 mins' : ''}`;
      return {
        summary: summaryText,
        preview: {
          type: args.type,
          amount: args.amount,
          currency: prof.currency,
          category: args.category.toLowerCase(),
          emoji: lookupStoredCategoryEmoji(userId, args.category) ?? null,
          title: args.title,
          date: txDate,
          paymentMethod: args.paymentMethod ?? 'Other',
          description: args.description ?? null,
          duplicateDetected: Boolean(duplicate),
          warning: duplicate
            ? `An identical ${args.type} ("${duplicate.title}" for ${formatAmount(duplicate.amount, prof.currency)}) was already logged within the last 2 minutes.`
            : undefined,
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof addTransactionSchema>) => {
      const created = db
        .transaction(() => {
          const list = entries(userId);
          const txDate = args.date ?? day();
          const duplicate = findRecentDuplicateTransaction(list, {
            type: args.type,
            amount: args.amount,
            title: args.title,
            date: txDate,
          });
          if (duplicate) {
            throw new Error(
              'Duplicate transaction blocked: an identical entry was already logged within the last 2 minutes.',
            );
          }

          const now = new Date();
          const category = args.category.trim().toLowerCase();
          const emoji = lookupStoredCategoryEmoji(userId, category) ?? emojiForCategory(category);
          const base = newExpense(userId, args.amount, category, args.title.trim(), emoji);
          const isBackdated = txDate !== day(now);
          const entry: Entry = {
            ...base,
            id: uniqueNumericId(list.map((t) => t.id)),
            type: args.type,
            date: txDate,
            time: isBackdated ? '12:00' : now.toTimeString().slice(0, 5),
            created_at: isBackdated ? `${txDate}T12:00:00.000Z` : now.toISOString(),
            paymentMethod: args.paymentMethod?.trim() || 'Other',
            ...(args.description ? { description: args.description.trim() } : {}),
          };

          const nextList = [entry, ...list];
          const serialized = JSON.stringify(nextList);
          if (!validValue(userId, ledgerKey(userId), serialized)) {
            throw new Error('Transaction failed ledger validation.');
          }
          put(userId, ledgerKey(userId), serialized);
          return entry;
        })
        .immediate();

      return {
        result: { transaction: created },
        mutated: {
          keys: [ledgerKey(userId)],
          userProfileChanged: false,
          summaryChanged: true,
        },
      };
    },
  },

  {
    name: 'update_transaction',
    label: 'Preparing transaction update',
    description:
      'Propose updating an existing transaction matched by transactionId, matchTitle, or latest: true (amount, category, title, date, or description). Requires explicit user confirmation.',
    riskLevel: 'medium',
    isWrite: true,
    zodSchema: updateTransactionSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        transactionId: { type: Type.NUMBER, description: 'Numeric ID of the transaction to update.' },
        matchTitle: { type: Type.STRING, description: 'Optional existing transaction title to match (newest match).' },
        latest: { type: Type.BOOLEAN, description: 'Set true to target the most recent transaction.' },
        amount: { type: Type.NUMBER, description: 'Optional new positive amount.' },
        category: { type: Type.STRING, description: 'Optional new category.' },
        title: { type: Type.STRING, description: 'Optional new title.' },
        date: { type: Type.STRING, description: 'Optional new YYYY-MM-DD date.' },
        description: { type: Type.STRING, description: 'Optional new description.' },
      },
    },
    prepareWrite: (userId, args: z.infer<typeof updateTransactionSchema>) => {
      const existing = resolveTransactionMatch(entries(userId), {
        transactionId: args.transactionId,
        title: args.matchTitle,
        latest: args.latest,
      });
      if (!existing) {
        throw new Error(
          args.transactionId !== undefined
            ? `Transaction #${args.transactionId} was not found.`
            : 'Could not find a matching transaction to update.',
        );
      }
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (args.amount !== undefined && args.amount !== existing.amount) {
        changes.amount = { from: existing.amount, to: args.amount };
      }
      if (args.category !== undefined && args.category.toLowerCase() !== existing.category) {
        changes.category = { from: existing.category, to: args.category.toLowerCase() };
      }
      if (args.title !== undefined && args.title !== existing.title) {
        changes.title = { from: existing.title, to: args.title };
      }
      if (args.date !== undefined && args.date !== existing.date) {
        changes.date = { from: existing.date, to: args.date };
      }
      if (args.description !== undefined && args.description !== existing.description) {
        changes.description = { from: existing.description ?? '', to: args.description };
      }

      return {
        summary: `Update transaction "${existing.title}" (${formatAmount(existing.amount, existing.currency)})`,
        normalizedArgs: {
          ...args,
          transactionId: existing.id,
        },
        preview: {
          transactionId: existing.id,
          currentTitle: existing.title,
          currentType: existing.type,
          currentAmount: existing.amount,
          currentCategory: existing.category,
          emoji:
            (args.category ? lookupStoredCategoryEmoji(userId, args.category) : undefined) ??
            existing.emoji ??
            null,
          currency: existing.currency,
          changes,
          linkedGoalId: existing.goalId ?? null,
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof updateTransactionSchema>) => {
      const outcome = db
        .transaction(() => {
          const rows = entries(userId);
          const matched = resolveTransactionMatch(rows, {
            transactionId: args.transactionId,
            title: args.matchTitle,
            latest: args.latest,
          });
          const idx = matched ? rows.findIndex((t) => t.id === matched.id) : -1;
          if (idx < 0) throw new Error('Matching transaction was not found.');
          const previous = rows[idx];
          const nextCategory = args.category ? args.category.trim().toLowerCase() : previous.category;
          const replacement: Entry = {
            ...previous,
            amount: args.amount ?? previous.amount,
            category: nextCategory,
            emoji: args.category
              ? (lookupStoredCategoryEmoji(userId, nextCategory) ?? emojiForCategory(nextCategory))
              : previous.emoji,
            title: args.title ? args.title.trim() : previous.title,
            date: args.date ?? previous.date,
            ...(args.description !== undefined ? { description: args.description.trim() } : {}),
            ...(previous.renewalKey ? { renewalKey: previous.renewalKey } : {}),
          };
          if (args.date && args.date !== previous.date) {
            replacement.created_at = `${args.date}T${previous.time || '12:00'}:00.000Z`;
          }

          const mutatedKeys = [ledgerKey(userId)];

          // Enforce linked goal invariant matching client financeEngine.changeTransaction
          if (previous.goalId !== undefined) {
            const goalList = goals(userId);
            const goal = goalList.find((g) => g.id === previous.goalId);
            if (goal) {
              const stillLinked =
                replacement.type === 'expense' && replacement.category === 'savings';
              if (stillLinked) {
                replacement.goalId = goal.id;
              } else {
                delete replacement.goalId;
              }
              const balanceCents =
                cents(goal.current_amount) -
                cents(previous.amount) +
                (stillLinked ? cents(replacement.amount) : 0);
              if (balanceCents < 0 || balanceCents > cents(goal.target_amount)) {
                throw new Error(
                  'This change would put the linked savings goal outside its valid target range.',
                );
              }
              if (
                goal.current_amount >= goal.target_amount ||
                balanceCents / 100 >= goal.target_amount
              ) {
                goal.archived = balanceCents / 100 >= goal.target_amount;
              }
              goal.current_amount = balanceCents / 100;
              const serializedGoals = JSON.stringify(goalList);
              if (!validValue(userId, goalKey(userId), serializedGoals)) {
                throw new Error('Linked goal update failed validation.');
              }
              put(userId, goalKey(userId), serializedGoals);
              mutatedKeys.push(goalKey(userId));
            }
          }

          rows[idx] = replacement;
          const serializedTx = JSON.stringify(rows);
          if (!validValue(userId, ledgerKey(userId), serializedTx)) {
            throw new Error('Updated transaction failed ledger validation.');
          }
          put(userId, ledgerKey(userId), serializedTx);
          return { transaction: replacement, mutatedKeys };
        })
        .immediate();

      return {
        result: { transaction: outcome.transaction },
        mutated: {
          keys: outcome.mutatedKeys,
          userProfileChanged: false,
          summaryChanged: true,
        },
      };
    },
  },

  {
    name: 'delete_transaction',
    label: 'Preparing transaction deletion',
    description:
      'Propose permanently deleting a transaction matched by transactionId, title, or latest: true (and reversing linked savings goal progress if applicable). Requires explicit user confirmation.',
    riskLevel: 'high',
    isWrite: true,
    zodSchema: deleteTransactionSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        transactionId: { type: Type.NUMBER, description: 'Numeric ID of the transaction to delete.' },
        title: { type: Type.STRING, description: 'Optional transaction title to match (newest match).' },
        latest: { type: Type.BOOLEAN, description: 'Set true to delete the most recent transaction.' },
      },
    },
    prepareWrite: (userId, args: z.infer<typeof deleteTransactionSchema>) => {
      const existing = resolveTransactionMatch(entries(userId), {
        transactionId: args.transactionId,
        title: args.title,
        latest: args.latest,
      });
      if (!existing) {
        throw new Error(
          args.transactionId !== undefined
            ? `Transaction #${args.transactionId} was not found.`
            : 'Could not find a matching transaction to delete.',
        );
      }
      return {
        summary: `Delete ${existing.type}: "${existing.title}" (${formatAmount(existing.amount, existing.currency)} on ${existing.date})`,
        normalizedArgs: {
          ...args,
          transactionId: existing.id,
        },
        preview: {
          transactionId: existing.id,
          type: existing.type,
          title: existing.title,
          amount: existing.amount,
          currency: existing.currency,
          category: existing.category,
          emoji: existing.emoji || lookupStoredCategoryEmoji(userId, existing.category) || null,
          date: existing.date,
          reversesLinkedGoal: existing.goalId !== undefined,
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof deleteTransactionSchema>) => {
      const outcome = db
        .transaction(() => {
          const list = entries(userId);
          const entry = resolveTransactionMatch(list, {
            transactionId: args.transactionId,
            title: args.title,
            latest: args.latest,
          });
          if (!entry) throw new Error('Matching transaction was not found.');

          const mutatedKeys = [ledgerKey(userId)];
          if (entry.goalId !== undefined) {
            const saved = goals(userId);
            const goal = saved.find((g) => g.id === entry.goalId);
            if (goal) {
              if (cents(goal.current_amount) < cents(entry.amount)) {
                throw new Error(
                  'Cannot delete this linked savings contribution because the goal balance is smaller than the deposit.',
                );
              }
              if (goal.current_amount >= goal.target_amount) goal.archived = false;
              goal.current_amount = (cents(goal.current_amount) - cents(entry.amount)) / 100;
              put(userId, goalKey(userId), JSON.stringify(saved));
              mutatedKeys.push(goalKey(userId));
            }
          }

          put(userId, ledgerKey(userId), JSON.stringify(list.filter((t) => t.id !== entry.id)));
          return { deleted: entry, mutatedKeys };
        })
        .immediate();

      return {
        result: { deletedTransactionId: outcome.deleted.id, title: outcome.deleted.title },
        mutated: {
          keys: outcome.mutatedKeys,
          userProfileChanged: false,
          summaryChanged: true,
        },
      };
    },
  },

  {
    name: 'update_allowance',
    label: 'Preparing allowance update',
    description:
      'Propose updating the user monthly allowance and optionally their currency symbol. Requires explicit user confirmation.',
    riskLevel: 'high',
    isWrite: true,
    zodSchema: updateAllowanceSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        monthlyAllowance: {
          type: Type.NUMBER,
          description: 'New monthly allowance amount (>= 0).',
        },
        currency: {
          type: Type.STRING,
          enum: [...SUPPORTED_CURRENCIES],
          description: 'Optional currency symbol (₹, $, €, £, ¥, ₩).',
        },
      },
      required: ['monthlyAllowance'],
    },
    prepareWrite: (userId, args: z.infer<typeof updateAllowanceSchema>) => {
      const current = profile(userId);
      const nextCurrency = args.currency ?? current.currency;
      return {
        summary: `Update monthly allowance from ${formatAmount(current.monthly_allowance, current.currency)} to ${formatAmount(args.monthlyAllowance, nextCurrency)}`,
        preview: {
          previousAllowance: current.monthly_allowance,
          newAllowance: args.monthlyAllowance,
          previousCurrency: current.currency,
          newCurrency: nextCurrency,
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof updateAllowanceSchema>) => {
      const outcome = db
        .transaction(() => {
          const current = profile(userId);
          const nextCurrency = args.currency ?? current.currency;
          db.prepare('UPDATE users SET monthly_allowance = ?, currency = ? WHERE id = ?').run(
            args.monthlyAllowance,
            nextCurrency,
            userId,
          );
          const mutatedKeys: string[] = [];
          if (args.currency && args.currency !== current.currency) {
            const prefsKey = `breadbuddy_prefs_${userId}`;
            const existingPrefs = safeJsonParse<Record<string, unknown>>(
              get(userId, prefsKey)?.value,
              {},
            );
            put(userId, prefsKey, JSON.stringify({ ...existingPrefs, currency: nextCurrency }));
            mutatedKeys.push(prefsKey);
          }
          return { monthlyAllowance: args.monthlyAllowance, currency: nextCurrency, mutatedKeys };
        })
        .immediate();

      return {
        result: {
          monthlyAllowance: outcome.monthlyAllowance,
          currency: outcome.currency,
        },
        mutated: {
          keys: outcome.mutatedKeys,
          userProfileChanged: true,
          summaryChanged: true,
        },
      };
    },
  },

  {
    name: 'start_new_budget_cycle',
    label: 'Preparing new budget cycle',
    description:
      'Propose resetting the 30-day budget cycle anchor to right now so current cycle tracking starts fresh. Requires explicit user confirmation.',
    riskLevel: 'high',
    isWrite: true,
    zodSchema: startNewBudgetCycleSchema,
    prepareWrite: (userId) => {
      const existingCycle = get(userId, cycleKey(userId))?.value ?? null;
      return {
        summary: 'Start a fresh 30-day budget cycle starting today',
        preview: {
          previousCycleStart: existingCycle,
          newCycleStart: new Date().toISOString(),
          note: 'Past transactions remain in your history; current-cycle totals reset from now.',
        },
      };
    },
    executeWrite: (userId) => {
      const startedAt = db
        .transaction(() => {
          const nowIso = new Date().toISOString();
          put(userId, cycleKey(userId), nowIso);
          return nowIso;
        })
        .immediate();

      return {
        result: { cycleStart: startedAt },
        mutated: {
          keys: [cycleKey(userId)],
          userProfileChanged: false,
          summaryChanged: true,
        },
      };
    },
  },

  {
    name: 'create_goal',
    label: 'Preparing new savings goal',
    description:
      'Propose creating a new savings goal with a title, target amount, optional emoji, and optional target date. Requires explicit user confirmation.',
    riskLevel: 'medium',
    isWrite: true,
    zodSchema: createGoalSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Goal title (1-100 chars).' },
        targetAmount: { type: Type.NUMBER, description: 'Positive target savings amount.' },
        emoji: { type: Type.STRING, description: 'Optional emoji icon (default 🎯).' },
        targetDate: { type: Type.STRING, description: 'Optional YYYY-MM-DD target date.' },
      },
      required: ['title', 'targetAmount'],
    },
    prepareWrite: (userId, args: z.infer<typeof createGoalSchema>) => {
      const prof = profile(userId);
      return {
        summary: `Create savings goal "${args.title}" with target ${formatAmount(args.targetAmount, prof.currency)}`,
        preview: {
          title: args.title,
          targetAmount: args.targetAmount,
          currency: prof.currency,
          emoji: args.emoji ?? '🎯',
          targetDate: args.targetDate ?? null,
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof createGoalSchema>) => {
      const created = db
        .transaction(() => {
          const list = goals(userId);
          const goal: Goal = {
            id: uniqueNumericId(list.map((g) => g.id)),
            title: args.title.trim(),
            emoji: args.emoji?.trim() || '🎯',
            archived: false,
            current_amount: 0,
            target_amount: args.targetAmount,
            target_date: args.targetDate ?? null,
            created_at: new Date().toISOString(),
          };
          const serialized = JSON.stringify([goal, ...list]);
          if (!validValue(userId, goalKey(userId), serialized)) {
            throw new Error('New goal failed validation.');
          }
          put(userId, goalKey(userId), serialized);
          return goal;
        })
        .immediate();

      return {
        result: { goal: created },
        mutated: {
          keys: [goalKey(userId)],
          userProfileChanged: false,
          summaryChanged: false,
        },
      };
    },
  },

  {
    name: 'fund_goal',
    label: 'Preparing goal contribution',
    description:
      'Propose transferring funds from the current budget balance into a savings goal (creates a linked savings transaction). Requires explicit user confirmation.',
    riskLevel: 'medium',
    isWrite: true,
    zodSchema: fundGoalSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        goalId: { type: Type.NUMBER, description: 'Numeric ID of the goal (optional if goalTitle is provided).' },
        goalTitle: { type: Type.STRING, description: 'Title of the goal (optional if goalId is provided).' },
        amount: { type: Type.NUMBER, description: 'Positive deposit amount.' },
      },
      required: ['amount'],
    },
    prepareWrite: (userId, args: z.infer<typeof fundGoalSchema>) => {
      const prof = profile(userId);
      const list = goals(userId);
      const goal = resolveGoalMatch(list, args);
      if (!goal) {
        throw new Error('Could not find a matching savings goal.');
      }
      const remainingNeededCents = Math.max(
        0,
        cents(goal.target_amount) - cents(goal.current_amount),
      );
      if (remainingNeededCents <= 0) {
        throw new Error(`Goal "${goal.title}" is already fully funded.`);
      }
      const cappedDepositCents = Math.min(cents(args.amount), remainingNeededCents);
      const currentSummary = summary(userId);
      if (cappedDepositCents > cents(currentSummary.remaining)) {
        throw new Error(
          `Insufficient remaining balance (${formatAmount(currentSummary.remaining, prof.currency)}) to contribute ${formatAmount(cappedDepositCents / 100, prof.currency)}.`,
        );
      }

      const newCurrent = (cents(goal.current_amount) + cappedDepositCents) / 100;
      return {
        summary: `Contribute ${formatAmount(cappedDepositCents / 100, prof.currency)} to "${goal.title}"`,
        normalizedArgs: {
          ...args,
          goalId: goal.id,
        },
        preview: {
          goalId: goal.id,
          goalTitle: goal.title,
          emoji: goal.emoji || null,
          requestedAmount: args.amount,
          depositAmount: cappedDepositCents / 100,
          capped: cappedDepositCents < cents(args.amount),
          currency: prof.currency,
          previousSaved: goal.current_amount,
          newSaved: newCurrent,
          targetAmount: goal.target_amount,
          willComplete: newCurrent >= goal.target_amount,
          remainingBudgetAfter: (cents(currentSummary.remaining) - cappedDepositCents) / 100,
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof fundGoalSchema>) => {
      const outcome = db
        .transaction(() => {
          const list = goals(userId);
          const goal = resolveGoalMatch(list, args);
          if (!goal) throw new Error('Savings goal not found.');

          const depositCents = Math.min(
            cents(args.amount),
            cents(goal.target_amount) - cents(goal.current_amount),
          );
          if (depositCents <= 0) {
            throw new Error(`Goal "${goal.title}" is already fully funded.`);
          }
          const currentRemainingCents = cents(summary(userId).remaining);
          if (depositCents > currentRemainingCents) {
            throw new Error('Insufficient budget balance for this savings contribution.');
          }

          goal.current_amount = (cents(goal.current_amount) + depositCents) / 100;
          goal.archived = goal.current_amount >= goal.target_amount;

          const txList = entries(userId);
          const entry = newExpense(
            userId,
            depositCents / 100,
            'savings',
            'Savings Contribution',
            goal.emoji,
          );
          entry.id = uniqueNumericId(txList.map((t) => t.id));
          entry.goalId = goal.id;
          entry.description = `Contribution to "${goal.title}"`;

          put(userId, goalKey(userId), JSON.stringify(list));
          put(userId, ledgerKey(userId), JSON.stringify([entry, ...txList]));

          return { goal, transaction: entry, deposited: depositCents / 100 };
        })
        .immediate();

      return {
        result: outcome,
        mutated: {
          keys: [goalKey(userId), ledgerKey(userId)],
          userProfileChanged: false,
          summaryChanged: true,
        },
      };
    },
  },

  {
    name: 'update_goal',
    label: 'Preparing goal update',
    description:
      'Propose updating an existing savings goal matched by goalId or goalTitle (title, targetAmount, emoji, targetDate, or archived status). Requires explicit user confirmation.',
    riskLevel: 'medium',
    isWrite: true,
    zodSchema: updateGoalSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        goalId: { type: Type.NUMBER, description: 'Numeric ID of the goal to update.' },
        goalTitle: { type: Type.STRING, description: 'Title of the goal to update (optional if goalId is provided).' },
        title: { type: Type.STRING, description: 'Optional new title.' },
        targetAmount: { type: Type.NUMBER, description: 'Optional new target amount (>= current saved).' },
        emoji: { type: Type.STRING, description: 'Optional new emoji.' },
        targetDate: { type: Type.STRING, description: 'Optional new YYYY-MM-DD target date.' },
        archived: { type: Type.BOOLEAN, description: 'Optional archive flag.' },
      },
    },
    prepareWrite: (userId, args: z.infer<typeof updateGoalSchema>) => {
      const prof = profile(userId);
      const goal = resolveGoalMatch(goals(userId), {
        goalId: args.goalId,
        goalTitle: args.goalTitle,
      });
      if (!goal) {
        throw new Error(
          args.goalId !== undefined
            ? `Goal #${args.goalId} was not found.`
            : 'Could not find a matching savings goal.',
        );
      }
      if (args.targetAmount !== undefined && cents(args.targetAmount) < cents(goal.current_amount)) {
        throw new Error(
          `Target amount (${formatAmount(args.targetAmount, prof.currency)}) cannot be less than already saved (${formatAmount(goal.current_amount, prof.currency)}).`,
        );
      }
      return {
        summary: `Update goal "${goal.title}"`,
        normalizedArgs: {
          ...args,
          goalId: goal.id,
        },
        preview: {
          goalId: goal.id,
          currentTitle: goal.title,
          emoji: goal.emoji || null,
          currency: prof.currency,
          updates: {
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.targetAmount !== undefined ? { targetAmount: args.targetAmount } : {}),
            ...(args.emoji !== undefined ? { emoji: args.emoji } : {}),
            ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
            ...(args.archived !== undefined ? { archived: args.archived } : {}),
          },
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof updateGoalSchema>) => {
      const updated = db
        .transaction(() => {
          const list = goals(userId);
          const goal = resolveGoalMatch(list, {
            goalId: args.goalId,
            goalTitle: args.goalTitle,
          });
          if (!goal) throw new Error('Matching savings goal was not found.');
          if (args.targetAmount !== undefined && cents(args.targetAmount) < cents(goal.current_amount)) {
            throw new Error('Target amount cannot be lower than current saved amount.');
          }
          if (args.title !== undefined) goal.title = args.title.trim();
          if (args.targetAmount !== undefined) goal.target_amount = args.targetAmount;
          if (args.emoji !== undefined) goal.emoji = args.emoji.trim();
          if (args.targetDate !== undefined) goal.target_date = args.targetDate;
          if (args.archived !== undefined) {
            goal.archived = args.archived;
          } else if (args.targetAmount !== undefined) {
            goal.archived = goal.current_amount >= goal.target_amount;
          }

          const serialized = JSON.stringify(list);
          if (!validValue(userId, goalKey(userId), serialized)) {
            throw new Error('Updated goal failed validation.');
          }
          put(userId, goalKey(userId), serialized);
          return goal;
        })
        .immediate();

      return {
        result: { goal: updated },
        mutated: {
          keys: [goalKey(userId)],
          userProfileChanged: false,
          summaryChanged: false,
        },
      };
    },
  },

  {
    name: 'delete_goal',
    label: 'Preparing goal deletion',
    description:
      'Propose deleting a savings goal matched by goalId or goalTitle. Requires explicit user confirmation.',
    riskLevel: 'high',
    isWrite: true,
    zodSchema: deleteGoalSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        goalId: { type: Type.NUMBER, description: 'Numeric ID of the goal to delete.' },
        goalTitle: { type: Type.STRING, description: 'Title of the goal to delete (optional if goalId is provided).' },
      },
    },
    prepareWrite: (userId, args: z.infer<typeof deleteGoalSchema>) => {
      const prof = profile(userId);
      const goal = resolveGoalMatch(goals(userId), {
        goalId: args.goalId,
        goalTitle: args.goalTitle,
      });
      if (!goal) {
        throw new Error(
          args.goalId !== undefined
            ? `Goal #${args.goalId} was not found.`
            : 'Could not find a matching savings goal.',
        );
      }
      return {
        summary: `Delete savings goal "${goal.title}" (${formatAmount(goal.current_amount, prof.currency)} / ${formatAmount(goal.target_amount, prof.currency)})`,
        normalizedArgs: {
          ...args,
          goalId: goal.id,
        },
        preview: {
          goalId: goal.id,
          title: goal.title,
          emoji: goal.emoji || null,
          currentAmount: goal.current_amount,
          targetAmount: goal.target_amount,
          currency: prof.currency,
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof deleteGoalSchema>) => {
      const removed = db
        .transaction(() => {
          const list = goals(userId);
          const target = resolveGoalMatch(list, {
            goalId: args.goalId,
            goalTitle: args.goalTitle,
          });
          if (!target) throw new Error('Matching savings goal was not found.');
          put(
            userId,
            goalKey(userId),
            JSON.stringify(list.filter((g) => g.id !== target.id)),
          );
          return target;
        })
        .immediate();

      return {
        result: { deletedGoalId: removed.id, title: removed.title },
        mutated: {
          keys: [goalKey(userId)],
          userProfileChanged: false,
          summaryChanged: false,
        },
      };
    },
  },

  {
    name: 'create_subscription',
    label: 'Preparing new subscription',
    description:
      'Propose adding a recurring subscription (e.g. Spotify, Netflix, gym). Requires explicit user confirmation.',
    riskLevel: 'medium',
    isWrite: true,
    zodSchema: createSubscriptionSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Subscription name (1-80 chars).' },
        amount: { type: Type.NUMBER, description: 'Positive recurring charge amount.' },
        frequency: {
          type: Type.STRING,
          enum: [...SUB_FREQUENCIES],
          description: 'Billing frequency.',
        },
        category: { type: Type.STRING, description: 'Optional category (default: Entertainment/Other).' },
        emoji: { type: Type.STRING, description: 'Optional emoji icon (default 📺).' },
        nextDueDate: { type: Type.STRING, description: 'Optional YYYY-MM-DD next billing date.' },
        interval: { type: Type.INTEGER, description: 'Required for custom frequency (1-3650).' },
        intervalType: {
          type: Type.STRING,
          enum: ['days', 'months'],
          description: 'Required for custom frequency.',
        },
        reminderEnabled: { type: Type.BOOLEAN, description: 'Enable renewal reminder (default: true).' },
      },
      required: ['name', 'amount', 'frequency'],
    },
    prepareWrite: (userId, args: z.infer<typeof createSubscriptionSchema>) => {
      const prof = profile(userId);
      const todayYmd = day();
      const candidate = normalizeSubscription(
        {
          id: Date.now(),
          name: args.name.trim(),
          amount: args.amount,
          cost: args.amount,
          frequency: args.frequency,
          category: args.category?.trim() || 'Other',
          emoji: args.emoji?.trim() || '📺',
          nextDueDate: args.nextDueDate,
          interval: args.interval,
          intervalType: args.intervalType,
          reminderEnabled: args.reminderEnabled ?? true,
          status: 'active',
        },
        todayYmd,
      );
      if (!validSubscription(candidate)) {
        throw new Error('Subscription schedule or fields are invalid.');
      }
      return {
        summary: `Add ${args.frequency.replace(/_/g, ' ')} subscription "${candidate.name}" for ${formatAmount(candidate.amount, prof.currency)}`,
        preview: {
          name: candidate.name,
          amount: candidate.amount,
          currency: prof.currency,
          frequency: candidate.frequency,
          monthlyEquivalent: monthlyEquivalent(candidate),
          nextDueDate: candidate.nextDueDate,
          category: candidate.category,
          emoji: candidate.emoji,
          reminderEnabled: candidate.reminderEnabled,
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof createSubscriptionSchema>) => {
      const outcome = db
        .transaction(() => {
          const todayYmd = day();
          const list = readSubscriptions(userId);
          const sub = normalizeSubscription(
            {
              id: uniqueNumericId(list.map((s) => s.id)),
              name: args.name.trim(),
              amount: args.amount,
              cost: args.amount,
              frequency: args.frequency,
              category: args.category?.trim() || 'Other',
              emoji: args.emoji?.trim() || '📺',
              nextDueDate: args.nextDueDate,
              interval: args.interval,
              intervalType: args.intervalType,
              reminderEnabled: args.reminderEnabled ?? true,
              status: 'active',
            },
            todayYmd,
          );
          if (!validSubscription(sub)) {
            throw new Error('Subscription failed validation.');
          }
          const nextList = [sub, ...list];
          const rows = entries(userId);
          const settled = renew(nextList, rows, profile(userId).currency, new Date());
          const finalSubs = settled.changed ? settled.subscriptions : nextList;
          const serializedSubs = JSON.stringify(finalSubs);
          if (!validValue(userId, subscriptionKey(userId), serializedSubs)) {
            throw new Error('Subscription list failed validation.');
          }
          put(userId, subscriptionKey(userId), serializedSubs);

          const mutatedKeys = [subscriptionKey(userId)];
          let settledCharges = 0;
          if (settled.charges.length > 0) {
            put(userId, ledgerKey(userId), JSON.stringify([...settled.charges, ...rows]));
            mutatedKeys.push(ledgerKey(userId));
            settledCharges = settled.charges.length;
          }
          const savedSub = finalSubs.find((s) => s.id === sub.id) ?? sub;
          return { subscription: savedSub, settledCharges, mutatedKeys };
        })
        .immediate();

      return {
        result: {
          subscription: outcome.subscription,
          settledCharges: outcome.settledCharges,
        },
        mutated: {
          keys: outcome.mutatedKeys,
          userProfileChanged: false,
          summaryChanged: outcome.settledCharges > 0,
        },
      };
    },
  },

  {
    name: 'update_subscription',
    label: 'Preparing subscription update',
    description:
      'Propose updating a subscription matched by subscriptionId or subscriptionName (status: active, paused, cancelled, archived; amount; name; or reminderEnabled). Requires explicit user confirmation.',
    riskLevel: 'medium',
    isWrite: true,
    zodSchema: updateSubscriptionSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        subscriptionId: { type: Type.NUMBER, description: 'Numeric ID of the subscription.' },
        subscriptionName: { type: Type.STRING, description: 'Name of the subscription (optional if subscriptionId is provided).' },
        status: {
          type: Type.STRING,
          enum: [...SUB_STATUSES],
          description: 'Optional new status.',
        },
        amount: { type: Type.NUMBER, description: 'Optional new positive charge amount.' },
        name: { type: Type.STRING, description: 'Optional new name.' },
        reminderEnabled: { type: Type.BOOLEAN, description: 'Optional reminder toggle.' },
      },
    },
    prepareWrite: (userId, args: z.infer<typeof updateSubscriptionSchema>) => {
      const prof = profile(userId);
      const sub = resolveSubscriptionMatch(readSubscriptions(userId), {
        subscriptionId: args.subscriptionId,
        subscriptionName: args.subscriptionName,
      });
      if (!sub) {
        throw new Error(
          args.subscriptionId !== undefined
            ? `Subscription #${args.subscriptionId} was not found.`
            : 'Could not find a matching subscription.',
        );
      }
      return {
        summary: `Update subscription "${sub.name}"${args.status ? ` (status -> ${args.status})` : ''}`,
        normalizedArgs: {
          ...args,
          subscriptionId: sub.id,
        },
        preview: {
          subscriptionId: sub.id,
          currentName: sub.name,
          emoji: sub.emoji || null,
          currentStatus: sub.status,
          currentAmount: sub.amount,
          currency: prof.currency,
          updates: {
            ...(args.name !== undefined ? { name: args.name } : {}),
            ...(args.status !== undefined ? { status: args.status } : {}),
            ...(args.amount !== undefined ? { amount: args.amount } : {}),
            ...(args.reminderEnabled !== undefined
              ? { reminderEnabled: args.reminderEnabled }
              : {}),
          },
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof updateSubscriptionSchema>) => {
      const updated = db
        .transaction(() => {
          const list = readSubscriptions(userId);
          const matched = resolveSubscriptionMatch(list, {
            subscriptionId: args.subscriptionId,
            subscriptionName: args.subscriptionName,
          });
          const idx = matched ? list.findIndex((s) => s.id === matched.id) : -1;
          if (idx < 0) throw new Error('Matching subscription was not found.');

          const prev = normalizeSubscription(list[idx]);
          const next: Subscription = {
            ...prev,
            ...(args.name !== undefined ? { name: args.name.trim() } : {}),
            ...(args.amount !== undefined ? { amount: args.amount, cost: args.amount } : {}),
            ...(args.status !== undefined ? { status: args.status } : {}),
            ...(args.reminderEnabled !== undefined
              ? { reminderEnabled: args.reminderEnabled }
              : {}),
          };

          // Applying nextOnOrAfter resume rule when resuming a paused/inactive subscription
          if (args.status === 'active' && prev.status !== 'active') {
            const todayForSub = calendarDay(new Date(), next.timeZone);
            next.nextDueDate = nextOnOrAfter(next, todayForSub);
          }

          if (!validSubscription(next)) {
            throw new Error('Updated subscription failed validation.');
          }
          list[idx] = next;
          const serialized = JSON.stringify(list);
          if (!validValue(userId, subscriptionKey(userId), serialized)) {
            throw new Error('Updated subscription list failed validation.');
          }
          put(userId, subscriptionKey(userId), serialized);
          return next;
        })
        .immediate();

      return {
        result: { subscription: updated },
        mutated: {
          keys: [subscriptionKey(userId)],
          userProfileChanged: false,
          summaryChanged: false,
        },
      };
    },
  },

  {
    name: 'delete_subscription',
    label: 'Preparing subscription deletion',
    description:
      'Propose deleting a recurring subscription matched by subscriptionId or subscriptionName (past transactions in the ledger are preserved). Requires explicit user confirmation.',
    riskLevel: 'high',
    isWrite: true,
    zodSchema: deleteSubscriptionSchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        subscriptionId: { type: Type.NUMBER, description: 'Numeric ID of the subscription to delete.' },
        subscriptionName: { type: Type.STRING, description: 'Name of the subscription to delete (optional if subscriptionId is provided).' },
      },
    },
    prepareWrite: (userId, args: z.infer<typeof deleteSubscriptionSchema>) => {
      const prof = profile(userId);
      const sub = resolveSubscriptionMatch(readSubscriptions(userId), {
        subscriptionId: args.subscriptionId,
        subscriptionName: args.subscriptionName,
      });
      if (!sub) {
        throw new Error(
          args.subscriptionId !== undefined
            ? `Subscription #${args.subscriptionId} was not found.`
            : 'Could not find a matching subscription.',
        );
      }
      return {
        summary: `Delete subscription "${sub.name}" (${formatAmount(sub.amount, prof.currency)})`,
        normalizedArgs: {
          ...args,
          subscriptionId: sub.id,
        },
        preview: {
          subscriptionId: sub.id,
          name: sub.name,
          emoji: sub.emoji || null,
          amount: sub.amount,
          currency: prof.currency,
          frequency: sub.frequency,
          note: 'Past renewal charges in your transaction history will be preserved.',
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof deleteSubscriptionSchema>) => {
      const removed = db
        .transaction(() => {
          const list = readSubscriptions(userId);
          const target = resolveSubscriptionMatch(list, {
            subscriptionId: args.subscriptionId,
            subscriptionName: args.subscriptionName,
          });
          if (!target) throw new Error('Matching subscription was not found.');
          put(
            userId,
            subscriptionKey(userId),
            JSON.stringify(list.filter((s) => s.id !== target.id)),
          );
          return target;
        })
        .immediate();

      return {
        result: { deletedSubscriptionId: removed.id, name: removed.name },
        mutated: {
          keys: [subscriptionKey(userId)],
          userProfileChanged: false,
          summaryChanged: false,
        },
      };
    },
  },

  {
    name: 'update_ai_personality',
    label: 'Preparing personality switch',
    description:
      'Propose switching the user AI Bro personality mode to bestie, professional, coach, or calm. Requires explicit user confirmation.',
    riskLevel: 'low',
    isWrite: true,
    zodSchema: updateAiPersonalitySchema,
    geminiParameters: {
      type: Type.OBJECT,
      properties: {
        personality: {
          type: Type.STRING,
          enum: [...PERSONALITIES],
          description: 'Target AI Bro personality: bestie, professional, coach, or calm.',
        },
      },
      required: ['personality'],
    },
    prepareWrite: (userId, args: z.infer<typeof updateAiPersonalitySchema>) => {
      const prefs = safeJsonParse<Record<string, unknown>>(
        get(userId, `breadbuddy_prefs_${userId}`)?.value,
        {},
      );
      const current = (prefs.aiBroPersonality as Personality) || 'bestie';
      return {
        summary: `Switch AI Bro personality from ${current.toUpperCase()} to ${args.personality.toUpperCase()}`,
        preview: {
          previousPersonality: current,
          newPersonality: args.personality,
        },
      };
    },
    executeWrite: (userId, args: z.infer<typeof updateAiPersonalitySchema>) => {
      const prefsKey = `breadbuddy_prefs_${userId}`;
      db.transaction(() => {
        const current = safeJsonParse<Record<string, unknown>>(get(userId, prefsKey)?.value, {});
        put(
          userId,
          prefsKey,
          JSON.stringify({ ...current, aiBroPersonality: args.personality }),
        );
      }).immediate();

      return {
        result: { personality: args.personality },
        mutated: {
          keys: [prefsKey],
          userProfileChanged: false,
          summaryChanged: false,
        },
      };
    },
  },
];

// ── Public Registry & Execution Exports ───────────────────────────────

const INTERNAL_MAP = new Map<string, InternalToolSpec>(TOOLS_LIST.map((t) => [t.name, t]));

export const TOOL_REGISTRY: Readonly<Record<string, ToolDefinition>> = Object.freeze(
  Object.fromEntries(
    TOOLS_LIST.map((t) => [
      t.name,
      {
        name: t.name,
        description: t.description,
        riskLevel: t.riskLevel,
        isWrite: t.isWrite,
        parameters: (t.geminiParameters as Record<string, unknown>) ?? {},
      } satisfies ToolDefinition,
    ]),
  ),
);

export function getToolLabel(name: string): string {
  return INTERNAL_MAP.get(name)?.label ?? `Running ${name}`;
}

export function isWriteTool(name: string): boolean {
  return Boolean(INTERNAL_MAP.get(name)?.isWrite);
}

export function getGeminiFunctionDeclarations(): FunctionDeclaration[] {
  return TOOLS_LIST.map((t) => {
    const decl: FunctionDeclaration = {
      name: t.name,
      description: t.description,
    };
    if (t.geminiParameters) {
      decl.parameters = t.geminiParameters;
    }
    return decl;
  });
}

export function executeReadTool(
  userId: number,
  name: string,
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  const spec = INTERNAL_MAP.get(name);
  if (!spec) {
    throw new Error(`Unknown tool: ${name}`);
  }
  if (spec.isWrite || !spec.executeRead) {
    throw new Error(`Tool "${name}" is a write operation and requires user confirmation.`);
  }
  const parsed = spec.zodSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    throw new Error(`Invalid arguments for ${name}: ${formatZodError(parsed.error)}`);
  }
  return spec.executeRead(userId, parsed.data);
}

export function prepareWriteTool(
  userId: number,
  name: string,
  rawArgs: Record<string, unknown>,
): PreparedWriteAction {
  const spec = INTERNAL_MAP.get(name);
  if (!spec) {
    throw new Error(`Unknown tool: ${name}`);
  }
  if (!spec.isWrite || !spec.prepareWrite || spec.riskLevel === 'read') {
    throw new Error(`Tool "${name}" is not a write operation.`);
  }
  const parsed = spec.zodSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    throw new Error(`Invalid arguments for ${name}: ${formatZodError(parsed.error)}`);
  }
  const validatedArgs = parsed.data as Record<string, unknown>;
  const { summary: actionSummary, preview, normalizedArgs } = spec.prepareWrite(
    userId,
    validatedArgs,
  );
  return {
    operation: spec.name,
    validatedArgs: normalizedArgs ?? validatedArgs,
    riskLevel: spec.riskLevel,
    summary: actionSummary,
    preview,
  };
}

export function executeConfirmedWriteTool(
  userId: number,
  name: string,
  rawArgs: Record<string, unknown>,
): ExecutedWriteResult {
  const spec = INTERNAL_MAP.get(name);
  if (!spec) {
    throw new Error(`Unknown tool: ${name}`);
  }
  if (!spec.isWrite || !spec.executeWrite) {
    throw new Error(`Tool "${name}" is not a write operation.`);
  }
  const parsed = spec.zodSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    throw new Error(`Invalid arguments for ${name}: ${formatZodError(parsed.error)}`);
  }
  return spec.executeWrite(userId, parsed.data);
}
