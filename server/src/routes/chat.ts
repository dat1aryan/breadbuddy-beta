import { Router } from 'express';
import { db } from '../db/database';
import { authMiddleware, AuthedRequest } from '../middleware/auth';
const router = Router();
const QUICK_PROMPTS = [
  'How much have I spent this month? 💸',
  'Where is my money going? 📊',
  'Can I afford ₹500? 🤔',
  'When will I run out of money? 🔮',
  'Bestie give me 3 saving tips ✨',
  'Hyp me up bestie 💖',
  'Girl math a ₹2000 dress 👗',
  'Am I doing okay this month? 🥺',
];

// Keep the read-only archive available. New messages use the consent-gated AI route.
router.post('/message', authMiddleware, (_req, res) => res.redirect(307, '/api/ai/chat'));

router.get('/history', authMiddleware, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT id, role, content, intent, created_at
       FROM chat_messages WHERE user_id = ?
       ORDER BY id DESC LIMIT 100`
    )
    .all(req.userId!);
  res.json({ messages: rows.reverse() });
});

router.get('/prompts', (_req, res) => {
  res.json({ prompts: QUICK_PROMPTS });
});

export default router;
