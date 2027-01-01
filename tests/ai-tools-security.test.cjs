const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

const tempDbPath = path.join(os.tmpdir(), `breadbuddy-ai-tools-${randomUUID()}.db`);
process.env.DATABASE_PATH = tempDbPath;
process.env.JWT_SECRET = randomUUID();
process.env.NODE_ENV = 'production';
process.env.GEMINI_API_KEY = 'test-tools-key';
delete process.env.GEMINI_API_KEYS;

const { db } = require('../server/dist/db/database');
const { app } = require('../server/dist/index');
const { entries, goals, day, put, ledgerKey, goalKey } = require('../server/dist/ledger');
const { subscriptionKey } = require('../server/dist/subscriptions');
const {
  TOOL_REGISTRY,
  executeReadTool,
  isWriteTool,
} = require('../server/dist/ai/tools');
const { handleModelToolCall } = require('../server/dist/ai/agents/actionAgent');
const { computeArgsHash } = require('../server/dist/ai/actionService');
const { upsertMemory } = require('../server/dist/ai/agents/contextAgent');
const { createConversation } = require('../server/dist/ai/agents/orchestrator');
const {
  setGeminiTransportForTesting,
  resetGeminiClientStateForTesting,
} = require('../server/dist/ai/geminiClient');

const server = app.listen(0, '127.0.0.1');
let baseUrl;
let userA;
let userB;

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
  assert.equal(
    res.status,
    expectedStatus,
    `${method} ${route} expected ${expectedStatus}, got ${res.status}: ${text}`,
  );
  return data;
}

async function proposeAndConfirm(account, convId, name, args) {
  const proposed = await handleModelToolCall(account.user.id, convId, {
    id: `call-${name}-${randomUUID().slice(0, 6)}`,
    name,
    args,
  });
  assert.equal(proposed.ok, true, `prepare ${name} failed: ${proposed.error}`);
  assert.equal(proposed.kind, 'confirmation_required');
  assert.ok(proposed.pendingAction?.id);
  assert.equal(
    proposed.pendingAction.argsHash,
    computeArgsHash(account.user.id, name, proposed.pendingAction.args),
  );

  const confirmed = await api(
    account,
    `ai/actions/${proposed.pendingAction.id}/confirm`,
    { argsHash: proposed.pendingAction.argsHash },
    200,
    'POST',
  );
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.action.status, 'confirmed');
  return confirmed;
}

before(async () => {
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api/`;

  userA = await api(null, 'auth/signup', {
    name: 'Tools Student A',
    email: 'tools-a@example.org',
    password: 'Password1!',
    monthlyAllowance: 5000,
    currency: '₹',
  });
  userB = await api(null, 'auth/signup', {
    name: 'Tools Student B',
    email: 'tools-b@example.org',
    password: 'Password1!',
    monthlyAllowance: 3000,
    currency: '$',
  });

  setGeminiTransportForTesting({
    async generateContent() {
      return {
        text: 'Mocked Gemini reply',
        functionCalls: [],
        candidates: [{ content: { role: 'model', parts: [{ text: 'Mocked Gemini reply' }] } }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
      };
    },
    async generateContentStream() {
      return (async function* () {
        yield { text: 'Streamed reply' };
      })();
    },
  });
});

after(() => {
  setGeminiTransportForTesting(null);
  resetGeminiClientStateForTesting();
  server.close();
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
// 1. Consent Gating (403 CONSENT_REQUIRED vs Always-Allowed Settings/Reads)
// ---------------------------------------------------------------------------

test('CONSENT_REQUIRED 403 gates all Gemini-invoking endpoints while keeping settings/status/conversations/memories accessible', async () => {
  const statusBefore = await api(userA, 'ai/status');
  assert.equal(statusBefore.consentRequired, true);
  assert.equal(statusBefore.enabled, false);

  const settingsBefore = await api(userA, 'ai/settings');
  assert.equal(settingsBefore.settings.consentAccepted, false);
  assert.equal(settingsBefore.settings.retentionDays, 30);
  await api(userA, 'ai/conversations');
  await api(userA, 'ai/memories');

  // Client attempts to override fixed server-side retentionDays are ignored
  const tamperRetention = await api(userA, 'ai/settings', { retentionDays: 365 }, 200, 'PATCH');
  assert.equal(tamperRetention.settings.retentionDays, 30);

  // All Gemini-invoking routes must reject with 403 CONSENT_REQUIRED
  for (const [route, body, method] of [
    ['ai/chat', { message: 'hello' }, 'POST'],
    ['ai/chat/stream', { message: 'hello' }, 'POST'],
    ['ai/ambient?slots=dashboard_greeting', undefined, 'GET'],
    ['ai/ambient/refresh', {}, 'POST'],
    ['ai/voice/transcribe', { audioBase64: 'AAAA', mimeType: 'audio/webm' }, 'POST'],
  ]) {
    const blocked = await api(userA, route, body, 403, method);
    assert.equal(blocked.code, 'CONSENT_REQUIRED', `${route} must return CONSENT_REQUIRED`);
  }

  // Accept consent for both users
  const updated = await api(userA, 'ai/settings', { consentAccepted: true }, 200, 'PATCH');
  assert.equal(updated.settings.consentAccepted, true);
  assert.ok(updated.settings.consentAcceptedAt);
  await api(userB, 'ai/settings', { consentAccepted: true }, 200, 'PATCH');

  // Server-side ambientEnabled & voiceEnabled toggles are strictly enforced
  await api(userA, 'ai/settings', { ambientEnabled: false }, 200, 'PATCH');
  const ambientDisabled = await api(userA, 'ai/ambient?slots=dashboard_greeting');
  assert.equal(ambientDisabled.disabled, true);
  assert.deepEqual(ambientDisabled.slots, {});
  await api(userA, 'ai/settings', { ambientEnabled: true }, 200, 'PATCH');

  await api(userA, 'ai/settings', { voiceEnabled: false }, 200, 'PATCH');
  const voiceBlocked = await api(
    userA,
    'ai/voice/transcribe',
    { audioBase64: 'AAAA', mimeType: 'audio/webm' },
    403,
    'POST',
  );
  assert.equal(voiceBlocked.code, 'VOICE_DISABLED');
  await api(userA, 'ai/settings', { voiceEnabled: true }, 200, 'PATCH');

  const statusAfter = await api(userA, 'ai/status');
  assert.equal(statusAfter.consentRequired, false);
  assert.equal(statusAfter.enabled, true);
});

// ---------------------------------------------------------------------------
// 2. All 23 Tools — 13 WRITE Tools (Confirm Flow + Invariants) & 10 READ Tools
// ---------------------------------------------------------------------------

test('all 23 tools are registered, accurate, and uphold financial & linked-goal invariants', async () => {
  assert.equal(Object.keys(TOOL_REGISTRY).length, 23);

  // Executing a write tool via executeReadTool must throw
  assert.throws(() => executeReadTool(userA.user.id, 'add_transaction', {}), /write operation/i);
  assert.equal(isWriteTool('add_transaction'), true);
  assert.equal(isWriteTool('get_financial_summary'), false);

  const convRes = await api(userA, 'ai/conversations', { personality: 'coach', title: 'Tool Test' }, 201);
  const convId = convRes.conversation.id;

  // 1. add_transaction (expense) — confirm & verify ledger + conversation resolution message
  const addExp = await proposeAndConfirm(userA, convId, 'add_transaction', {
    type: 'expense',
    amount: 350.5,
    category: 'food',
    title: 'Campus Cafe',
    paymentMethod: 'UPI / Card',
    description: 'Lunch with friends',
  });
  const expId = addExp.result.transaction.id;
  assert.ok(addExp.mutated.keys.includes(ledgerKey(userA.user.id)));
  assert.equal(addExp.mutated.summaryChanged, true);
  assert.ok(addExp.assistantMessage?.content);

  // Duplicate transaction guard: identical add_transaction within 2 minutes flags preview & blocks confirm
  const dupProposed = await handleModelToolCall(userA.user.id, convId, {
    id: 'dup-1',
    name: 'add_transaction',
    args: {
      type: 'expense',
      amount: 350.5,
      category: 'food',
      title: 'Campus Cafe',
    },
  });
  assert.equal(dupProposed.ok, true);
  assert.equal(dupProposed.pendingAction.preview.duplicateDetected, true);
  const dupConfirm = await api(
    userA,
    `ai/actions/${dupProposed.pendingAction.id}/confirm`,
    { argsHash: dupProposed.pendingAction.argsHash },
    422,
    'POST',
  );
  assert.equal(dupConfirm.code, 'EXECUTION_FAILED');
  assert.match(dupConfirm.error, /duplicate/i);

  // 2. add_transaction (income)
  await proposeAndConfirm(userA, convId, 'add_transaction', {
    type: 'income',
    amount: 1000,
    category: 'freelance',
    title: 'Design Gig',
  });

  // 3. update_transaction
  const updExp = await proposeAndConfirm(userA, convId, 'update_transaction', {
    transactionId: expId,
    amount: 400,
    title: 'Campus Cafe Updated',
  });
  assert.equal(updExp.result.transaction.amount, 400);
  assert.equal(updExp.result.transaction.title, 'Campus Cafe Updated');

  // 4. update_allowance
  const updAllow = await proposeAndConfirm(userA, convId, 'update_allowance', {
    monthlyAllowance: 6000,
    currency: '₹',
  });
  assert.equal(updAllow.result.monthlyAllowance, 6000);
  assert.equal(updAllow.mutated.userProfileChanged, true);

  // 5. create_goal
  const createdGoal = await proposeAndConfirm(userA, convId, 'create_goal', {
    title: 'Headphones',
    targetAmount: 1000,
    emoji: '🎧',
  });
  const goalId = createdGoal.result.goal.id;
  assert.equal(createdGoal.result.goal.current_amount, 0);

  // 6. fund_goal (over-funding caps cleanly at targetAmount & marks archived=true)
  const fundedGoal = await proposeAndConfirm(userA, convId, 'fund_goal', {
    goalId,
    amount: 1500, // exceeds target 1000 -> must cap at 1000!
  });
  assert.equal(fundedGoal.result.deposited, 1000);
  assert.equal(fundedGoal.result.goal.current_amount, 1000);
  assert.equal(fundedGoal.result.goal.archived, true);
  const linkedTxId = fundedGoal.result.transaction.id;
  assert.equal(fundedGoal.result.transaction.goalId, goalId);

  // Linked-goal invariant on update_transaction: reducing linked deposit reduces goal current_amount & unarchives
  await proposeAndConfirm(userA, convId, 'update_transaction', {
    transactionId: linkedTxId,
    amount: 600,
  });
  const goalAfterTxEdit = goals(userA.user.id).find((g) => g.id === goalId);
  assert.equal(goalAfterTxEdit.current_amount, 600);
  assert.equal(goalAfterTxEdit.archived, false);

  // Linked-goal invariant on delete_transaction: deleting linked deposit reverses goal to 0
  await proposeAndConfirm(userA, convId, 'delete_transaction', {
    transactionId: linkedTxId,
  });
  const goalAfterTxDel = goals(userA.user.id).find((g) => g.id === goalId);
  assert.equal(goalAfterTxDel.current_amount, 0);

  // 7. update_goal
  const updGoal = await proposeAndConfirm(userA, convId, 'update_goal', {
    goalId,
    title: 'Studio Headphones',
    targetAmount: 1200,
  });
  assert.equal(updGoal.result.goal.title, 'Studio Headphones');
  assert.equal(updGoal.result.goal.target_amount, 1200);

  // 8. create_subscription
  const futureDate = day(new Date(Date.now() + 10 * 86_400_000));
  const createdSub = await proposeAndConfirm(userA, convId, 'create_subscription', {
    name: 'Spotify Student',
    amount: 59,
    frequency: 'monthly',
    category: 'entertainment',
    nextDueDate: futureDate,
  });
  const subId = createdSub.result.subscription.id;
  assert.equal(createdSub.result.subscription.status, 'active');

  // 9. update_subscription (pause -> active)
  const pausedSub = await proposeAndConfirm(userA, convId, 'update_subscription', {
    subscriptionId: subId,
    status: 'paused',
  });
  assert.equal(pausedSub.result.subscription.status, 'paused');

  // 10. update_ai_personality
  const switchedPers = await proposeAndConfirm(userA, convId, 'update_ai_personality', {
    personality: 'calm',
  });
  assert.equal(switchedPers.result.personality, 'calm');

  // Seed one memory so list_ai_memories has data
  upsertMemory(userA.user.id, {
    category: 'habit',
    key: 'coffee_budget',
    summary: 'Limits coffee runs to 3x per week',
  });

  // ── Verify ALL 10 READ Tools against live state ─────────────────────
  const finSum = executeReadTool(userA.user.id, 'get_financial_summary', {});
  assert.equal(finSum.allowance, 6000);
  assert.equal(finSum.spent, 400);
  assert.equal(finSum.remaining, 6600); // 6000 allowance + 1000 freelance - 400 cafe

  const txList = executeReadTool(userA.user.id, 'list_transactions', { search: 'Cafe' });
  assert.equal(txList.totalMatching, 1);
  assert.equal(txList.transactions[0].amount, 400);

  const analytics = executeReadTool(userA.user.id, 'get_spending_analytics', {});
  assert.equal(analytics.spent, 400);
  assert.equal(analytics.categoryBreakdown[0].category, 'food');

  const goalsList = executeReadTool(userA.user.id, 'list_goals', { includeArchived: true });
  assert.equal(goalsList.goals.length, 1);
  assert.equal(goalsList.goals[0].title, 'Studio Headphones');

  const subsList = executeReadTool(userA.user.id, 'list_subscriptions', { status: 'paused' });
  assert.equal(subsList.subscriptions.length, 1);
  assert.equal(subsList.subscriptions[0].name, 'Spotify Student');

  const profProg = executeReadTool(userA.user.id, 'get_profile_and_progress', {});
  assert.equal(profProg.preferences.aiBroPersonality, 'calm');
  assert.equal(profProg.monthlyAllowance, 6000);

  const affordYes = executeReadTool(userA.user.id, 'check_affordability', {
    amount: 200,
    itemName: 'Books',
  });
  assert.ok(['comfortable', 'tight'].includes(affordYes.verdict));

  const affordNo = executeReadTool(userA.user.id, 'check_affordability', {
    amount: 99999,
    itemName: 'Yacht',
  });
  assert.equal(affordNo.verdict, 'unaffordable');

  const report = executeReadTool(userA.user.id, 'generate_report', { period: 'current_cycle' });
  assert.equal(report.spent, 400);

  const snapJson = executeReadTool(userA.user.id, 'export_data_snapshot', { format: 'json' });
  assert.equal(snapJson.format, 'json');
  assert.equal(snapJson.counts.goals, 1);

  const snapCsv = executeReadTool(userA.user.id, 'export_data_snapshot', { format: 'csv_summary' });
  assert.equal(snapCsv.format, 'csv_summary');
  assert.ok(snapCsv.csv.includes('Campus Cafe Updated'));

  const memsRead = executeReadTool(userA.user.id, 'list_ai_memories', {});
  assert.equal(memsRead.count, 1);
  assert.equal(memsRead.memories[0].key, 'coffee_budget');

  // 11. delete_subscription
  await proposeAndConfirm(userA, convId, 'delete_subscription', { subscriptionId: subId });
  assert.equal(executeReadTool(userA.user.id, 'list_subscriptions', {}).subscriptions.length, 0);

  // 12. delete_goal
  await proposeAndConfirm(userA, convId, 'delete_goal', { goalId });
  assert.equal(goals(userA.user.id).length, 0);

  // 13. start_new_budget_cycle
  const newCycle = await proposeAndConfirm(userA, convId, 'start_new_budget_cycle', {});
  assert.ok(newCycle.result.cycleStart);
  assert.equal(newCycle.mutated.summaryChanged, true);
});

// ---------------------------------------------------------------------------
// 3. Bound Action Confirmation Security (Tamper, Replay, Expiry, Cross-User, Cancel)
// ---------------------------------------------------------------------------

test('action confirmation enforces SHA-256 argsHash tamper 400, replay 409, expiry 409, cross-user 404, and cancel 200', async () => {
  const convA = (await api(userA, 'ai/conversations', { title: 'Sec Conv' }, 201)).conversation.id;

  const prop = await handleModelToolCall(userA.user.id, convA, {
    id: 'sec-1',
    name: 'create_goal',
    args: { title: 'Emergency Fund', targetAmount: 2000 },
  });
  const action = prop.pendingAction;

  // Cross-user isolation: User B cannot confirm, cancel, or read User A's conversation/action
  await api(userB, `ai/actions/${action.id}/confirm`, { argsHash: action.argsHash }, 404, 'POST');
  await api(userB, `ai/actions/${action.id}/cancel`, {}, 404, 'POST');
  await api(userB, `ai/conversations/${convA}/messages`, undefined, 404, 'GET');

  // Tampered argsHash -> 400 ARGS_MISMATCH (no mutation)
  const tampered = await api(
    userA,
    `ai/actions/${action.id}/confirm`,
    { argsHash: '0'.repeat(64) },
    400,
    'POST',
  );
  assert.equal(tampered.code, 'ARGS_MISMATCH');
  assert.equal(goals(userA.user.id).length, 0);

  // Valid confirm succeeds -> 200
  const ok = await api(
    userA,
    `ai/actions/${action.id}/confirm`,
    { argsHash: action.argsHash },
    200,
    'POST',
  );
  assert.equal(ok.ok, true);
  assert.equal(goals(userA.user.id).length, 1);

  // Replay confirm -> 409 ALREADY_RESOLVED (does NOT create a second goal!)
  const replay = await api(
    userA,
    `ai/actions/${action.id}/confirm`,
    { argsHash: action.argsHash },
    409,
    'POST',
  );
  assert.equal(replay.code, 'ALREADY_RESOLVED');
  assert.equal(goals(userA.user.id).length, 1);

  // Expiry -> 409 EXPIRED
  const propExp = await handleModelToolCall(userA.user.id, convA, {
    id: 'sec-exp',
    name: 'create_goal',
    args: { title: 'Expired Goal', targetAmount: 500 },
  });
  db.prepare(`UPDATE ai_pending_actions SET expires_at = ? WHERE id = ?`).run(
    new Date(Date.now() - 60_000).toISOString(),
    propExp.pendingAction.id,
  );
  const expired = await api(
    userA,
    `ai/actions/${propExp.pendingAction.id}/confirm`,
    { argsHash: propExp.pendingAction.argsHash },
    409,
    'POST',
  );
  assert.equal(expired.code, 'EXPIRED');

  // Cancel -> 200 + replay cancel -> 409
  const propCancel = await handleModelToolCall(userA.user.id, convA, {
    id: 'sec-cancel',
    name: 'create_goal',
    args: { title: 'Cancelled Goal', targetAmount: 750 },
  });
  const cancelled = await api(userA, `ai/actions/${propCancel.pendingAction.id}/cancel`, {}, 200, 'POST');
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.action.status, 'cancelled');
  await api(userA, `ai/actions/${propCancel.pendingAction.id}/cancel`, {}, 409, 'POST');
  assert.equal(goals(userA.user.id).some((g) => g.title === 'Cancelled Goal'), false);
});

// ---------------------------------------------------------------------------
// 4. DELETE /api/auth/me Cascade Wipe of ALL 7 AI Tables
// ---------------------------------------------------------------------------

test('DELETE /api/auth/me cascades and wipes all 7 AI SQLite tables for the deleted user only', async () => {
  const aiTables = [
    'ai_user_settings',
    'ai_conversations',
    'ai_messages',
    'ai_memories',
    'ai_ambient_insights',
    'ai_pending_actions',
    'ai_usage_ledger',
  ];

  // Ensure both User A and User B have at least 1 row in every single AI table
  for (const acct of [userA, userB]) {
    const uid = acct.user.id;
    await api(acct, 'ai/chat', { message: 'hello there' }, 200, 'POST');
    upsertMemory(uid, { category: 'fact', key: 'cascade_test', summary: 'Cascade verification' });
    await handleModelToolCall(uid, null, {
      id: `casc-${uid}`,
      name: 'update_ai_personality',
      args: { personality: 'bestie' },
    });
    db.prepare(
      `INSERT OR REPLACE INTO ai_ambient_insights
       (id, user_id, slot, personality, payload_json, data_fingerprint, dedup_hash, dismissed, cooldown_until, expires_at)
       VALUES (?, ?, 'dashboard_greeting', 'bestie', '{}', 'fp', 'dh', 0, datetime('now', '+1 hour'), datetime('now', '+1 hour'))`,
    ).run(randomUUID(), uid);
  }

  for (const table of aiTables) {
    const countA = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE user_id = ?`).get(userA.user.id).c;
    const countB = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE user_id = ?`).get(userB.user.id).c;
    assert.ok(countA > 0, `Expected seeded rows in ${table} for userA`);
    assert.ok(countB > 0, `Expected seeded rows in ${table} for userB`);
  }

  // Delete User A account
  await api(userA, 'auth/me', undefined, 200, 'DELETE');

  // Verify ALL 7 AI tables have 0 rows for User A, while User B is untouched
  for (const table of aiTables) {
    const countA = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE user_id = ?`).get(userA.user.id).c;
    const countB = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE user_id = ?`).get(userB.user.id).c;
    assert.equal(countA, 0, `Table ${table} still has rows for deleted userA`);
    assert.ok(countB > 0, `Table ${table} should preserve rows for userB`);
  }
  assert.equal(entries(userA.user.id).length, 0);
});

// ---------------------------------------------------------------------------
// 5. Float ID Rounding Tolerance & Natural-Language Target Resolution
// ---------------------------------------------------------------------------

test('write tools resolve rounded float IDs, latest transaction, matchTitle, goalTitle, and subscriptionName', async () => {
  const uid = userB.user.id;
  const today = day();

  // Seed a transaction with a frontend-style float ID (Date.now() + Math.random())
  const floatTxId = 1798709052049.588;
  const txList = entries(uid);
  put(
    uid,
    ledgerKey(uid),
    JSON.stringify([
      {
        id: floatTxId,
        amount: 75,
        type: 'expense',
        title: 'Chai Tapri',
        category: 'food',
        emoji: '☕',
        date: today,
        time: '10:00',
        currency: '₹',
        created_at: new Date(Date.now() + 5000).toISOString(),
        paymentMethod: 'UPI / Card',
      },
      ...txList,
    ]),
  );

  // 1. update_transaction using rounded float ID (1798709052049.59)
  const updTx1 = await proposeAndConfirm(userB, null, 'update_transaction', {
    transactionId: 1798709052049.59,
    amount: 90,
  });
  assert.equal(updTx1.result.transaction.id, floatTxId);
  assert.equal(updTx1.result.transaction.amount, 90);
  assert.equal(updTx1.action.args.transactionId, floatTxId);

  // 2. update_transaction using matchTitle
  const updTx2 = await proposeAndConfirm(userB, null, 'update_transaction', {
    matchTitle: 'chai',
    amount: 95,
  });
  assert.equal(updTx2.result.transaction.id, floatTxId);
  assert.equal(updTx2.result.transaction.amount, 95);

  // 3. delete_transaction using truncated float ID (1798709052049)
  const delTx1 = await proposeAndConfirm(userB, null, 'delete_transaction', {
    transactionId: 1798709052049,
  });
  assert.equal(delTx1.result.deletedTransactionId, floatTxId);
  assert.equal(entries(uid).some((t) => t.id === floatTxId), false);

  // 4. delete_transaction using latest: true
  const latestSeedId = 1798709099999.412;
  put(
    uid,
    ledgerKey(uid),
    JSON.stringify([
      {
        id: latestSeedId,
        amount: 20,
        type: 'expense',
        title: 'Mint',
        category: 'food',
        emoji: '🍬',
        date: today,
        time: '12:00',
        currency: '₹',
        created_at: new Date(Date.now() + 10000).toISOString(),
        paymentMethod: 'Cash',
      },
      ...entries(uid),
    ]),
  );
  const delLatest = await proposeAndConfirm(userB, null, 'delete_transaction', {
    latest: true,
  });
  assert.equal(delLatest.result.deletedTransactionId, latestSeedId);

  // 5. Goals with float ID -> update via rounded ID, update via goalTitle, delete via goalTitle
  const floatGoalId = 1788404253864.126;
  put(
    uid,
    goalKey(uid),
    JSON.stringify([
      {
        id: floatGoalId,
        title: 'Phone',
        emoji: '📱',
        archived: false,
        current_amount: 0,
        target_amount: 25000,
        target_date: null,
        created_at: new Date().toISOString(),
      },
      ...goals(uid),
    ]),
  );

  const updGoal1 = await proposeAndConfirm(userB, null, 'update_goal', {
    goalId: 1788404253864.13,
    targetAmount: 20000,
  });
  assert.equal(updGoal1.result.goal.id, floatGoalId);
  assert.equal(updGoal1.result.goal.target_amount, 20000);

  const updGoal2 = await proposeAndConfirm(userB, null, 'update_goal', {
    goalTitle: 'phone',
    targetAmount: 18000,
  });
  assert.equal(updGoal2.result.goal.id, floatGoalId);
  assert.equal(updGoal2.result.goal.target_amount, 18000);

  const delGoal = await proposeAndConfirm(userB, null, 'delete_goal', {
    goalTitle: 'phone',
  });
  assert.equal(delGoal.result.deletedGoalId, floatGoalId);

  // 6. Subscriptions -> update_subscription & delete_subscription via subscriptionName
  const subId = 1798627949472742;
  put(
    uid,
    subscriptionKey(uid),
    JSON.stringify([
      {
        id: subId,
        name: 'Apple Music',
        amount: 99,
        cost: 99,
        frequency: 'monthly',
        category: 'Entertainment',
        emoji: '🎵',
        status: 'active',
        nextDueDate: today,
        reminderEnabled: true,
      },
    ]),
  );

  const updSub = await proposeAndConfirm(userB, null, 'update_subscription', {
    subscriptionName: 'apple music',
    status: 'paused',
  });
  assert.equal(updSub.result.subscription.id, subId);
  assert.equal(updSub.result.subscription.status, 'paused');

  const delSub = await proposeAndConfirm(userB, null, 'delete_subscription', {
    subscriptionName: 'Apple Music',
  });
  assert.equal(delSub.result.deletedSubscriptionId, subId);
});

test('custom DB category emoji propagates to add_transaction preview and getConversationMessages orders actions ASC while expiring stale ones', async () => {
  const uid = userB.user.id;
  put(
    uid,
    `breadbuddy_categories_${uid}`,
    JSON.stringify([{ value: 'matcha', label: 'Matcha', emoji: '🍵', type: 'expense' }]),
  );

  const conv = createConversation(uid, { title: 'Timeline Ordering Test' });
  const firstProp = await handleModelToolCall(uid, conv.id, {
    id: 'cat-emoji-1',
    name: 'add_transaction',
    args: { type: 'expense', amount: 180, category: 'matcha', title: 'Iced Matcha' },
  });
  assert.equal(firstProp.kind, 'confirmation_required');
  assert.equal(firstProp.pendingAction.preview.emoji, '🍵');

  // Force first action to be expired
  db.prepare(`UPDATE ai_pending_actions SET created_at = ?, expires_at = ? WHERE id = ?`).run(
    '2026-01-01T10:00:00.000Z',
    '2026-01-01T10:10:00.000Z',
    firstProp.pendingAction.id,
  );

  const secondProp = await handleModelToolCall(uid, conv.id, {
    id: 'cat-emoji-2',
    name: 'add_transaction',
    args: { type: 'expense', amount: 90, category: 'matcha', title: 'Hot Matcha' },
  });
  assert.equal(secondProp.kind, 'confirmation_required');

  const detail = await api(userB, `ai/conversations/${conv.id}/messages`);
  assert.equal(detail.pendingActions.length, 2);
  assert.equal(detail.pendingActions[0].id, firstProp.pendingAction.id);
  assert.equal(detail.pendingActions[0].status, 'expired');
  assert.equal(detail.pendingActions[1].id, secondProp.pendingAction.id);
  assert.equal(detail.pendingActions[1].status, 'pending');
});
