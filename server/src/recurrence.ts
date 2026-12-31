// Pure calendar and ledger rules shared by SQLite and the offline browser.
export interface Subscription {
  id: number;
  name: string;
  emoji: string;
  cost: number;
  amount: number;
  billingDate: number;
  category: string;
  status: 'active' | 'paused' | 'cancelled' | 'archived';
  frequency:
    | 'weekly'
    | 'every_2_weeks'
    | 'monthly'
    | 'every_2_months'
    | 'quarterly'
    | 'every_6_months'
    | 'yearly'
    | 'custom';
  interval?: number;
  intervalType?: 'days' | 'months';
  nextDueDate: string;
  reminderEnabled: boolean;
  lastProcessed?: string;
  timeZone?: string;
}

const months = { monthly: 1, every_2_months: 2, quarterly: 3, every_6_months: 6, yearly: 12 };
const two = (n: number) => String(n).padStart(2, '0');
export const validDay = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;

export function calendarDay(now = new Date(), timeZone?: string) {
  if (!timeZone) return [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-');
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function atMonth(date: string, offset: number, anchor: number) {
  const [year, month] = date.split('-').map(Number);
  const last = new Date(Date.UTC(year, month + offset, 0));
  last.setUTCDate(Math.min(anchor, last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

type Schedule = Pick<Subscription, 'frequency' | 'interval' | 'intervalType' | 'billingDate'>;
function validSchedule(s: Schedule) {
  if (!Number.isInteger(s.billingDate) || s.billingDate < 1 || s.billingDate > 31) return false;
  if (s.frequency === 'custom')
    return (
      Number.isInteger(s.interval) &&
      Number(s.interval) > 0 &&
      Number(s.interval) <= 3650 &&
      (s.intervalType === 'days' || s.intervalType === 'months')
    );
  return (
    s.frequency === 'weekly' ||
    s.frequency === 'every_2_weeks' ||
    Object.prototype.hasOwnProperty.call(months, s.frequency)
  );
}

export function nextDate(date: string, s: Schedule) {
  if (!validDay(date) || !validSchedule(s)) throw new Error('Invalid subscription schedule');
  const days =
    s.frequency === 'weekly'
      ? 7
      : s.frequency === 'every_2_weeks'
        ? 14
        : s.frequency === 'custom' && s.intervalType === 'days'
          ? s.interval
          : 0;
  const next = days
    ? new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10)
    : atMonth(
        date,
        s.frequency === 'custom' ? Number(s.interval) : months[s.frequency as keyof typeof months],
        s.billingDate,
      );
  if (!validDay(next) || next <= date) throw new Error('Invalid renewal date');
  return next;
}

export function normalizeSubscription(sub: Partial<Subscription>, today = calendarDay()): Subscription {
  const amount = sub.amount ?? sub.cost ?? 0;
  const billingDate = sub.billingDate || Number(sub.nextDueDate?.slice(8)) || 1;
  let nextDueDate = sub.nextDueDate;
  if (!nextDueDate) {
    nextDueDate = atMonth(today, 0, billingDate);
    if (nextDueDate < today) nextDueDate = atMonth(today, 1, billingDate);
  }
  return {
    id: sub.id!,
    name: sub.name ?? '',
    emoji: sub.emoji || '📺',
    cost: amount,
    amount,
    billingDate,
    category: sub.category || 'Other',
    status: sub.status || 'active',
    frequency: sub.frequency || 'monthly',
    interval: sub.interval,
    intervalType: sub.intervalType,
    nextDueDate,
    reminderEnabled: sub.reminderEnabled ?? false,
    lastProcessed: sub.lastProcessed,
    timeZone: sub.timeZone,
  };
}

export function validSubscription(s: Subscription) {
  try {
    if (s.timeZone) calendarDay(new Date(), s.timeZone);
    return (
      Number.isFinite(s.id) && s.id > 0 && s.id <= Number.MAX_SAFE_INTEGER &&
      typeof s.name === 'string' &&
      !!s.name.trim() &&
      Number.isFinite(s.amount) &&
      s.amount > 0 &&
      s.amount <= 1e8 &&
      Math.round(s.amount * 100) / 100 === s.amount &&
      typeof s.emoji === 'string' &&
      typeof s.category === 'string' &&
      typeof s.reminderEnabled === 'boolean' &&
      ['active', 'paused', 'cancelled', 'archived'].includes(s.status) &&
      validSchedule(s) &&
      validDay(s.nextDueDate) &&
      (s.lastProcessed === undefined || validDay(s.lastProcessed))
    );
  } catch {
    return false;
  }
}

export function nextOnOrAfter(s: Subscription, today: string) {
  let date = s.nextDueDate;
  if (!validSubscription(s)) return date;
  while (date < today || (s.lastProcessed && date <= s.lastProcessed)) date = nextDate(date, s);
  return date;
}

// Numeric ids keep the existing transaction UI compatible. The full occurrence
// key is authoritative and remains attached when the student edits a receipt.
function receiptId(key: string, used: Set<number>) {
  let n = 0;
  for (const c of key) n = (n * 131 + c.charCodeAt(0)) % 35184372088831;
  let id = -(n + 1);
  while (used.has(id)) id--;
  return id;
}

function midnight(date: string, timeZone?: string) {
  if (!timeZone) return new Date(date + 'T00:00:00').toISOString();
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const target = Date.parse(date);
  let instant = target;
  for (let i = 0; i < 2; i++) {
    const parts = fmt.formatToParts(instant);
    const part = (type: string) => parts.find((p) => p.type === type)!.value;
    const displayed = Date.parse(
      `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}Z`,
    );
    instant += target - displayed;
  }
  return new Date(instant).toISOString();
}

export function renew(
  subs: Subscription[],
  rows: { id: number; renewalKey?: string }[],
  currency: string,
  now = new Date(),
) {
  const used = new Set(rows.map((row) => row.id));
  const posted = new Set(rows.map((row) => row.renewalKey));
  const charges: {
    id: number;
    renewalKey: string;
    amount: number;
    currency: string;
    type: 'expense';
    category: string;
    title: string;
    description: string;
    date: string;
    time: string;
    paymentMethod: string;
    emoji: string;
    created_at: string;
  }[] = [];
  let changed = false;
  const subscriptions = subs.map((raw) => {
    const sub = normalizeSubscription(raw);
    if (sub.status !== 'active' || !validSubscription(sub)) return raw;
    const today = calendarDay(now, sub.timeZone);
    if (sub.nextDueDate > today) return raw;
    // Limit work on corrupted or very old imports. The cursor stays on the
    // first unprocessed date so the next pass can safely continue.
    for (let i = 0; i < 366 && sub.nextDueDate <= today; i++) {
      const date = sub.nextDueDate;
      const renewalKey = sub.id + '@' + date;
      if ((!sub.lastProcessed || date > sub.lastProcessed) && !posted.has(renewalKey)) {
        const id = receiptId(renewalKey, used);
        used.add(id);
        posted.add(renewalKey);
        charges.push({
          id,
          renewalKey,
          amount: sub.amount,
          currency,
          type: 'expense',
          category: 'bills',
          title: sub.name,
          description: 'Automatic subscription renewal · ' + sub.category,
          date,
          time: '00:00',
          paymentMethod: 'Other',
          emoji: sub.emoji,
          created_at: midnight(date, sub.timeZone),
        });
      }
      if (!sub.lastProcessed || date > sub.lastProcessed) sub.lastProcessed = date;
      sub.nextDueDate = nextDate(date, sub);
      changed = true;
    }
    return sub;
  });
  charges.sort((a, b) => b.date.localeCompare(a.date) || a.id - b.id);
  return { subscriptions, charges, changed };
}
