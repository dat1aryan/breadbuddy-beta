/**
 * Replaced experimental `node:sqlite` (Node 22.5+ only, no stable API)
 * with battle-tested `better-sqlite3` which:
 *  - Has the same synchronous API (no migration needed)
 *  - Is NOT experimental and works on Node 16+
 *  - Has been production-tested at scale
 *  - Properly supports WAL mode and foreign keys
 */
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { initAiSchema } from '../ai/schema';

const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, '../../data/breadbuddy.db');
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
// WAL synchronous=NORMAL for better write throughput under load
db.pragma('synchronous = NORMAL');
// 32MB page cache — improves read performance with multiple users
db.pragma('cache_size = -32000');

export function initSchema(): void {
  // Safe ALTER TABLE helper — silently ignores "column already exists" errors
  const safeAlter = (sql: string) => {
    try { db.exec(sql); } catch { /* column already exists — safe to ignore */ }
  };

  // ── Create base tables (idempotent) ──────────────────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      monthly_allowance REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT '₹',
      vibe TEXT NOT NULL DEFAULT 'toast',
      fidget_score INTEGER NOT NULL DEFAULT 0,
      is_onboarded INTEGER NOT NULL DEFAULT 0,
      token_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      category TEXT NOT NULL,
      note TEXT,
      emoji TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      intent TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS goals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      target_amount REAL NOT NULL,
      current_amount REAL NOT NULL DEFAULT 0,
      target_date TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    -- Per-user key-value store for syncing client localStorage to server
    -- Enables multi-device sync: transactions, subscriptions, streaks, XP, settings
    CREATE TABLE IF NOT EXISTS user_data (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(user_id, key)
    );

    -- Password reset tokens (single-use, expiry-tracked)
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    -- Public landing page reviews (also emailed via Gmail SMTP when configured)
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL DEFAULT '',
      rating INTEGER NOT NULL,
      message TEXT NOT NULL,
      emailed INTEGER NOT NULL DEFAULT 0,
      ip_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_expenses_user ON expenses(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_chat_user ON chat_messages(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_goals_user ON goals(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_user_data ON user_data(user_id, key);
    CREATE INDEX IF NOT EXISTS idx_reset_tokens ON password_reset_tokens(token, expires_at);
  `);

  // ── Column migrations (must happen BEFORE index creation) ─────────
  safeAlter('ALTER TABLE users ADD COLUMN fidget_score INTEGER NOT NULL DEFAULT 0;');
  safeAlter('ALTER TABLE users ADD COLUMN is_onboarded INTEGER NOT NULL DEFAULT 0;');
  // token_version enables instant JWT invalidation on logout/delete
  safeAlter('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;');

  // Add explicit 'month' column to expenses for index-friendly filtering.
  // Must be done BEFORE creating idx_expenses_user_month (SQLite cannot index a missing column).
  // SQLite ALTER TABLE ADD COLUMN requires a constant DEFAULT (no expressions allowed).
  safeAlter("ALTER TABLE expenses ADD COLUMN month TEXT NOT NULL DEFAULT '';");
  safeAlter("ALTER TABLE reviews ADD COLUMN ip_hash TEXT NOT NULL DEFAULT '';");

  // Backfill month for all existing rows that don't have it populated
  db.exec(`
    UPDATE expenses SET month = substr(created_at, 1, 7)
    WHERE month = '' OR month IS NULL;
  `);

  // ── Create optimized indexes (after column migrations) ───────────
  // idx_expenses_user_month lets WHERE user_id=? AND month=? use the index
  // directly instead of calling substr() on every row (which prevents index usage).
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_expenses_user_month ON expenses(user_id, month);
    CREATE INDEX IF NOT EXISTS idx_reviews_ip_created ON reviews(ip_hash, created_at);
  `);

  // Initialize AI Bro tables (conversations, messages, memories, ambient, actions, usage, settings)
  initAiSchema(db);
}

initSchema();
