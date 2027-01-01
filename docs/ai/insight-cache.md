# Ambient insight lifecycle

The server owns financial calculations. Ambient prompts interpret a snapshot of
those calculations, and the UI renders scores and amounts from the server.
Health commentary must avoid restating numeric scores.

Each persisted insight is scoped to the account, personality and slot. A
slot-specific fingerprint covers only its relevant financial domains. Read-only
status requests return matching cached entries and never call the model.
Mounted components subscribe to the slots they need. Missing slots are batched
and generated on demand. Financial commits refresh status after a short debounce.
Unchanged slots remain cached across navigation and reloads. Day changes refresh
deterministic metrics without expiring the entire insight cache.

Concurrent identical batches are deduplicated in the server process. The client
also tracks pending slots. Existing copy remains visible while a request is
running. Empty fields use existing loading and retry UI. Alerts have a separate
lifecycle and dismissal state.

## Verification

Run `npm run verify` and, after building the client, `node tests/ambient.e2e.cjs`.
The latter uses a local test transport with desktop Chromium and mobile WebKit.
The recorded browser scenario used one provider request on first generation,
zero on reload, one on explicit failure retry, and zero on returning to the page.
The server regression scenario reduced provider requests from five to two for
the same six requests, including repeated reads and changed financial state.
These are controlled request counts. Live token usage and latency require a
real provider account and representative data.

Process-local deduplication does not coordinate multiple server instances.
Deployments with multiple instances need shared locking and rate limits.
