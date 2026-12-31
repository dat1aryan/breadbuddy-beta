# BreadBuddy AI Bro — Gemini Model Selection & SDK Configuration

BreadBuddy standardizes on Google's official **`@google/genai`** SDK (`^3.12.0`) and selects current-generation Gemini models via environment variables in `server/src/ai/config.ts` so model IDs can be updated without code changes.

---

## 1. Environment-Configurable Model Tiers

Configured in `server/.env.example` and resolved by `getAiConfig()` in `server/src/ai/config.ts`:

| Env Variable | Default Model ID | Role & Characteristics |
| :--- | :--- | :--- |
| `GEMINI_MODEL_FAST` | `gemini-3.5-flash-lite` | High-throughput, low-latency, 1M context, Free Tier `$0` input/output. Handles lightweight turns, structured ambient JSON, safety edge-case classification, memory extraction, rolling summaries, audio transcription, and same-key fallback from `REASONING`. |
| `GEMINI_MODEL_REASONING` | `gemini-3.5-flash` | Higher reasoning & multi-step tool-calling quality for analytics, goal coaching, action orchestration, and hardship/emotional support. Automatically degrades to `GEMINI_MODEL_FAST` on the same credential if `429` or `404` occurs. |
| `GEMINI_MODEL_LIVE` | `gemini-3.1-flash-live-preview` | Native bidirectional audio model for Gemini Live API (`v1beta`): 16 kHz PCM16 input, 24 kHz PCM16 output, built-in barge-in (`interrupted`), live input/output transcriptions, and function calling. |
| `GEMINI_MODEL_LIVE_FALLBACK` | `gemini-2.5-flash-native-audio-preview-12-2025` | Secondary Live API model tried automatically on the same credential if `GEMINI_MODEL_LIVE` returns `404`/unsupported during `connectLiveGeminiSession()`. |

---

## 2. Per-Agent & Per-Endpoint Model Assignments

| Component / Endpoint | Tier / Model Used | Structured Output / Tools |
| :--- | :--- | :--- |
| **Orchestrator — `simple_chat` / `financial_qa`** | `GEMINI_MODEL_FAST` | `financial_qa` attaches all 23 function declarations; `simple_chat` runs with no tools for minimum latency. |
| **Orchestrator — `analytics_insight` / `goal_coaching` / `action_request` / `emotional_support`** | `GEMINI_MODEL_REASONING` (same-key fallback to `FAST` on `429`/`404`) | Attaches 23 function declarations (except `emotional_support`, which disables tools and lowers temperature to `0.35`). |
| **Safety Agent — ambiguous edge classifier** | `GEMINI_MODEL_FAST` (`temperature: 0`) | Structured JSON (`llmSafetySchema` via `z.toJSONSchema`). Only invoked when deterministic hints fire. |
| **Insight Agent — batched 11-slot ambient & alerts** | `GEMINI_MODEL_FAST` (`temperature: 0.55`) | Single batched structured JSON call (`z.object(shape)` via `z.toJSONSchema`). |
| **Context Agent — background memory extraction** | `GEMINI_MODEL_FAST` (`temperature: 0.1`) | Structured JSON (`memoryExtractionSchema`, max 3 memories). |
| **Orchestrator — rolling conversation summary** | `GEMINI_MODEL_FAST` (`temperature: 0.1`) | Plain text, `maxOutputTokens: 160`. |
| **Voice-to-Text (`POST /api/ai/voice/transcribe`)** | `GEMINI_MODEL_FAST` (`temperature: 0`) | Multimodal inline audio (`inlineData`) -> plain-text transcript (`maxOutputTokens: 512`). |
| **Live Voice Bridge (`WS /api/ai/voice/live`)** | `GEMINI_MODEL_LIVE` -> fallback `GEMINI_MODEL_LIVE_FALLBACK` | `Modality.AUDIO`, `prebuiltVoiceConfig`, `inputAudioTranscription`, `outputAudioTranscription`, and all 23 function declarations. |

---

## 3. Why Legacy 1.5 / 2.0 / 2.5 Models Were Avoided

Per verified Google Gemini Developer API lifecycle status (December 2026):
- **`gemini-1.5-*`**: Shut down in late 2025; returns errors on all requests.
- **`gemini-2.0-flash`, `gemini-2.0-flash-lite`, `gemini-2.0-flash-exp`, `gemini-2.0-flash-live-001`**: Shut down June 1, 2026.
- **`gemini-live-2.5-flash-preview` & `gemini-2.5-flash-native-audio-preview-09-2025`**: Superseded/deprecated by `gemini-3.1-flash-live-preview`.
- **`gemini-2.5-flash` & `gemini-2.5-flash-lite`**: As of December 1, 2026, `gemini-2.5-flash` is deprecated (auto-routing to `gemini-3.5-flash-lite`), and `gemini-2.5-flash-lite` is restricted to grandfathered projects (returning HTTP `404` on new projects).
- **`gemini-2.5-flash-native-audio-preview-12-2025`**: Retained strictly as `GEMINI_MODEL_LIVE_FALLBACK` (scheduled retirement March 31, 2027) while defaulting primary Live Voice to its official migration target `gemini-3.1-flash-live-preview`.

---

## 4. `@google/genai` SDK `v1` vs `v1beta` & TypeScript Setup

Implemented in `server/src/ai/geminiClient.ts` and `server/tsconfig.json`:

1. **Dual SDK Client Pools (`v1` vs `v1beta`)**:
   - `@google/genai` v3+ defaults to API version **`v1`**.
   - Standard `generateContent` and `generateContentStream` use `new GoogleGenAI({ apiKey })` (`v1`), cached per key in `sdkClients`.
   - The **Gemini Live API** (`ai.live.connect`) **requires `v1beta`** (omitting `apiVersion: 'v1beta'` causes `404` or WebSocket close `1008`). `getLiveSdkClient(apiKey)` instantiates a dedicated client with:
     ```ts
     new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
     ```
2. **Structured JSON with Zod v4 (`generateJson`)**:
   - BreadBuddy uses Zod v4's native `z.toJSONSchema(schema)` (stripping top-level `$schema` for Gemini compatibility), passes it as `config.responseJsonSchema` alongside `responseMimeType: 'application/json'`, and runtime-validates the parsed response with `schema.safeParse()`.
3. **Function Calling Turn Format**:
   - Tool responses are wrapped using `createPartFromFunctionResponse(call.id ?? call.name, call.name, { result })` inside a turn with **`role: 'user'`** immediately following the model's `functionCall` turn, as required by Gemini's multi-turn function calling contract.
4. **CommonJS + Node 24 Compatibility**:
   - `server/tsconfig.json` uses `"module": "commonjs"` and `"moduleResolution": "node"`, resolving `@google/genai@3.12.0` typings cleanly at compile time (`tsc -p tsconfig.json`) and loading its CJS Node export (`dist/node/index.cjs`) natively at runtime without TS1479 errors.
