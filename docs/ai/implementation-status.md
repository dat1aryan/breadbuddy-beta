# BreadBuddy AI Bro — Implementation Status & Coverage Matrix

This document tracks requirement-by-requirement implementation status across BreadBuddy's AI Bro Engine, separating **implemented production code**, **permanent automated tests/evals**, **live manual checks requiring a real Gemini API key / real microphone**, and **known limitations**.

---

## 1. Requirement-by-Requirement Coverage Matrix

| Requirement Area | Status | Implemented Production Files | Automated Test / Eval Coverage |
| :--- | :--- | :--- | :--- |
| **Multi-Agent Architecture (6 Logical Agents)** | Implemented | `server/src/ai/agents/{orchestrator,safetyAgent,contextAgent,insightAgent,personalityAgent,actionAgent}.ts`, `types.ts`, `schema.ts` | `tests/ai-engine.test.cjs` (selective routing, fast vs reasoning, tool loop) |
| **Official `@google/genai` SDK (`v1` + `v1beta`) & Modern Models** | Implemented | `server/package.json` (`@google/genai@^3.12.0`), `server/src/ai/config.ts`, `geminiClient.ts` (`gemini-3.5-flash-lite`, `gemini-3.5-flash`, `gemini-3.1-flash-live-preview`, fallback `gemini-2.5-flash-native-audio-preview-12-2025`) | `tests/ai-engine.test.cjs` + `npm run build:server` (TypeScript compile check) |
| **Multi-Key Health, `401`/`403` Failover & Strict `429` Non-Circumvention** | Implemented | `server/src/ai/geminiClient.ts` (key health tracking, `401`/`403` failover, strict `429` cooldown + same-key model fallback, backoff+jitter, circuit breaker, semaphore, RPM & daily budgets, `ai_usage_ledger`) | `tests/ai-engine.test.cjs` (failover, non-circumvention on `429`, circuit breaker, daily budget, honest degradation) |
| **4 Distinct Personalities + Hardship Adaptation** | Implemented | `server/src/ai/personalities.ts`, `personalityAgent.ts`, `docs/ai/tones/{bestie,professional,coach,calm}.md` | `tests/ai-engine.test.cjs` (distinct specs/prompts/voices/notices, hardship override) |
| **23 Zod-Validated Tools (10 READ + 13 WRITE) & Authoritative Services** | Implemented | `server/src/ai/tools.ts`, `actionAgent.ts` (reuses `ledger.ts`, `subscriptions.ts`, `recurrence.ts`, `users`; 2-min duplicate guard; linked-goal & `renewalKey` invariants) | `tests/ai-tools-security.test.cjs` (all 23 tools, financial & linked-goal invariants, duplicate guard) |
| **Tamper-Proof Bound Action Confirmation** | Implemented | `server/src/ai/actionService.ts` (canonical SHA-256 `argsHash`, `timingSafeEqual`, `BEGIN IMMEDIATE` single-claim, 10-min TTL), `client/src/features/chat/components/ActionConfirmCard.tsx` | `tests/ai-tools-security.test.cjs` (tamper `400`, replay `409`, expiry `409`, cross-user `404`, cancel `200`) |
| **SQLite Schema, Persistent Memory & Account Cascade Delete** | Implemented | `server/src/ai/schema.ts` (7 AI tables with `ON DELETE CASCADE`), `contextAgent.ts` (6 categories, PII-free extraction, confidence reinforcement, 50-item cap, `retention_days` pruning) | `tests/ai-engine.test.cjs` (memory isolation, PII stripping, reinforcement, pruning), `tests/ai-tools-security.test.cjs` (`DELETE /api/auth/me` cascade wipe) |
| **Safety, Guardrails & Privacy Consent Gate** | Implemented | `server/src/ai/agents/safetyAgent.ts`, `server/src/routes/ai.ts` (`CONSENT_REQUIRED` `403`), `client/src/features/chat/components/AiConsentModal.tsx` (Free vs Paid disclosure) | `tests/ai-engine.test.cjs` (prompt injection, crisis, out-of-scope, PII, fencing, secret redaction, groundedness), `tests/ai-tools-security.test.cjs` (consent gating) |
| **Streaming SSE Text Chat & Conversation History** | Implemented | `server/src/routes/ai.ts` (`POST /api/ai/chat/stream`), `orchestrator.ts`, `client/src/lib/aiClient.ts`, `client/src/features/chat/AIBro.tsx` | `tests/ai-voice-ambient.test.cjs` (SSE `meta`, `tool_start`, `tool_result`, `action_proposed`, `delta`, `done`) |
| **Voice-to-Text Dictation** | Implemented | `client/src/hooks/useVoiceDictation.ts`, `AIBro.tsx`, `server/src/routes/ai.ts` (`POST /api/ai/voice/transcribe`, route-scoped `15mb` parser), `geminiClient.ts` (`transcribeAudio`) | `tests/ai-voice-ambient.test.cjs` (consent, `voiceEnabled`, MIME allowlist, size limit, transcription, `autoSend`) |
| **Live Voice Call (Server-Mediated WS Bridge)** | Implemented | `server/src/ai/liveVoiceBridge.ts` (`/api/ai/voice/live`), `server/src/index.ts` (`createHttpServer`), `client/vite.config.ts` (WS proxy), `client/src/hooks/useLiveVoice.ts`, `LiveVoiceModal.tsx` | `tests/ai-voice-ambient.test.cjs` (`4001` timeout/invalid JWT, `4003` consent/voice gate, audio streaming, barge-in `interrupted`, tool mic-gating, read/write confirmation, transcript persistence) |
| **Ambient Intelligence (11 Slots, Caching, Proactive Alerts & Event Invalidation)** | Implemented | `server/src/ai/agents/insightAgent.ts`, `routes/{expenses,goals,kv}.ts` (`invalidateUserAmbient`), `client/src/hooks/useAmbientInsights.ts`, all dashboard/goals/header/chat UI widgets | `tests/ai-voice-ambient.test.cjs` (11-slot batch, fingerprint cache, alert dismissal, expense/goal/KV invalidation) |
| **Server-to-Client Mutation Refresh (`breadbuddy-ai-mutated`)** | Implemented | `client/src/components/Dashboard.tsx` (pre-action flush, `api.me()`, `sync.retry()`, event fan-out, post-pull progression) | Verified in frontend TypeScript build/lint (`client/src/components/Dashboard.tsx`, `AIBro.tsx`, `useLiveVoice.ts`) |
| **Settings -> AI Bro & Privacy Controls** | Implemented | `client/src/features/settings/Settings.tsx` (`'ai'` tab: master toggle, grouped memory/ambient/voice switches, fixed 30-day retention policy via `AI_DATA_RETENTION_DAYS`, collapsible Manage AI Memories, clear memories/chat history) | Verified via API tests (`settings`, `memories`, `conversations`, retention cleanup & dedup) & client build/lint |
| **Backward Compatibility (Existing Routes, KV Allowlist & Offline Engine)** | Preserved | `client/src/lib/aiBroEngine.ts`, `client/src/repositories/sync.ts`, `/api/expenses`, `/api/goals`, `/api/auth`, `/api/kv`, `/api/chat` untouched in contract | Existing 42 tests in `tests/{ledger,phase1,subscriptions,sync}.test.cjs` |
| **Complete AI Documentation (16 Files)** | Implemented | `docs/ai/*.md` (12 core docs) + `docs/ai/tones/*.md` (4 tone guides) | Grounded directly in inspected production source code |

---

## 2. Verification Boundaries: Automated vs. Live Hardware/API

### Verified Deterministically in Automated CI (`npm test`, `npm run build`, `client lint`)
- All 42 pre-existing backend/sync/subscription/progression tests (`tests/ledger.test.cjs`, `tests/phase1.test.cjs`, `tests/subscriptions.test.cjs`, `tests/sync.test.cjs`).
- All 15 permanent AI test suites across `tests/ai-engine.test.cjs` (6 tests), `tests/ai-tools-security.test.cjs` (4 tests), and `tests/ai-voice-ambient.test.cjs` (5 tests) running against a disposable temporary SQLite database and injected test transport (`setGeminiTransportForTesting`)—never modifying `server/data/breadbuddy.db` or mocking production code paths.
- TypeScript compilation of `server/` (`tsc -p tsconfig.json`) and Vite production bundle + ESLint of `client/`.

### Requires a Real `GEMINI_API_KEY` and/or Real Microphone for Live End-to-End Verification
1. **Live Gemini Text & Ambient Quality**: Real model latency, nuanced Gen Z/Professional/Coach/Calm copy quality, and live quota telemetry against Google AI Studio servers.
2. **Real Microphone Capture & Transcription**: Browser `MediaRecorder` codec capture (`audio/webm;codecs=opus` / `audio/mp4`) and `AudioWorkletNode` 16 kHz PCM16 resampling with a physical microphone.
3. **Real Gemini Live API Audio Stream**: Actual 24 kHz PCM16 voice synthesis quality for `Puck`, `Charon`, `Fenrir`, and `Vindemiatrix`, natural acoustic barge-in latency, and real-time voice turn-taking over `v1beta`.

---

## 3. Known Limitations & Operational Notes

- **In-Memory Runtime Guards**: RPM sliding windows, credential health/cooldown state, circuit breaker state, concurrency semaphore, and active Live Voice session counters live in Node.js process memory (`geminiClient.ts`, `liveVoiceBridge.ts`). This is ideal for BreadBuddy's single-instance SQLite deployment; horizontal multi-instance scaling would require moving shared rate-limit/session state to Redis.
- **Live Voice Audio Fallback**: Older browsers lacking `AudioWorkletNode` fall back to `ScriptProcessorNode` in `useLiveVoice.ts`, and browsers without microphone support or denied permissions fall back cleanly to Text Chat via **Switch to Text**.
- **Single-Account Daily Budget & Free Tier Limits**: Free Tier keys are subject to dynamic per-project Google AI Studio RPM/TPM/RPD limits and Google's Unpaid Services data-use terms. Linking Google Cloud Billing (Paid Tier) and setting `GEMINI_API_TIER=paid` is recommended before serving sensitive financial data to production users.
- **Inline Audio Size Limit**: Voice-to-Text dictation uses inline base64 payloads capped at `60s` client-side and `10 MB` decoded (`15 MB` JSON body) server-side, staying comfortably below Gemini's `20 MB` inline request limit without requiring `ai.files.upload()`.
