const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

process.env.DATABASE_PATH = ':memory:';
process.env.JWT_SECRET = randomUUID();
process.env.NODE_ENV = 'production';
const { db } = require('../server/dist/db/database');
db.exec(`
  INSERT INTO users(name,email,password_hash) VALUES('Legacy','old@example.org','unused');
  INSERT INTO expenses(user_id,amount,category) VALUES(1,123,'food');
  INSERT INTO goals(user_id,title,target_amount) VALUES(1,'Books',600);
  INSERT INTO user_data(user_id,key,value) VALUES(1,'breadbuddy_token','expired');
`);
const { app } = require('../server/dist/index');
const { migrateLedger, entries, goals, day, ledgerKey, goalKey } = require('../server/dist/ledger');
const server = app.listen(0, '127.0.0.1');
let url, a, b, key;
async function request(account, path, body, status = 200, method = body ? 'POST' : 'GET') {
  const response = await fetch(url + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + account?.token,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, status, path + ' ' + (data.error || ''));
  return data;
}
const credentials = { email: 'student@example.org', password: 'Example1!' };
before(async () => {
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port + '/api/';
  a = await request(null, 'auth/signup', { ...credentials, name: 'Student', monthlyAllowance: 1000 });
  b = await request(null, 'auth/signup', { ...credentials, email: 'second@example.org', name: 'Second' });
  key = ledgerKey(a.user.id);
});
after(() => {
  server.close();
  db.close();
});

test('legacy rows migrate once and stored credentials are removed', () => {
  migrateLedger();
  assert.equal(entries(1).length, 1);
  assert.equal(entries(1)[0].amount, 123);
  assert.equal(goals(1)[0].title, 'Books');
  assert.equal(db.prepare("SELECT * FROM user_data WHERE key='breadbuddy_token'").get(), undefined);
});

test('login, profile and account boundaries', async () => {
  assert.equal((await request(null, 'auth/login', credentials)).user.id, a.user.id);
  await request(null, 'kv', undefined, 401);
  for (const name of [
    'breadbuddy_token',
    'breadbuddy_user',
    ledgerKey(b.user.id),
    'breadbuddy_aibro_history_' + a.user.id,
  ]) {
    await request(a, 'kv/sync', { data: { [name]: '[]' } }, 403);
    await request(a, 'kv/' + name, { value: '[]' }, 403, 'PUT');
  }
  assert.deepEqual((await request(b, 'kv')).data, {});
  await request(a, 'auth/me', { monthlyAllowance: -5 }, 400, 'PATCH');
  await request(a, 'auth/forgot-password', { email: credentials.email }, 503);
});

test('synced expenses, income, date edits and API writes use one ledger', async () => {
  const row = {
    id: 1,
    amount: 200,
    type: 'expense',
    title: 'Lunch',
    category: 'food',
    emoji: '🍕',
    date: day(),
    time: '12:00',
    currency: '₹',
    created_at: new Date().toISOString(),
    paymentMethod: 'Cash',
  };
  const sync = (rows, revision = null, status = 200) =>
    request(
      a,
      'kv/sync',
      {
        data: { [key]: JSON.stringify(rows) },
        revisions: { [key]: revision },
      },
      status,
    );
  const first = await sync([row]);
  const summary = await request(a, 'expenses/summary');
  assert.equal(summary.spent, 200);
  assert.equal(summary.remaining, 800);
  const rows = [
    { ...row, date: '2001-08-01', created_at: '2001-08-01T12:00:00Z' },
    { ...row, id: 2, amount: 0.1 },
    { ...row, id: 3, amount: 0.2 },
    { ...row, id: 4, amount: 20, type: 'income', category: 'parents' },
    { ...row, id: 5, amount: 40, type: 'income', category: 'salary' },
  ];
  await sync(rows, first.revisions[key]);
  const updated = await request(a, 'expenses/summary');
  assert.equal(updated.spent, 0.3);
  assert.equal(updated.allowance, 1020);
  assert.equal(updated.remaining, 1059.7);
  assert.equal((await request(a, 'expenses/summary?month=2001-08')).spent, 200);
  await sync([], first.revisions[key], 409);
  for (const amount of [0, -1, 0.001]) await sync([{ ...row, amount }], null, 400);
  const added = await request(a, 'expenses', { amount: 10, category: 'food' });
  assert.equal(JSON.parse((await request(a, 'kv')).data[key]).length, 6);
  await request(b, 'expenses/' + added.id, undefined, 404, 'DELETE');
  await request(a, 'expenses/' + added.id, undefined, 200, 'DELETE');
  assert.equal((await request(a, 'expenses/summary')).remaining, 1059.7);
});

test('funding updates both records, caps contributions and rejects stale batches atomically', async () => {
  const g = await request(a, 'goals', { title: 'Trip', target_amount: 100 });
  const before = await request(a, 'kv');
  await request(b, 'goals/' + g.id + '/fund', { amount: 5 }, 404);
  const funded = await request(a, 'goals/' + g.id + '/fund', { amount: 120 });
  assert.equal(funded.current_amount, 100);
  assert.equal(funded.archived, true);
  await request(a, 'goals/' + g.id + '/fund', { amount: 20 });
  assert.equal((await request(a, 'expenses/summary')).spent, 100.3);
  const after = await request(a, 'kv');
  const name = goalKey(a.user.id);
  await request(
    a,
    'kv/sync',
    {
      data: { [name]: '[]', [key]: '[]' },
      revisions: {
        [name]: after.revisions[name],
        [key]: before.revisions[key],
      },
    },
    409,
  );
  assert.deepEqual(await request(a, 'kv'), after);
  const deposit = JSON.parse(after.data[key]).find((t) => t.goalId === g.id);
  await request(a, 'expenses/' + deposit.id, undefined, 200, 'DELETE');
  assert.equal((await request(a, 'goals'))[0].current_amount, 0);
  assert.equal((await request(a, 'expenses/summary')).remaining, 1059.7);
  await request(a, 'kv/validate-backup', { ledger: [], goals: [{}] }, 400);
});

test('logout-all revokes sessions and account deletion cascades', async () => {
  await request(a, 'auth/logout-all', {});
  await request(a, 'auth/me', undefined, 401);
  const signed = await request(null, 'auth/login', credentials);
  await request(signed, 'auth/me', undefined, 200, 'DELETE');
  await request(signed, 'kv', undefined, 401);
  assert.equal(entries(a.user.id).length, 0);
});

test('local reset codes stay out of API responses, expire after use and revoke sessions', async (t) => {
  process.env.NODE_ENV = 'development';
  let code;
  t.mock.method(console, 'info', (_message, value) => {
    code = value;
  });
  const response = await request(null, 'auth/forgot-password', { email: 'second@example.org' });
  assert.ok(code && !JSON.stringify(response).includes(code));
  const body = { token: code, newPassword: 'NewExample1!' };
  await request(null, 'auth/reset-password', body);
  await request(null, 'auth/reset-password', body, 400);
  await request(b, 'auth/me', undefined, 401);
  process.env.NODE_ENV = 'production';
});

test('local country and Indian campus suggestions include Shoolini, aliases and manual fallback', async () => {
  const countries = await request(null, 'onboarding/countries');
  assert.ok(countries.data.some((c) => c.country === 'India' && c.iso2 === 'IN'));
  const schools = await request(null, 'onboarding/universities?country=India');
  assert.ok(schools.length > 2000);
  for (const q of ['ShOoL', 'Shoolini University of Biotechnology']) {
    const hits = await request(null, 'onboarding/universities?country=IN&q=' + encodeURIComponent(q));
    assert.ok(hits.some((hit) => hit.name === 'Shoolini University'));
  }
  assert.deepEqual(await request(null, 'onboarding/universities?country=India&q=missingxyzabc'), []);
  await request(null, 'onboarding/universities', undefined, 400);
});

test('invalid setup cannot mark a student onboarded and retries create just one goal', async () => {
  const student = await request(null, 'auth/signup', {
    ...credentials,
    email: 'new@example.org',
    name: 'New',
  });
  const id = student.user.id;
  const setup = {
    name: 'Case',
    avatar: '🐼',
    country: 'India',
    birthday: '2004-04-10',
    college: 'Shoolini University',
    shortBio: '',
    currency: '$',
    monthlyAllowance: 250,
    primaryGoal: 'Travel',
    goalEmoji: '✈️',
    targetAmount: 250,
    preferredPayments: ['Cash'],
    aiPersonality: 'calm',
  };
  await request(null, 'onboarding/complete', setup, 401);
  for (const change of [
    { primaryGoal: '  ' },
    { targetAmount: 0 },
    { birthday: '2099-01-01' },
    { preferredPayments: [] },
  ]) {
    await request(student, 'onboarding/complete', { ...setup, ...change }, 400);
  }
  assert.equal((await request(student, 'auth/me')).isOnboarded, false);
  assert.deepEqual(goals(id), []);
  await Promise.all([1, 2].map(() => request(student, 'onboarding/complete', {...setup, aiConsent:true})));
  assert.equal((await request(student,'ai/settings')).settings.consentAccepted,true);
  const profile = await request(student, 'auth/me');
  assert.equal(profile.isOnboarded, true);
  assert.equal(profile.monthlyAllowance, 250);
  assert.equal(profile.currency, '$');
  assert.equal(goals(id).length, 1);
  assert.equal(goals(id)[0].title, 'Travel');
  const { data } = await request(student, 'kv');
  assert.equal(JSON.parse(data['breadbuddy_profile_' + id]).college, setup.college);
  assert.equal(JSON.parse(data['breadbuddy_prefs_' + id]).aiBroPersonality, 'calm');
  assert.equal(data['breadbuddy_avatar_' + id], setup.avatar);
});

test('a failed goal insert rolls back onboarding including the user record', async (t) => {
  const student = await request(null, 'auth/signup', {
    ...credentials,
    email: 'fail@example.org',
    name: 'Student',
  });
  const id = student.user.id;
  db.exec(`CREATE TRIGGER fail_goal BEFORE INSERT ON user_data WHEN NEW.key='breadbuddy_goals_${id}'
           BEGIN SELECT RAISE(ABORT, 'test rollback'); END;`);
  t.mock.method(console, 'error', () => {});
  try {
    await request(
      student,
      'onboarding/complete',
      {
        name: 'Changed',
        avatar: '🐼',
        country: 'India',
        birthday: '2004-04-10',
        college: 'Manually entered college',
        shortBio: '',
        currency: '₹',
        monthlyAllowance: 2000,
        primaryGoal: 'Phone',
        goalEmoji: '📱',
        targetAmount: 500,
        preferredPayments: ['UPI'],
        aiPersonality: 'coach',
      },
      500,
    );
    const profile = await request(student, 'auth/me');
    assert.equal(profile.name, 'Student');
    assert.equal(profile.isOnboarded, false);
    assert.equal(profile.monthlyAllowance, 0);
    assert.deepEqual((await request(student, 'kv')).data, {});
  } finally {
    db.exec('DROP TRIGGER fail_goal');
  }
});

test('international searches restrict ROR to the chosen country and fall back on outage', async (t) => {
  const original = global.fetch;
  const lookups = [];
  t.mock.method(global, 'fetch', async (input, options) => {
    if (String(input).startsWith(url)) return original(input, options);
    const target = new URL(input);
    lookups.push(target);
    if (target.host === 'api.ror.org') {
      if (lookups.length > 1) throw Error('offline');
      return Response.json({ items: [{ names: [{ types: ['ror_display'], value: 'Example College' }] }] });
    }
    return Response.json([{ name: 'Fallback College' }]);
  });
  assert.equal(
    (await request(null, 'onboarding/universities?country=Canada&q=example'))[0].name,
    'Example College',
  );
  assert.equal(lookups[0].searchParams.get('filter'), 'country.country_code:CA,types:education');
  assert.equal(
    (await request(null, 'onboarding/universities?country=Canada&q=fallback'))[0].name,
    'Fallback College',
  );
  assert.equal(lookups[2].hostname, 'universities.hipolabs.com');
});

for (const [choice, opening] of [['carry', 74975], ['credit', 174975], ['fresh', 100000]]) {
  test('atomic rollover with prior and current spending: ' + choice, async () => {
    const { put, cycleKey, summary } = require('../server/dist/ledger');
    const account = await request(null,'auth/signup',{
      email:choice+'@example.org', password:'Example1!', name:'Cycle', monthlyAllowance:1000, isOnboarded:true,
    });
    const id=account.user.id;
    const anchor=new Date();
    anchor.setDate(anchor.getDate()-31);
    put(id,cycleKey(id),anchor.toISOString());
    const rows=[anchor,new Date()].map((d,i)=>({
      id:i+1, created_at:d.toISOString(), date:day(d), type:'expense', amount:i ? 25 : 250.25,
      category:'food',title:'Meal',emoji:'🍱',currency:'₹',time:'12:00',
    }));
    put(id,ledgerKey(id),JSON.stringify(rows));
    const preview=await request(account,'expenses/rollover');
    assert.equal(preview.due,true);
    assert.equal(preview.closing,74975);
    await request(account,'expenses/rollover',{...preview,choice,closing:0},409);
    const results=await Promise.all([1,2].map(()=>request(account,'expenses/rollover',{...preview,choice})));
    for(const result of results){
      assert.equal(result.due,false);
      assert.equal(result.decision.opening,opening);
      assert.equal(result.decision.adjustment,opening-74975);
    }
    await request(account,'expenses/rollover',{...preview,choice:choice==='fresh'?'credit':'fresh'},409);
    assert.equal(summary(id).remaining,opening/100-25);
    assert.equal(summary(id).spent,25);
    const {executeReadTool}=require('../server/dist/ai/tools');
    assert.equal(executeReadTool(id,'get_financial_summary',{}).remaining,opening/100-25);
    assert.deepEqual(entries(id),rows);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM cycle_rollovers WHERE user_id=?').get(id).n,1);
  });
}

for (const [choice, expectedRemaining] of [['carry', 750], ['credit', 2250], ['fresh', 1500]]) {
  test('immediate allowance update uses rollover options idempotently: ' + choice, async () => {
    const { summary } = require('../server/dist/ledger');
    const account = await request(null, 'auth/signup', {
      email: 'allow-' + choice + '@example.org',
      password: 'Example1!',
      name: 'Allowance',
      monthlyAllowance: 1000,
      currency: '₹',
      isOnboarded: true,
    });
    const id = account.user.id;
    const today = day(new Date());
    const tx = [{
      id: 101,
      created_at: new Date().toISOString(),
      date: today,
      type: 'expense',
      amount: 250,
      category: 'food',
      title: 'Groceries',
      emoji: '🍱',
      currency: '₹',
      time: '12:00',
    }];
    const { put } = require('../server/dist/ledger');
    put(id, ledgerKey(id), JSON.stringify(tx));

    const preview = await request(account, 'expenses/rollover');
    assert.equal(preview.due, false);
    assert.equal(preview.currentBalance, 75000);

    // Missing choice or stale expected amounts must fail
    await request(account, 'expenses/allowance', {
      monthlyAllowance: 1500,
      currency: '₹',
      effectiveDate: today,
    }, 400);
    await request(account, 'expenses/allowance', {
      monthlyAllowance: 1500,
      currency: '₹',
      effectiveDate: today,
      choice,
      expectedClosing: 0,
      expectedAllowance: 100000,
    }, 409);

    const requestId = 'req-allow-' + choice;
    const payload = {
      monthlyAllowance: 1500,
      currency: '$',
      effectiveDate: today,
      choice,
      expectedClosing: preview.currentBalance,
      expectedAllowance: preview.allowance,
      requestId,
    };
    const results = await Promise.all([1, 2].map(() => request(account, 'expenses/allowance', payload)));
    for (const res of results) {
      assert.equal(res.user.monthlyAllowance, 1500);
      assert.equal(res.user.currency, '$');
      assert.equal(res.cycle.due, false);
      assert.equal(res.cycle.currentBalance, expectedRemaining * 100);
    }

    assert.equal(summary(id).remaining, expectedRemaining);
    assert.equal(summary(id).spent, 250);
    assert.deepEqual(entries(id), tx);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM cycle_rollovers WHERE user_id=?').get(id).n, 1);
  });
}

test('currency-only update does not adjust balance or create rollover record', async () => {
  const { put, summary } = require('../server/dist/ledger');
  const account = await request(null, 'auth/signup', {
    email: 'currency-only@example.org',
    password: 'Example1!',
    name: 'Currency',
    monthlyAllowance: 1200,
    currency: '₹',
    isOnboarded: true,
  });
  const id = account.user.id;
  const today = day(new Date());
  const tx = [{
    id: 201,
    created_at: new Date().toISOString(),
    date: today,
    type: 'expense',
    amount: 200,
    category: 'food',
    title: 'Lunch',
    emoji: '🍕',
    currency: '₹',
    time: '13:00',
  }];
  put(id, ledgerKey(id), JSON.stringify(tx));

  const res = await request(account, 'expenses/allowance', {
    monthlyAllowance: 1200,
    currency: '€',
    effectiveDate: today,
  });
  assert.equal(res.user.currency, '€');
  assert.equal(res.user.monthlyAllowance, 1200);
  assert.equal(res.cycle.due, false);
  assert.equal(res.cycle.offset, 0);
  assert.equal(summary(id).remaining, 1000);
  assert.equal(summary(id).spent, 200);
  assert.deepEqual(entries(id), tx);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM cycle_rollovers WHERE user_id=?').get(id).n, 0);
});

test('future-dated allowance change schedules cleanly and resolves once due', async () => {
  const { put, rolloverState, summary } = require('../server/dist/ledger');
  const account = await request(null, 'auth/signup', {
    email: 'scheduled-allow@example.org',
    password: 'Example1!',
    name: 'Scheduled',
    monthlyAllowance: 1000,
    currency: '₹',
    isOnboarded: true,
  });
  const id = account.user.id;
  const today = new Date();
  const futureDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 5);
  const futureStr = day(futureDate);
  const tx = [{
    id: 301,
    created_at: today.toISOString(),
    date: day(today),
    type: 'expense',
    amount: 300,
    category: 'food',
    title: 'Dinner',
    emoji: '🍜',
    currency: '₹',
    time: '20:00',
  }];
  put(id, ledgerKey(id), JSON.stringify(tx));

  const scheduled = await request(account, 'expenses/allowance', {
    monthlyAllowance: 2000,
    currency: '£',
    effectiveDate: futureStr,
  });
  assert.equal(scheduled.user.monthlyAllowance, 1000);
  assert.equal(scheduled.user.currency, '£');
  assert.equal(scheduled.cycle.due, false);
  assert.deepEqual(scheduled.cycle.scheduled, { allowance: 200000, effectiveDate: futureStr });
  assert.equal(summary(id).remaining, 700);

  // Simulate effective date arrival via DB update to today
  db.prepare('UPDATE pending_allowance_changes SET effective_date=? WHERE user_id=?').run(day(today), id);
  const dueState = rolloverState(id);
  assert.equal(dueState.due, true);
  assert.equal(dueState.reason, 'allowance');
  assert.equal(dueState.closing, 70000);
  assert.equal(dueState.allowance, 200000);

  const resolved = await request(account, 'expenses/rollover', {
    anchor: dueState.anchor,
    boundary: dueState.boundary,
    closing: dueState.closing,
    allowance: dueState.allowance,
    choice: 'credit',
  });
  assert.equal(resolved.due, false);
  assert.equal(resolved.decision.opening, 300000);
  assert.equal(summary(id).remaining, 2700);
  assert.equal(summary(id).spent, 300);
  assert.deepEqual(entries(id), tx);
  assert.equal((await request(account, 'auth/me')).monthlyAllowance, 2000);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pending_allowance_changes WHERE user_id=?').get(id).n, 0);
});
