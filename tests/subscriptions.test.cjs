const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
process.env.DATABASE_PATH = ':memory:';
process.env.JWT_SECRET = require('node:crypto').randomUUID();
process.env.NODE_ENV = 'production';
const { app } = require('../server/dist/index');
const { db } = require('../server/dist/db/database');
const { day, entries, ledgerKey, put, get } = require('../server/dist/ledger');
const { settleSubscriptions, settleAll, subscriptionKey } = require('../server/dist/subscriptions');
const { nextDate, normalizeSubscription, renew, calendarDay } = require('../server/dist/recurrence');

const sample = normalizeSubscription({
  id: 33,
  name: 'Music',
  amount: 99.25,
  category: 'Music',
  billingDate: 31,
  nextDueDate: '2024-01-31',
  timeZone: 'Asia/Kolkata',
});
const server = app.listen(0, '127.0.0.1');
let url;
before(async () => {
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port + '/api/';
});
after(() => {
  server.close();
  db.close();
});

async function call(token, path, body, status = 200) {
  const response = await fetch(url + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, status, path + ' ' + (data.error || ''));
  return data;
}
const signup = (name) =>
  call(null, 'auth/signup', {
    name,
    email: name + '@example.org',
    password: 'TestPass1!',
    monthlyAllowance: 1000,
  });

test('all recurrence options preserve calendar anchors, month ends and leap days', () => {
  for (const [frequency, expected] of Object.entries({
    weekly: '2024-02-07',
    every_2_weeks: '2024-02-14',
    monthly: '2024-02-29',
    every_2_months: '2024-03-31',
    quarterly: '2024-04-30',
    every_6_months: '2024-07-31',
    yearly: '2025-01-31',
  }))
    assert.equal(nextDate(sample.nextDueDate, { ...sample, frequency }), expected);
  assert.equal(nextDate('2023-02-28', sample), '2023-03-31');
  assert.equal(nextDate('2024-02-29', { ...sample, billingDate: 29, frequency: 'yearly' }), '2025-02-28');
  assert.equal(nextDate('2027-02-28', { ...sample, billingDate: 29, frequency: 'yearly' }), '2028-02-29');
  for (const [intervalType, result] of [
    ['days', '2024-02-04'],
    ['months', '2024-05-31'],
  ])
    assert.equal(
      nextDate(sample.nextDueDate, { ...sample, frequency: 'custom', interval: 4, intervalType }),
      result,
    );
  for (const interval of [0, -1, 0.5, Infinity])
    assert.throws(() =>
      nextDate(sample.nextDueDate, { ...sample, frequency: 'custom', interval, intervalType: 'days' }),
    );
});

test('local midnight boundaries, DST, inactive subscriptions and retries', () => {
  const before = new Date('2024-01-30T18:29:59Z'),
    at = new Date('2024-01-30T18:30:00Z');
  assert.equal(renew([sample], [], '₹', before).charges.length, 0);
  const due = renew([sample], [], '₹', at);
  assert.equal(due.charges[0].created_at, at.toISOString());
  assert.equal(renew([sample], due.charges, '₹', at).charges.length, 0);
  assert.equal(renew(due.subscriptions, [], '₹', at).charges.length, 0);
  for (const status of ['paused', 'cancelled', 'archived'])
    assert.equal(renew([{ ...sample, status }], [], '₹', at).changed, false);
  const weekly = { ...sample, frequency: 'weekly', timeZone: 'America/New_York', nextDueDate: '2024-03-10' };
  const bills = renew([weekly], [], '$', new Date('2024-03-17T04:00:00Z'));
  assert.deepEqual(
    bills.charges.map((x) => x.created_at),
    ['2024-03-17T04:00:00.000Z', '2024-03-10T05:00:00.000Z'],
  );
  assert.equal(calendarDay(at, 'America/New_York'), '2024-01-30');
});

test('two clients, a stale write and repeated polls produce one charge per subscription', async () => {
  const { user, token } = await signup('student');
  const other = await signup('other');
  const key = subscriptionKey(user.id),
    ledger = ledgerKey(user.id);
  const date = day();
  const sub = { ...sample, timeZone: undefined, nextDueDate: date, billingDate: Number(date.slice(8)) };
  const list = [sub, { ...sub, id: 34 }];
  const data = { [key]: JSON.stringify(list) };
  const first = await call(token, 'kv/sync', { data });
  const offline = renew(list, [], '₹');
  const clients = await Promise.all(Array.from({ length: 5 }, () => call(token, 'kv')));
  for (const client of clients) {
    assert.deepEqual(JSON.parse(client.data[ledger]), offline.charges);
    assert.deepEqual(client.revisions, clients[0].revisions);
  }
  // Reconnect a device that independently posted both renewals while offline.
  await call(token, 'kv/sync', {
    data: { [key]: JSON.stringify(offline.subscriptions), [ledger]: JSON.stringify(offline.charges) },
    revisions: first.revisions,
  });
  await call(token, 'kv/sync', { data, revisions: first.revisions }, 409);
  await call(
    token,
    'kv/sync',
    {
      data: { [ledger]: JSON.stringify([...offline.charges, { ...offline.charges[0], id: 123 }]) },
      revisions: clients[0].revisions,
    },
    400,
  );
  settleAll();
  const totals = await call(token, 'expenses/summary');
  assert.equal(totals.spent, 198.5);
  assert.equal(totals.remaining, 801.5);
  assert.equal((await call(other.token, 'expenses/summary')).spent, 0);
  assert.equal((await call(token, 'expenses')).expenses.length, 2);
});

test('server rollback and retry preserve the cursor and original billing periods', async () => {
  const {
    user: { id },
    token,
  } = await signup('retry');
  const key = subscriptionKey(id);
  put(id, key, JSON.stringify([sample]));
  const clock = new Date('2024-03-31T13:00:00Z');
  db.exec(
    `CREATE TRIGGER fail_schedule BEFORE UPDATE ON user_data WHEN NEW.key='${key}' BEGIN SELECT RAISE(ABORT,'disk error'); END`,
  );
  assert.throws(() => settleSubscriptions.immediate(id, clock), /disk error/);
  assert.equal(entries(id).length, 0);
  assert.equal(JSON.parse(get(id, key).value)[0].nextDueDate, '2024-01-31');
  db.exec('DROP TRIGGER fail_schedule');
  assert.equal(settleSubscriptions.immediate(id, clock), 3);
  assert.equal(settleSubscriptions.immediate(id, clock), 0);
  for (const month of ['2024-01', '2024-02', '2024-03'])
    assert.equal((await call(token, 'expenses/summary?month=' + month)).spent, 99.25);
});

test('malformed dates, duplicate IDs and unsafe intervals cannot enter sync', async () => {
  const {
    user: { id },
    token,
  } = await signup('invalid');
  for (const list of [
    [sample, sample],
    [{ ...sample, nextDueDate: '2025-02-29' }],
    [{ ...sample, amount: 0 }],
    [{ ...sample, frequency: 'custom', interval: -1, intervalType: 'days' }],
  ]) {
    await call(token, 'kv/sync', { data: { [subscriptionKey(id)]: JSON.stringify(list) } }, 400);
  }
});
