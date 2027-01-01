const { chromium, webkit, devices } = require('playwright');
const assert = require('node:assert/strict');
const baseURL = 'http://127.0.0.1:4784';
async function run(mobile) {
  const browser = await (mobile ? webkit : chromium).launch(
    mobile
      ? {}
      : {
          channel: 'chrome',
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            ...(process.env.VOICE_FIXTURE ? ['--use-file-for-fake-audio-capture=' + process.env.VOICE_FIXTURE + '%noloop'] : []),
          ],
        },
  );
  const page = await browser.newPage({
    baseURL,
    ...(mobile
      ? devices['iPhone 13']
      : { viewport: { width: 1440, height: 900 } }),
  });
  page.setDefaultTimeout(6500);
  const errors = [];
  const downloaded = [];
  page.on('request', (request) => downloaded.push(request.url()));
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const email = crypto.randomUUID() + '@example.org',
      password = crypto.randomUUID();
    const response = await page.request.post('/api/auth/signup', {
      data: {
        name: 'Student',
        email,
        password,
        monthlyAllowance: 5000,
        isOnboarded: true,
      },
    });
    const { token, user } = await response.json();
    const key = 'breadbuddy_cycle_start_' + user.id;
    const seed = await page.request.post('/api/kv/sync', {
      headers: { authorization: 'Bearer ' + token },
      data: { data: { [key]: new Date(Date.now()-31*86400000).toISOString() }, revisions:{[key]:null} },
    });
    assert.ok(seed.ok());
    assert.ok(token);
    await page.goto('/');
    await page.getByText(/Founded by Aryan/).waitFor();
    assert.ok(
      !downloaded.some((url) =>
        /excelExport-|AIBro-|SpendingBreakdown-/.test(url),
      ),
    );
    await page.goto('/login');
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('button[type=submit]').click();
    await page.waitForURL('**/dashboard*');
    await page.goto('/dashboard?tab=' + (mobile ? 'goals' : 'transactions'));
    await page.getByText('Your new budget cycle').waitFor();
    const radios = page.getByRole('radio');
    assert.equal(await radios.count(),3);
    assert.ok(await radios.first().isChecked());
    if (mobile) await radios.nth(1).check();
    await page.getByText('Confirm opening balance').click();
    await page.getByText('Start my journey', { exact: true }).first().click();
    const accountSummary = await page.request.get('/api/expenses/summary', {headers:{authorization:'Bearer '+token}});
    assert.equal((await accountSummary.json()).remaining, mobile ? 10000 : 5000);
    for (const tab of ['transactions', 'goals', 'chill', 'settings', 'aibro']) {
      await page.goto('/dashboard?tab=' + tab);
      await page
        .getByText(
          /add record|active goals|turbo spin|download spending history|chat room/i,
        )
        .first()
        .waitFor();
      if (tab === 'transactions') {
        await page
          .getByRole('button', { name: /add record/i })
          .first()
          .click();
        await page.getByPlaceholder('0', { exact: true }).fill('215');
        await page.getByPlaceholder(/Swiggy/).fill('Campus lunch');
        await page.getByRole('button', { name: /^save$/i }).click();
        await page.getByText('Campus lunch', { exact: true }).first().waitFor();
        await page.reload();
        await page.getByText('Campus lunch', { exact: true }).first().waitFor();
      }
      if (tab === 'settings') {
        assert.ok(!downloaded.some((url) => url.includes('excelExport-')));
        const download = page.waitForEvent('download');
        await page.getByText('Download Spending History').click();
        assert.match((await download).suggestedFilename(), /xlsx$/);
      }
      if (tab === 'aibro' && process.env.LIVE_AI === '1') {
        const consent = await page.request.patch('/api/ai/settings', {
          headers: { authorization: 'Bearer ' + token },
          data: { consentAccepted: true, voiceEnabled: true },
        });
        assert.ok(consent.ok());
        await page.reload();
        await page
          .getByPlaceholder(/Ask AI Bro/)
          .fill('Who founded BreadBuddy?');
        await page.getByLabel('Send message').click();
        await page
          .getByText(/Aryan Pankaj Kumar/)
          .first()
          .waitFor({ timeout: 30000 });
        if (process.env.LIVE_COPY === '1') {
          const cards = page.getByTestId('financial-insights');
          await cards.waitFor({ timeout:30000 });
          const count = await cards.locator(':scope > div').count();
          assert.ok(count > 0 && count <= 3);
          const headline = page.getByTestId('budget-headline');
          assert.doesNotMatch(await headline.innerText(), /…|\.\.\./);
          const fits = await headline.evaluate(el => el.scrollWidth <= el.clientWidth &&
            el.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight)) + 1);
          assert.ok(fits, 'Budget headline should fit on one line');
          console.log(mobile ? 'mobile' : 'desktop', 'financial insights', count, await headline.innerText());
        }
        // Wait for the stream to finish and the server to persist the reply.
        await page.waitForFunction(() => !document.querySelector('[aria-label="Chat history"]')?.disabled);
        await page.reload();
        await page
          .getByText(/Aryan Pankaj Kumar/)
          .first()
          .waitFor();
        await page.getByRole('button', { name: /new chat/i }).click();
        await page.getByRole('button', { name: /chat history/i }).click();
        await page.getByTestId('history-thread').first().click();
        await page
          .getByText(/Aryan Pankaj Kumar/)
          .first()
          .waitFor();
        if (!mobile && process.env.LIVE_TONES === '1') {
          for (const personality of [
            'bestie',
            'professional',
            'coach',
            'calm',
          ]) {
            const turn = await page.request.post('/api/ai/chat', {
              headers: { authorization: 'Bearer ' + token },
              data: {
                personality,
                message:
                  'Who founded BreadBuddy? Tell me my monthly allowance too, in one sentence.',
              },
            });
            assert.ok(turn.ok());
            const reply = await turn.json();
            assert.equal(reply.fallbackUsed, false);
            assert.match(reply.message.content, /Aryan Pankaj Kumar/i);
            assert.match(reply.message.content, /5,?000/);
            console.log('Live tone passed', personality);
          }
        }
        if (mobile) {
          await page
            .getByPlaceholder(/Ask AI Bro/)
            .fill('Add a 45 INR expense for Campus tea today under Food.');
          await page.getByLabel('Send message').click();
          await page
            .getByRole('button', { name: /^confirm$/i })
            .click({ timeout: 30000 });
          await page.getByText('Confirmed', { exact: true }).first().waitFor();
          await page.goto('/dashboard?tab=transactions');
          await page
            .getByText(/Campus tea/i)
            .first()
            .waitFor();
        }
        if (!mobile && process.env.LIVE_VOICE === '1') {
          const ready = [];
          page.on('websocket', (socket) =>
            socket.on('framereceived', ({ payload }) => {
              const frame = JSON.parse(payload);
              if (frame.type === 'ready') ready.push(frame);
              if (['ready', 'error'].includes(frame.type))
                console.log(
                  frame.type,
                  frame.personality,
                  frame.voice,
                  frame.code,
                );
            }),
          );
          await page.getByLabel('Start Live Voice Call with AI Bro').click();
          await page.getByLabel('Switch live voice').waitFor();
          assert.doesNotMatch(await page.locator('body').innerText(), /Puck|Fenrir|Charon|Vindemiatrix/);
          for (const tone of ['bestie', 'coach', 'professional', 'calm']) {
            const selector = page.getByLabel('Switch live voice');
            if (tone !== 'bestie' && !(tone === 'coach' && process.env.VOICE_FIXTURE))
              await selector.selectOption(tone);
            await page.waitForFunction(
              (t) => {
                const control = document.querySelector(
                  '[aria-label="Switch live voice"]',
                );
                return control && !control.disabled && control.value === t;
              },
              tone,
              { timeout: 18000 },
            );
            assert.equal(ready.at(-1).personality, tone);
            assert.equal(ready.at(-1).conversationId, ready[0].conversationId);
          }
          await page.getByRole('button', { name: 'End Call' }).click();
          await page
            .getByLabel('Switch live voice')
            .waitFor({ state: 'hidden' });
        }
      }
      const result = await page.evaluate(() => [
        document.body.innerText.slice(-65),
        document.documentElement.scrollWidth - innerWidth,
      ]);
      console.log(
        mobile ? 'WebKit mobile' : 'Chrome desktop',
        tab,
        'overflow',
        result[1],
      );
      assert.equal(result[1], 0);
    }
    assert.deepEqual(errors, []);
  } catch (e) {
    console.log(
      mobile,
      e.stack.slice(0, 400),
      page.url(),
      (await page.locator('body').innerText()).slice(-340),
      errors,
    );
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
const { spawn } = require('node:child_process');
const server = spawn(process.execPath, ['dist/index.js'], {
  cwd: 'server',
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    BREADBUDDY_PORT: '4784',
    NODE_ENV: 'production',
    JWT_SECRET: crypto.randomUUID(),
    CORS_ORIGIN: baseURL,
    DATABASE_PATH: ':memory:',
    ...(process.env.LIVE_AI === '1'
      ? {}
      : { GEMINI_API_KEY: '', GEMINI_API_KEYS: '' }),
  },
});
server.stderr.pipe(process.stderr);
server.once('exit', (code) => {
  if (code) process.exitCode = 1;
});
server.stdout.on('data', function ready(chunk) {
  if (!chunk.toString().includes('BreadBuddy listening')) return;
  server.stdout.off('data', ready);
  Promise.all([run(false), run(true)]).finally(() => server.kill());
});
