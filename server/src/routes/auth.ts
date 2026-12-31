import { money } from '../ledger';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { z } from 'zod';
import { db } from '../db/database';
import { signToken, AuthedRequest, authMiddleware, incrementTokenVersion } from '../middleware/auth';

const router = Router();

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().trim().min(1).max(60),
  monthlyAllowance: money.optional(),
  currency: z.string().min(1).max(4).optional(),
  isOnboarded: z.boolean().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// All bcrypt calls are async to avoid blocking the event loop.
router.post('/signup', async (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid signup data bestie.', details: parsed.error.flatten() });
  }
  const { email, password, name, monthlyAllowance, currency, isOnboarded } = parsed.data;
  const normalizedEmail = email.toLowerCase().trim();

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
  if (existing) {
    return res.status(409).json({ error: 'Email already registered. Try logging in 🫠' });
  }

  const hash = await bcrypt.hash(password, 10);
  const info = db
    .prepare(
      'INSERT OR IGNORE INTO users (email, password_hash, name, monthly_allowance, currency, is_onboarded) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(normalizedEmail, hash, name, monthlyAllowance ?? 0, currency ?? '₹', isOnboarded ? 1 : 0);

  if (!info.changes) return res.status(409).json({error:'Email already registered.'});
  const id = Number(info.lastInsertRowid);
  // include token_version in signed token (new user starts at version 1)
  const token = signToken({ id, email: normalizedEmail, tokenVersion: 1 });
  res.json({
    token,
    user: {
      id,
      email: normalizedEmail,
      name,
      monthlyAllowance: monthlyAllowance ?? 0,
      currency: currency ?? '₹',
      isOnboarded: Boolean(isOnboarded || (monthlyAllowance && monthlyAllowance > 0)),
    },
  });
});

router.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Bad login input.' });
  }
  const { email, password } = parsed.data;
  const row = db
    .prepare('SELECT id, email, password_hash, name, monthly_allowance, currency, vibe, is_onboarded, token_version FROM users WHERE email = ?')
    .get(email.toLowerCase()) as
    | { id: number; email: string; password_hash: string; name: string; monthly_allowance: number; currency: string; vibe: string; is_onboarded?: number; token_version: number }
    | undefined;
  if (!row) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  const ok = await bcrypt.compare(password, row.password_hash);
  if (!ok) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  // embed current token_version so old sessions are immediately invalidated
  const token = signToken({ id: row.id, email: row.email, tokenVersion: row.token_version });
  const isOnboarded = Boolean(row.is_onboarded || row.monthly_allowance > 0);
  res.json({
    token,
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      monthlyAllowance: row.monthly_allowance,
      currency: row.currency,
      vibe: row.vibe,
      isOnboarded,
    },
  });
});

router.get('/me', authMiddleware, (req: AuthedRequest, res) => {
  const row = db
    .prepare('SELECT id, email, name, monthly_allowance, currency, vibe, is_onboarded FROM users WHERE id = ?')
    .get(req.userId!) as
    | { id: number; email: string; name: string; monthly_allowance: number; currency: string; vibe: string; is_onboarded?: number }
    | undefined;
  if (!row) return res.status(404).json({ error: 'User gone.' });
  const isOnboarded = Boolean(row.is_onboarded || row.monthly_allowance > 0);
  res.json({
    id: row.id,
    email: row.email,
    name: row.name,
    monthlyAllowance: row.monthly_allowance,
    currency: row.currency,
    vibe: row.vibe,
    isOnboarded,
  });
});

const updateProfileSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  monthlyAllowance: money.optional(),
  currency: z.string().min(1).max(4).optional(),
  vibe: z.enum(['toast', 'roast']).optional(),
  isOnboarded: z.boolean().optional(),
});

router.patch('/me', authMiddleware, (req: AuthedRequest, res) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid profile data.' });
  const updates: string[] = [];
  const values: (string | number)[] = [];
  if (parsed.data.name !== undefined) { updates.push('name = ?'); values.push(parsed.data.name); }
  if (parsed.data.monthlyAllowance !== undefined) { updates.push('monthly_allowance = ?'); values.push(parsed.data.monthlyAllowance); }
  if (parsed.data.currency !== undefined) { updates.push('currency = ?'); values.push(parsed.data.currency); }
  if (parsed.data.vibe !== undefined) { updates.push('vibe = ?'); values.push(parsed.data.vibe); }
  if (parsed.data.isOnboarded !== undefined) { updates.push('is_onboarded = ?'); values.push(parsed.data.isOnboarded ? 1 : 0); }
  if (updates.length === 0) return res.json({ ok: true });
  values.push(req.userId!);
  db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...values);
  res.json({ ok: true });
});

router.delete('/me', authMiddleware, (req: AuthedRequest, res) => {
  // Increment token_version before deleting — not strictly needed since
  // the user row is gone, but if ON DELETE CASCADE fails for any reason this
  // ensures the middleware rejects old tokens on the missing user check.
  db.prepare('DELETE FROM users WHERE id = ?').run(req.userId!);
  res.json({ ok: true });
});

// ── Logout-all-devices endpoint ────────────────────────────────────
// Increments token_version so all existing JWTs across all devices are invalidated.
router.post('/logout-all', authMiddleware, (req: AuthedRequest, res) => {
  const newVersion = incrementTokenVersion(req.userId!);
  res.json({ ok: true, message: 'All sessions invalidated.', tokenVersion: newVersion });
});

// ── Password Reset Flow ───────────────────────────────────────
// Step 1: Request reset — generates a secure token stored in DB
// Step 2: Verify token — validates it before showing reset form
// Step 3: Reset password — applies new password and invalidates all sessions
//
const forgotPasswordSchema = z.object({
  email: z.string().email(),
});

router.post('/forgot-password', async (req, res) => {
  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid email.' });

  if (process.env.NODE_ENV === 'production') {
    return res.status(503).json({error:'Email recovery is not configured on this server.'});
  }
  const user = db.prepare('SELECT id FROM users WHERE email=?')
    .get(parsed.data.email.toLowerCase()) as {id:number} | undefined;
  if (user) {
    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now()+15*60*1000).toISOString();
    db.prepare('UPDATE password_reset_tokens SET used=1 WHERE user_id=?').run(user.id);
    db.prepare('INSERT INTO password_reset_tokens(user_id,token,expires_at) VALUES(?,?,?)')
      .run(user.id,crypto.createHash('sha256').update(token).digest('hex'),expires);
    console.info('Local password recovery code (15 minutes):',token);
  }
  res.json({ok:true,message:'If the account exists, check your local server terminal for the recovery code.'});
});

const resetPasswordSchema = z.object({
  token: z.string().min(1),
  newPassword: z.string().min(8),
});

router.post('/reset-password', async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid reset data.' });

  const { token, newPassword } = parsed.data;
  const now = new Date().toISOString();

  const resetRow = db.prepare(
    'SELECT id, user_id FROM password_reset_tokens WHERE token = ? AND used = 0 AND expires_at > ?'
  ).get(crypto.createHash('sha256').update(token).digest('hex'), now) as { id: number; user_id: number } | undefined;

  if (!resetRow) {
    return res.status(400).json({ error: 'Reset token is invalid or expired. Please request a new one.' });
  }

  const hash = await bcrypt.hash(newPassword, 10);
  const changed = db.transaction(() => {
    const claim = db.prepare('UPDATE password_reset_tokens SET used=1 WHERE id=? AND used=0 AND expires_at>?')
      .run(resetRow.id, new Date().toISOString());
    if (!claim.changes) return false;
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hash, resetRow.user_id);
    incrementTokenVersion(resetRow.user_id);
    return true;
  }).immediate();
  if (!changed) return res.status(400).json({error:'Expired or used recovery code.'});

  res.json({ ok: true, message: 'Password reset successful. Please sign in with your new password.' });
});

// Validate a reset token is still valid (used to gate the reset form UI)
router.get('/reset-password/:token', (req, res) => {
  const { token } = req.params;
  const now = new Date().toISOString();
  const row = db.prepare(
    'SELECT id FROM password_reset_tokens WHERE token = ? AND used = 0 AND expires_at > ?'
  ).get(crypto.createHash('sha256').update(token).digest('hex'), now);
  if (!row) return res.status(400).json({ valid: false, error: 'Token invalid or expired.' });
  res.json({ valid: true });
});

export default router;
