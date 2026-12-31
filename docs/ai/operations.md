# BreadBuddy AI Bro — Setup, Operations & Deployment Runbook

This runbook covers local setup, obtaining a Gemini API key, all environment variables in `server/.env.example`, common troubleshooting steps, and production deployment notes.

---

## 1. Local Setup Instructions

### Prerequisites
- **Node.js `>= 22.0.0`** (required by `@google/genai@3.12.0`; tested on Node `v24.10.0`).
- **npm** (ships with Node.js).

### Install & Run
```bash
# 1. Install root, server, and client dependencies
npm run install:all

# 2. Create server/.env from the template
cp server/.env.example server/.env
# (Windows PowerShell: Copy-Item server\.env.example server\.env)

# 3. Edit server/.env and set at minimum:
#    JWT_SECRET=<long-random-secret>
#    GEMINI_API_KEY=<your-google-ai-studio-key>

# 4. Run server (http://127.0.0.1:4000) and Vite client (http://localhost:5173) together
npm run dev
```

### Build & Test Commands
```bash
# Production build (compiles server TypeScript -> server/dist and bundles client -> client/dist)
npm run build

# Run full automated test suite (existing 42 tests + AI test/eval suites)
npm test

# Lint frontend (zero errors, zero warnings)
cd client && npm run lint
```

---

## 2. Obtaining a Free-Tier Gemini API Key (Google AI Studio)

1. Sign in to **Google AI Studio** at [aistudio.google.com](https://aistudio.google.com).
2. Open **Get API key** -> **Create API key** (in a new or existing Google Cloud project).
3. Copy the key (`AIza...`) and paste it into `GEMINI_API_KEY=` in `server/.env`.
4. Leave `GEMINI_API_TIER=free` while using an unpaid Free Tier project so BreadBuddy accurately shows the Free Tier privacy disclosure in `AiConsentModal` and `Settings -> AI Bro & Privacy`.
5. Restart the server (`npm run dev`). Never commit `server/.env` or expose `GEMINI_API_KEY` in `client/` or `VITE_*` variables.

---

## 3. Environment Variables Reference (`server/.env.example`)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `BREADBUDDY_PORT` | `4000` | Backend HTTP + WebSocket listen port (falls back to `PORT`). |
| `CORS_ORIGIN` | `http://localhost:5173` | Comma-separated allowed browser origins. |
| `NODE_ENV` | *(unset)* | Set `production` to bind `0.0.0.0`, serve `client/dist`, and default `TRUST_PROXY=1`. |
| `TRUST_PROXY` | `0` (dev) / `1` (prod) | Express `trust proxy` hop count behind reverse proxies. |
| `JWT_SECRET` | *(ephemeral dev secret)* | Long random signing secret for JWT auth (required in production). |
| `DATABASE_PATH` | `./data/breadbuddy.db` | Optional custom SQLite database file path. |
| `GEMINI_API_KEY` | *(empty)* | Primary Gemini Developer API key. |
| `GEMINI_API_KEYS` | *(empty)* | Optional comma-separated list of authorized keys. **Used ONLY for `401`/`403` failover, NEVER for `429` circumvention.** |
| `GEMINI_API_TIER` | `free` | `'free'` or `'paid'` — controls privacy disclosure badge in UI. |
| `GEMINI_MODEL_FAST` | `gemini-3.5-flash-lite` | Fast tier model (ambient, simple chat, safety edge classifier, memory extraction, transcription, fallback). |
| `GEMINI_MODEL_REASONING` | `gemini-3.5-flash` | Reasoning tier model (analytics, goal coaching, actions, emotional support). |
| `GEMINI_MODEL_LIVE` | `gemini-3.1-flash-live-preview` | Primary Gemini Live API (`v1beta`) bidirectional voice model. |
| `GEMINI_MODEL_LIVE_FALLBACK` | `gemini-2.5-flash-native-audio-preview-12-2025` | Fallback Live API model tried on same key if primary returns `404`. |
| `GEMINI_VOICE_BESTIE` | `Puck` | Prebuilt Live voice for `bestie` personality. |
| `GEMINI_VOICE_PROFESSIONAL` | `Charon` | Prebuilt Live voice for `professional` personality. |
| `GEMINI_VOICE_COACH` | `Fenrir` | Prebuilt Live voice for `coach` personality. |
| `GEMINI_VOICE_CALM` | `Vindemiatrix` | Prebuilt Live voice for `calm` personality. |
| `AI_DATA_RETENTION_DAYS` | `30` | Fixed retention period in days for AI chat history and memories (`1–365`; financial records unaffected). |
| `AI_REQUEST_TIMEOUT_MS` | `45000` | Upstream Gemini request timeout (`2000–120000` ms). |
| `AI_MAX_CONCURRENT_REQUESTS` | `6` | Max concurrent upstream Gemini requests (`1–50`). |
| `AI_USER_RPM_LIMIT` | `15` (`12` in `.env.example`) | Per-user sliding 60-second request cap. |
| `AI_GLOBAL_RPM_LIMIT` | `45` | Server-wide sliding 60-second request cap. |
| `AI_USER_DAILY_REQUEST_LIMIT` | `150` | Per-user daily successful AI request budget. |
| `AI_USER_DAILY_TOKEN_LIMIT` | `250000` | Per-user daily token budget. |
| `AI_CIRCUIT_BREAKER_THRESHOLD` | `5` | Consecutive transient upstream errors before opening circuit. |
| `AI_CIRCUIT_BREAKER_COOLDOWN_MS` | `30000` | Circuit open cooldown duration in ms. |
| `AI_LIVE_MAX_SESSIONS_PER_USER` | `1` | Max simultaneous Live Voice calls per user. |
| `AI_LIVE_MAX_GLOBAL_SESSIONS` | `10` | Max simultaneous Live Voice calls across the server. |
| `AI_LIVE_SESSION_MAX_MS` | `900000` | Max duration of a single Live Voice call (`15 min`). |
| `AI_MAX_AUDIO_BYTES` | `10485760` | Max decoded audio size (`10 MB`) for `/api/ai/voice/transcribe`. |

---

## 4. Troubleshooting Guide

| Symptom / Code | Root Cause | Resolution |
| :--- | :--- | :--- |
| **`AI Bro is offline` / `UNCONFIGURED`** | `GEMINI_API_KEY` and `GEMINI_API_KEYS` are empty in `server/.env`. | Add a valid Gemini API key to `server/.env` and restart the server. |
| **HTTP `401` / `403` / `ALL_KEYS_INVALID`** | Configured API key is invalid, revoked, or lacks Generative Language API access. | Verify key in Google AI Studio; check `GET /api/ai/status` -> `health.invalidKeys`; replace key and restart. |
| **HTTP `429` / `RATE_LIMITED` / `QUOTA_EXCEEDED`** | Hit Gemini Free Tier RPM/TPM/RPD limit, or local `AI_USER_RPM_LIMIT` / daily budget. | Wait for `retryAfterMs` cooldown (check `aistudio.google.com/rate-limit`). Do **not** add duplicate project keys to evade `429`. Consider linking Cloud Billing (Paid Tier) for higher quotas. |
| **WS Close `4001` (`AUTH_TIMEOUT` / `UNAUTHORIZED`)** | WebSocket client failed to send `{ type: "auth", token }` within 5s, or JWT expired / `token_version` bumped. | Sign in again to refresh JWT; verify reverse proxy forwards WebSocket `Upgrade` / `Connection` headers without buffering. |
| **HTTP `403 CONSENT_REQUIRED` / WS `4003`** | User has not accepted AI privacy consent (or disabled voice in Settings). | Open **Enable AI Bro** banner or **Settings -> AI Bro & Privacy** and accept consent / enable Voice. |
| **Mic permission error (`NotAllowedError` / `NotFoundError`)** | Browser blocked microphone access, no mic attached, or page is served over non-localhost HTTP (insecure origin). | Serve over `https://` in production (`http://localhost` is exempt in dev) and allow microphone permission in browser site settings. |
| **CORS or WS Proxy Errors in Dev** | Frontend hitting wrong host/port or `CORS_ORIGIN` mismatch. | Confirm `client/vite.config.ts` proxies both `/api/ai/voice/live` (`ws: true`) and `/api` to `http://127.0.0.1:4000`, and `CORS_ORIGIN` includes your client origin. |
| **SSE chat appears buffered until completion** | Reverse proxy buffering `text/event-stream`. | `routes/ai.ts` already sets `X-Accel-Buffering: no` and `Cache-Control: no-cache, no-transform`; ensure Nginx/CDN honors `X-Accel-Buffering` and disables response compression on `/api/ai/chat/stream`. |

---

## 5. Production Deployment & Paid Tier Guidance

### Deploying Behind a Reverse Proxy (e.g., Render, Railway, Fly.io, Nginx)
- Set `NODE_ENV=production`, `TRUST_PROXY=1`, a strong `JWT_SECRET`, and persistent disk storage for `DATABASE_PATH` (SQLite WAL files `.db`, `.db-wal`, `.db-shm` require local persistent disk—never ephemeral container FS).
- Ensure TLS terminates cleanly at the proxy so the browser loads over `https://` (required for `getUserMedia` / `AudioWorkletNode`) and `aiClient.getLiveVoiceWsUrl()` automatically upgrades the Live Voice WebSocket to **`wss://`**.
- Configure proxy idle read timeouts `>= 15 minutes` on `/api/ai/voice/live` and `/api/ai/chat/stream` so active voice calls and SSE streams are not terminated prematurely.
- Helmet CSP in `server/src/index.ts` permits `connectSrc: ["'self'"]`. If deploying the frontend on a separate origin (`VITE_API_URL=https://api.example.com/api`), add your API origin (`https:` and `wss:`) to `CORS_ORIGIN` and CSP `connectSrc`.

### Upgrading to Gemini Paid Tier (Optional — Not Auto-Enabled)
BreadBuddy works out of the box on a **Free Tier** key for local development and evaluation without enabling billing. When moving real user financial data to production:
1. Link a **Google Cloud Billing account** to your project in Google AI Studio / Cloud Console (note: consumer Google AI Pro subscriptions do not automatically switch API keys to Paid Tier).
2. Set `GEMINI_API_TIER=paid` in your production environment so BreadBuddy's consent modal and Settings UI accurately reflect Paid Tier privacy terms (prompts/outputs not used for model training) and higher Tier 1+ rate limits.
