const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  progressionEngine: rewards,
  achievementEngine: trophies,
  savingsEngine: savings,
  onboardingEngine: onboarding,
  profileEngine,
  restoreProgress,
  levelEngine,
  readDrawing,
  writeDrawing,
  stepHistory,
} = require('./browser-modules.cjs');

const cache = new Map();
const user = { id: 1, name: 'Student', currency: '$', monthlyAllowance: 5000 };
const RealDate = Date;
let day;
beforeEach(() => {
  day = 1;
  global.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [2026, 2, day, 12]));
    }
  };
  cache.clear();
  cache.set('breadbuddy_user', JSON.stringify(user));
  global.window = new EventTarget();
  global.localStorage = {
    getItem: (k) => cache.get(k) ?? null,
    setItem: (k, v) => cache.set(k, v),
    removeItem: (k) => cache.delete(k),
  };
});
afterEach(() => {
  global.Date = RealDate;
});

const act = (type) => rewards.processEvent({ type, userId: 1, timestamp: new Date().toISOString() });
const state = () => rewards.getFullState(1);
const badge = (id) => trophies.getAchievements(1).find((a) => a.id === id);

test('onboarding resumes the full summary per account, ignores broken drafts and clears on completion', () => {
  const draft = {
    step: 12,
    avatar: '🐼',
    college: 'Shoolini University',
    country: 'India',
    birthday: '2004-04-10',
    selectedCurrency: '$',
    monthlyIncome: '250',
    preferredPayments: ['Cash'],
    aiPersonality: 'calm',
    customGoalName: 'Travel',
    targetAmount: '250',
  };
  onboarding.saveDraft(1, draft);
  assert.deepEqual(onboarding.loadDraft(1), draft);
  assert.deepEqual(onboarding.loadDraft(2), {});
  cache.set('breadbuddy_onboarding_draft_2', '{');
  assert.deepEqual(onboarding.loadDraft(2), {});
  onboarding.clearDraft(1);
  assert.deepEqual(onboarding.loadDraft(1), {});
});

test('profile and trophy reads have no render-time writes', () => {
  const before = new Map(cache);
  profileEngine.getProfile(1, user);
  trophies.getAchievements(1);
  assert.deepEqual(cache, before);
});

test('daily login rewards once across repeated visits and rollover updates the visible state', () => {
  const events = [];
  window.addEventListener('progression-updated', (e) => events.push(e.detail.result));
  cache.set('breadbuddy_xp_1', JSON.stringify({ totalXp: 95, currentLevelXp: 95 }));
  cache.set(
    'breadbuddy_streak_1',
    JSON.stringify({ lastActiveDate: '2026-02-28', currentStreak: 6, longestStreak: 6 }),
  );
  assert.equal(act('daily_login').xpGained, 90);
  assert.equal(act('daily_login').xpGained, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].streakState.currentStreak, 7);
  assert.equal(state().level.level, 2);
  assert.equal(state().xp.currentLevelXp, 85);
  assert.equal(act('log_expense').xpGained, 10);
  assert.equal(act('chat_with_bro').xpGained, 5);
  assert.equal(state().streak.activeDays, 7);
  assert.equal(badge('streak_7').unlocked, true);
});

test('AI Bro chat XP is capped per local day independently of login XP', () => {
  assert.equal(act('chat_with_bro').xpGained, 5);
  for (let i = 0; i < 20; i++) assert.equal(act('chat_with_bro').xpGained, 0);
  assert.equal(act('daily_login').xpGained, 15);
  assert.equal(act('chat_with_bro').xpGained, 0);
  assert.equal(state().xp.totalXp, 20);

  day++;
  assert.equal(act('daily_login').xpGained, 15);
  assert.equal(act('chat_with_bro').xpGained, 5);
  assert.equal(act('chat_with_bro').xpGained, 0);
  assert.equal(state().xp.totalXp, 40);
});

test('quota errors roll back streak, login marker, XP and level as a unit', () => {
  const write = localStorage.setItem;
  localStorage.setItem = (k, v) => {
    if (k === 'breadbuddy_level_1') throw Error('quota');
    write(k, v);
  };
  assert.throws(() => act('daily_login'), /quota/);
  assert.equal(state().xp.totalXp, 0);
  assert.equal(state().streak.currentStreak, 0);
  localStorage.setItem = write;
  assert.equal(act('daily_login').xpGained, 15);
});

test('30 consecutive days pay exactly one of each streak bonus across DST', () => {
  for (day = 1; day <= 30; day++) {
    assert.equal(act('daily_login').xpGained, 15 + (day === 7 ? 75 : day === 30 ? 250 : 0));
    assert.equal(act('daily_login').xpGained, 0);
  }
  assert.equal(state().xp.totalXp, 775);
  assert.equal(badge('saver_30').unlocked, true);
  day = 32;
  act('daily_login');
  assert.equal(state().streak.currentStreak, 1);
  assert.equal(state().streak.missedDays, 1);
  assert.equal(state().streak.longestStreak, 30);
  assert.deepEqual(trophies.checkAndUnlock(1).unlockedThisTime, []);
});

test('Saver also unlocks with 30 nonconsecutive active days', () => {
  for (day = 1; day < 59; day += 2) act('daily_login');
  assert.equal(badge('saver_30').unlocked, false);
  act('daily_login');
  assert.equal(state().streak.longestStreak, 1);
  assert.equal(state().streak.activeDays, 30);
  assert.equal(badge('saver_30').unlocked, true);
});

test('income, edits, duplicate actions and goal deposits cannot farm expense XP', () => {
  const rows = [{ type: 'income' }, { type: 'expense', goalId: 10 }];
  cache.set('breadbuddy_transactions_1', JSON.stringify(rows));
  rewards.recordTransaction(1, rows[0], 'add');
  rewards.recordTransaction(1, rows[1], 'add');
  for (const mode of ['edit', 'duplicate']) rewards.recordTransaction(1, { type: 'expense' }, mode);
  assert.equal(state().xp.totalXp, 0);
  assert.equal(badge('first_expense').unlocked, false);
  rows.push(...Array.from({ length: 99 }, () => ({ type: 'expense' })));
  cache.set('breadbuddy_transactions_1', JSON.stringify(rows));
  rewards.recordTransaction(1, rows[2], 'add');
  assert.equal(state().xp.totalXp, 10);
  assert.equal(badge('first_expense').unlocked, true);
  assert.equal(badge('expense_explorer').progress, 99);
  cache.set('breadbuddy_transactions_1', JSON.stringify([...rows, { type: 'expense' }]));
  rewards.record(1);
  assert.equal(badge('expense_explorer').unlocked, true);
});

test('savings use account currency, preserve earned badges and award the correct goal XP', () => {
  const g = savings.createGoal(1, 'Study', '📒', 20);
  savings.fundGoal(1, g.id, 19.99);
  assert.equal(badge('first_1000_saved').unlocked, false);
  savings.fundGoal(1, g.id, 0.01);
  const earned = badge('first_1000_saved');
  assert.match(earned.title, /\$20/);
  assert.equal(earned.unlocked, true);
  assert.equal(badge('first_expense').unlocked, false);
  assert.equal(badge('goal_getter').unlocked, true);
  assert.equal(state().xp.totalXp, 140);
  cache.set('breadbuddy_user', JSON.stringify({ ...user, currency: '€' }));
  assert.match(badge('first_1000_saved').title, /€20/);
  assert.equal(badge('first_1000_saved').unlockedAt, earned.unlockedAt);
});

test('backups round trip multiple levels and recover old backups missing the level', () => {
  for (const totalXp of [0, 99, 100, 180, 299, 300, 600, 9999]) {
    const { newLevel, newLevelXp } = levelEngine.calculateNewLevelAfterXp(1, 0, totalXp);
    const xp = { totalXp, currentLevelXp: newLevelXp };
    assert.deepEqual(restoreProgress(xp, newLevel), { level: newLevel, xp });
    assert.deepEqual(restoreProgress(xp), { level: newLevel, xp });
  }
  assert.throws(() => restoreProgress({ totalXp: -1 }));
});

test('Doodle stores text, dimensions and pixels atomically, and loads legacy PNGs', () => {
  const image = 'data:image/png;base64,AAAA';
  const canvas = { width: 800, height: 400, toDataURL: () => image };
  const text = [{ text: 'Study break', x: 10, y: 20, rotation: 30, bold: true }];
  writeDrawing('draft', canvas, text);
  assert.deepEqual(readDrawing(cache.get('draft')), { image, width: 800, height: 400, text });
  assert.deepEqual(readDrawing(image).text, []);
  assert.equal(readDrawing('{'), null);
  localStorage.setItem = () => {
    throw Error('quota');
  };
  assert.throws(() => writeDrawing('draft', canvas, []), /quota/);
  assert.deepEqual(readDrawing(cache.get('draft')).text, text);
});

test('Doodle undoes and redoes one action at a time through the first stroke', () => {
  const first = stepHistory(['blank', 'line 1'], [], 'line 2');
  assert.equal(first.target, 'line 1');
  const second = stepHistory(first.from, first.to, first.target);
  assert.equal(second.target, 'blank');
  assert.equal(stepHistory(second.from, second.to, second.target), null);
  const redo = stepHistory(second.to, second.from, second.target);
  assert.equal(redo.target, 'line 1');
  assert.equal(stepHistory(redo.from, redo.to, redo.target).target, 'line 2');
});

test('notification quota failure does not lose the level or its live update', (t) => {
  const write = localStorage.setItem;
  t.mock.method(console, 'warn', () => {});
  localStorage.setItem = (k, v) => {
    if (k.includes('notifications')) throw Error('quota');
    write(k, v);
  };
  let latest;
  window.addEventListener('progression-updated', (e) => (latest = e.detail.result));
  cache.set('breadbuddy_xp_1', JSON.stringify({ totalXp: 95, currentLevelXp: 95 }));
  act('daily_login');
  assert.equal(latest.newLevel, 2);
  assert.equal(latest.streakState.currentStreak, 1);
  assert.equal(state().xp.totalXp, 110);
  assert.equal(act('daily_login').xpGained, 0);
});

test('first savings milestone reflects the selected budget units', () => {
  for (const [currency, target] of Object.entries({
    '₹': 1000,
    $: 20,
    '€': 20,
    '£': 16,
    '¥': 3000,
    '₩': 30000,
  })) {
    cache.set('breadbuddy_user', JSON.stringify({ ...user, currency }));
    assert.equal(badge('first_1000_saved').target, target);
    assert.ok(badge('first_1000_saved').title.includes(currency));
  }
});
