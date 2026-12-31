const { buildSync } = require('../client/node_modules/esbuild');

// Bundle the real browser modules in memory, with only platform I/O stubbed.
const code = buildSync({
  stdin: {
    contents: `
  export * from './repositories/sync';
  export * from './lib/onboardingEngine';
  export * from './lib/achievementEngine';
  export * from './lib/savingsEngine';
  export * from './engines/progressionEngine';
  export * from './engines/levelEngine';
  export * from './lib/profileEngine';
  export * from './features/chill/doodleDocument';
  export * from './lib/financeEngine';
  export * from './lib/subscriptionEngine';
  export * from './lib/aiBroEngine';
  export * from './utils/validationUtils';
  export * from './utils/dateUtils';
  export * from './utils/excelExport';
`,
    resolveDir: require('node:path').resolve('client/src'),
  },
  write: false,
  platform: 'node',
  bundle: true,
  external: ['xlsx-js-style'],
  define: { 'import.meta.env': '{}' },
}).outputFiles[0].text;
const client = { exports: {} };
new Function('module', 'exports', 'require', code)(
  client,
  client.exports,
  require('node:module').createRequire(require.resolve('../client/package.json')),
);
module.exports = client.exports;
