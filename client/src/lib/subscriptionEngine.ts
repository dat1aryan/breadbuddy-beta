import { progressionEngine } from '../engines/progressionEngine';
import { subscriptionRepository } from '../repositories/subscriptionRepository';
import { getUser } from './auth';
import { notificationEngine } from './notificationEngine';
import { saveBatch } from '../repositories/sync';
import type { Transaction } from './financeEngine';
import {
  calendarDay,
  nextDate,
  nextOnOrAfter,
  normalizeSubscription,
  renew,
  validSubscription,
  type Subscription,
} from '../../../server/src/recurrence';

export { nextDate, normalizeSubscription, type Subscription };

export function getNextOccurrenceDate(sub: Subscription) {
  return nextOnOrAfter(normalizeSubscription(sub), calendarDay(new Date(), sub.timeZone));
}

export function getDaysUntilDue(sub: Subscription) {
  const today = calendarDay(new Date(), sub.timeZone);
  return Math.max(0, (Date.parse(getNextOccurrenceDate(sub)) - Date.parse(today)) / 86400000);
}

function notify(userId: number, list: Subscription[], rows: Transaction[], now: Date, currency: string) {
  const key = 'breadbuddy_renewal_notices_' + userId;
  const seen: Record<string, string> = JSON.parse(localStorage.getItem(key) || '{}');
  let changed = false;
  for (const sub of list) {
    const last = seen[sub.id];
    if (sub.lastProcessed && (!last || last < sub.lastProcessed)) {
      const charges = rows.filter((row) => {
        const [id, date] = row.renewalKey?.split('@') ?? [];
        return id === String(sub.id) && (!last || date > last) && date <= sub.lastProcessed!;
      });
      if (charges.length) {
        const amount = charges.reduce((sum, t) => sum + Math.round(t.amount * 100), 0) / 100;
        notificationEngine.addNotification(userId, {
          title: 'Subscription recorded',
          emoji: sub.emoji,
          message: `${sub.name} · ${currency}${amount} deducted for ${charges.length} renewal${charges.length === 1 ? '' : 's'}.`,
        });
      }
      seen[sub.id] = sub.lastProcessed;
      changed = true;
    }
    const reminder = 'reminder_' + sub.id;
    if (
      sub.status === 'active' &&
      sub.reminderEnabled &&
      seen[reminder] !== sub.nextDueDate &&
      Date.parse(sub.nextDueDate) - Date.parse(calendarDay(now, sub.timeZone)) === 86400000
    ) {
      notificationEngine.addNotification(userId, {
        title: 'Renewal tomorrow',
        emoji: sub.emoji,
        message: `${sub.name} renews tomorrow for ${currency}${sub.amount}.`,
      });
      seen[reminder] = sub.nextDueDate;
      changed = true;
    }
  }
  if (changed) localStorage.setItem(key, JSON.stringify(seen));
}

function settle(userId: number, list: Subscription[], now: Date, forceSave = false, createdId?: number) {
  const user = getUser();
  if (!user || user.id !== userId) return 0;
  const ledger = `breadbuddy_transactions_${userId}`;
  const rows: Transaction[] = JSON.parse(localStorage.getItem(ledger) ?? '[]');
  const result = renew(list, rows, user.currency, now);
  // A first bill entered today belongs to the cycle open at entry, even
  // when the student reset their budget after midnight.
  if (createdId !== undefined) {
    const first = result.charges.find((t) => t.renewalKey === createdId + '@' + calendarDay(now));
    if (first) {
      first.created_at = now.toISOString();
      first.time = now.toTimeString().slice(0, 5);
    }
  }
  const updated = [...result.charges, ...rows];
  if (result.changed || forceSave) {
    saveBatch({
      ...(result.charges.length ? { [ledger]: JSON.stringify(updated) } : {}),
      [`breadbuddy_subscriptions_${userId}`]: JSON.stringify(result.subscriptions),
    });
    if (result.charges.length) progressionEngine.record(userId);
    window.dispatchEvent(new Event('finance-updated'));
  }
  // A full notification cache must never cause a successful renewal to be retried.
  try {
    notify(userId, result.subscriptions, updated, now, user.currency);
  } catch {
    console.warn('Could not save subscription notifications.');
  }
  return result.charges.length;
}

export function getMonthlyEquivalent(sub: Subscription): number {
  const norm = normalizeSubscription(sub);
  const amt = norm.amount;
  switch (norm.frequency) {
    case 'weekly':
      return amt * (52 / 12);
    case 'every_2_weeks':
      return amt * (26 / 12);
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
      const val = norm.interval || 1;
      if (norm.intervalType === 'days') {
        return amt * (30.4375 / val);
      } else {
        return amt / val;
      }
    }
    default:
      return amt;
  }
}

/**
 * Safe integer ID — no float/collision risk.
 * Uses crypto.getRandomValues when available (browser standard).
 */
function generateSubId(): number {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return Date.now() * 1000 + (arr[0] % 1000);
  }
  return Date.now() * 1000 + Math.floor(Math.random() * 1000);
}

export const subscriptionEngine = {
  getSubscriptions(userId: number): Subscription[] {
    const raw = subscriptionRepository.getSubscriptions(userId);
    return raw.map((s) => normalizeSubscription(s));
  },

  saveSubscriptions(userId: number, list: Subscription[]) {
    subscriptionRepository.saveSubscriptions(
      userId,
      list.map((s) => normalizeSubscription(s)),
    );
  },

  reconcileSubscriptions(userId: number, now = new Date()) {
    return settle(userId, this.getSubscriptions(userId), now);
  },

  createSubscription(userId: number, sub: Omit<Subscription, 'id'>): Subscription {
    const list = this.getSubscriptions(userId);
    const newSub: Subscription = {
      ...normalizeSubscription({
        ...sub,
        timeZone: sub.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      id: generateSubId(), // Safe integer, no float collision
    };
    if (!validSubscription(newSub)) throw new Error('Check the amount, date and billing interval.');
    while (list.some((s) => s.id === newSub.id)) newSub.id++;
    list.push(newSub);
    settle(userId, list, new Date(), true, newSub.id);
    return this.getSubscriptions(userId).find((s) => s.id === newSub.id)!;
  },

  updateSubscription(
    userId: number,
    id: number,
    updates: Partial<Subscription>,
    now = new Date(),
  ): Subscription | null {
    const list = this.getSubscriptions(userId);
    const idx = list.findIndex((s) => s.id === id);
    if (idx === -1) return null;
    const previous = list[idx];
    const sub = normalizeSubscription({ ...previous, ...updates, id, lastProcessed: previous.lastProcessed });
    if (!validSubscription(sub)) throw new Error('Invalid subscription');
    if (previous.status !== 'active' && sub.status === 'active') {
      // Paused dates are skipped, including the day the user resumes.
      const today = calendarDay(now, sub.timeZone);
      sub.nextDueDate = nextOnOrAfter(sub, today);
      if (sub.nextDueDate === today) sub.nextDueDate = nextDate(today, sub);
    }
    list[idx] = sub;
    settle(userId, list, now, true);
    return this.getSubscriptions(userId).find((s) => s.id === id)!;
  },

  deleteSubscription(userId: number, id: number): boolean {
    const list = this.getSubscriptions(userId);
    const filtered = list.filter((s) => s.id !== id);
    this.saveSubscriptions(userId, filtered);
    return list.length !== filtered.length;
  },

  getMonthlyTotal(userId: number): number {
    const list = this.getSubscriptions(userId);
    const total = list
      .filter((s) => s.status === 'active')
      .reduce((acc, s) => acc + getMonthlyEquivalent(s), 0);
    return Math.round(total * 100) / 100;
  },

  // Currency is now a parameter, not hardcoded ₹
  getSmartInsights(userId: number, currency = '₹'): string[] {
    const list = this.getSubscriptions(userId).filter((s) => s.status === 'active');
    if (list.length === 0)
      return ['No active subscriptions. Track recurring payments before they surprise you! 💅'];

    const total = this.getMonthlyTotal(userId);
    const insights: string[] = [
      `You spend ${currency}${Math.round(total).toLocaleString('en-IN')}/month on active subscriptions.`,
    ];

    const upcoming = list
      .map((s) => {
        const daysLeft = getDaysUntilDue(s);
        return { sub: s, daysLeft };
      })
      .sort((a, b) => a.daysLeft - b.daysLeft);

    if (upcoming.length > 0) {
      const nearest = upcoming[0];
      if (nearest.daysLeft === 0) {
        insights.push(`${nearest.sub.name} renews today! 🍿`);
      } else {
        insights.push(
          `${nearest.sub.name} renews in ${nearest.daysLeft} day${nearest.daysLeft > 1 ? 's' : ''}.`,
        );
      }
    }

    const categories: Record<string, number> = {};
    list.forEach((s) => {
      categories[s.category] = (categories[s.category] || 0) + getMonthlyEquivalent(s);
    });
    const sortedCats = Object.entries(categories).sort((a, b) => b[1] - a[1]);
    if (sortedCats.length > 0 && total > 0) {
      const [topCat, topVal] = sortedCats[0];
      const pct = Math.round((topVal / total) * 100);
      if (pct > 30) {
        insights.push(`${topCat} subscriptions account for ${pct}% of recurring spending.`);
      }
    }

    return insights;
  },
};
