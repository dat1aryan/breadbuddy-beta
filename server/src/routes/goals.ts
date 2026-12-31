import { Router } from 'express';
import { z } from 'zod';
import {
  summary,
  cents,
  goals,
  goalKey,
  entries,
  ledgerKey,
  newExpense,
  put,
  positiveMoney,
} from '../ledger';
import { db } from '../db/database';
import { authMiddleware, AuthedRequest } from '../middleware/auth';
import { invalidateUserAmbient } from '../ai/agents/insightAgent';

const router = Router();

const createGoalSchema = z.object({
  title: z.string().trim().min(1).max(100),
  target_amount: positiveMoney,
  target_date: z.string().max(10).optional(),
});

const fundGoalSchema = z.object({
  amount: positiveMoney,
});

router.use(authMiddleware);
router.get('/', (req: AuthedRequest, res) => res.json(goals(req.userId!)));

router.post('/', (req: AuthedRequest, res) => {
  const parsed = createGoalSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid goal details.' });
  const id = req.userId!;
  const goal = {
    ...parsed.data,
    id: Date.now() + Math.random(),
    emoji: '🎯',
    archived: false,
    current_amount: 0,
    target_date: parsed.data.target_date ?? null,
    created_at: new Date().toISOString(),
  };
  db.transaction(() => put(id, goalKey(id), JSON.stringify([goal, ...goals(id)]))).immediate();
  try {
    invalidateUserAmbient(id);
  } catch {
    /* non-fatal ambient cache invalidation */
  }
  res.json(goal);
});

router.delete('/:id', (req: AuthedRequest, res) => {
  const id = req.userId!;
  const removed = db
    .transaction(() => {
      const list = goals(id);
      const rest = list.filter((g) => g.id !== Number(req.params.id));
      if (rest.length === list.length) return false;
      put(id, goalKey(id), JSON.stringify(rest));
      return true;
    })
    .immediate();
  if (!removed) return res.status(404).json({ error: 'Goal not found.' });
  try {
    invalidateUserAmbient(id);
  } catch {
    /* non-fatal ambient cache invalidation */
  }
  res.json({ ok: true });
});

router.post('/:id/fund', (req: AuthedRequest, res) => {
  const parsed = fundGoalSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid deposit.' });
  const id = req.userId!;
  const updated = db
    .transaction(() => {
      const list = goals(id);
      const goal = list.find((g) => g.id === Number(req.params.id));
      if (!goal) return;
      const deposit = Math.min(
        cents(parsed.data.amount),
        cents(goal.target_amount) - cents(goal.current_amount),
      );
      if (deposit <= 0) return goal;
      if (deposit > cents(summary(id).remaining)) return null;
      goal.current_amount = (cents(goal.current_amount) + deposit) / 100;
      goal.archived = goal.current_amount >= goal.target_amount;
      const entry = newExpense(id, deposit / 100, 'savings', 'Savings Contribution', goal.emoji);
      entry.goalId = goal.id;
      entry.description = 'Contribution to "' + goal.title + '"';
      put(id, goalKey(id), JSON.stringify(list));
      put(id, ledgerKey(id), JSON.stringify([entry, ...entries(id)]));
      return goal;
    })
    .immediate();
  if (updated === null) return res.status(409).json({ error: 'Insufficient budget balance.' });
  if (!updated) return res.status(404).json({ error: 'Goal not found.' });
  try {
    invalidateUserAmbient(id);
  } catch {
    /* non-fatal ambient cache invalidation */
  }
  res.json(updated);
});

export default router;
