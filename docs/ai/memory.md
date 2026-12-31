# BreadBuddy AI Bro — Memory & Behavioral Profiling

BreadBuddy combines **real-time deterministic behavioral profiling** from the user's financial ledger with **privacy-safe persistent memories** stored in SQLite (`ai_memories`). All memory logic lives in `server/src/ai/agents/contextAgent.ts` and `server/src/ai/schema.ts`.

---

## 1. Persistent `ai_memories` Schema & Categories

Defined in `server/src/ai/schema.ts`:

```sql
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
```

### Supported Categories (`AiMemoryCategory`)
- **`habit`**: Recurring money behaviors (e.g., cooking on weekdays, buying iced coffee after lectures).
- **`goal_context`**: Durable motivation or timeline context behind savings goals (e.g., saving for a college trip or laptop upgrade).
- **`preference`**: Communication or budgeting style preferences (e.g., prefers crisp bullet replies, wants weekly check-ins).
- **`pattern`**: Observed spending rhythms (e.g., weekend dining spikes, month-start splurges).
- **`trigger`**: Known impulse spending triggers (e.g., late-night exam-week food delivery).
- **`fact`**: Non-PII durable budgeting facts (e.g., gets allowance on the 1st of the month, shares apartment utilities).

---

## 2. Behavioral Profiling (`buildUserFinancialContext`)

On every chat turn, ambient batch, and Live Voice session start, `contextAgent.ts` settles due subscriptions (`settleSubscriptions.immediate(userId)`) and computes an authoritative `BehavioralProfile` directly from SQLite (`users` + `user_data` KV ledger):

- **Budget & Runway**: `allowance`, `income` (non-`parents` income), `spent`, `remaining`, `budgetPctUsed`, `remainingDays`, `safeSpendDaily`, `projectedMonthEndSpend`, `daysUntilZero`.
- **Spending Patterns**: `topCategories` (top 6 with total, `%`, count), `weekendAvgSpend`, `weekdayAvgSpend`, `weekendSpikeRatio`, `recent7dSpend`, `prev7dSpend`, `spendTrendPct`.
- **Commitments & Goals**: `activeSubscriptionsCount`, `monthlySubscriptionsTotal` (normalized across weekly/biweekly/monthly/quarterly/yearly/custom), `upcomingRenewals` (next 14 days), `activeGoalsCount`, `totalGoalSaved`, `totalGoalTarget`, `goalsSummary` (up to 8 active goals).
- **Gamification & Signals**: `streakDays`, `longestStreak`, `level`, `totalXp`, `achievementsUnlocked`, deterministic `financialHealthScore` (`10–100`), and `hardshipSignals` (`remaining <= 0` or `budgetPctUsed >= 95%` with `>= 5` days left).
- **Cache Fingerprint**: 16-char SHA-256 `dataFingerprint` used by `insightAgent.ts` to invalidate stale ambient cards automatically.

When injected into prompts (`formatFinancialContextForPrompt`), all user-authored text fields (first name, goal titles, renewal names, transaction titles, and up to 10 top memories) are PII-stripped and wrapped in `<user_data>...</user_data>` fences.

---

## 3. Privacy-Safe Background Extraction & Confidence Reinforcement

### Extraction (`extractAndUpsertMemories`)
- Triggered asynchronously (non-blocking) after:
  - Non-trivial text chat turns (`intent.route !== 'simple_chat'`) in `orchestrator.ts`.
  - Live Voice session close (if the user spoke at least one turn) in `liveVoiceBridge.ts`.
- **Preconditions**: Requires `settings.consentAccepted === true`, `settings.memoryEnabled === true`, and `userText.trim().length >= 14`.
- **Sanitization**: Both user and assistant snippets are run through `stripPii()` and wrapped in `fenceUntrustedText()` before calling `generateJson()` on `GEMINI_MODEL_FAST` (`temperature: 0.1`, max `3` extracted memories per turn).
- **Strict Prompt Rule**: Never stores emails, phone numbers, legal full names, addresses, bank/card/UPI numbers, passwords, or secrets; returns `[]` for greetings or one-off balance checks.

### Upsert, Reinforcement & Per-User Cap (`upsertMemory`)
- Keys are normalized to lowercase `snake_case` (`max 64 chars`); summaries are re-sanitized through `stripPii()` and capped at `220 chars`.
- **Confidence Reinforcement & Duplicate/Contradiction Prevention**: If `(user_id, category, key)` already exists—or if an active memory has high normalized key-token overlap (`>= 0.5` same category / `>= 0.75` cross-category) or summary Jaccard similarity (`>= 0.55`)—`upsertMemory()` updates that existing row in place with the newer fact, boosts `confidence` by `+0.05` (`min(1, max(existing, incoming) + 0.05)`), refreshes `last_reinforced_at`, and extends `expires_at` by `AI_DATA_RETENTION_DAYS`.
- **Financial Record Precedence**: `CORE_SECURITY_PROMPT_RULES` explicitly instructs AI Bro to always prioritize authoritative financial records and tool outputs over saved memories whenever any conflict occurs.
- **Per-User Cap**: Automatically caps stored memories to the **50** highest-confidence / most recently reinforced entries per user.
- **Rolling Conversation Summaries**: Separately, for long threads (`>= 14` messages, every 6 messages), `orchestrator.ts` runs `maybeUpdateRollingSummary()` on `GEMINI_MODEL_FAST` to store a 3-sentence PII-free summary in `ai_conversations.rolling_summary` (`max 800 chars`).

---

## 4. Retention Pruning, User Controls & Full Account Wipe

### Fixed Server-Controlled Retention (`AI_DATA_RETENTION_DAYS=30`)
- Retention is fixed server-side via `AI_DATA_RETENTION_DAYS` (default **`30` days**, clamped `1–365`) and is **not user-editable** in the UI or via `PATCH /api/ai/settings`.
- Automatic backend cleanup runs via:
  - **Startup & Hourly Schedule**: `pruneAllExpiredAiData()` runs on server boot and every 60 minutes in `server/src/index.ts`.
  - **Lazy Per-User Enforcement**: `maybePruneUserAiData(userId)` runs (throttled hourly per user) inside `getAiUserSettings`, `listMemories`, `buildUserFinancialContext`, and `GET /api/ai/conversations`.
- What is pruned:
  - Deletes `ai_memories` where `expires_at <= datetime('now')` or `updated_at < datetime('now', '-<N> days')`.
  - Deletes `ai_conversations` (and cascaded `ai_messages`) older than `AI_DATA_RETENTION_DAYS`.
  - Deletes expired `ai_ambient_insights` older than 2 days and resolved/expired `ai_pending_actions` older than `AI_DATA_RETENTION_DAYS`.
- **Financial records are never touched** (`users`, transactions, goals, budgets, and subscriptions remain completely unaffected).
- `listMemories()` also filters `WHERE (expires_at IS NULL OR expires_at > datetime('now'))` on every read.

### User Inspection & Deletion Controls
Accessible at all times (even when AI Bro is turned off) via both REST API (`server/src/routes/ai.ts`) and **Settings -> AI Bro & Privacy** (`client/src/features/settings/Settings.tsx`):
- Master **AI Bro** toggle (`PATCH /api/ai/settings { consentAccepted: boolean }`).
- Grouped toggles for **Persistent Memory**, **Ambient Insights**, and **Voice Dictation & Live Voice**.
- Collapsible **Manage AI Memories** list (`GET /api/ai/memories`) with per-item deletion (`DELETE /api/ai/memories/:id`).
- Compact destructive actions: **Clear All Memories** (`DELETE /api/ai/memories`) and **Clear Chat History** (`DELETE /api/ai/conversations`), both behind confirmation modals.

### Full Wipe on Account Deletion (`ON DELETE CASCADE`)
- SQLite foreign keys are enabled in `server/src/db/database.ts`, and all 7 AI tables (`ai_user_settings`, `ai_conversations`, `ai_messages`, `ai_memories`, `ai_ambient_insights`, `ai_pending_actions`, `ai_usage_ledger`) declare `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`.
- Calling `DELETE /api/auth/me` removes the `users` row and atomically wipes **100%** of that user's AI settings, conversations, messages, memories, cached ambient insights, pending actions, and usage ledger rows.
