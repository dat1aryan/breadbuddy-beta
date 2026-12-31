import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { db } from '../db/database';

import { randomBytes } from 'node:crypto';

const secret = process.env.JWT_SECRET?.trim();
const configured = secret && secret.length >= 32 && !secret.startsWith('change-this');
if (!configured && process.env.NODE_ENV === 'production') {
  throw new Error('Set JWT_SECRET to a random secret of at least 32 characters.');
}
if (!configured) console.warn('Using a temporary local signing key. Sign in again after restarting.');
const JWT_SECRET = configured ? secret : randomBytes(48).toString('hex');

export interface AuthedRequest extends Request {
  userId?: number;
  userEmail?: string;
}

interface JWTPayload {
  id: number;
  email: string;
  tv: number; // token_version
}

/**
 * Sign a JWT that embeds the user's current token_version (tv).
 * If token_version changes (logout-all / account invalidation), old tokens are rejected.
 */
export function signToken(payload: { id: number; email: string; tokenVersion: number }): string {
  const jwtPayload: JWTPayload = { id: payload.id, email: payload.email, tv: payload.tokenVersion };
  return jwt.sign(jwtPayload, JWT_SECRET, { expiresIn: '30d' });
}

/**
 * authMiddleware now validates token_version against the DB on every request.
 * This means that:
 * - When a user's account is deleted → any existing tokens become invalid immediately
 * - When we call incrementTokenVersion() → all sessions across devices are invalidated
 */
export function authMiddleware(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'No token big dawg. Sign in first.' });
    return;
  }
  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET) as JWTPayload;

    // Verify token_version matches DB — rejects tokens from deleted accounts
    // or sessions that have been explicitly invalidated via logout-all
    const user = db
      .prepare('SELECT token_version FROM users WHERE id = ?')
      .get(payload.id) as { token_version: number } | undefined;

    if (!user) {
      // User has been deleted — token is now orphaned
      res.status(401).json({ error: 'Account no longer exists. Sign up to get back in.' });
      return;
    }

    if (user.token_version !== (payload.tv ?? 1)) {
      // Token was issued before the last version bump (logout-all was triggered)
      res.status(401).json({ error: 'Session expired. Please sign in again bestie.' });
      return;
    }

    req.userId = payload.id;
    req.userEmail = payload.email;
    next();
  } catch {
    res.status(401).json({ error: 'Token expired/invalid. Sign in again bestie.' });
  }
}

/**
 * Increment a user's token_version — invalidates ALL their existing JWTs instantly.
 * Call this for: logout-all-devices, password change, security breach.
 */
export function incrementTokenVersion(userId: number): number {
  const result = db
    .prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ? RETURNING token_version')
    .get(userId) as { token_version: number } | undefined;
  return result?.token_version ?? 1;
}

export function requireUserId(req: AuthedRequest): number {
  if (req.userId === undefined) {
    throw new Error('Unauthorized');
  }
  return req.userId;
}
