const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const client = {exports:require('./browser-modules.cjs')};
const { startSync, saveBatch, financeEngine, validateFinancialInput, getTodayDateString } = client.exports;

const key = 'breadbuddy_transactions_1';
const cache = new Map();
const { setTimeout: delay } = require('node:timers/promises');
let remote, status, writes, offline;
beforeEach(() => {
  cache.clear();
  cache.set(
    'breadbuddy_user',
    JSON.stringify({ id: 1, currency: '₹', monthlyAllowance: 1000, name: 'Student' }),
  );
  cache.set('breadbuddy_token', 'local-test');
  cache.set('breadbuddy_transactions_2', 'private');
  global.localStorage = {
    getItem: (k) => cache.get(k) ?? null,
    setItem: (k, v) => cache.set(k, v),
    removeItem: (k) => cache.delete(k),
  };
  global.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  remote = { data: {}, revisions: {} };
  writes = [];
  offline = false;
  status = null;
  global.fetch = async (url, options) => {
    if (offline) throw new Error('Offline');
    if (url === '/api/kv') return Response.json(remote);
    assert.equal(url, '/api/kv/sync');
    const body = JSON.parse(options.body);
    writes.push(body);
    Object.assign(remote.data, body.data);
    for (const k of Object.keys(body.data)) remote.revisions[k] = String(writes.length);
    return Response.json({ ok: true, revisions: remote.revisions });
  };
});
async function start(t) {
  const session = startSync(
    1,
    (s) => (status = s),
    () => {},
  );
  t.after(() => session.stop());
  await delay(10);
  return session;
}

test('first sync includes only allowed keys for the signed-in user', async (t) => {
  cache.set(key, '[]');
  await start(t);
  assert.deepEqual(writes[0].data, { [key]: '[]' });
  assert.throws(() => saveBatch({ breadbuddy_transactions_2: '[]' }));
  assert.throws(() => saveBatch({ breadbuddy_token: 'x' }));
});

test('offline edit survives restart and retry, concurrent remote edits require a choice', async (t) => {
  remote.data[key] = '[]';
  remote.revisions[key] = 'initial';
  const first = await start(t);
  assert.equal(cache.get(key), '[]');
  offline = true;
  saveBatch({ [key]: '[1]' });
  await first.retry();
  assert.match(status.message, /paused/);
  first.stop();
  offline = false;
  const next = await start(t);
  assert.deepEqual(writes[0], { data: { [key]: '[1]' }, revisions: { [key]: 'initial' } });
  saveBatch({ [key]: '[2]' });
  remote.data[key] = '[3]';
  remote.revisions[key] = 'another';
  await next.retry();
  assert.deepEqual(status.conflicts, [key]);
  assert.equal(cache.get(key), '[2]');
  assert.equal(remote.data[key], '[3]');
});

test('late replies cannot write into a new session', async (t) => {
  global.fetch = async () => {
    cache.set('breadbuddy_token', 'second-account');
    cache.set('breadbuddy_user', '{"id":2}');
    return Response.json({ data: { [key]: '[1]' }, revisions: { [key]: 'other' } });
  };
  await start(t);
  assert.equal(cache.has(key), false);
  assert.equal(status, null);
});

test('storage failure rolls back both goal and transaction', () => {
  cache.set(key, '[]');
  const set = localStorage.setItem;
  localStorage.setItem = (k, v) => {
    if (k === 'breadbuddy_goals_1') throw new Error('Storage full');
    set(k, v);
  };
  assert.throws(() => saveBatch({ [key]: '[1]', breadbuddy_goals_1: '[1]' }));
  assert.equal(cache.get(key), '[]');
  assert.equal(cache.has('sync.v1.' + key), false);
});

test('local business dates and cents match ledger semantics', () => {
  const row = {
    category: 'food',
    type: 'expense',
    date: getTodayDateString(),
    created_at: new Date().toISOString(),
  };
  financeEngine.saveTransactions(1, [
    { ...row, amount: 0.1 },
    { ...row, amount: 0.2 },
    { ...row, amount: 200, date: '2001-01-01' },
    { ...row, type: 'income', amount: 40 },
  ]);
  const summary = financeEngine.getSummary(1, 1000, '₹');
  assert.equal(summary.spent, 0.3);
  assert.equal(summary.remaining, 1039.7);
  for (const bad of ['1e3', '-2', '0.001', '0x10', 'Infinity'])
    assert.equal(validateFinancialInput(bad).isValid, false);
});

test('linked deposit edits and deletions update the goal with the ledger', () => {
  const goalKey = 'breadbuddy_goals_1';
  const deposit = { id: 7, goalId: 4, type: 'expense', category: 'savings', amount: 10 };
  cache.set(goalKey, JSON.stringify([{ id: 4, current_amount: 10, target_amount: 20, archived: false }]));
  cache.set(key, JSON.stringify([deposit]));
  const [edited] = financeEngine.changeTransaction(1, deposit, { ...deposit, amount: 20 });
  assert.equal(JSON.parse(cache.get(goalKey))[0].archived, true);
  financeEngine.changeTransaction(1, edited);
  assert.equal(JSON.parse(cache.get(goalKey))[0].current_amount, 0);
  assert.equal(JSON.parse(cache.get(goalKey))[0].archived, false);
  assert.equal(cache.get(key), '[]');
});

test('30-day resets agree with server totals and roll over on calendar boundaries', () => {
  process.env.DATABASE_PATH = ':memory:';
  const server = require('../server/dist/ledger');
  const reset = new Date(2025, 0, 1, 14, 13, 5).toISOString();
  for (const days of [0, 1, 29, 30, 31, 59, 60, 366]) {
    const now = new Date(2025, 0, 1 + days, 16);
    const cycle = client.exports.budgetWindow(reset, now);
    assert.deepEqual(cycle, server.budgetWindow(reset, now));
    assert.equal(cycle.remaining, 30 - (days % 30));
    assert.ok(cycle.start <= now.getTime() && cycle.end > now.getTime());
  }
});

test('Excel workbook reopens with numeric rows and accurate decimal totals', (t) => {
  const XLSX = require('../client/node_modules/xlsx-js-style');
  let buffer;
  t.mock.method(XLSX, 'writeFile', (book) => {
    buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  });
  const row = { date: '2025-01-01', time: '12:00', title: 'Lunch', category: 'food', type: 'expense' };
  client.exports.exportSpendingHistoryToExcel({
    currency: '₹',
    transactions: [
      { ...row, id: 1, amount: 0.1 },
      { ...row, id: 2, amount: 0.2 },
      { ...row, id: 3, type: 'income', amount: 1 },
    ],
  });
  const sheet = XLSX.read(buffer, { type: 'buffer' }).Sheets['Spending History'];
  assert.equal(sheet.B6.v, '- ₹0.30');
  assert.equal(sheet.F6.v, '+ ₹0.70');
  assert.equal(sheet.C9.t, 'n');
});

const { subscriptionEngine: subs, aiBroEngine } = client.exports;
const subKey = 'breadbuddy_subscriptions_1';
const music = {
  id: 73,
  name: 'Music',
  amount: 99,
  frequency: 'monthly',
  category: 'Music',
  status: 'active',
  timeZone: 'Asia/Kolkata',
  nextDueDate: '2024-01-31',
  billingDate: 31,
  reminderEnabled: true,
};

test('offline catch-up posts each missed bill once, notifies and syncs both lists together', async (t) => {
  const session = await start(t);
  offline = true;
  cache.set(subKey, JSON.stringify([music]));
  const now = new Date('2024-03-31T12:00:00Z');
  assert.equal(subs.reconcileSubscriptions(1, now), 3);
  assert.equal(client.exports.achievementEngine.getAchievements(1).find(a=>a.id==='first_expense').unlocked,true);
  assert.equal(client.exports.progressionEngine.getFullState(1).xp.totalXp,0);
  assert.equal(subs.reconcileSubscriptions(1, now), 0);
  const rows = financeEngine.getTransactions(1);
  assert.deepEqual(
    rows.map((t) => t.date),
    ['2024-03-31', '2024-02-29', '2024-01-31'],
  );
  assert.equal(subs.getSubscriptions(1)[0].nextDueDate, '2024-04-30');
  const notifications = JSON.parse(cache.get('breadbuddy_notifications_1'));
  assert.equal(notifications.filter((n) => n.title === 'Subscription recorded').length, 1);
  assert.match(notifications[0].message, /297/);
  await session.retry();
  session.stop();
  offline = false;
  await start(t);
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0].data[key]).length, 3);
  assert.equal(JSON.parse(writes[0].data[subKey])[0].lastProcessed, '2024-03-31');
  assert.equal(subs.reconcileSubscriptions(1, now), 0);
});

test('today’s subscription affects the balance, category totals, assistant and spreadsheet', (t) => {
  const today = getTodayDateString();
  cache.set('breadbuddy_cycle_start_1', new Date(Date.now() - 1000).toISOString());
  const sub = subs.createSubscription(1, {
    ...music,
    nextDueDate: today,
    billingDate: Number(today.slice(-2)),
    timeZone: undefined,
  });
  assert.ok(sub.nextDueDate > today);
  assert.equal(client.exports.progressionEngine.getFullState(1).xp.totalXp,0);
  assert.equal(subs.reconcileSubscriptions(1), 0);
  const summary = financeEngine.getSummary(1, 1000, '₹');
  assert.equal(summary.remaining, 901);
  assert.equal(summary.byCategory[0].total, 99);
  assert.equal(summary.byCategory[0].category, 'Bills');
  const rows = financeEngine.getTransactions(1);
  assert.match(aiBroEngine.generateReply('can i afford 950', 1).content, /901|49/);
  const XLSX = require('../client/node_modules/xlsx-js-style');
  let sheet;
  t.mock.method(XLSX, 'writeFile', (book) => {
    sheet = XLSX.read(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' }).Sheets[
      'Spending History'
    ];
  });
  client.exports.exportSpendingHistoryToExcel({ transactions: rows, currency: '₹' });
  assert.equal(sheet.B6.v, '- ₹99.00');
  assert.equal(sheet.B9.v, 'Music');
  assert.equal(sheet.G9.v, today);
  financeEngine.changeTransaction(1, rows[0], { ...rows[0], amount: 50 });
  assert.equal(subs.reconcileSubscriptions(1), 0);
  financeEngine.changeTransaction(1, financeEngine.getTransactions(1)[0]);
  assert.equal(subs.reconcileSubscriptions(1), 0);
  assert.equal(financeEngine.getTransactions(1).length, 0);
});

test('pause skips missed dates, resume waits until next billing date and delete keeps history', () => {
  cache.set(subKey, JSON.stringify([{ ...music, status: 'paused' }]));
  const now = new Date('2024-03-31T04:00:00Z');
  assert.equal(subs.reconcileSubscriptions(1, now), 0);
  assert.equal(subs.updateSubscription(1, 73, { status: 'active' }, now).nextDueDate, '2024-04-30');
  const tomorrow = new Date('2024-04-29T10:00:00Z');
  for (let i = 0; i < 2; i++) assert.equal(subs.reconcileSubscriptions(1, tomorrow), 0);
  const notices = JSON.parse(cache.get('breadbuddy_notifications_1'));
  assert.equal(notices.filter((n) => n.title === 'Renewal tomorrow').length, 1);
  assert.equal(subs.reconcileSubscriptions(1, new Date('2024-04-30T02:00:00Z')), 1);
  subs.deleteSubscription(1, 73);
  assert.equal(subs.reconcileSubscriptions(1, new Date('2025-05-31T00:00:00Z')), 0);
  assert.equal(financeEngine.getTransactions(1).length, 1);
});

test('no partial deduction when the device cannot save the schedule', () => {
  cache.set(subKey, JSON.stringify([music]));
  const original = localStorage.setItem;
  localStorage.setItem = (k, v) => {
    if (k === subKey && v !== cache.get(k)) throw new Error('Out of space');
    original(k, v);
  };
  const now = new Date('2024-01-31T04:00:00Z');
  assert.throws(() => subs.reconcileSubscriptions(1, now));
  assert.equal(cache.has(key), false);
  localStorage.setItem = original;
  assert.equal(subs.reconcileSubscriptions(1, now), 1);
  assert.equal(subs.reconcileSubscriptions(1, now), 0);
});

test('safe spend rounds down after an automatic bill and honors custom budget cycles',()=>{
  cache.set('breadbuddy_cycle_start_1',new Date().toISOString());
  assert.deepEqual(client.exports.dailyBudget(1,929),{remainingDays:30,safeSpendAmount:30});
  assert.equal(client.exports.dailyBudget(1,-99).safeSpendAmount,0);
});
