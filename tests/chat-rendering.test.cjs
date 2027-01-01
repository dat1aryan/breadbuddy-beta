const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('../client/node_modules/esbuild');
const path = require('node:path');

const bundle = buildSync({
  stdin: {
    resolveDir: path.resolve('client/src'),
    loader: 'tsx',
    contents: `
      import { renderToStaticMarkup } from 'react-dom/server';
      export { distinctDashboardCopy, extractBudgetStatusSlot, extractFinancialIntelSlot } from './hooks/useAmbientInsights';
      export { parseTimestampMs, buildConversationTimeline, buildLiveVoiceTimeline } from './features/chat/timeline';
      import { ChatMarkdown } from './features/chat/components/ChatMarkdown';
      import { ActionConfirmCard } from './features/chat/components/ActionConfirmCard';
      export const render = content => renderToStaticMarkup(<ChatMarkdown content={content} />);
      export const renderActionCard = props => renderToStaticMarkup(<ActionConfirmCard onConfirm={() => {}} onCancel={() => {}} {...props} />);
    `,
  },
  define: {'import.meta.env': '{}'},
  platform: 'node',
  jsx: 'automatic',
  bundle: true,
  write: false,
});
const ui = {};
new Function('module', 'require', bundle.outputFiles[0].text)(ui, require);

test('chat renders headings, emphasis, lists and inline code', () => {
  const html = ui.exports.render('## Budget\n\n- **Food**\n- `Travel`');
  for (const part of ['<h2>Budget</h2>', '<ul>', '<strong>Food</strong>', '<code>Travel</code>']) {
    assert.ok(html.includes(part), html);
  }
});

test('chat suppresses embedded HTML, tracking images and navigation while retaining link text', () => {
  const html = ui.exports.render('<script>alert(1)</script>\n\n![pixel](https://example.org/p) [label](https://example.org)');
  assert.doesNotMatch(html, /<script|<img|href=|example\.org/);
  assert.match(html, /label/);
});

test('budget banner selects a complete short headline without a clipped detail', () => {
  const payload = { headline:'Keep lunch under 100', detail:'This sentence is too long to fit the compact banner and would clip.' };
  assert.equal(ui.exports.extractBudgetStatusSlot({ payload }).text, payload.headline);
  const natural = 'Comfortable cushion left this month for everyday fun';
  assert.equal(ui.exports.extractBudgetStatusSlot({ payload:{ headline: natural, detail: payload.detail } }).text, natural);
  assert.equal(ui.exports.extractBudgetStatusSlot({ payload:{...payload, headline:'Over budget…'} }), null);
  assert.equal(ui.exports.extractBudgetStatusSlot({ payload:{...payload, headline:'Over budget...'} }), null);
});

test('financial intelligence respects ranking, removes repeats and limits to three', () => {
  const payload = {insights:['Food','Food','Travel','Renewals'].map(title=>({title,detail:title})), patterns:[{label:'Fourth'}]};
  assert.deepEqual(ui.exports.extractFinancialIntelSlot({payload}).map(card=>card.title),['Food','Travel','Renewals']);
});

test('dashboard slots avoid repeated lines across sections even with different punctuation', () => {
  const slots = {
    dashboard_greeting:{payload:{subline:'On track!'}},
    financial_health_tip:{payload:{description:'On track 🎉',focusAction:'Review bills'}},
    companion_insight:{payload:{text:'On track.'}},
  };
  const copy=ui.exports.distinctDashboardCopy(slots);
  assert.equal(copy.financial_health_tip.payload.description,'Review bills');
  assert.equal(copy.companion_insight,undefined);
  assert.ok(slots.companion_insight);
});

test('parseTimestampMs normalizes SQLite UTC and ISO-8601 timestamps equivalently', () => {
  const iso = ui.exports.parseTimestampMs('2027-01-01T12:30:45.000Z');
  const sqlite = ui.exports.parseTimestampMs('2027-01-01 12:30:45');
  assert.equal(iso, sqlite);
  assert.equal(ui.exports.parseTimestampMs(''), 0);
});

test('buildConversationTimeline preserves original chronological position and deduplicates across status changes', () => {
  const m1 = { id: 'm1', role: 'user', content: 'Log tea for 45', createdAt: '2027-01-01T12:00:00.000Z' };
  const a1 = {
    id: 'a1',
    operation: 'add_transaction',
    args: {},
    argsHash: 'h1',
    riskLevel: 'medium',
    summary: 'Log expense: ₹45 for Tea',
    preview: { type: 'expense', title: 'Tea', amount: 45, currency: '₹', category: 'food' },
    status: 'pending',
    expiresAt: '2027-01-01T12:10:00.000Z',
    createdAt: '2027-01-01T12:00:02.000Z',
  };
  const m2 = {
    id: 'm2',
    role: 'assistant',
    content: 'Review the card below.',
    createdAt: '2027-01-01T12:00:01.000Z',
    actionIds: ['a1'],
  };
  const m3 = {
    id: 'm3',
    role: 'user',
    content: 'Actually how much is left?',
    createdAt: '2027-01-01T12:01:00.000Z',
  };
  const m4 = {
    id: 'm4',
    role: 'assistant',
    content: 'You have 4955 left.',
    createdAt: '2027-01-01T12:01:05.000Z',
  };

  // Pending card stays anchored before later messages
  const pendingTimeline = ui.exports.buildConversationTimeline([m1, m2, m3, m4], [a1]);
  assert.deepEqual(
    pendingTimeline.map((e) => (e.kind === 'message' ? e.message.id : e.action.id)),
    ['m1', 'm2', 'a1', 'm3', 'm4']
  );

  // Status update + duplicate entry keeps exact slot and updates in place
  const confirmedA1 = { ...a1, status: 'confirmed', resolvedAt: '2027-01-01T12:05:00.000Z' };
  const resolvedTimeline = ui.exports.buildConversationTimeline([m1, m2, m3, m4], [confirmedA1, a1]);
  assert.deepEqual(
    resolvedTimeline.map((e) => (e.kind === 'message' ? e.message.id : e.action.id)),
    ['m1', 'm2', 'a1', 'm3', 'm4']
  );
  assert.equal(resolvedTimeline[2].action.status, 'confirmed');
});

test('buildConversationTimeline places unlinked voice actions chronologically and before same-second action_resolution messages', () => {
  const m1 = { id: 'v1', role: 'user', content: 'Add coffee 80', createdAt: '2027-01-01 12:00:00' };
  const a1 = {
    id: 'va1',
    operation: 'add_transaction',
    args: {},
    argsHash: 'h2',
    riskLevel: 'medium',
    summary: 'Log Coffee',
    preview: { title: 'Coffee', amount: 80, currency: '₹', category: 'food' },
    status: 'confirmed',
    expiresAt: '2027-01-01T12:10:00.000Z',
    createdAt: '2027-01-01T12:00:01.200Z',
    resolvedAt: '2027-01-01T12:00:01.500Z',
  };
  const mRes = {
    id: 'vr1',
    role: 'assistant',
    content: 'Done, logged coffee.',
    createdAt: '2027-01-01 12:00:01',
    route: 'action_resolution',
  };
  const mLater = { id: 'v2', role: 'user', content: 'Thanks!', createdAt: '2027-01-01T12:00:10.000Z' };

  const timeline = ui.exports.buildConversationTimeline([m1, mRes, mLater], [a1]);
  assert.deepEqual(
    timeline.map((e) => (e.kind === 'message' ? e.message.id : e.action.id)),
    ['v1', 'va1', 'vr1', 'v2']
  );
});

test('buildLiveVoiceTimeline keeps actions interleaved in arrival order across status changes', () => {
  const transcripts = [
    { id: 't1', role: 'user', text: 'Log lunch 120', final: true, timestamp: '2027-01-01T12:00:00.000Z', seq: 1 },
    { id: 't2', role: 'assistant', text: 'Got it, confirm?', final: true, timestamp: '2027-01-01T12:00:00.500Z', seq: 3 },
  ];
  const action = {
    id: 'la1',
    operation: 'add_transaction',
    args: {},
    argsHash: 'h3',
    riskLevel: 'medium',
    summary: 'Log Lunch',
    preview: { title: 'Lunch', amount: 120, currency: '₹', category: 'food' },
    status: 'confirmed',
    expiresAt: '2027-01-01T12:10:00.000Z',
    createdAt: '2027-01-01T12:00:00.200Z',
    resolvedAt: '2027-01-01T12:00:09.000Z',
  };
  const timeline = ui.exports.buildLiveVoiceTimeline(transcripts, [action], { la1: 2 });
  assert.deepEqual(
    timeline.map((e) => (e.kind === 'transcript' ? e.item.id : e.action.id)),
    ['t1', 'la1', 't2']
  );
});

test('ActionConfirmCard renders receipt styles for pending (lime/red), resolved expandable states, and DB emoji only', () => {
  const baseAction = {
    id: 'act-1',
    operation: 'add_transaction',
    args: {},
    argsHash: 'h',
    riskLevel: 'medium',
    summary: 'Log expense: ₹45 for Campus tea',
    preview: { type: 'expense', title: 'Campus tea', amount: 45, currency: '₹', category: 'custom_tea' },
    status: 'pending',
    expiresAt: '2027-01-01T12:10:00.000Z',
    createdAt: '2027-01-01T12:00:00.000Z',
  };

  // Standard pending action: lime confirm + DB category emoji
  const pendingHtml = ui.exports.renderActionCard({
    action: baseAction,
    resolveCategoryEmoji: (cat) => (cat === 'custom_tea' ? '🍵' : undefined),
  });
  assert.match(pendingHtml, /🍵/);
  assert.match(pendingHtml, /Campus tea/);
  assert.match(pendingHtml, /₹45/);
  assert.match(pendingHtml, /bg-bb-lime/);
  assert.match(pendingHtml, />Confirm</);
  assert.match(pendingHtml, />Cancel</);

  // Destructive pending action: red Delete button, no hardcoded emoji when resolver returns undefined
  const deleteHtml = ui.exports.renderActionCard({
    action: {
      ...baseAction,
      operation: 'delete_transaction',
      riskLevel: 'high',
      preview: { title: 'Netflix', amount: 199, currency: '₹', category: 'food' },
    },
    resolveCategoryEmoji: () => undefined,
  });
  assert.doesNotMatch(deleteHtml, /🍕/);
  assert.match(deleteHtml, /bg-bb-coral/);
  assert.match(deleteHtml, />Delete</);

  // Confirmed state: compact expandable read-only receipt with no Confirm/Cancel buttons
  const confirmedHtml = ui.exports.renderActionCard({
    action: { ...baseAction, status: 'confirmed' },
    resolveCategoryEmoji: () => '🍵',
  });
  assert.match(confirmedHtml, /Confirmed/);
  assert.match(confirmedHtml, /aria-expanded="false"/);
  assert.match(confirmedHtml, /₹45/);
  assert.doesNotMatch(confirmedHtml, />Confirm</);
  assert.doesNotMatch(confirmedHtml, />Cancel</);

  // Cancelled / Expired / Failed states
  const cancelledHtml = ui.exports.renderActionCard({ action: { ...baseAction, status: 'cancelled' } });
  assert.match(cancelledHtml, /Cancelled/);
  assert.doesNotMatch(cancelledHtml, />Confirm</);

  const expiredHtml = ui.exports.renderActionCard({ action: { ...baseAction, status: 'expired' } });
  assert.match(expiredHtml, /Expired/);
  assert.doesNotMatch(expiredHtml, />Confirm</);

  const failedHtml = ui.exports.renderActionCard({
    action: { ...baseAction, status: 'failed', result: { error: 'Insufficient balance.' } },
  });
  assert.match(failedHtml, /Failed/);
  assert.match(failedHtml, /Insufficient balance\./);
  assert.doesNotMatch(failedHtml, />Confirm</);
});
