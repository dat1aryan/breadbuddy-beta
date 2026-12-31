import { db } from './db/database';
import { entries, get, ledgerKey, profile, put } from './ledger';
import { renew, Subscription } from './recurrence';

export const subscriptionKey = (id: number) => 'breadbuddy_subscriptions_' + id;

// Acquire SQLite's write lock before reading either snapshot. Parallel requests
// therefore observe the updated cursor, even in separate server processes.
export const settleSubscriptions = db.transaction((id: number, now = new Date()) => {
  const key = subscriptionKey(id);
  const stored = get(id, key);
  if (!stored) return 0;
  const subscriptions: Subscription[] = JSON.parse(stored.value);
  if (!subscriptions.length) return 0;
  const rows = entries(id);
  const result = renew(subscriptions, rows, profile(id).currency, now);
  if (result.changed) {
    if (result.charges.length) put(id, ledgerKey(id), JSON.stringify([...result.charges, ...rows]));
    put(id, key, JSON.stringify(result.subscriptions));
  }
  return result.charges.length;
});

export function settleAll() {
  const accounts = db
    .prepare("SELECT user_id FROM user_data WHERE key='breadbuddy_subscriptions_' || user_id")
    .all() as { user_id: number }[];
  for (const { user_id } of accounts) {
    try {
      settleSubscriptions.immediate(user_id);
    } catch {
      console.error('Subscription processing failed for account', user_id);
    }
  }
}
