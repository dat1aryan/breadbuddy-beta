import { createHash } from 'node:crypto';
import { Router } from 'express';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import { db } from '../db/database';

const router = Router();

const reviewSchema = z.object({
  name: z.string().trim().max(60).optional().default(''),
  rating: z.number().int().min(1).max(5),
  message: z
    .string()
    .trim()
    .min(3, 'Please write at least 3 characters.')
    .max(1000, 'Review must be 1000 characters or fewer.'),
  website: z.string().optional(),
});

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

router.post('/', async (req, res) => {
  const parsed = reviewSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Please check your review details.';
    return res.status(400).json({ error: firstIssue });
  }

  const { name, rating, message, website } = parsed.data;

  // Honeypot field — pretend success for bots without storing or emailing.
  if (website && website.trim().length > 0) {
    return res.status(201).json({ ok: true, emailed: false, message: 'Review sent — thanks!' });
  }

  // Persistent rate limit (survives server restarts / Render sleep-wake cycles)
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const ipHash = createHash('sha256').update(clientIp).digest('hex');
  const { count } = db
    .prepare("SELECT COUNT(*) as count FROM reviews WHERE ip_hash = ? AND created_at >= datetime('now', '-1 hour')")
    .get(ipHash) as { count: number };
  if (count >= 2) {
    return res.status(429).json({
      error: 'Too many reviews sent recently. You can send up to 2 reviews per hour.',
    });
  }

  const result = db
    .prepare('INSERT INTO reviews (name, rating, message, ip_hash) VALUES (?, ?, ?, ?)')
    .run(name, rating, message, ipHash);
  const reviewId = Number(result.lastInsertRowid);

  const gmailUser = (process.env.GMAIL_USER || '').trim();
  const gmailPass = (process.env.GMAIL_APP_PASSWORD || '').trim().replace(/\s+/g, '');
  const toEmail = (process.env.REVIEW_TO_EMAIL || gmailUser || 'breadbuddy4u@gmail.com').trim();

  if (!gmailUser || !gmailPass) {
    console.warn('[reviews] GMAIL_USER / GMAIL_APP_PASSWORD not configured; saved review to SQLite only.');
    return res.status(201).json({
      ok: true,
      emailed: false,
      message: 'Review received — thanks for sharing!',
    });
  }

  const author = name || 'BreadBuddy Student';
  const stars = `${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}`;
  const subject = `BreadBuddy Review (${rating}/5)${name ? ` — ${name}` : ''}`;
  const textBody = `Rating: ${stars} (${rating}/5)\nFrom: ${author}\n\n${message}`;
  const htmlBody = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #18181b; max-width: 560px; margin: 0 auto; padding: 20px; border: 1px solid #e4e4e7; border-radius: 12px;">
      <h2 style="margin: 0 0 12px; font-size: 18px;">New BreadBuddy Review</h2>
      <p style="margin: 0 0 6px; font-size: 14px;"><strong>Rating:</strong> ${stars} (${rating}/5)</p>
      <p style="margin: 0 0 16px; font-size: 14px;"><strong>From:</strong> ${escapeHtml(author)}</p>
      <div style="padding: 14px; background: #f4f4f5; border-radius: 8px; font-size: 14px; line-height: 1.5; white-space: pre-wrap;">${escapeHtml(message)}</div>
    </div>
  `;

  try {
    const transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: gmailUser,
        pass: gmailPass,
      },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });

    await transporter.sendMail({
      from: `BreadBuddy Reviews <${gmailUser}>`,
      to: toEmail,
      subject,
      text: textBody,
      html: htmlBody,
    });

    db.prepare('UPDATE reviews SET emailed = 1 WHERE id = ?').run(reviewId);
    return res.status(201).json({
      ok: true,
      emailed: true,
      message: 'Review sent — thanks for sharing!',
    });
  } catch (err) {
    console.error('Review email failed:', err instanceof Error ? err.message : 'unknown');
    return res.status(201).json({
      ok: true,
      emailed: false,
      message: 'Review received — thanks for sharing!',
    });
  }
});

export default router;
