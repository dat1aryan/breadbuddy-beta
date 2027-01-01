import { Router } from 'express';
import { z } from 'zod';
import {
  applyAllowanceUpdate,
  cents,
  applyRollover, rolloverState,
  goals,
  goalKey,
  day,
  entries,
  ledgerKey,
  money,
  newExpense,
  positiveMoney,
  put,
  summary,
} from '../ledger';
import { db } from '../db/database';
import { authMiddleware, AuthedRequest } from '../middleware/auth';

const router = Router();

const categoryEmojis: Record<string, string> = {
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

export const EXPENSE_CATEGORIES = categoryEmojis;
const createExpenseSchema = z.object({
  amount: positiveMoney,
  category: z.string().trim().min(1).max(40),
  note: z.string().max(200).optional(),
});

router.use(authMiddleware);
router.post('/', (req: AuthedRequest, res) => {
  const parsed = createExpenseSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid expense.' });
  const id = req.userId!;
  const { amount, note } = parsed.data;
  const category = parsed.data.category.toLowerCase();
  const emoji = Object.hasOwn(categoryEmojis, category) ? categoryEmojis[category] : '✨';
  const entry = newExpense(id, amount, category, note || category, emoji);
  db.transaction(() => put(id, ledgerKey(id), JSON.stringify([entry, ...entries(id)]))).immediate();
  res.json({ ...entry, note });
});

router.use((req, res, next) => {
  const month = req.query.month;
  if (month !== undefined && (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) {
    return res.status(400).json({ error: 'Invalid month.' });
  }
  next();
});

router.get('/', (req: AuthedRequest, res) => {
  const month = (req.query.month as string) || day().slice(0, 7);
  const expenses = entries(req.userId!)
    .filter((t) => t.type === 'expense' && t.date.startsWith(month))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .map((t) => ({ ...t, note: t.title }));
  res.json({ month, expenses });
});

router.get('/rollover', (req: AuthedRequest, res) => {
  res.json(rolloverState(req.userId!));
});

router.post('/rollover', (req: AuthedRequest, res) => {
  const body = z.object({
    anchor:z.string(), boundary:z.number().int(), closing:z.number().int(),
    allowance:z.number().int(), choice:z.enum(['carry','credit','fresh'])
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({error:'Invalid cycle choice.'});
  const result = applyRollover.immediate(req.userId!, body.data);
  if (!result) return res.status(409).json({error:'Your balance or cycle changed. Review the updated amounts.'});
  res.json(result);
});

router.post('/allowance', (req: AuthedRequest, res) => {
  const body = z.object({
    monthlyAllowance: money,
    currency: z.string().min(1).max(4),
    effectiveDate: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/),
    choice: z.enum(['carry', 'credit', 'fresh']).optional(),
    expectedClosing: z.number().int().optional(),
    expectedAllowance: z.number().int().optional(),
    requestId: z.string().min(1).max(80).optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: 'Invalid allowance update.' });
  const result = applyAllowanceUpdate.immediate(req.userId!, body.data);
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  res.json({ user: result.user, cycle: result.cycle });
});

router.get('/summary', (req: AuthedRequest, res) => {
  res.json(summary(req.userId!, req.query.month as string | undefined));
});

router.delete('/:id', (req: AuthedRequest, res) => {
  const id = req.userId!;
  const result = db
    .transaction(() => {
      const list = entries(id);
      const entry = list.find((t) => t.id === Number(req.params.id) && t.type === 'expense');
      if (!entry) return 404;
      if (entry.goalId !== undefined) {
        const saved = goals(id);
        const goal = saved.find((g) => g.id === entry.goalId);
        if (goal) {
          if (cents(goal.current_amount) < cents(entry.amount)) return 409;
          if (goal.current_amount >= goal.target_amount) goal.archived = false;
          goal.current_amount = (cents(goal.current_amount) - cents(entry.amount)) / 100;
          put(id, goalKey(id), JSON.stringify(saved));
        }
      }
      put(id, ledgerKey(id), JSON.stringify(list.filter((t) => t !== entry)));
      return 200;
    })
    .immediate();
  if (result === 409) return res.status(result).json({ error: 'Linked savings contribution.' });
  if (result === 404) return res.status(result).json({ error: 'Expense not found.' });
  res.json({ ok: true });
});

export default router;
