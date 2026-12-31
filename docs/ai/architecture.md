# BreadBuddy AI Bro — System Architecture

BreadBuddy's **AI Bro Engine** is a server-authoritative, multi-agent personal finance AI system powered by Google's official `@google/genai` SDK (`^3.12.0`). All Gemini API credentials, prompt assembly, PII minimization, safety enforcement, memory persistence, tool execution, and action confirmations live strictly on the Node.js/Express backend (`server/src/ai/`). The React frontend (`client/src/`) never holds a Gemini API key and only communicates over JWT-authenticated HTTP/SSE (`/api/ai/*`) and WebSocket (`/api/ai/voice/live`) endpoints.

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
  subgraph Browser["Client (React 18 + Vite 6 + Tailwind 3)"]
    UI["AI Touchpoints<br/>(AIBro, DashboardOverview, MoneyStory,<br/>FinancialHealth, TodaySafeSpend, DailyWelcomeModal,<br/>GoalsZone, Header Alerts, Settings AI & Privacy)"]
    AmbientHook["AmbientAIProvider &<br/>useAmbientInsights"]
    VoiceHooks["useVoiceDictation (MediaRecorder)<br/>useLiveVoice (AudioWorklet 16kHz / 24kHz PCM16)"]
    ClientSDK["aiClient.ts<br/>(REST, SSE parser, WS URL builder)"]
    LocalSync["localStorage + startSync()<br/>+ breadbuddy-ai-mutated listener"]
  end

  subgraph Server["Server (Express 4 + SQLite WAL + ws)"]
    Routes["routes/ai.ts (/api/ai/*)<br/>authMiddleware + consent gate"]
    WSBridge["liveVoiceBridge.ts<br/>(WS /api/ai/voice/live, 1st-frame JWT auth)"]
    subgraph Agents["6 Logical Agents (server/src/ai/agents/)"]
      Orch["orchestrator.ts<br/>(Intent Router + Bounded 4-Round Tool Loop)"]
      Safety["safetyAgent.ts<br/>(Injection, PII, Crisis/Hardship, Groundedness)"]
      Context["contextAgent.ts<br/>(Financial Snapshot, Behavior Profile, Memories)"]
      Insight["insightAgent.ts<br/>(11 Batched Slots, Caching, Proactive Alerts)"]
      Persona["personalityAgent.ts<br/>(4 Personas, Voice Guidance, Honest Notices)"]
      Action["actionAgent.ts + actionService.ts + tools.ts<br/>(10 READ auto-exec, 13 WRITE bound confirmation)"]
    end
    GemClient["geminiClient.ts<br/>(Multi-Key Health, 401/403 Failover,<br/>429 Non-Circumvention, Circuit Breaker, Budgets)"]
    AuthServices["Authoritative Backend Services<br/>(ledger.ts, subscriptions.ts, recurrence.ts, users)"]
    SQLite[("SQLite WAL DB<br/>users + user_data KV + 7 AI tables<br/>(ON DELETE CASCADE)")]
  end

  subgraph Google["Google Gemini API"]
    GenAPI["Gemini GenerateContent / Stream (v1)<br/>FAST & REASONING models"]
    LiveAPI["Gemini Live API (v1beta)<br/>Bidirectional Audio + Tool Calling"]
  end

  UI --> AmbientHook --> ClientSDK
  UI --> VoiceHooks --> ClientSDK
  ClientSDK -- "JWT REST + SSE" --> Routes
  VoiceHooks -- "WS + 1st-frame JWT" --> WSBridge
  Routes --> Orch
  Routes --> Insight
  Routes --> Action
  Routes --> Context
  Routes --> GemClient
  WSBridge --> Safety
  WSBridge --> Context
  WSBridge --> Persona
  WSBridge --> Action
  WSBridge --> GemClient

  Orch --> Safety
  Orch --> Context
  Orch --> Insight
  Orch --> Persona
  Orch --> Action
  Orch --> GemClient

  Context --> AuthServices
  Action --> AuthServices
  AuthServices --> SQLite
  Context --> SQLite
  Insight --> SQLite
  Orch --> SQLite
  Action --> SQLite
  GemClient --> SQLite

  GemClient -- "HTTPS v1" --> GenAPI
  GemClient -- "WSS v1beta" --> LiveAPI
  Routes -. "mutated: MutationHint" .-> LocalSync
  WSBridge -. "action_resolved + mutated" .-> LocalSync
```

---

## 2. The 6 Logical Agents (`server/src/ai/agents/`)

The backend decomposes AI responsibilities into six focused modules rather than a monolithic prompt handler. The orchestrator invokes agents **selectively** based on intent routing so simple queries do not incur unnecessary latency or token cost.

| Agent | File | Primary Responsibility | Model Tier |
| :--- | :--- | :--- | :--- |
| **Orchestrator** | `server/src/ai/agents/orchestrator.ts` | Manages SQLite conversations/messages, classifies intent (`simple_chat`, `financial_qa`, `analytics_insight`, `action_request`, `goal_coaching`, `emotional_support`), selectively invokes other agents, runs the bounded 4-round Gemini function-calling loop (JSON & SSE), and triggers non-blocking memory extraction + rolling summaries. | Routes to `FAST` or `REASONING` by intent |
| **Safety Agent** | `server/src/ai/agents/safetyAgent.ts` | Deterministic prompt-injection blocking, crisis/self-harm detection, financial hardship detection, out-of-scope refusal, PII stripping (`stripPii`), `<user_data>` fencing (`fenceUntrustedText`), optional fast LLM edge-case classifier, secret redaction (`redactOutputSecrets`), and anti-hallucination write-claim checks (`guardAssistantOutput`). | Deterministic + `FAST` (edge hints only) |
| **Context Agent** | `server/src/ai/agents/contextAgent.ts` | Settles due subscriptions, builds the authoritative `UserFinancialContext` and `BehavioralProfile` (cycle spend, safe daily spend, weekend spike ratio, 7-day trend, renewals, goals, XP/streaks, health score, hardship signals), computes deterministic `dataFingerprint`, manages `ai_user_settings`, and handles `ai_memories` CRUD, extraction, reinforcement, and retention pruning. | Deterministic + `FAST` (background memory extraction) |
| **Insight Agent** | `server/src/ai/agents/insightAgent.ts` | Computes deterministic `AnalyticalHighlight` anomalies (budget crunch, 7d spike, weekend spike, urgent renewals, near-complete goals, streak milestones), caches all 11 UI ambient slots and proactive `alerts[]` in `ai_ambient_insights` keyed by `(user_id, slot, personality)` + `data_fingerprint`, and batch-generates missing slots in a **single** Gemini JSON call. | `FAST` (structured JSON via Zod v4 `z.toJSONSchema`) |
| **Personality Agent** | `server/src/ai/agents/personalityAgent.ts` | Composes consistent system prompts for Text Chat (`buildChatSystemPrompt`), Ambient JSON (`buildAmbientSystemPrompt`), and Live Voice (`buildLiveVoiceSystemPrompt`) across all 4 personalities (`bestie`, `professional`, `coach`, `calm`), injects hardship adaptation overrides, and formats honest unavailable notices and action-resolution messages. | Prompt composer (no direct LLM call) |
| **Action Agent** | `server/src/ai/agents/actionAgent.ts` (+ `actionService.ts`, `tools.ts`) | Exposes all 23 Zod-validated tools (10 READ, 13 WRITE). Auto-executes READ tools scoped to authenticated `userId`. **Never** auto-executes WRITE tools: validates args, computes a preview and SHA-256 `argsHash`, persists a 10-minute `ai_pending_actions` record, and executes inside `db.transaction(...).immediate()` only after verified user confirmation. | Tool execution engine (no direct LLM call) |

---

## 3. SQLite Schema & Data-Sync Model

BreadBuddy stores user data across two core tables (`users` and `user_data` KV ledger) plus seven AI tables initialized by `initAiSchema(db)` in `server/src/ai/schema.ts` (wired into `server/src/db/database.ts`).

### Core Financial & Profile Storage
- **`users` table**: `id`, `email`, `name`, `monthly_allowance`, `currency`, `vibe`, `fidget_score`, `is_onboarded`, `token_version`.
- **`user_data` KV table** (`UNIQUE(user_id, key)`, optimistic concurrency UUID `revision` updated via `ledger.put()`):
  - Financial: `breadbuddy_transactions_<id>`, `breadbuddy_goals_<id>`, `breadbuddy_subscriptions_<id>`, `breadbuddy_cycle_start_<id>`.
  - Preferences/Profile: `breadbuddy_prefs_<id>` (stores `aiBroPersonality`), `breadbuddy_profile_<id>`, `breadbuddy_settings_<id>`, `breadbuddy_categories_<id>`.
  - Gamification: `breadbuddy_xp_<id>`, `breadbuddy_level_<id>`, `breadbuddy_streak_<id>`, `breadbuddy_achievements_<id>`.

### 7 Dedicated AI Tables (All `ON DELETE CASCADE` on `users(id)`)
1. `ai_user_settings` — per-user consent (`consent_accepted`, `consent_version`, `consent_accepted_at`), feature toggles (`memory_enabled`, `ambient_enabled`, `voice_enabled`), `retention_days` (default `90`), `preferred_voice`.
2. `ai_conversations` — chat & live voice sessions (`id`, `user_id`, `title`, `personality`, `mode`, `rolling_summary`, `message_count`, `archived`).
3. `ai_messages` — persisted messages (`role`, `content`, `personality`, `intent`, `route`, `tool_calls_json`, `pending_action_id`, `input_mode`).
4. `ai_memories` — durable behavioral/preference memories (`UNIQUE(user_id, category, key)`, `confidence`, `source`, `last_reinforced_at`, `expires_at`).
5. `ai_ambient_insights` — cached UI slot payloads & proactive alerts (`UNIQUE(user_id, slot, personality)`, `data_fingerprint`, `dedup_hash`, `dismissed`, `cooldown_until`, `expires_at`).
6. `ai_pending_actions` — bound write confirmations (`operation`, `args_json`, `args_hash`, `risk_level`, `summary`, `preview_json`, `status`, `result_json`, `expires_at`, `resolved_at`).
7. `ai_usage_ledger` — per-call telemetry (`user_id`, `day`, `endpoint`, `model`, `input_tokens`, `output_tokens`, `total_tokens`, `latency_ms`, `status`).

---

## 4. Server-to-Client Mutation Refresh Protocol (`breadbuddy-ai-mutated`)

Because BreadBuddy's frontend maintains a synced `localStorage` mirror of the SQLite KV ledger via `startSync()` (`client/src/repositories/sync.ts`), server-side AI write confirmations follow a strict conflict-free refresh protocol so UI widgets never drift out of sync:

```mermaid
sequenceDiagram
  participant User
  participant AIBro as AIBro / LiveVoiceModal
  participant Dash as Dashboard.tsx
  participant API as POST /api/ai/actions/:id/confirm<br/>(or WS confirm_action)
  participant DB as SQLite (ledger.ts + users)

  User->>AIBro: Clicks "Confirm Action"
  AIBro->>Dash: Dispatch 'breadbuddy-sync-flush-request'
  Dash-->>AIBro: Flushes pending local KV edits via sync.retry()
  AIBro->>API: Send { actionId, argsHash }
  API->>DB: BEGIN IMMEDIATE -> verify hash -> mutate ledger/users -> bump revision
  API->>DB: invalidateUserAmbient(userId)
  API-->>AIBro: { ok: true, action, result, mutated: MutationHint }
  AIBro->>Dash: Dispatch CustomEvent('breadbuddy-ai-mutated', { detail: mutated })
  opt mutated.userProfileChanged === true
    Dash->>API: GET /api/auth/me
    Dash->>Dash: setAuth() + onUpdateUser()
  end
  Dash->>Dash: await sync.current.retry() (pull updated KV blobs & revisions)
  Dash->>Dash: Dispatch 'finance-updated' & 'breadbuddy-settings-updated'
  Dash->>Dash: progressionEngine.record(user.id) + dispatch 'rewards-refreshed'
  Dash->>Dash: AmbientAIProvider refreshes active slots (debounced 350ms)
```

In addition, direct non-AI financial writes in `server/src/routes/expenses.ts`, `server/src/routes/goals.ts`, and `server/src/routes/kv.ts` call `invalidateUserAmbient(userId)` immediately so cached ambient insights stay fresh regardless of how data was edited.

---

## 5. Trust Boundaries

1. **Browser <-> Server Boundary**:
   - All `/api/ai/*` HTTP routes require a valid JWT verified by `authMiddleware` (which also enforces `token_version` revocation).
   - WebSocket `/api/ai/voice/live` authenticates via the **first JSON frame** (`{ type: "auth", token }`) using the exact `authMiddleware` check within a 5-second timeout (closing with code `4001` on failure). JWTs are never passed in URL query strings.
   - Server never trusts client-supplied `userId`, financial totals, or action arguments at confirmation time; confirmation re-verifies the server-persisted `ai_pending_actions` row using timing-safe SHA-256 `argsHash` comparison.
2. **Server <-> Gemini Boundary**:
   - Gemini API keys (`GEMINI_API_KEY` / `GEMINI_API_KEYS`) exist solely in server memory (`server/src/ai/config.ts`).
   - All Gemini-invoking endpoints enforce explicit per-user opt-in consent (`ai_user_settings.consent_accepted === 1`; HTTP `403 CONSENT_REQUIRED` or WS `4003` otherwise).
   - PII (email, full name beyond first name, phone, card/account numbers, SSN/PAN/Aadhaar, UPI IDs) is stripped before calling Gemini, and user-authored strings are enclosed in `<user_data>...</user_data>` fences.
   - Model outputs and tool call arguments are treated as untrusted: every tool argument is validated by strict Zod v4 schemas, every write tool requires human confirmation, and model text is passed through `redactOutputSecrets` and groundedness verification before persistence or delivery.
3. **Cross-User Isolation Boundary**:
   - Every SQLite query across conversations, messages, memories, ambient cache, pending actions, and usage ledger filters strictly by `WHERE user_id = ?` bound to the verified JWT `req.userId`.
   - `DELETE /api/auth/me` deletes the `users` row, which cascades via `ON DELETE CASCADE` across all 7 AI tables.
