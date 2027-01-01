import { normalizeSubscription, validSubscription } from './recurrence';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from './db/database';

export const money = z
  .number()
  .min(0)
  .max(100_000_000)
  .refine((n) => Math.round(n * 100) / 100 === n, 'Use at most two decimal places');
export const positiveMoney = money.refine((n) => n > 0);
export const cents = (n: number) => Math.round(n * 100);
export const day = (now = new Date()) =>
  [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');

const transaction = z
  .object({
    id: z.number(),
    type: z.enum(['income', 'expense']),
    amount: positiveMoney,
    currency: z.string(),
    category: z.string().min(1),
    title: z.string(),
    date: z.iso.date(),
    time: z.iso.time(),
    created_at: z.iso.datetime({ offset: true }),
    paymentMethod: z.string(),
    emoji: z.string(),
    description: z.string().optional(),
    notes: z.string().optional(),
    goalId: z.number().optional(),
    renewalKey: z.string().regex(/^[0-9.]+@\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .passthrough();
const goal = z
  .object({
    id: z.number(),
    title: z.string().min(1),
    emoji: z.string(),
    archived: z.boolean(),
    current_amount: money,
    target_amount: positiveMoney,
    target_date: z.string().nullable(),
    created_at: z.string(),
  })
  .passthrough();
export type Entry = z.infer<typeof transaction>;
export type Goal = z.infer<typeof goal>;
export const ledgerKey = (id: number) => 'breadbuddy_transactions_' + id;
export const goalKey = (id: number) => 'breadbuddy_goals_' + id;
export const cycleKey = (id: number) => 'breadbuddy_cycle_start_' + id;

export function validValue(id: number, key: string, value: string) {
  try {
    if (key === cycleKey(id)) return z.iso.datetime().safeParse(value).success;
    if (key === 'breadbuddy_subscriptions_'+id) {
      const list=JSON.parse(value);
      return Array.isArray(list) && list.every(s=>validSubscription(normalizeSubscription(s))) &&
        new Set(list.map(s=>s.id)).size===list.length;
    }
    if (key !== ledgerKey(id) && key !== goalKey(id)) return true;
    const rows = JSON.parse(value);
    const result = (key === ledgerKey(id) ? transaction : goal).array().safeParse(rows);
    if (!result.success || new Set(result.data.map(x=>x.id)).size !== rows.length) return false;
    const keys = result.data.map(x=>x.renewalKey).filter(Boolean);
    return new Set(keys).size===keys.length;
  } catch {
    return false;
  }
}

export function put(id: number, key: string, value: string) {
  const revision = randomUUID();
  db.prepare(
    `INSERT INTO user_data(user_id,key,value,revision) VALUES(?,?,?,?)
    ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value,
      revision=excluded.revision, updated_at=datetime('now')`,
  ).run(id, key, value, revision);
  return revision;
}
export function get(id: number, key: string) {
  return db.prepare('SELECT value,revision FROM user_data WHERE user_id=? AND key=?').get(id, key) as
    { value: string; revision: string } | undefined;
}
export const entries = (id: number): Entry[] => JSON.parse(get(id, ledgerKey(id))?.value ?? '[]');
export const goals = (id: number): Goal[] => JSON.parse(get(id, goalKey(id))?.value ?? '[]');
export function profile(id: number) {
  return db.prepare('SELECT monthly_allowance,currency FROM users WHERE id=?').get(id) as {
    monthly_allowance: number;
    currency: string;
  };
}

export function newExpense(
  id: number,
  amount: number,
  category: string,
  title: string,
  emoji: string,
): Entry {
  const now = new Date();
  return {
    id: Date.now() + Math.random(),
    amount,
    category,
    title,
    emoji,
    type: 'expense',
    currency: profile(id).currency,
    paymentMethod: 'Other',
    date: day(now),
    time: now.toTimeString().slice(0, 5),
    created_at: now.toISOString(),
  };
}

// Import the original API tables once. They remain available as a read-only backup.
export const migrateLedger = db.transaction(() => {
  db.exec('CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)');
  if (db.prepare("SELECT 1 FROM migrations WHERE name='ledger-v1'").get()) return;
  db.exec("ALTER TABLE user_data ADD COLUMN revision TEXT NOT NULL DEFAULT 'legacy'");
  // Prior versions inadvertently uploaded login state along with application data.
  db.exec("DELETE FROM user_data WHERE key IN ('breadbuddy_token','breadbuddy_user')");
  const users = db.prepare('SELECT user_id FROM expenses UNION SELECT user_id FROM goals').all() as {
    user_id: number;
  }[];
  for (const { user_id: id } of users) {
    const tx = entries(id);
    const saved = goals(id);
    const expenses = db.prepare('SELECT * FROM expenses WHERE user_id=?').all(id) as {
      id: number;
      amount: number;
      category: string;
      note: string;
      emoji: string;
      created_at: string;
    }[];
    for (const old of expenses) {
      const created = new Date(old.created_at.replace(' ', 'T') + (old.created_at.includes('T') ? '' : 'Z'));
      tx.push({
        ...newExpense(id, old.amount, old.category, old.note || old.category, old.emoji || '✨'),
        id: tx.some((t) => t.id === old.id) ? -old.id : old.id,
        created_at: created.toISOString(),
        date: day(created),
        time: created.toTimeString().slice(0, 5),
      });
    }
    const oldGoals = db
      .prepare(
        'SELECT id,title,target_amount,current_amount,target_date,created_at FROM goals WHERE user_id=?',
      )
      .all(id) as Goal[];
    for (const old of oldGoals) {
      saved.push({
        ...old,
        id: saved.some((g) => g.id === old.id) ? -old.id : old.id,
        emoji: '🎯',
        archived: old.current_amount >= old.target_amount,
      });
    }
    if (expenses.length) put(id, ledgerKey(id), JSON.stringify(tx));
    if (oldGoals.length) put(id, goalKey(id), JSON.stringify(saved));
  }
  db.prepare("INSERT INTO migrations VALUES('ledger-v1')").run();
});

export type RolloverChoice = 'carry' | 'credit' | 'fresh';

export function rolloverAdjustment(closing: number, allowance: number, choice: RolloverChoice): number {
  return choice === 'fresh' ? allowance - closing : choice === 'credit' ? allowance : 0;
}

// All journal amounts are integer minor units. One decision per account and boundary.
db.exec(`CREATE TABLE IF NOT EXISTS cycle_rollovers (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  anchor TEXT NOT NULL, boundary INTEGER NOT NULL, choice TEXT NOT NULL,
  closing INTEGER NOT NULL, allowance INTEGER NOT NULL, adjustment INTEGER NOT NULL,
  opening INTEGER NOT NULL, recorded_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id, anchor, boundary)
)`);

db.exec(`CREATE TABLE IF NOT EXISTS pending_allowance_changes (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  new_allowance INTEGER NOT NULL,
  effective_date TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
)`);

db.exec(`CREATE TABLE IF NOT EXISTS allowance_change_requests (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  recorded_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id, request_id)
)`);

type Journal = {boundary:number; closing:number; allowance:number; opening:number; adjustment:number; choice:RolloverChoice};
type PendingAllowanceRow = { user_id: number; new_allowance: number; effective_date: string };
type UserApiRow = {
  id: number;
  email: string;
  name: string;
  monthly_allowance: number;
  currency: string;
  vibe: string;
  is_onboarded?: number;
};

function readUserApi(id: number) {
  const row = db
    .prepare('SELECT id, email, name, monthly_allowance, currency, vibe, is_onboarded FROM users WHERE id = ?')
    .get(id) as UserApiRow;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    monthlyAllowance: row.monthly_allowance,
    currency: row.currency,
    vibe: row.vibe,
    isOnboarded: Boolean(row.is_onboarded || row.monthly_allowance > 0),
  };
}

function cycleNetFlowsCents(id: number, anchor: string, now = new Date()): number {
  const cycle = anchor && Number.isFinite(Date.parse(anchor)) ? budgetWindow(anchor, now) : null;
  const month = day(now).slice(0, 7);
  let net = 0;
  for (const row of entries(id)) {
    const inCycle = cycle
      ? Date.parse(row.created_at) >= cycle.start && Date.parse(row.created_at) < cycle.end
      : row.date.startsWith(month);
    if (inCycle) net += (row.type === 'expense' ? -1 : 1) * cents(row.amount);
  }
  return net;
}

export function rolloverState(id:number, now = new Date()) {
  const anchor = get(id, cycleKey(id))?.value || '';
  const created = (db.prepare('SELECT created_at FROM users WHERE id=?').get(id) as {created_at:string}).created_at;
  const since = anchor ? Date.parse(anchor) : Date.parse(created.includes('T') ? created : created.replace(' ','T')+'Z');
  const monthStart = (d:Date) => new Date(d.getFullYear(),d.getMonth(),1).getTime();
  const boundary = anchor ? budgetWindow(anchor,now).start : monthStart(now);
  const first = anchor ? since : monthStart(new Date(since));
  const previous = db.prepare(`SELECT * FROM cycle_rollovers WHERE user_id=? AND anchor=? AND boundary<=?
    ORDER BY boundary DESC LIMIT 1`).get(id,anchor,boundary) as Journal | undefined;
  const currentAllowance = cents(profile(id).monthly_allowance);
  const offset = previous ? previous.opening - previous.allowance : 0;
  const cycleDue = boundary > (previous?.boundary ?? first);
  const pending = db.prepare('SELECT user_id, new_allowance, effective_date FROM pending_allowance_changes WHERE user_id=?')
    .get(id) as PendingAllowanceRow | undefined;
  const today = day(now);
  const pendingDue = Boolean(pending && pending.effective_date <= today);
  const due = cycleDue || pendingDue;

  let currentBalance = currentAllowance + offset;
  if (cycleDue) {
    for (const row of entries(id)) {
      const time = anchor ? Date.parse(row.created_at) : Date.parse(row.date+'T00:00:00');
      if (time >= (previous?.boundary ?? first) && time < boundary)
        currentBalance += (row.type === 'expense' ? -1 : 1) * cents(row.amount);
    }
  } else {
    currentBalance += cycleNetFlowsCents(id, anchor, now);
  }

  const closing = currentBalance;
  const allowance = pendingDue && pending ? pending.new_allowance : currentAllowance;
  const reason: 'cycle' | 'allowance' | undefined = cycleDue ? 'cycle' : pendingDue ? 'allowance' : undefined;
  const previousAllowance = pendingDue ? currentAllowance : undefined;
  const effectiveDate = pendingDue && pending ? pending.effective_date : undefined;
  const scheduled = pending && !pendingDue
    ? { allowance: pending.new_allowance, effectiveDate: pending.effective_date }
    : null;
  const decision = !due && previous?.boundary === boundary ? previous : undefined;

  return {
    anchor,
    boundary,
    due,
    allowance,
    closing,
    currentBalance,
    offset,
    reason,
    previousAllowance,
    effectiveDate,
    scheduled,
    decision,
  };
}

export const applyRollover = db.transaction((id:number, expected: {
  anchor:string; boundary:number; closing:number; allowance:number; choice:RolloverChoice
}) => {
  const state = rolloverState(id);
  const {anchor,boundary,allowance,closing} = state;
  if (anchor!==expected.anchor || boundary!==expected.boundary) return null;
  if (!state.due) {
    return state.decision &&
      state.decision.choice===expected.choice &&
      state.decision.allowance===expected.allowance &&
      state.decision.closing===expected.closing
      ? state
      : null;
  }
  if (closing!==expected.closing || allowance!==expected.allowance) return null;
  const adjustment = rolloverAdjustment(closing, allowance, expected.choice);
  const targetBalance = closing + adjustment;
  const opening = state.reason === 'allowance'
    ? targetBalance - cycleNetFlowsCents(id, anchor)
    : targetBalance;
  const pending = db.prepare('SELECT user_id, new_allowance, effective_date FROM pending_allowance_changes WHERE user_id=?')
    .get(id) as PendingAllowanceRow | undefined;
  if (pending && pending.effective_date <= day()) {
    db.prepare('UPDATE users SET monthly_allowance=? WHERE id=?').run(allowance / 100, id);
    db.prepare('DELETE FROM pending_allowance_changes WHERE user_id=?').run(id);
  }
  db.prepare(`INSERT INTO cycle_rollovers(user_id,anchor,boundary,choice,closing,allowance,adjustment,opening)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(user_id, anchor, boundary) DO UPDATE SET
      choice=excluded.choice,
      closing=excluded.closing,
      allowance=excluded.allowance,
      adjustment=excluded.adjustment,
      opening=excluded.opening,
      recorded_at=CURRENT_TIMESTAMP`).run(id,anchor,boundary,expected.choice,closing,allowance,adjustment,opening);
  return rolloverState(id);
});

export const applyAllowanceUpdate = db.transaction((id: number, input: {
  monthlyAllowance: number;
  currency: string;
  effectiveDate: string;
  choice?: RolloverChoice;
  expectedClosing?: number;
  expectedAllowance?: number;
  requestId?: string;
}) => {
  if (input.requestId) {
    const seen = db.prepare('SELECT 1 FROM allowance_change_requests WHERE user_id=? AND request_id=?')
      .get(id, input.requestId);
    if (seen) {
      return { ok: true as const, idempotent: true, user: readUserApi(id), cycle: rolloverState(id) };
    }
  }

  const recordRequest = () => {
    if (input.requestId) {
      db.prepare('INSERT OR IGNORE INTO allowance_change_requests(user_id, request_id) VALUES(?,?)')
        .run(id, input.requestId);
    }
  };

  const userRow = profile(id);
  const currentAllowance = cents(userRow.monthly_allowance);
  const newAllowance = cents(input.monthlyAllowance);
  const state = rolloverState(id);

  // Currency-only (or no allowance change): never trigger balance adjustment or cycle reset.
  if (newAllowance === currentAllowance) {
    if (input.currency !== userRow.currency) {
      db.prepare('UPDATE users SET currency=? WHERE id=?').run(input.currency, id);
    }
    recordRequest();
    return { ok: true as const, user: readUserApi(id), cycle: rolloverState(id) };
  }

  if (state.due) {
    return {
      ok: false as const,
      status: 409 as const,
      error: 'Please confirm your pending cycle rollover first.',
    };
  }

  if (input.currency !== userRow.currency) {
    db.prepare('UPDATE users SET currency=? WHERE id=?').run(input.currency, id);
  }

  // Future effective date: schedule without changing today's allowance or balance.
  if (input.effectiveDate > day()) {
    db.prepare(`INSERT INTO pending_allowance_changes(user_id, new_allowance, effective_date)
      VALUES(?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET
        new_allowance=excluded.new_allowance,
        effective_date=excluded.effective_date,
        created_at=CURRENT_TIMESTAMP`).run(id, newAllowance, input.effectiveDate);
    recordRequest();
    return { ok: true as const, user: readUserApi(id), cycle: rolloverState(id) };
  }

  if (!input.choice || input.expectedClosing === undefined || input.expectedAllowance === undefined) {
    return {
      ok: false as const,
      status: 400 as const,
      error: 'Choose how to handle your current balance.',
    };
  }

  if (input.expectedAllowance !== currentAllowance || input.expectedClosing !== state.currentBalance) {
    return {
      ok: false as const,
      status: 409 as const,
      error: 'Your balance or allowance changed. Review the updated amounts.',
    };
  }

  const adjustment = rolloverAdjustment(state.currentBalance, newAllowance, input.choice);
  const targetBalance = state.currentBalance + adjustment;
  const netFlows = state.currentBalance - (currentAllowance + state.offset);
  const opening = targetBalance - netFlows;

  db.prepare('UPDATE users SET monthly_allowance=? WHERE id=?').run(input.monthlyAllowance, id);
  db.prepare('DELETE FROM pending_allowance_changes WHERE user_id=?').run(id);
  db.prepare(`INSERT INTO cycle_rollovers(user_id,anchor,boundary,choice,closing,allowance,adjustment,opening)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(user_id, anchor, boundary) DO UPDATE SET
      choice=excluded.choice,
      closing=excluded.closing,
      allowance=excluded.allowance,
      adjustment=excluded.adjustment,
      opening=excluded.opening,
      recorded_at=CURRENT_TIMESTAMP`).run(
        id,
        state.anchor,
        state.boundary,
        input.choice,
        state.currentBalance,
        newAllowance,
        adjustment,
        opening,
      );
  recordRequest();
  return { ok: true as const, user: readUserApi(id), cycle: rolloverState(id) };
});

export function summary(id: number, requestedMonth?: string) {
  const { monthly_allowance, currency } = profile(id);
  const month = requestedMonth ?? day().slice(0, 7);
  const reset = !requestedMonth && get(id, cycleKey(id))?.value;
  const cycle = reset && Number.isFinite(Date.parse(reset)) ? budgetWindow(reset) : null;
  const list = entries(id).filter((t) =>
    cycle
      ? Date.parse(t.created_at) >= cycle.start && Date.parse(t.created_at) < cycle.end
      : t.date.startsWith(month),
  );
  const windowDate = requestedMonth ? new Date(month+'-01T00:00:00') : new Date();
  const snapshot = !reset && requestedMonth
    ? db.prepare("SELECT opening FROM cycle_rollovers WHERE user_id=? AND anchor='' AND boundary=?")
        .get(id,windowDate.getTime()) as {opening:number} | undefined : undefined;
  let allowance = snapshot?.opening ?? (cents(monthly_allowance) + (requestedMonth ? 0 : rolloverState(id).offset)),
    income = 0,
    spent = 0;
  const categories = new Map<string, { category: string; total: number; count: number; emoji: string }>();
  const days = new Map<string, number>();
  for (const t of list) {
    const amount = cents(t.amount);
    if (t.type === 'income') {
      if (t.category === 'parents') allowance += amount;
      else income += amount;
      continue;
    }
    spent += amount;
    const group = categories.get(t.category) ?? { category: t.category, total: 0, count: 0, emoji: t.emoji };
    group.count++;
    group.total += amount;
    categories.set(t.category, group);
    days.set(t.date, (days.get(t.date) ?? 0) + amount);
  }
  return {
    month,
    currency,
    allowance: allowance / 100,
    spent: spent / 100,
    remaining: (allowance + income - spent) / 100,
    byCategory: [...categories.values()]
      .sort((a, b) => b.total - a.total)
      .map((g) => ({ ...g, total: g.total / 100 })),
    dailyBurn: [...days]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, total]) => ({ day, total: total / 100 })),
    recent: list
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 10)
      .map((t) => ({ ...t, note: t.title })),
  };
}

// The first cycle begins at the exact reset instant. Later cycles start at local
// midnight so the safe-spend countdown and ledger roll over together.
export function budgetWindow(reset: string, now = new Date()) {
  const anchor = new Date(reset);
  const calendarDay = (date: Date) =>
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  const elapsed = Math.max(0, calendarDay(now) - calendarDay(anchor));
  const period = Math.floor(elapsed / 30);
  const start = new Date(anchor);
  if (period) {
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() + period * 30);
  }
  const end = new Date(anchor);
  end.setHours(0, 0, 0, 0);
  end.setDate(end.getDate() + (period + 1) * 30);
  return { start: start.getTime(), end: end.getTime(), remaining: 30 - (elapsed % 30) };
}
