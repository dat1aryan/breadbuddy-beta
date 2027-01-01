# BreadBuddy

BreadBuddy helps students track allowances, expenses, subscriptions and savings. AI Bro provides optional personalized chat and voice features.

## Local development

Use Node.js 24.10.0 and npm. From the repository root, run the following commands.

    npm run install:all
    npm run verify
    npm run audit:all

The installer uses all three lockfiles. Server dependency scripts are disabled to use the bundled SQLite binaries on supported platforms. Review this setting when changing native dependencies.

Copy server/.env.example to server/.env. Set JWT_SECRET to a unique random value of at least 32 characters. Generate one locally with the following command.

    node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"

Keep keys in the server environment. Gemini features require a valid key and user consent. Tests use isolated data and simulated Gemini responses.

    npm run dev

Open http://localhost:5173. The development proxy forwards API and voice requests to port 4000.

## Contributing

Run npm run verify before submitting changes. It builds the server, runs the Node test suite, lints the client and builds the client. Include regression tests for behavior changes. Run npm run audit:all to check the three dependency trees against current advisories.

For voice changes, also check microphone permission denial, mute, switching all four tones, and reconnecting on a real device. Verify that switching chats after a call keeps the selected thread active. Automated tests simulate the provider and cannot verify audio quality.

Never commit environment files, local SQLite databases, chat transcripts or real financial data.

## Browser checks

Run npm run verify first. Install desktop Google Chrome and run npx playwright install webkit. Then run npm run test:browser. The suite launches the production build on loopback port 4784 with a temporary in-memory SQLite database. It exercises Chrome desktop and an iPhone 13 WebKit profile. Leave the live flags unset for offline checks.

To exercise Gemini, configure the server key and set LIVE_AI=1 in your shell. LIVE_TONES=1 adds four personality checks and LIVE_VOICE=1 checks voice switching in Chrome with a simulated microphone. Both require LIVE_AI=1. Live runs send synthetic account data to Gemini and consume API quota. Clear the flags after testing.
