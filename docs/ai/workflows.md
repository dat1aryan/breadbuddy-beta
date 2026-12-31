# BreadBuddy AI Bro — End-to-End Workflows

This document traces the five core runtime workflows implemented in BreadBuddy's AI Bro Engine: **Text Chat (SSE Streaming)**, **Voice-to-Text Dictation**, **Live Voice Call**, **Ambient Intelligence & Proactive Alerts**, and **Bound Action Confirmation**.

---

## 1. Text Chat Workflow (SSE Streaming + Bounded Tool Loop)

Implemented in `client/src/features/chat/AIBro.tsx`, `client/src/lib/aiClient.ts`, `server/src/routes/ai.ts` (`POST /api/ai/chat/stream` and JSON `POST /api/ai/chat`), and `server/src/ai/agents/orchestrator.ts`.

```mermaid
sequenceDiagram
  participant User
  participant AIBro as AIBro.tsx
  participant Route as POST /api/ai/chat/stream
  participant Orch as orchestrator.ts
  participant Safety as safetyAgent.ts
  participant Action as actionAgent.ts
  participant Gemini as geminiClient.ts

  User->>AIBro: Submits message (text or dictated voice_note)
  AIBro->>Route: POST /api/ai/chat/stream (Bearer JWT + AbortSignal)
  Route->>Route: authMiddleware + requireConsent() + Zod validate (1..2000 chars)
  Route->>Route: Set SSE headers (Content-Type, no-cache, X-Accel-Buffering: no)
  Route->>Orch: streamChatTurn(userId, req, emit)
  Orch->>Orch: Resolve/create conversation & persist user message
  Orch->>Safety: evaluateUserInput(userId, rawMessage, behavior)
  alt Safety blocks (crisis / injection / out-of-scope)
    Orch-->>AIBro: SSE meta + delta(refusal) + done
  else Allowed
    Orch->>Orch: classifyIntent() -> route, needsTools, needsInsightAgent, tier
    Orch-->>AIBro: SSE event: meta { conversationId, route, tier }
    loop Up to MAX_TOOL_ROUNDS = 4
      Orch->>Gemini: streamWithTools(tier, systemInstruction, contents, tools)
      Gemini-->>AIBro: SSE event: delta { text } (streamed tokens)
      opt Model returns functionCalls
        loop Each functionCall
          Orch-->>AIBro: SSE event: tool_start { tool, label }
          Orch->>Action: handleModelToolCall(userId, convId, call)
          alt READ tool
            Action-->>Orch: kind: "read_result"
          else WRITE tool
            Action-->>Orch: kind: "confirmation_required", pendingAction
            Orch-->>AIBro: SSE event: action_proposed { action }
          end
          Orch-->>AIBro: SSE event: tool_result { tool, ok, kind }
        end
        Orch->>Orch: Append model turn + role:'user' functionResponse turn
      end
    end
    Orch->>Safety: guardAssistantOutput() (secret redaction + write-claim check)
    Orch->>Orch: Persist assistant message in ai_messages
    Orch-->>AIBro: SSE event: done (full ChatResponse)
    Orch--)Orch: Async background extractAndUpsertMemories() & maybeUpdateRollingSummary()
  end
```

### Key Implementation Details
- **Selective Routing (`classifyIntent`)**:
  - `emotional_support` (hardship detected): deep model (`reasoning`), memory context ON, tools OFF, insight brief OFF.
  - `simple_chat` (short greetings / `<= 12` chars): `fast` model, tools OFF, memory OFF, insight brief OFF.
  - `financial_qa`: `fast` model, tools ON, memory ON, insight brief OFF.
  - `analytics_insight` / `goal_coaching`: `reasoning` model, tools ON, memory ON, insight brief ON.
  - `action_request`: `reasoning` model, tools ON, memory ON, insight brief OFF.
- **Disconnect Safety**: `routes/ai.ts` attaches `res.on('close', () => controller.abort())` so client navigation or cancellation immediately aborts in-flight Gemini requests.
- **Honest Failure Handling**: If Gemini returns `UNCONFIGURED`, `RATE_LIMITED`, `QUOTA_EXCEEDED`, `CIRCUIT_OPEN`, `TIMEOUT`, or `MODEL_ERROR`, the orchestrator emits a personality-matched honest unavailable notice (`fallbackUsed: true`) instead of fabricating financial analysis.

---

## 2. Voice-to-Text Dictation Workflow

Implemented in `client/src/hooks/useVoiceDictation.ts`, `client/src/features/chat/AIBro.tsx`, `server/src/routes/ai.ts` (`POST /api/ai/voice/transcribe`), and `server/src/ai/geminiClient.ts` (`transcribeAudio`).

1. **Browser Capture**:
   - User clicks the Mic button in `AIBro.tsx` (distinct from the Live Voice Call button).
   - `useVoiceDictation` calls `navigator.mediaDevices.getUserMedia({ audio: true })` and negotiates the first supported `MediaRecorder` MIME type (`audio/webm;codecs=opus` -> `audio/webm` -> `audio/mp4` -> `audio/ogg;codecs=opus` -> `audio/ogg`).
   - Collects chunks every `250ms` and tracks elapsed time, auto-stopping at `60s` so payloads stay well under size limits.
   - Stops all media tracks cleanly on stop, cancel, error, or unmount. Rejects clips shorter than `250ms` or smaller than `250` bytes.
2. **Server Validation & Transcription**:
   - Encodes blob as base64 and sends `POST /api/ai/voice/transcribe` (which has a dedicated route-scoped `express.json({ limit: '15mb' })` parser in `server/src/index.ts`, ahead of the global `6mb` limit).
   - `routes/ai.ts` checks JWT auth, `consentAccepted`, `voiceEnabled`, MIME allowlist (`ALLOWED_AUDIO_MIME_TYPES`), valid base64, and decoded byte length `<= maxAudioBytes` (`10 MB` default; `413 AUDIO_TOO_LARGE` if exceeded).
   - `transcribeAudio()` calls `GEMINI_MODEL_FAST` (`temperature: 0`, `maxOutputTokens: 512`) with multimodal `{ inlineData: { mimeType, data } }` and a strict plain-text transcription instruction.
3. **Editable Composer Insertion**:
   - By default (`autoSend: false`), the returned `transcript` is inserted into the `AIBro.tsx` text input (`lastInputModeRef.current = 'voice_note'`) and focused so the user can review, edit, or cancel before sending. (The endpoint also supports optional `autoSend: true`.)

---

## 3. Live Voice Call Workflow (Server-Mediated WebSocket Bridge)

Implemented in `client/src/hooks/useLiveVoice.ts`, `client/src/features/chat/components/LiveVoiceModal.tsx`, `server/src/ai/liveVoiceBridge.ts`, and `server/src/ai/geminiClient.ts` (`connectLiveGeminiSession`).

```mermaid
sequenceDiagram
  participant User
  participant Modal as LiveVoiceModal + useLiveVoice
  participant Bridge as liveVoiceBridge.ts (/api/ai/voice/live)
  participant Gemini as Gemini Live API (v1beta)

  User->>Modal: Clicks Live Voice Call button
  Modal->>Modal: getUserMedia (echoCancellation, noiseSuppression, AGC)<br/>AudioWorkletNode ('bb-pcm16-capture') -> 16kHz PCM16
  Modal->>Bridge: Open WS ws(s)://<host>/api/ai/voice/live
  Modal->>Bridge: 1st Frame: { type: "auth", token, personality, conversationId }
  Note over Bridge: 5s auth timer -> close 4001 if missing/invalid
  Bridge->>Bridge: verifyJwtViaAuthMiddleware() + consent + voiceEnabled + session cap
  Bridge->>Gemini: liveAi.live.connect({ model, Modality.AUDIO, prebuiltVoiceConfig, tools })
  Bridge-->>Modal: { type: "ready", sessionId, conversationId, voice, model, personality }

  par Bidirectional Audio Streaming
    Modal->>Bridge: { type: "audio_chunk", pcm16Base64, sampleRate: 16000 } (100ms slices)
    Bridge->>Gemini: session.sendRealtimeInput({ audio: { mimeType: 'audio/pcm;rate=16000', data } })
    Gemini-->>Bridge: serverContent.modelTurn.parts[].inlineData (24kHz PCM16)
    Bridge-->>Modal: { type: "audio_chunk", pcm16Base64, sampleRate: 24000 }
    Gemini-->>Bridge: inputTranscription & outputTranscription
    Bridge-->>Modal: transcript_in / transcript_out (live captions)
  end

  alt User interrupts AI Bro (Barge-In)
    Gemini-->>Bridge: serverContent.interrupted === true
    Bridge-->>Modal: { type: "interrupted" }
    Modal->>Modal: flushPlaybackQueue() (stops all active AudioBufferSourceNodes)
  end

  alt Gemini invokes a Tool
    Gemini-->>Bridge: toolCall.functionCalls[]
    Note over Bridge: Adds callId to inFlightToolIds -> GATES mic audio_chunk<br/>forwarding to prevent Gemini Live WS 1008 race
    Bridge-->>Modal: { type: "tool_status", tool, status: "running" }
    alt READ tool
      Bridge->>Bridge: Auto-executes tool for userId
    else WRITE tool
      Bridge->>Bridge: Creates bound AiPendingAction
      Bridge-->>Modal: { type: "action_proposed", action }
    end
    Bridge->>Gemini: session.sendToolResponse({ functionResponses })
    Note over Bridge: Removes callId from inFlightToolIds -> resumes mic forwarding
  end

  opt User taps Confirm on ActionConfirmCard inside LiveVoiceModal
    Modal->>Bridge: { type: "confirm_action", actionId, argsHash }
    Bridge->>Bridge: confirmAction() -> mutates SQLite + invalidates ambient
    Bridge-->>Modal: { type: "action_resolved", action, mutated }
    Bridge->>Gemini: sendClientContent("[SYSTEM NOTIFICATION] Action confirmed...")
    Modal->>Modal: Dispatches 'breadbuddy-ai-mutated'
  end

  User->>Modal: Ends call -> { type: "end" }
  Bridge->>Bridge: Flushes turn transcripts to ai_messages + async memory extraction + closes Gemini session
```

### Additional Live Voice Resilience Rules
- **`toolCallCancellation`**: If Gemini cancels an in-flight tool call during barge-in, `liveVoiceBridge.ts` marks the ID in `cancelledToolIds`, drops any orphaned `sendToolResponse`, and unblocks mic gating.
- **Session Limits & Duration Cap**: Enforces `AI_LIVE_MAX_SESSIONS_PER_USER` (`1`), `AI_LIVE_MAX_GLOBAL_SESSIONS` (`10`), and `AI_LIVE_SESSION_MAX_MS` (`15 min`).
- **Text Fallback**: `LiveVoiceModal` includes a **Switch to Text** button that cleanly terminates the call and returns focus to the chat composer.

---

## 4. Ambient Intelligence Workflow (Batched Slots, Caching, Invalidation, Proactive Alerts)

Implemented in `client/src/hooks/useAmbientInsights.ts`, `server/src/routes/ai.ts` (`GET /api/ai/ambient`, `POST /api/ai/ambient/refresh`, `POST /api/ai/ambient/alerts/:id/dismiss`), and `server/src/ai/agents/insightAgent.ts`.

1. **Client Micro-Batching**:
   - Individual dashboard and feature widgets call `useAmbientInsights(['slot_a', ...])`.
   - `AmbientAIProvider` queues requested slots over a `50ms` window (`scheduleFlush`) and fires a **single** `GET /api/ai/ambient?slots=...&personality=...&force=false` request.
   - Responses are cached in memory per `(userId, personality)` bucket until each slot's `expiresAt`.
2. **Server SQLite Caching & Fingerprint Validation**:
   - `buildUserFinancialContext()` computes a deterministic 16-char SHA-256 `dataFingerprint` over month, allowance, spent, remaining, transaction count, latest tx ID, active goals, active subscriptions, streak, level, and current date.
   - For each requested slot, `getAmbientInsights()` checks `ai_ambient_insights` for `(user_id, slot, personality)`. If `!force`, `data_fingerprint === ctx.dataFingerprint`, and `expires_at > now`, it returns the cached payload (`cached: true`) with zero Gemini calls.
3. **Single Batched Gemini JSON Call**:
   - Any missing/stale UI slots and any non-dismissed `AnalyticalHighlight` proactive alerts are dynamically merged into a single Zod object schema (`z.object(shape)`) and generated in **one** `generateJson` call on `GEMINI_MODEL_FAST`.
   - Per-slot TTLs range from `45m` (`budget_status`), `60m` (core dashboard cards), `2h` (`chat_welcome`), `4h` (`dashboard_greeting`), `12h` (`daily_motivation`), to `18h` (`daily_brief`).
4. **Proactive Alerts (`alerts[]`)**:
   - `computeAnalyticalHighlights()` detects up to 4 high-signal conditions: budget >= 85% used, 7-day spending spike >= +35%, weekend spend >= 1.6x weekday avg, subscription renewal within 3 days, goal >= 75% funded, and streak milestones (7d, 14d, every 10d).
   - Alerts are deduplicated via `dedup_hash`, stored under `slot = "alert:<key>"` with a 12h TTL / 4h cooldown, surfaced in `Header.tsx`'s Notification Drawer, and permanently suppressed once dismissed via `POST /api/ai/ambient/alerts/:id/dismiss` (even across personality switches or `invalidateUserAmbient` calls).
5. **Event-Driven Invalidation**:
   - Server-side: `actionService.ts` (confirmed AI writes), `routes/expenses.ts`, `routes/goals.ts`, and `routes/kv.ts` call `invalidateUserAmbient(userId)` which expires non-alert rows immediately.
   - Client-side: `AmbientAIProvider` listens to `breadbuddy-ai-mutated`, `finance-updated`, `breadbuddy-personality-changed`, and `breadbuddy-settings-updated`, debouncing (`350ms`) a forced refresh of active slots.

---

## 5. Bound Action Confirmation Workflow

Implemented in `server/src/ai/actionService.ts`, `server/src/ai/agents/actionAgent.ts`, `server/src/routes/ai.ts`, and `client/src/features/chat/components/ActionConfirmCard.tsx`.

1. **Proposal Phase (Never Executes)**:
   - When Gemini calls any of the 13 write tools, `actionAgent.handleModelToolCall()` validates arguments with Zod v4, calls `prepareWriteTool()` to build a human-readable `summary` and structured `preview` (including duplicate-transaction warnings where applicable), and calls `createPendingAction()`.
   - `createPendingAction()` computes a canonical SHA-256 `argsHash = sha256(JSON.stringify({ userId, operation, args: canonicalize(args) }))` and stores the row in `ai_pending_actions` with `status = 'pending'` and a **10-minute** `expires_at`.
   - The tool returns `{ status: 'confirmation_required', actionId, summary, preview }` to Gemini and emits `action_proposed` to the client.
2. **Pre-Confirm Sync Flush**:
   - When the user clicks **Confirm Action** in `ActionConfirmCard`, the client dispatches `breadbuddy-sync-flush-request` (with a `1800ms` safety timeout) so any unsynced local KV edits reach SQLite before the server mutation executes.
3. **Atomic Confirmation (`BEGIN IMMEDIATE`)**:
   - Client submits `POST /api/ai/actions/:id/confirm` (or WS `confirm_action`) with `{ argsHash }`.
   - Inside `db.transaction(...).immediate()`, `confirmPendingAction()`:
     1. Verifies row exists for `user_id = ?` (`404 NOT_FOUND` if missing or owned by another user).
     2. Verifies `status === 'pending'` (`409 ALREADY_RESOLVED` on replay).
     3. Verifies `Date.parse(expires_at) > Date.now()`, otherwise marks `expired` (`409 EXPIRED`).
     4. Verifies `argsHash` with `crypto.timingSafeEqual` (`400 ARGS_MISMATCH` on tampering).
     5. Atomically claims the row (`UPDATE ... SET status = 'confirmed' WHERE ... AND status = 'pending'`).
     6. Executes `executeConfirmedWriteTool(userId, operation, parsedArgs)` inside the same transaction (marking `status = 'failed'` with `422 EXECUTION_FAILED` if a business invariant fails, e.g., insufficient balance or duplicate transaction).
     7. Stores `result_json`, invalidates ambient cache, appends a personality-styled resolution message to `ai_messages`, and returns `{ ok: true, action, result, mutated }`.
4. **Cancellation**:
   - Clicking **Cancel** calls `POST /api/ai/actions/:id/cancel` (or WS `cancel_action`), atomically transitioning `pending -> cancelled` without touching financial tables.
