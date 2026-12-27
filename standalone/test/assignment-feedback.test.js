import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, start, synced } from './support.js';

test('a rejected Mac assignment stays visible after the Run panel refresh', async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const reason = 'The repository has unsaved changes. Choose a clean checkout.';
  await page.addInitScript((message) => {
    window.webkit = {
      messageHandlers: {
        codingTask: {
          postMessage: async (payload) => {
            if (payload.action === 'check') {
              window.setupRequest = payload;
              return {
                protocol: 'setup-v1',
                profile: payload.profile,
                test: payload.test,
                agent: 'available',
                verification: 'missing',
                scratch: 'full',
                revision: 'a'.repeat(40),
              };
            }
            throw Error(message);
          },
        },
      },
    };
  }, reason);
  await page.goto(host.url + '/?personal');
  await page.waitForSelector('header');
  await synced(page);
  const button = (name) => page.getByRole('button', { name, exact: true }).first().click();
  await button('New task');
  await page.fill('.screen [name=title]', 'Fix input validation');
  await page.click('.screen .primary');
  await synced(page);
  if (!(await page.getByRole('button', { name: 'Run options' }).count()))
    await page
      .getByRole('button', { name: /Fix input validation/ })
      .first()
      .click();
  await page.evaluate(() => {
    db.automation = true;
    render();
  });
  await button('Run options');
  const snapshot = () => page.evaluate(async () => (await api('state')).shared.tasks);
  const before = await snapshot();
  await page.selectOption('#coding-provider', 'copilot');
  await page.selectOption('#coding-test', 'swift');
  await button('Check setup');
  await page.waitForFunction(() => !codingJob);
  assert.deepEqual(await page.evaluate(() => window.setupRequest), {
    action: 'check',
    profile: 'copilot',
    test: 'swift',
  });
  assert.match(
    await page.locator('#coding-progress').innerText(),
    /Install the selected test tool.*Temporary storage is full/
  );
  await page.selectOption('#coding-test', 'node');
  assert.doesNotMatch(await page.locator('#coding-progress').innerText(), /storage is full/);
  await button('Choose repository…');
  await page.waitForFunction(() => !codingJob);
  assert.equal(await page.locator('#toast').innerText(), reason);
  assert.deepEqual(await snapshot(), before);
  await page.evaluate(()=>{
    window.webkit.messageHandlers.codingTask.postMessage=()=>{
      codingProgress('Running private-fixture.');
      return new Promise(()=>{});
    };
  });
  await button('Choose repository…');
  await page.waitForFunction(()=>codingJob?.status==='Running private-fixture.');
  await page.reload();
  await page.waitForSelector('header');
  await synced(page);
  await page.evaluate(()=>{db.automation=true;openTask(db.tasks[0].id);switchSection('Run');});
  await page.locator('[data-coding-history] summary').click();
  const history=await page.locator('[data-coding-history]').innerText();
  assert.match(history,/Running agent.*before retrying/);
  assert.doesNotMatch(history,/private-fixture|Fix input validation/);
  assert.equal(await page.evaluate(()=>codingHistory(9999)), '');
  assert.deepEqual(await snapshot(), before);
});
