# BreadBuddy AI Bro — Voice-to-Text & Live Voice Architecture

BreadBuddy provides **two distinct voice experiences** in `client/src/features/chat/AIBro.tsx`, both gated by explicit AI consent (`consentAccepted`) and the user's **Voice Dictation & Live Voice** toggle (`voiceEnabled` in `Settings -> AI Bro & Privacy`).

---

## 1. Mode Comparison: Voice-to-Text vs. Live Voice Call

| Dimension | Voice-to-Text Dictation | Live Voice Call |
| :--- | :--- | :--- |
| **UX Purpose** | Speak a message -> transcribe into the editable chat input box -> review/edit -> send. | Real-time bidirectional voice conversation with AI Bro speaking aloud in personality. |
| **Client Hook / UI** | `client/src/hooks/useVoiceDictation.ts` + Mic button in `AIBro.tsx` | `client/src/hooks/useLiveVoice.ts` + `LiveVoiceModal.tsx` + Phone button in `AIBro.tsx` |
| **Browser Audio Capture** | `MediaRecorder` (`audio/webm;codecs=opus` -> `audio/webm` -> `audio/mp4` -> `audio/ogg;codecs=opus` -> `audio/ogg`), 250ms chunks, 60s max clip | `AudioWorkletNode` (`bb-pcm16-capture`, with `ScriptProcessorNode` fallback) downsampled to **16 kHz mono signed 16-bit LE PCM** (`1600` samples = `100ms` frames) |
| **Transport & Endpoint** | `POST /api/ai/voice/transcribe` (JSON base64, `15mb` route-scoped parser, `10 MB` max decoded bytes) | Authenticated WebSocket `ws(s)://<host>/api/ai/voice/live` (`maxPayload: 2 MB`) |
| **Gemini API & Model** | `@google/genai` `v1` `generateContent` (`GEMINI_MODEL_FAST`, `inlineData`) | `@google/genai` **`v1beta`** `ai.live.connect()` (`GEMINI_MODEL_LIVE`, fallback `GEMINI_MODEL_LIVE_FALLBACK`) |
| **Audio Output** | None (returns `{ transcript }` string into composer) | **24 kHz mono PCM16** streamed back and played gaplessly via Web Audio `AudioBufferSourceNode` |
| **Tool Calling & Actions** | Happens after user sends the transcribed text turn | Live tool calling during speech; READ tools auto-run, WRITE tools show inline `ActionConfirmCard` |

---

## 2. Voice-to-Text Dictation Details

Implemented in `client/src/hooks/useVoiceDictation.ts`, `server/src/routes/ai.ts`, and `server/src/ai/geminiClient.ts` (`transcribeAudio`):

- **Allowed MIME Types** (`ALLOWED_AUDIO_MIME_TYPES` in `config.ts`): `audio/webm`, `audio/webm;codecs=opus`, `audio/mp4`, `audio/m4a`, `audio/ogg`, `audio/ogg;codecs=opus`, `audio/wav`, `audio/mp3`, `audio/mpeg`, `audio/aac`, `audio/flac`.
- **Size & Clip Guards**:
  - Client rejects clips `< 250ms` or `< 250 bytes` and auto-stops at `60s`.
  - Server strips any `data:*;base64,` prefix, validates base64 syntax, and enforces decoded size `<= maxAudioBytes` (`10 MB`, returning HTTP `413 AUDIO_TOO_LARGE` if exceeded).
- **Resource Cleanup**: Stops every `MediaStreamTrack` and clears duration intervals on stop, cancel, error, or unmount.
- **Editable Composer Flow**: `onTranscript` appends the transcript into `AIBro.tsx`'s controlled text input, marks `inputMode: 'voice_note'`, focuses the input, and lets the user edit before pressing Send.

---

## 3. Live Voice Call Details (Server-Mediated WebSocket Bridge)

BreadBuddy uses a **server-mediated WebSocket bridge** (`server/src/ai/liveVoiceBridge.ts` attached to the HTTP server by `createHttpServer()` in `server/src/index.ts`) rather than browser-direct ephemeral tokens:
- Zero Gemini API key exposure to the browser.
- Server injects trusted financial context, memories, and personality prompts directly into `systemInstruction`.
- Server executes READ tools inside verified `userId` scope and enforces tamper-proof confirmation gating on WRITE tools.
- Server persists conversation transcripts to SQLite and extracts memories on close.

### WebSocket Authentication & Protocol (`/api/ai/voice/live`)
- **First-Frame JSON Auth**: Clients connect without tokens in the URL and MUST send `{ type: "auth", token, personality?, conversationId? }` within **5 seconds**. Missing/invalid tokens trigger close **`4001`**; missing consent or disabled voice triggers **`4003`**; session cap exceeded triggers **`4008`**; upstream connect failure triggers **`4011`**.
- **Client -> Server Frames**: `auth`, `audio_chunk { pcm16Base64, sampleRate: 16000 }`, `text_turn { text }`, `confirm_action { actionId, argsHash }`, `cancel_action { actionId }`, `interrupt`, `end`.
- **Server -> Client Frames**: `ready { sessionId, conversationId, voice, model, personality }`, `audio_chunk { pcm16Base64, sampleRate: 24000 }`, `transcript_in { text, final }`, `transcript_out { text, final }`, `interrupted`, `tool_status { tool, status }`, `action_proposed { action }`, `action_resolved { action, mutated? }`, `error { code, message }`, `closed { reason }`.

### 4 Personality Prebuilt Voices
Configured in `server/src/ai/config.ts` and resolved by `getVoiceForPersonality()` in `server/src/ai/personalities.ts` (overridable via `GEMINI_VOICE_*` env vars or `ai_user_settings.preferred_voice`):

| Personality | Env Var | Default Gemini Prebuilt Voice | Delivery Guidance |
| :--- | :--- | :--- | :--- |
| **`bestie`** | `GEMINI_VOICE_BESTIE` | **`Puck`** *(Upbeat, lively)* | Brisk, warm, expressive close-friend energy; crisp 2–4 spoken sentences; gentle if stressed. |
| **`professional`** | `GEMINI_VOICE_PROFESSIONAL` | **`Charon`** *(Informative, steady)* | Clear, steady, crisp advisor delivery; leads with the key number, then recommendation. |
| **`coach`** | `GEMINI_VOICE_COACH` | **`Fenrir`** *(Excitable, energetic)* | Energetic, upbeat coaching cadence; punchy plays & encouragement; softens if overwhelmed. |
| **`calm`** | `GEMINI_VOICE_CALM` | **`Vindemiatrix`** *(Gentle, soft)* | Soft, calm, unhurried, reassuring cadence; simple, anxiety-free phrasing. |

### Barge-In, Mic-Gating & Tool Cancellation
1. **Barge-In (`interrupted`)**: When the user speaks over AI Bro (or clicks the **Interrupt** button in `LiveVoiceModal`), Gemini emits `serverContent.interrupted === true`. The bridge forwards `{ type: "interrupted" }`, and `useLiveVoice.flushPlaybackQueue()` immediately stops and disconnects every queued `AudioBufferSourceNode` and resets `nextPlayTimeRef` to `0`.
2. **Mic-Gating During Tool Calls (WS `1008` Prevention)**: While any tool call ID is present in `inFlightToolIds`, `liveVoiceBridge.ts` drops incoming client `audio_chunk` frames until `session.sendToolResponse(...)` completes. This eliminates the known Gemini Live WebSocket `1008` race condition caused by streaming realtime audio while a tool response is pending.
3. **`toolCallCancellation`**: If Gemini cancels pending tool calls mid-flight, their IDs are recorded in `cancelledToolIds` so `liveVoiceBridge.ts` never sends orphaned tool responses.

### Spoken Mutation Confirmation & Text Fallback
- If the user asks aloud to log an expense, fund a goal, delete an item, or change allowance, `handleModelToolCall()` intercepts the write tool, persists a bound `AiPendingAction`, sends `{ type: "action_proposed", action }` to `LiveVoiceModal`, and tells Gemini to ask the user to tap **Confirm** on screen.
- Tapping **Confirm Action** sends `{ type: "confirm_action", actionId, argsHash }` over the authenticated WS; the server executes the transaction atomically, replies with `{ type: "action_resolved", action, mutated }`, notifies Gemini via `sendClientContent` so AI Bro acknowledges aloud, and `useLiveVoice` dispatches `breadbuddy-ai-mutated` to sync the dashboard.
- If microphone permissions are denied, audio capture fails, or the connection drops (after 1 automatic reconnect attempt), `LiveVoiceModal` displays an honest error banner with **Retry** and **Switch to Text** controls so the user can seamlessly continue in Text Chat.
