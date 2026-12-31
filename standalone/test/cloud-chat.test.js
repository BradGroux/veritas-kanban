import { browserFor } from "./browser-fixture.js";
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './support.js';

import { starters } from '../public/pilot-skills.js';

for (const withSkill of [false, true])
test((withSkill ? 'Instructions only · ' : 'No skill · ') + 'Mac composer keeps the draft during key setup and previews the dispatched request', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage({
    colorScheme: withSkill ? 'dark' : 'light',
    viewport: { width: withSkill ? 390 : 1280, height: 820 },
  });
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
  if (withSkill) await page.evaluate((skills) => {
    db.resources = skills.map(({name, summary, body, examples, tests}) => ({ name, summary, body, examples, tests, id: crypto.randomUUID(), kind: 'Skill', sops: [], references: [] }));
  }, starters);
  await page.evaluate(() => openPersonalAgent());
  const input = page.locator('form[data-form="chat"] textarea');
  await input.fill('What needs review?');
  await page.locator('.cloud-preview summary').press('Enter');
  const preview = page.locator('.cloud-preview pre');
  await preview.waitFor();
  if (withSkill) {
    const picker = page.getByLabel('Agent skill');
    for (const s of starters) {
      await picker.selectOption({label: s.name});
      const text = await preview.textContent();
      assert.ok(text.includes(s.body));
      for (const excluded of [s.examples, s.tests, s.summary])
        assert.ok(!text.includes(excluded));
    }
  }
  const prompt = await preview.textContent();
  assert.match(prompt, /You\nWhat needs review\?$/);
  assert.doesNotMatch(prompt, /"role"|"tasks"/);
  assert.equal(await preview.evaluate(el => el.scrollWidth === el.clientWidth), true);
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

test('Chat counts all tasks and unfinished tasks independently', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('.chat-launch');
  await page.evaluate(() => openChat(false, false));
  for (const [states, total, open] of [
    [[0], '1 task', '1 open task'],
    [[0, 3], '2 tasks', '1 open task'],
    [[3], '1 task', '0 open tasks'],
    [[0, 1], '2 tasks', '2 open tasks'],
    [[], '0 tasks', '0 open tasks'],
  ]) {
    await page.evaluate((states) => {
      chatScope = 0;
      db.tasks = states.map((s, id) => ({ id, s, p: 0, title: 'Launch ' + id }));
      drawChat();
    }, states);
    assert.equal(await page.locator('.chat-sources summary').textContent(), 'Context · ' + total);
    assert.ok((await page.locator('.chat-intro p').textContent()).endsWith(' · ' + open));
  }
});
