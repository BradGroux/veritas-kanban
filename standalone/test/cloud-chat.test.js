import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch } from './support.js';

test('Mac composer keeps the draft during key setup and previews the dispatched request', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    let ready = false;
    window.calls = [];
    window.webkit = {
      messageHandlers: {
        personalAgent: {
          async postMessage(message) {
            window.calls.push(message);
            if (message.action === 'configure') ready = true;
            if (message.action === 'send') return { status: 'cancelled' };
            return ready;
          },
        },
      },
    };
  });
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('.chat-launch');
  await page.evaluate(() => openPersonalAgent());
  const input = page.locator('form[data-form="chat"] textarea');
  await input.fill('What needs review?');
  await page.locator('.cloud-preview summary').click();
  const preview = page.locator('.cloud-preview pre');
  await preview.waitFor();
  const prompt = await preview.textContent();
  assert.match(prompt, /What needs review\?$/);
  await input.press('Enter');
  await page.locator('.setup-cloud').click();
  await page.locator('.setup-cloud').waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), 'What needs review?');
  assert.equal(await page.evaluate(() => calls.some((c) => c.action === 'send')), false);
  await input.press('Enter');
  await page.waitForFunction(() => calls.some((c) => c.action === 'send'));
  const request = await page.evaluate(() => calls.find((c) => c.action === 'send'));
  assert.equal(request.prompt, prompt);
  assert.ok(request.context && request.thread && prompt.startsWith(request.context));
  await page.locator('[aria-label="Close chat"]').click();
  assert.equal(await page.evaluate(() => calls.at(-1).action), 'endChat');
});
