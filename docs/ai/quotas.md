# BreadBuddy AI Bro — Quotas, Credentials, Rate Limits & Billing Compliance

All credential handling, resilience controls, rate limits, daily usage accounting, and ToS compliance safeguards are implemented in `server/src/ai/geminiClient.ts` and configured via `server/src/ai/config.ts`.

---

## 1. Multi-Key Credential Manager & Health Tracking

- **Configuration**: Supports a single key (`GEMINI_API_KEY`) and/or a comma-separated list of authorized credentials (`GEMINI_API_KEYS`), deduplicated in order by `parseApiKeys()`.
- **Per-Key Health State (`CredentialState`)**:
  - Each key is fingerprinted using the first 10 hex characters of SHA-256 (raw keys are never logged or returned to clients).
  - Tracks `health`: `'active' | 'invalid' | 'degraded'`, `lastErrorCode`, `lastErrorAt`, `cooldownUntil`, and `consecutiveErrors`.
  - Live aggregate health counts (`totalKeys`, `activeKeys`, `invalidKeys`, `degradedKeys`, `circuitState`, `cooldownUntil`) are exposed safely via `GET /api/ai/status`.
- **Invalid-Key Failover (`401` / `403` ONLY)**:
  - If the active credential fails with HTTP `401`, `403`, `API_KEY_INVALID`, `PERMISSION_DENIED`, or `UNAUTHENTICATED`, `onUpstreamFailure()` marks that credential `health = 'invalid'`.
  - `selectCredential()` then fails over to the next configured non-invalid credential.
  - If every configured key fails authentication, BreadBuddy returns `code: 'ALL_KEYS_INVALID'` (HTTP `503`) and shows an honest offline notice.

---

## 2. Strict Non-Circumvention on `429 RESOURCE_EXHAUSTED` (Google APIs ToS §2(d))

> **Mandatory Compliance Policy**: Google Cloud quotas apply per Google Cloud Project (not per key), and **Google APIs Terms of Service §2(d)** explicitly prohibits circumventing documented rate limits.

BreadBuddy enforces strict non-circumvention in `selectCredential()`, `generateWithTools()`, `streamWithTools()`, and `connectLiveGeminiSession()`:

1. **NEVER Rotate Keys on `429`**: When Gemini returns `429 RESOURCE_EXHAUSTED`, quota exhaustion, or rate-limit errors, BreadBuddy **never** rotates to another API key in `GEMINI_API_KEYS`.
2. **Same-Credential Model Fallback**: On the **first** `429` (or `404`) when calling `GEMINI_MODEL_REASONING` (and before any streamed text is emitted), BreadBuddy attempts a single same-key degradation to `GEMINI_MODEL_FAST` after a small jittered backoff (`250–600ms`).
3. **Cooldown Enforcement**: If `429` persists (or occurs directly on `GEMINI_MODEL_FAST`), the active credential is marked `degraded` with `cooldownUntil = now + retryAfterMs` (clamped between `2s` and `60s`, defaulting to `15s` if no server retry hint is parsed). Subsequent calls immediately return `{ ok: false, code: 'RATE_LIMITED', retryAfterMs }` until the cooldown expires—never attempting another key.

---

## 3. Backoff, Circuit Breaker, Concurrency & Local Budgets

Every Gemini request runs through `executePreflight()` and a concurrency semaphore before touching the network:

| Guardrail | Default (`config.ts`) | Env Override | Behavior |
| :--- | :--- | :--- | :--- |
| **Request Timeout** | `25,000 ms` | `AI_REQUEST_TIMEOUT_MS` | Per-call `AbortController` combined with client disconnect `AbortSignal`. |
| **Transient Retry + Backoff** | Max `2` retries (`300ms`, `600ms` + `0–250ms` jitter) | Built-in | Applies only to transient `5xx`, network resets, and timeouts on non-streaming calls. |
| **Circuit Breaker** | Opens after `5` consecutive transient errors for `30,000 ms` | `AI_CIRCUIT_BREAKER_THRESHOLD`, `AI_CIRCUIT_BREAKER_COOLDOWN_MS` | Transitions `closed -> open -> half_open -> closed`. Short-circuits requests with `CIRCUIT_OPEN` (`503`) while open. |
| **Concurrency Semaphore** | `6` concurrent upstream requests | `AI_MAX_CONCURRENT_REQUESTS` | FIFO `waitQueue` with `AbortSignal` cancellation so excess requests queue cleanly instead of overwhelming upstream. |
| **Per-User RPM** | `15` req/min (`12` in `.env.example`) | `AI_USER_RPM_LIMIT` | 60-second sliding window per `userId`; returns `RATE_LIMITED` (`429`) with exact `retryAfterMs`. |
| **Global RPM** | `45` req/min | `AI_GLOBAL_RPM_LIMIT` | 60-second sliding window across all users on the server instance. |
| **Per-User Daily Requests** | `150` req/day | `AI_USER_DAILY_REQUEST_LIMIT` | Checked against `ai_usage_ledger` (`status = 'ok'`) for the current calendar day (`QUOTA_EXCEEDED` / `429`). |
| **Per-User Daily Tokens** | `250,000` tokens/day | `AI_USER_DAILY_TOKEN_LIMIT` | Sum of `total_tokens` in `ai_usage_ledger` for the current day (`QUOTA_EXCEEDED` / `429`). |
| **Live Voice Concurrency** | `1`/user, `10` global, `15 min` max | `AI_LIVE_MAX_SESSIONS_PER_USER`, `AI_LIVE_MAX_GLOBAL_SESSIONS`, `AI_LIVE_SESSION_MAX_MS` | Enforced in `liveVoiceBridge.ts` (WS close `4008` on session limit, `1000` on duration limit). |

---

## 4. Usage Accounting (`ai_usage_ledger`)

Every completed or failed Gemini request (chat, stream, ambient batch, safety classifier, memory extract, rolling summary, audio transcription, live connect) writes an audit record into SQLite `ai_usage_ledger`:
- Columns: `user_id`, `day`, `endpoint`, `model`, `input_tokens`, `output_tokens`, `total_tokens`, `latency_ms`, `status`, `created_at`.
- `getUserDailyUsage(userId)` aggregates today's successful calls and token usage and surfaces it in `GET /api/ai/status` and **Settings -> AI Bro & Privacy** (`Requests today: X / 150`, `Tokens today: Y / 250,000`).

---

## 5. Consumer Google AI Pro vs. Gemini API Cloud Billing

Operators setting up BreadBuddy frequently confuse consumer Google AI subscriptions with Developer API billing. They are **completely separate systems**:

- **Consumer Google AI Pro / Ultra** (Google One): Does **not** automatically lift Gemini API Free Tier rate limits, grant Developer API quota, or convert an API key into Paid Tier privacy terms. Consumer Google One AI credits cannot be spent on the Gemini Developer API.
- **Gemini API Paid Tier (Tier 1+)**: Requires explicitly linking a **Google Cloud Billing account** to the Google Cloud project owning your API key in Google AI Studio (`aistudio.google.com`). (Eligible primary Google AI Pro/Ultra subscribers may optionally claim separate monthly Google Developer Program Cloud credits if offered in AI Studio, but Cloud Billing must still be linked.)
- **Project-Level Quotas**: Exact Free Tier RPM/TPM/RPD numbers are dynamic per project and visible at `aistudio.google.com/rate-limit`. Once Cloud Billing is linked, update `GEMINI_API_TIER=paid` in `server/.env` so the consent modal and Settings UI accurately reflect Paid Tier privacy guarantees.
