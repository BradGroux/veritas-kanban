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
  const reason =
    'The repository is a linked Git worktree. Choose a clean standalone clone at the intended commit.';
  await page.addInitScript((message) => {
    window.webkit = {
      messageHandlers: {
        codingTask: {
          postMessage: async () => {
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
  await button('Choose repository…');
  await page.waitForFunction(() => !codingJob);
  assert.equal(await page.locator('#toast').innerText(), reason);
  assert.deepEqual(await snapshot(), before);
});
