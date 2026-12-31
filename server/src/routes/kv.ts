import { settleSubscriptions } from '../subscriptions';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/database';
import { get, put, validValue } from '../ledger';
import { authMiddleware, AuthedRequest } from '../middleware/auth';
import { invalidateUserAmbient } from '../ai/agents/insightAgent';

const router = Router();
router.use(authMiddleware);

const fields = [
  'transactions',
  'goals',
  'categories',
  'subscriptions',
  'cycle_start',
  'xp',
  'level',
  'streak',
  'achievements',
  'profile',
  'avatar',
  'join_date',
  'prefs',
  'settings',
];
const allowed = (id: number, key: string) => fields.some((field) => key === `breadbuddy_${field}_${id}`);

router.get('/', (req: AuthedRequest, res) => {
  const id = req.userId!;
  settleSubscriptions.immediate(id);
  const rows = db.prepare('SELECT key,value,revision FROM user_data WHERE user_id=?').all(id) as {
    key: string;
    value: string;
    revision: string;
  }[];
  const data: Record<string, string> = {};
  const revisions: Record<string, string> = {};
  for (const row of rows) {
    if (!allowed(id, row.key)) continue;
    data[row.key] = row.value;
    revisions[row.key] = row.revision;
  }
  res.json({ data, revisions });
});

const batch = z.object({
  data: z.record(z.string(), z.string().nullable()),
  revisions: z.record(z.string(), z.string().nullable()).default({}),
});

// Check every version before writing any key. Goal deposits and ledger changes
// must either both commit or both stay pending on the device.
const commit = db.transaction((id: number, { data, revisions }: z.infer<typeof batch>) => {
  const next: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(data)) {
    const previous = get(id, key);
    if ((previous?.value ?? null) === value) {
      next[key] = previous?.revision ?? null;
    } else if ((previous?.revision ?? null) !== (revisions[key] ?? null)) {
      return null;
    }
  }
  for (const [key, value] of Object.entries(data)) {
    if (key in next) continue;
    if (value === null) {
      db.prepare('DELETE FROM user_data WHERE user_id=? AND key=?').run(id, key);
      next[key] = null;
    } else {
      next[key] = put(id, key, value);
    }
  }
  return next;
});

router.post('/validate-backup', (req: AuthedRequest, res) => {
  const id = req.userId!;
  if (
    (req.body?.subscriptions !== undefined && !validValue(id,`breadbuddy_subscriptions_${id}`,JSON.stringify(req.body.subscriptions))) ||
    !validValue(id, `breadbuddy_transactions_${id}`, JSON.stringify(req.body?.ledger)) ||
    !validValue(id, `breadbuddy_goals_${id}`, JSON.stringify(req.body?.goals))
  ) {
    return res.status(400).json({ error: 'Invalid backup ledger or goals.' });
  }
  res.json({ ok: true });
});

router.post('/sync', sync);
router.put('/:key', sync);
router.delete('/:key', sync);

function sync(req: AuthedRequest, res: import('express').Response) {
  const id = req.userId!;
  const key = req.params.key;
  const parsed = batch.safeParse(
    key
      ? {
          data: { [key]: req.method === 'DELETE' ? null : req.body?.value },
          revisions: { [key]: req.body?.revision ?? null },
        }
      : req.body,
  );
  if (!parsed.success) return res.status(400).json({ error: 'Invalid sync request.' });
  for (const [name, value] of Object.entries(parsed.data.data)) {
    if (!allowed(id, name)) return res.status(403).json({ error: 'Key outside account scope.' });
    if (value !== null && !validValue(id, name, value)) {
      return res.status(400).json({ error: 'Invalid financial data for ' + name });
    }
  }
  const revisions = commit.immediate(id, parsed.data);
  if (!revisions) return res.status(409).json({ error: 'Another device updated these records.' });
  const touchesFinance = Object.keys(parsed.data.data).some((k) =>
    [
      `breadbuddy_transactions_${id}`,
      `breadbuddy_goals_${id}`,
      `breadbuddy_subscriptions_${id}`,
      `breadbuddy_cycle_start_${id}`,
      `breadbuddy_prefs_${id}`,
    ].includes(k),
  );
  if (touchesFinance) {
    try {
      invalidateUserAmbient(id);
    } catch {
      /* non-fatal ambient cache invalidation */
    }
  }
  res.json({ ok: true, revisions });
}

export default router;
