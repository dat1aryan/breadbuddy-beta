import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { db } from '../db/database';
import { invalidateUserAmbient } from './agents/insightAgent';
import { executeConfirmedWriteTool } from './tools';
import type {
  ActionCancelResult,
  ActionConfirmResult,
  AiPendingAction,
  AiPendingActionStatus,
  MutationHint,
  RiskLevel,
} from './types';

const DEFAULT_ACTION_TTL_MS = 10 * 60 * 1000; // 10 minutes

interface PendingActionRow {
  id: string;
  user_id: number;
  conversation_id: string | null;
  operation: string;
  args_json: string;
  args_hash: string;
  risk_level: Exclude<RiskLevel, 'read'>;
  summary: string;
  preview_json: string;
  status: AiPendingActionStatus;
  result_json: string | null;
  expires_at: string;
  created_at: string;
  resolved_at: string | null;
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    const v = obj[key];
    if (v !== undefined) {
      sorted[key] = canonicalize(v);
    }
  }
  return sorted;
}

export function computeArgsHash(
  userId: number,
  operation: string,
  args: Record<string, unknown>,
): string {
  const payload = JSON.stringify({
    userId,
    operation,
    args: canonicalize(args),
  });
  return createHash('sha256').update(payload).digest('hex');
}

function safeHashEqual(expectedHex: string, providedHex: string): boolean {
  if (typeof expectedHex !== 'string' || typeof providedHex !== 'string') return false;
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(providedHex, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

function safeJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function mapRow(row: PendingActionRow): AiPendingAction {
  return {
    id: row.id,
    userId: row.user_id,
    conversationId: row.conversation_id,
    operation: row.operation,
    args: safeJsonObject(row.args_json),
    argsHash: row.args_hash,
    riskLevel: row.risk_level,
    summary: row.summary,
    preview: safeJsonObject(row.preview_json),
    status: row.status,
    result: row.result_json ? safeJsonObject(row.result_json) : null,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

export interface CreatePendingActionParams {
  userId: number;
  conversationId?: string | null;
  operation: string;
  args: Record<string, unknown>;
  riskLevel: Exclude<RiskLevel, 'read'>;
  summary: string;
  preview: Record<string, unknown>;
  ttlMs?: number;
}

export function createPendingAction(params: CreatePendingActionParams): AiPendingAction {
  const id = randomUUID();
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + (params.ttlMs ?? DEFAULT_ACTION_TTL_MS)).toISOString();
  const argsHash = computeArgsHash(params.userId, params.operation, params.args);

  // Verify conversation belongs to user if provided; otherwise store NULL
  let validConvId: string | null = null;
  if (params.conversationId) {
    const exists = db
      .prepare('SELECT id FROM ai_conversations WHERE id = ? AND user_id = ?')
      .get(params.conversationId, params.userId) as { id: string } | undefined;
    if (exists) validConvId = exists.id;
  }

  db.prepare(
    `INSERT INTO ai_pending_actions (
      id, user_id, conversation_id, operation, args_json, args_hash,
      risk_level, summary, preview_json, status, result_json, expires_at, created_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL)`,
  ).run(
    id,
    params.userId,
    validConvId,
    params.operation,
    JSON.stringify(params.args),
    argsHash,
    params.riskLevel,
    params.summary,
    JSON.stringify(params.preview),
    expiresAt,
    createdAt,
  );

  const inserted = db
    .prepare('SELECT * FROM ai_pending_actions WHERE id = ?')
    .get(id) as PendingActionRow;
  return mapRow(inserted);
}

export function expireStaleActions(userId?: number): number {
  const nowIso = new Date().toISOString();
  if (userId !== undefined) {
    const info = db
      .prepare(
        `UPDATE ai_pending_actions
         SET status = 'expired', resolved_at = ?
         WHERE user_id = ? AND status = 'pending' AND expires_at <= ?`,
      )
      .run(nowIso, userId, nowIso);
    return info.changes;
  }
  const info = db
    .prepare(
      `UPDATE ai_pending_actions
       SET status = 'expired', resolved_at = ?
       WHERE status = 'pending' AND expires_at <= ?`,
    )
    .run(nowIso, nowIso);
  return info.changes;
}

export function listPendingActions(userId: number, conversationId?: string): AiPendingAction[] {
  expireStaleActions(userId);
  const rows = conversationId
    ? (db
        .prepare(
          `SELECT * FROM ai_pending_actions
           WHERE user_id = ? AND conversation_id = ? AND status = 'pending'
           ORDER BY created_at DESC`,
        )
        .all(userId, conversationId) as PendingActionRow[])
    : (db
        .prepare(
          `SELECT * FROM ai_pending_actions
           WHERE user_id = ? AND status = 'pending'
           ORDER BY created_at DESC`,
        )
        .all(userId) as PendingActionRow[]);
  return rows.map(mapRow);
}

export function confirmPendingAction(
  userId: number,
  actionId: string,
  argsHash: string,
): ActionConfirmResult {
  const outcome = db
    .transaction((): ActionConfirmResult => {
      const nowIso = new Date().toISOString();
      const row = db
        .prepare('SELECT * FROM ai_pending_actions WHERE id = ? AND user_id = ?')
        .get(actionId, userId) as PendingActionRow | undefined;

      if (!row) {
        return { ok: false, code: 'NOT_FOUND', error: 'Pending action not found.' };
      }

      if (row.status !== 'pending') {
        return {
          ok: false,
          code: 'ALREADY_RESOLVED',
          error: `This action has already been ${row.status}.`,
          action: mapRow(row),
        };
      }

      if (Date.parse(row.expires_at) <= Date.now()) {
        db.prepare(
          `UPDATE ai_pending_actions
           SET status = 'expired', resolved_at = ?
           WHERE id = ? AND user_id = ? AND status = 'pending'`,
        ).run(nowIso, actionId, userId);
        const expiredRow = db
          .prepare('SELECT * FROM ai_pending_actions WHERE id = ?')
          .get(actionId) as PendingActionRow;
        return {
          ok: false,
          code: 'EXPIRED',
          error: 'This confirmation expired. Ask AI Bro to propose the change again.',
          action: mapRow(expiredRow),
        };
      }

      if (!safeHashEqual(row.args_hash, argsHash)) {
        return {
          ok: false,
          code: 'ARGS_MISMATCH',
          error: 'Action confirmation signature did not match.',
          action: mapRow(row),
        };
      }

      // Atomically claim the pending action to prevent double-execution or replay
      const claim = db
        .prepare(
          `UPDATE ai_pending_actions
           SET status = 'confirmed', resolved_at = ?
           WHERE id = ? AND user_id = ? AND status = 'pending'`,
        )
        .run(nowIso, actionId, userId);
      if (!claim.changes) {
        const latest = db
          .prepare('SELECT * FROM ai_pending_actions WHERE id = ?')
          .get(actionId) as PendingActionRow;
        return {
          ok: false,
          code: 'ALREADY_RESOLVED',
          error: 'This action was already resolved.',
          action: mapRow(latest),
        };
      }

      const parsedArgs = safeJsonObject(row.args_json);
      let execResult: { result: Record<string, unknown>; mutated: MutationHint };
      try {
        execResult = executeConfirmedWriteTool(userId, row.operation, parsedArgs);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Action execution failed.';
        db.prepare(
          `UPDATE ai_pending_actions
           SET status = 'failed', result_json = ?, resolved_at = ?
           WHERE id = ? AND user_id = ?`,
        ).run(JSON.stringify({ error: message }), nowIso, actionId, userId);
        const failedRow = db
          .prepare('SELECT * FROM ai_pending_actions WHERE id = ?')
          .get(actionId) as PendingActionRow;
        return {
          ok: false,
          code: 'EXECUTION_FAILED',
          error: message,
          action: mapRow(failedRow),
        };
      }

      db.prepare(
        `UPDATE ai_pending_actions
         SET result_json = ?
         WHERE id = ? AND user_id = ?`,
      ).run(JSON.stringify(execResult.result), actionId, userId);

      const confirmedRow = db
        .prepare('SELECT * FROM ai_pending_actions WHERE id = ?')
        .get(actionId) as PendingActionRow;

      return {
        ok: true,
        action: mapRow(confirmedRow),
        result: execResult.result,
        mutated: execResult.mutated,
      };
    })
    .immediate();

  if (outcome.ok) {
    try {
      invalidateUserAmbient(userId);
    } catch {
      // Non-fatal: ambient cache will refresh on next fingerprint check
    }
  }

  return outcome;
}

export function cancelPendingAction(userId: number, actionId: string): ActionCancelResult {
  return db
    .transaction((): ActionCancelResult => {
      const nowIso = new Date().toISOString();
      const row = db
        .prepare('SELECT * FROM ai_pending_actions WHERE id = ? AND user_id = ?')
        .get(actionId, userId) as PendingActionRow | undefined;

      if (!row) {
        return { ok: false, code: 'NOT_FOUND', error: 'Pending action not found.' };
      }

      if (row.status !== 'pending') {
        return {
          ok: false,
          code: 'ALREADY_RESOLVED',
          error: `This action has already been ${row.status}.`,
          action: mapRow(row),
        };
      }

      db.prepare(
        `UPDATE ai_pending_actions
         SET status = 'cancelled', resolved_at = ?
         WHERE id = ? AND user_id = ? AND status = 'pending'`,
      ).run(nowIso, actionId, userId);

      const cancelledRow = db
        .prepare('SELECT * FROM ai_pending_actions WHERE id = ?')
        .get(actionId) as PendingActionRow;

      return {
        ok: true,
        action: mapRow(cancelledRow),
      };
    })
    .immediate();
}
