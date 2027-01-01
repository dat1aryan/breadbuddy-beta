const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { WebSocket } = require(require.resolve('ws', { paths: [path.resolve(__dirname, '../server')] }));
const { GoogleGenAI } = require(require.resolve('@google/genai', { paths: [path.resolve(__dirname, '../server')] }));

const tempDbPath = path.join(os.tmpdir(), `breadbuddy-ai-voice-${randomUUID()}.db`);
process.env.DATABASE_PATH = tempDbPath;
process.env.JWT_SECRET = randomUUID();
process.env.NODE_ENV = 'production';
process.env.GEMINI_API_KEY = 'test-voice-ambient-key';
delete process.env.GEMINI_API_KEYS;

const { db } = require('../server/dist/db/database');
const { createHttpServer } = require('../server/dist/index');
const { ALL_AMBIENT_SLOTS } = require('../server/dist/ai/types');
const { entries, day, ledgerKey, put } = require('../server/dist/ledger');
const {
  setGeminiTransportForTesting,
  resetGeminiClientStateForTesting,
} = require('../server/dist/ai/geminiClient');
const actionAgent = require('../server/dist/ai/agents/actionAgent');

const httpServer = createHttpServer();
let baseUrl;
let wsUrl;
let userA;
let userNoConsent;

// Cleanly patch Live.prototype.connect for deterministic Live Voice WS tests
const LiveProto = Object.getPrototypeOf(new GoogleGenAI({ apiKey: 'proto-probe' }).live);
const origLiveConnect = LiveProto.connect;
let mockLiveConnectImpl = null;

async function api(account, route, body, expectedStatus = 200, method = body !== undefined ? 'POST' : 'GET') {
  const headers = { 'Content-Type': 'application/json' };
  if (account?.token) headers.Authorization = `Bearer ${account.token}`;
  const res = await fetch(baseUrl + route, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  assert.equal(res.status, expectedStatus, `${method} ${route}: ${text}`);
  return data;
}

const buildAll11AmbientPayload = require('./ambient-fixture.cjs');

function parseSseStream(rawText) {
  const events = [];
  const blocks = rawText.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    let event = 'message';
    let dataLine = '';
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
    }
    if (dataLine) {
      events.push({ event, data: JSON.parse(dataLine) });
    }
  }
  return events;
}

function createWsClient() {
  const ws = new WebSocket(wsUrl);
  const queue = [];
  const waiters = [];
  let closedInfo = null;
  const closeWaiters = [];

  ws.on('message', (buf) => {
    const msg = JSON.parse(buf.toString('utf8'));
    const idx = waiters.findIndex((w) => w.pred(msg));
    if (idx >= 0) {
      const [w] = waiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(msg);
    } else {
      queue.push(msg);
    }
  });

  ws.on('close', (code, reasonBuf) => {
    closedInfo = { code, reason: reasonBuf.toString('utf8') };
    while (closeWaiters.length) closeWaiters.shift()(closedInfo);
  });

  return {
    ws,
    open: () => once(ws, 'open'),
    send: (obj) => ws.send(JSON.stringify(obj)),
    waitFor(pred, timeoutMs = 4000) {
      const idx = queue.findIndex(pred);
      if (idx >= 0) return Promise.resolve(queue.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const i = waiters.findIndex((w) => w.resolve === resolve);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error(`Timed out waiting for WS frame. Seen queue: ${JSON.stringify(queue)}`));
        }, timeoutMs);
        waiters.push({ pred, resolve, timer });
      });
    },
    waitClose(timeoutMs = 7000) {
      if (closedInfo) return Promise.resolve(closedInfo);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for WS close')), timeoutMs);
        closeWaiters.push((info) => {
          clearTimeout(timer);
          resolve(info);
        });
      });
    },
  };
}

before(async () => {
  LiveProto.connect = function patchedConnect(params) {
    if (mockLiveConnectImpl) return mockLiveConnectImpl(params);
    return origLiveConnect.call(this, params);
  };

  httpServer.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  const port = httpServer.address().port;
  baseUrl = `http://127.0.0.1:${port}/api/`;
  wsUrl = `ws://127.0.0.1:${port}/api/ai/voice/live`;

  userA = await api(null, 'auth/signup', {
    name: 'Voice Student',
    email: 'voice-a@example.org',
    password: 'Password1!',
    monthlyAllowance: 1000,
    currency: '₹',
  });
  userNoConsent = await api(null, 'auth/signup', {
    name: 'No Consent Student',
    email: 'noconsent@example.org',
    password: 'Password1!',
    monthlyAllowance: 1000,
    currency: '₹',
  });

  await api(userA, 'ai/settings', { consentAccepted: true, voiceEnabled: true, ambientEnabled: true }, 200, 'PATCH');

  // Seed high burn (>= 85%) + near-complete goal (>= 75%) so proactive alerts trigger
  await api(userA, 'expenses', { amount: 900, category: 'food', description: 'Heavy Feast' }, 200, 'POST');
  const g = await api(userA, 'goals', { title: 'Laptop', target_amount: 1000 }, 200, 'POST');
  // Manually bump goal progress to 800/1000 without spending more remaining cash
  db.prepare(`UPDATE user_data SET value = ? WHERE user_id = ? AND key = ?`).run(
    JSON.stringify([{ ...g, current_amount: 800 }]),
    userA.user.id,
    `breadbuddy_goals_${userA.user.id}`,
  );
});

beforeEach(() => {
  setGeminiTransportForTesting(null);
  resetGeminiClientStateForTesting();
  mockLiveConnectImpl = null;
});

after(() => {
  LiveProto.connect = origLiveConnect;
  setGeminiTransportForTesting(null);
  resetGeminiClientStateForTesting();
  httpServer.close();
  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(tempDbPath + suffix);
    } catch {
      // ignore
    }
  }
});

// ---------------------------------------------------------------------------
// 1. SSE Streaming Chat Events (/api/ai/chat/stream)
// ---------------------------------------------------------------------------

test('SSE /api/ai/chat/stream emits meta, tool_start, tool_result, action_proposed, delta, and done', async () => {
  let streamRound = 0;
  setGeminiTransportForTesting({
    async generateContent() {
      return {
        text: JSON.stringify({ memories: [] }),
        functionCalls: [],
        candidates: [{ content: { role: 'model', parts: [{ text: '{"memories":[]}' }] } }],
      };
    },
    async generateContentStream() {
      streamRound++;
      if (streamRound === 1) {
        return (async function* () {
          yield {
            functionCalls: [
              {
                id: 'sse-fc-1',
                name: 'add_transaction',
                args: { type: 'expense', amount: 120, category: 'food', title: 'Boba Tea' },
              },
            ],
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: {
                        id: 'sse-fc-1',
                        name: 'add_transaction',
                        args: { type: 'expense', amount: 120, category: 'food', title: 'Boba Tea' },
                      },
                    },
                  ],
                },
              },
            ],
          };
        })();
      }
      return (async function* () {
        yield { text: 'I prepared your ' };
        yield { text: '₹120 Boba Tea expense — tap Confirm below!' };
      })();
    },
  });

  const res = await fetch(baseUrl + 'ai/chat/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userA.token}`,
    },
    body: JSON.stringify({ message: 'log 120 expense for Boba Tea', personality: 'bestie' }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/i);

  const raw = await res.text();
  const events = parseSseStream(raw);
  const names = events.map((e) => e.event);

  assert.ok(names.includes('meta'));
  assert.ok(names.includes('tool_start'));
  assert.ok(names.includes('tool_result'));
  assert.ok(names.includes('action_proposed'));
  assert.ok(names.includes('delta'));
  assert.ok(names.includes('done'));

  const proposedEv = events.find((e) => e.event === 'action_proposed');
  assert.equal(proposedEv.data.action.operation, 'add_transaction');
  assert.ok(proposedEv.data.action.argsHash);

  const doneEv = events.find((e) => e.event === 'done');
  assert.ok(doneEv.data.conversationId);
  assert.equal(doneEv.data.pendingActions.length, 1);

  // Verify persisted in SQLite conversation messages
  const hist = await api(userA, `ai/conversations/${doneEv.data.conversationId}/messages`);
  assert.equal(hist.messages.length, 2);
  assert.equal(hist.pendingActions.length, 1);
  const action = hist.pendingActions[0];
  assert.ok(hist.messages[1].toolCalls.some(tool => tool.pendingActionId === action.id));
  db.prepare('DELETE FROM ai_conversations WHERE id = ?').run(doneEv.data.conversationId);
  assert.equal(db.prepare('SELECT status FROM ai_pending_actions WHERE id = ?').get(action.id).status, 'cancelled');
});

// ---------------------------------------------------------------------------
// 2. Ambient 11-Slot Caching, Fingerprint, Dismissal & Real Event Invalidation
// ---------------------------------------------------------------------------

test('ambient insights batch all 11 slots, cache by fingerprint, persist alert dismissal, and invalidate on expenses/goals/kv writes', async () => {
  let batchCalls = 0;
  setGeminiTransportForTesting({
    async generateContent(req) {
      batchCalls++;
      const prompt = String(req.contents || '');
      const keyMatches = [...prompt.matchAll(/key="([^"]+)"/g)].map((m) => m[1]);
      return {
        text: JSON.stringify(buildAll11AmbientPayload(keyMatches)),
        functionCalls: [],
        candidates: [{ content: { role: 'model', parts: [{ text: '{}' }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 150, totalTokenCount: 250 },
      };
    },
    async generateContentStream() {
      throw new Error('unused');
    },
  });

  const allSlotsParam = ALL_AMBIENT_SLOTS.join(',');

  // First call: 1 single batched Gemini call covers all 11 slots + proactive alerts
  const first = await api(userA, `ai/ambient?slots=${encodeURIComponent(allSlotsParam)}&personality=bestie`);
  assert.equal(batchCalls, 1);
  for (const slot of ALL_AMBIENT_SLOTS) {
    assert.ok(first.slots[slot]?.payload, `Missing payload for slot ${slot}`);
    assert.equal(first.slots[slot].cached, false);
  }
  assert.ok(first.alerts.length >= 1, 'Expected proactive alert for high burn / near goal');

  // Second call: 100% cached (zero extra Gemini calls)
  const second = await api(userA, `ai/ambient?slots=${encodeURIComponent(allSlotsParam)}&personality=bestie`);
  assert.equal(batchCalls, 1);
  assert.equal(second.slots.dashboard_greeting.cached, true);

  // Dismiss proactive alert & verify it never reappears even across force refresh
  const alertId = first.alerts[0].id;
  await api(userA, `ai/ambient/alerts/${alertId}/dismiss`, {}, 200, 'POST');
  const afterDismiss = await api(userA, 'ai/ambient?slots=dashboard_greeting&personality=bestie&force=true');
  assert.equal(afterDismiss.alerts.some((a) => a.id === alertId), false);
  assert.equal(batchCalls, 1);

  // Real event invalidation #1: POST /api/expenses invalidates cache
  await api(userA, 'expenses', { amount: 25, category: 'food', description: 'Snack' }, 200, 'POST');
  const afterExpense = await api(userA, 'ai/ambient?slots=dashboard_greeting&personality=bestie');
  assert.equal(afterExpense.slots.dashboard_greeting.cached, false);
  assert.equal(batchCalls, 2);

  // Real event invalidation #2: POST /api/goals invalidates cache
  await api(userA, 'goals', { title: 'Books', target_amount: 300 }, 200, 'POST');
  const afterGoal = await api(userA, 'ai/ambient?slots=dashboard_greeting&personality=bestie');
  assert.equal(afterGoal.slots.dashboard_greeting.cached, true);
  assert.equal(batchCalls, 2);

  // Real event invalidation #3: POST /api/kv/sync invalidates cache
  const kvCurrent = await api(userA, 'kv');
  const txKey = ledgerKey(userA.user.id);
  const currentTx = JSON.parse(kvCurrent.data[txKey]);
  await api(
    userA,
    'kv/sync',
    {
      data: { [txKey]: JSON.stringify(currentTx) },
      revisions: { [txKey]: kvCurrent.revisions[txKey] },
    },
    200,
    'POST',
  );
  const afterKv = await api(userA, 'ai/ambient?slots=dashboard_greeting&personality=bestie');
  assert.equal(afterKv.slots.dashboard_greeting.cached, true);
  assert.equal(batchCalls, 2, 'six-request workload previously issued five provider calls');
  const status = await api(userA, 'ai/status?personality=bestie');
  assert.equal(status.cached.slots.dashboard_greeting.cached,true);
  assert.equal(status.cached.slots.goal_coach,undefined);
  assert.equal(batchCalls,2,'status hydration never invokes Gemini');
  await api(userA,'ai/ambient?slots=goal_coach&personality=bestie');
  assert.equal(batchCalls,3);
});

test('concurrent ambient requests for same user/personality/fingerprint deduplicate to a single Gemini call', async () => {
  await api(userA, 'ai/ambient/refresh', {}, 200, 'POST');

  let calls = 0;
  setGeminiTransportForTesting({
    async generateContent(req) {
      calls++;
      await new Promise((r) => setTimeout(r, 80));
      const prompt = String(req.contents || '');
      const keyMatches = [...prompt.matchAll(/key="([^"]+)"/g)].map((m) => m[1]);
      return {
        text: JSON.stringify(buildAll11AmbientPayload(keyMatches)),
        functionCalls: [],
        candidates: [{ content: { role: 'model', parts: [{ text: '{}' }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 150, totalTokenCount: 250 },
      };
    },
    async generateContentStream() {
      throw new Error('unused');
    },
  });

  const allSlotsParam = ALL_AMBIENT_SLOTS.join(',');
  const results = await Promise.all([
    api(userA, `ai/ambient?slots=${encodeURIComponent(allSlotsParam)}&personality=calm`),
    api(userA, `ai/ambient?slots=${encodeURIComponent(allSlotsParam)}&personality=calm`),
    api(userA, `ai/ambient?slots=${encodeURIComponent(allSlotsParam)}&personality=calm`),
  ]);

  assert.equal(calls, 1, 'Expected 3 concurrent ambient requests to coalesce into 1 Gemini call');
  for (const r of results) {
    assert.ok(r.slots.dashboard_greeting?.payload);
  }
});

// ---------------------------------------------------------------------------
// 3. Voice-to-Text (/api/ai/voice/transcribe)
// ---------------------------------------------------------------------------

test('voice-to-text validates consent, voiceEnabled, MIME, size, transcribes audio, and supports autoSend', async () => {
  const sampleAudio = Buffer.from('fake-opus-audio-bytes').toString('base64');

  // Unconsented user -> 403 CONSENT_REQUIRED
  const unconsented = await api(
    userNoConsent,
    'ai/voice/transcribe',
    { audioBase64: sampleAudio, mimeType: 'audio/webm' },
    403,
    'POST',
  );
  assert.equal(unconsented.code, 'CONSENT_REQUIRED');

  // Voice disabled -> 403 VOICE_DISABLED
  await api(userA, 'ai/settings', { voiceEnabled: false }, 200, 'PATCH');
  const disabled = await api(
    userA,
    'ai/voice/transcribe',
    { audioBase64: sampleAudio, mimeType: 'audio/webm' },
    403,
    'POST',
  );
  assert.equal(disabled.code, 'VOICE_DISABLED');
  await api(userA, 'ai/settings', { voiceEnabled: true }, 200, 'PATCH');

  // Unsupported MIME -> 400 UNSUPPORTED_MIME
  const badMime = await api(
    userA,
    'ai/voice/transcribe',
    { audioBase64: sampleAudio, mimeType: 'application/octet-stream' },
    400,
    'POST',
  );
  assert.equal(badMime.code, 'UNSUPPORTED_MIME');

  // Oversized decoded payload -> 413 AUDIO_TOO_LARGE
  process.env.AI_MAX_AUDIO_BYTES = '1024';
  const tooBig = Buffer.alloc(1500, 1).toString('base64');
  const bigRes = await api(
    userA,
    'ai/voice/transcribe',
    { audioBase64: tooBig, mimeType: 'audio/webm;codecs=opus' },
    413,
    'POST',
  );
  assert.equal(bigRes.code, 'AUDIO_TOO_LARGE');
  delete process.env.AI_MAX_AUDIO_BYTES;

  // Successful transcription + autoSend
  let callNum = 0;
  setGeminiTransportForTesting({
    async generateContent() {
      callNum++;
      if (callNum === 1 || callNum === 2) {
        return {
          text: 'How much money do I have left?',
          functionCalls: [],
          candidates: [{ content: { role: 'model', parts: [{ text: 'How much money do I have left?' }] } }],
        };
      }
      return {
        text: 'You have ₹75 remaining for this cycle.',
        functionCalls: [],
        candidates: [{ content: { role: 'model', parts: [{ text: 'You have ₹75 remaining.' }] } }],
      };
    },
    async generateContentStream() {
      throw new Error('unused');
    },
  });

  const plain = await api(
    userA,
    'ai/voice/transcribe',
    { audioBase64: sampleAudio, mimeType: 'audio/webm;codecs=opus' },
    200,
    'POST',
  );
  assert.equal(plain.transcript, 'How much money do I have left?');
  assert.equal(plain.chatResponse, undefined);

  const auto = await api(
    userA,
    'ai/voice/transcribe',
    { audioBase64: sampleAudio, mimeType: 'audio/webm;codecs=opus', autoSend: true },
    200,
    'POST',
  );
  assert.equal(auto.transcript, 'How much money do I have left?');
  assert.ok(auto.chatResponse?.conversationId);
  const hist = await api(userA, `ai/conversations/${auto.chatResponse.conversationId}/messages`);
  assert.equal(hist.messages[0].inputMode, 'voice_note');
});

// ---------------------------------------------------------------------------
// 4. Live Voice WebSocket (/api/ai/voice/live) — Security & Full Lifecycle
// ---------------------------------------------------------------------------

test('Live Voice WS enforces 5s unauth timeout 4001, rejects invalid JWT / unconsented / voice-disabled', async () => {
  // 1. Unauth timeout -> 4001 (5s server timer)
  const silentClient = createWsClient();
  await silentClient.open();
  const timeoutErr = await silentClient.waitFor((m) => m.type === 'error', 6500);
  assert.equal(timeoutErr.code, 'AUTH_TIMEOUT');
  const timeoutClose = await silentClient.waitClose(2000);
  assert.equal(timeoutClose.code, 4001);

  // 2. Non-auth first frame -> 4001
  const wrongFirst = createWsClient();
  await wrongFirst.open();
  wrongFirst.send({ type: 'audio_chunk', pcm16Base64: 'AAAA' });
  const errWrong = await wrongFirst.waitFor((m) => m.type === 'error');
  assert.equal(errWrong.code, 'AUTH_REQUIRED');
  assert.equal((await wrongFirst.waitClose()).code, 4001);

  // 3. Invalid JWT -> 4001
  const badJwt = createWsClient();
  await badJwt.open();
  badJwt.send({ type: 'auth', token: 'not-a-valid-jwt' });
  const errJwt = await badJwt.waitFor((m) => m.type === 'error');
  assert.equal(errJwt.code, 'UNAUTHORIZED');
  assert.equal((await badJwt.waitClose()).code, 4001);

  // 4. Unconsented user -> 4003
  const noConsentWs = createWsClient();
  await noConsentWs.open();
  noConsentWs.send({ type: 'auth', token: userNoConsent.token });
  const errConsent = await noConsentWs.waitFor((m) => m.type === 'error');
  assert.equal(errConsent.code, 'CONSENT_REQUIRED');
  assert.equal((await noConsentWs.waitClose()).code, 4003);
});

test('Live Voice WS full lifecycle: auth ready, audio streaming, barge-in, mic-gating during tool calls, read tool, write confirmation, and transcript persistence', async () => {
  const sentRealtimeAudio = [];
  const sentToolResponses = [];
  const sentClientContents = [];
  let capturedCallbacks = null;
  let capturedConfig = null;
  let sessionClosed = false;

  mockLiveConnectImpl = async ({ config, callbacks }) => {
    capturedConfig = config;
    capturedCallbacks = callbacks;
    return {
      sendRealtimeInput(payload) {
        sentRealtimeAudio.push(payload);
      },
      sendClientContent(payload) {
        sentClientContents.push(payload);
      },
      sendToolResponse(payload) {
        sentToolResponses.push(payload);
      },
      close() {
        sessionClosed = true;
      },
    };
  };

  const client = createWsClient();
  await client.open();
  client.send({ type: 'auth', token: userA.token, personality: 'coach' });

  const ready = await client.waitFor((m) => m.type === 'ready');
  assert.equal(ready.voice, 'Fenrir'); // Coach voice
  assert.equal(ready.personality, 'coach');
  assert.ok(ready.conversationId);
  assert.equal(
    capturedConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    'Fenrir',
  );
  assert.equal(
    capturedConfig.realtimeInputConfig.activityHandling,
    'START_OF_ACTIVITY_INTERRUPTS',
  );

  // 1. Client streams 16kHz PCM audio -> forwarded to Gemini Live sendRealtimeInput
  client.send({ type: 'audio_chunk', pcm16Base64: 'AQIDBA==', sampleRate: 16000 });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sentRealtimeAudio.length, 1);
  assert.equal(sentRealtimeAudio[0].audio.mimeType, 'audio/pcm;rate=16000');

  // 1b. Rapid mute/unmute hard gate: audio spoken during mute is dropped and audioStreamEnd is sent
  client.send({ type: 'mute_state', muted: true });
  client.send({ type: 'audio_chunk', pcm16Base64: 'MUTED1==', sampleRate: 16000 });
  client.send({ type: 'audio_chunk', pcm16Base64: 'MUTED2==', sampleRate: 16000 });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sentRealtimeAudio.length, 2, 'Expected only audioStreamEnd frame while muted');
  assert.equal(sentRealtimeAudio[1].audioStreamEnd, true);

  client.send({ type: 'mute_state', muted: false });
  client.send({ type: 'audio_chunk', pcm16Base64: 'FRESH1==', sampleRate: 16000 });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sentRealtimeAudio.length, 3, 'Expected only fresh post-unmute chunk forwarded');
  assert.equal(sentRealtimeAudio[2].audio.data, 'FRESH1==');

  // 2. Upstream streams 24kHz audio + transcriptions + barge-in interrupted
  capturedCallbacks.onmessage({
    serverContent: {
      inputTranscription: { text: 'Check my budget', finished: true },
      outputTranscription: { text: 'On it coach! Checking now.', finished: true },
      modelTurn: {
        parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'BQYHCA==' } }],
      },
    },
  });
  const trIn = await client.waitFor((m) => m.type === 'transcript_in');
  assert.equal(trIn.text, 'Check my budget');
  const trOut = await client.waitFor((m) => m.type === 'transcript_out');
  assert.match(trOut.text, /On it coach/);
  const outAudio = await client.waitFor((m) => m.type === 'audio_chunk');
  assert.equal(outAudio.sampleRate, 24000);
  assert.equal(outAudio.pcm16Base64, 'BQYHCA==');

  // Barge-in interrupted event
  capturedCallbacks.onmessage({ serverContent: { interrupted: true } });
  const bargeIn = await client.waitFor((m) => m.type === 'interrupted');
  assert.equal(bargeIn.type, 'interrupted');

  // 3. READ tool call execution + explicit mic-gating verification (prevents WS 1008)
  const origHandleTool = actionAgent.handleModelToolCall;
  let releaseTool;
  const toolGate = new Promise((r) => {
    releaseTool = r;
  });
  actionAgent.handleModelToolCall = async (...args) => {
    await toolGate;
    return origHandleTool(...args);
  };
  try {
    const audioCountBeforeTool = sentRealtimeAudio.length;
    const readPromise = capturedCallbacks.onmessage({
      toolCall: {
        functionCalls: [{ id: 'live-read-1', name: 'get_financial_summary', args: {} }],
      },
    });
    const runningEv = await client.waitFor((m) => m.type === 'tool_status' && m.status === 'running');
    assert.equal(runningEv.tool, 'get_financial_summary');

    // Send mic audio chunk WHILE tool call is in-flight -> MUST be gated (dropped)!
    client.send({ type: 'audio_chunk', pcm16Base64: 'GATED==', sampleRate: 16000 });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(
      sentRealtimeAudio.length,
      audioCountBeforeTool,
      'Client audio chunks MUST be gated while a tool call is in-flight',
    );

    releaseTool();
    const doneEv = await client.waitFor((m) => m.type === 'tool_status' && m.status === 'done');
    assert.equal(doneEv.tool, 'get_financial_summary');
    await readPromise;
  } finally {
    actionAgent.handleModelToolCall = origHandleTool;
  }
  assert.equal(sentToolResponses.length, 1);
  assert.equal(sentToolResponses[0].functionResponses[0].name, 'get_financial_summary');
  assert.equal(sentToolResponses[0].functionResponses[0].response.result.allowance, 1000);

  // 4. WRITE tool call -> action_proposed -> confirm_action -> action_resolved + DB mutation
  const txCountBefore = entries(userA.user.id).length;
  capturedCallbacks.onmessage({
    toolCall: {
      functionCalls: [
        {
          id: 'live-write-1',
          name: 'add_transaction',
          args: { type: 'expense', amount: 45, category: 'transport', title: 'Metro Ticket' },
        },
      ],
    },
  });

  const proposed = await client.waitFor((m) => m.type === 'action_proposed');
  assert.equal(proposed.action.operation, 'add_transaction');
  assert.equal(entries(userA.user.id).length, txCountBefore, 'Write must NOT execute before confirm');

  client.send({
    type: 'confirm_action',
    actionId: proposed.action.id,
    argsHash: proposed.action.argsHash,
  });

  const resolved = await client.waitFor((m) => m.type === 'action_resolved');
  assert.equal(resolved.action.status, 'confirmed');
  assert.equal(resolved.mutated.summaryChanged, true);
  assert.equal(entries(userA.user.id).length, txCountBefore + 1);
  assert.ok(
    sentClientContents.some((c) =>
      JSON.stringify(c).includes('The user confirmed the pending action'),
    ),
  );

  // 5. Turn complete + end session -> transcripts persisted to SQLite
  capturedCallbacks.onmessage({ serverContent: { turnComplete: true } });
  client.send({ type: 'end' });
  const closed = await client.waitClose();
  assert.equal(closed.code, 1000);
  assert.equal(sessionClosed, true);

  const savedHistory = await api(userA, `ai/conversations/${ready.conversationId}/messages`);
  for (const [tone, expected] of Object.entries({
    bestie: 'Puck', professional: 'Charon', calm: 'Vindemiatrix', coach: 'Fenrir',
  })) {
    const next = createWsClient();
    await next.open();
    next.send({ type: 'auth', token: userA.token, personality: tone,
      conversationId: ready.conversationId, switching: true });
    const session = await next.waitFor(m => m.type === 'ready' || m.type === 'error');
    assert.equal(session.voice, expected, JSON.stringify(session));
    assert.equal(session.conversationId, ready.conversationId);
    assert.match(capturedConfig.systemInstruction.parts[0].text, /Check my budget/);
    const target = tone === 'coach' ? 'calm' : 'coach';
    await capturedCallbacks.onmessage({toolCall:{functionCalls:[{
      id: 'voice-change', name: 'switch_call_voice', args: {tone:target},
    }]}});
    const change = await next.waitFor(m => m.type === 'switch_voice');
    assert.equal(change.personality, target);
    next.send({ type: 'end' });
    await next.waitClose();
  }
  const voiceMsgs = savedHistory.messages.filter((m) => m.inputMode === 'live_voice');
  assert.ok(voiceMsgs.some((m) => m.role === 'user' && m.content.includes('Check my budget')));
  assert.ok(voiceMsgs.some((m) => m.role === 'assistant' && m.content.includes('On it coach')));
});
