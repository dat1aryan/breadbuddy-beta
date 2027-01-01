import type Database from 'better-sqlite3';

/**
 * Initializes all 7 AI Bro SQLite tables with strict ON DELETE CASCADE
 * against users(id) so account deletion wipes 100% of user AI state.
 */
export function initAiSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_user_settings (
      user_id INTEGER PRIMARY KEY,
      consent_accepted INTEGER NOT NULL DEFAULT 0,
      consent_version TEXT NOT NULL DEFAULT 'v1',
      consent_accepted_at TEXT,
      memory_enabled INTEGER NOT NULL DEFAULT 1,
      ambient_enabled INTEGER NOT NULL DEFAULT 1,
      voice_enabled INTEGER NOT NULL DEFAULT 1,
      retention_days INTEGER NOT NULL DEFAULT 30,
      preferred_voice TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_conversations (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL DEFAULT 'AI Bro Chat',
      personality TEXT NOT NULL DEFAULT 'bestie',
      mode TEXT NOT NULL DEFAULT 'chat',
      rolling_summary TEXT NOT NULL DEFAULT '',
      message_count INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      personality TEXT,
      intent TEXT,
      route TEXT,
      tool_calls_json TEXT,
      pending_action_id TEXT,
      input_mode TEXT NOT NULL DEFAULT 'text',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_memories (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      key TEXT NOT NULL,
      summary TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.8,
      source TEXT NOT NULL DEFAULT 'inferred',
      last_reinforced_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(user_id, category, key)
    );

    CREATE TABLE IF NOT EXISTS ai_ambient_insights (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      slot TEXT NOT NULL,
      personality TEXT NOT NULL DEFAULT 'bestie',
      payload_json TEXT NOT NULL,
      data_fingerprint TEXT NOT NULL,
      dedup_hash TEXT NOT NULL,
      dismissed INTEGER NOT NULL DEFAULT 0,
      cooldown_until TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(user_id, slot, personality)
    );

    CREATE TABLE IF NOT EXISTS ai_pending_actions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      conversation_id TEXT,
      operation TEXT NOT NULL,
      args_json TEXT NOT NULL,
      args_hash TEXT NOT NULL,
      risk_level TEXT NOT NULL,
      summary TEXT NOT NULL,
      preview_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      result_json TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE SET NULL
    );

    CREATE TRIGGER IF NOT EXISTS cancel_deleted_chat_actions
    BEFORE DELETE ON ai_conversations
    BEGIN
      UPDATE ai_pending_actions SET status = 'cancelled', resolved_at = datetime('now')
      WHERE conversation_id = OLD.id AND user_id = OLD.user_id AND status = 'pending';
    END;

    CREATE TABLE IF NOT EXISTS ai_usage_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      day TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ok',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_ai_conv_user ON ai_conversations(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_msg_conv ON ai_messages(conversation_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_ai_msg_user ON ai_messages(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_mem_user ON ai_memories(user_id, category, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_ambient_user_slot ON ai_ambient_insights(user_id, slot, expires_at);
    CREATE INDEX IF NOT EXISTS idx_ai_ambient_dedup ON ai_ambient_insights(user_id, dedup_hash);
    CREATE INDEX IF NOT EXISTS idx_ai_action_user_status ON ai_pending_actions(user_id, status, expires_at);
    CREATE INDEX IF NOT EXISTS idx_ai_usage_user_day ON ai_usage_ledger(user_id, day);
  `);
}
