import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectPage, propose } from '../demo-plan.js';
import { start, launch, signup, synced } from './support.js';
test('inspect task review and conditional form without acting', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  await signup(page, server.url);
  await page.click('header [data-a=new]');
  await page.fill('.screen [name=title]', 'Check launch pricing');
  await page.click('.screen .primary');
  await synced(page);
  const base = {
    goal: 'Review launch pricing',
    audience: 'Project owners',
    environment: 'local',
    fixture: 'launch',
    start: 'review',
    width: 1100,
    height: 760,
  };
  const inspect = () => inspectPage(page, server.url);
  const before = await page.evaluate(() => JSON.stringify(db));
  const first = await inspect();
  const draft = propose(
    { ...base, steps: [{ control: 'Send to review', expected: 'In review' }] },
    [first]
  );
  assert.equal(draft.scenes[0].action, 'click');
  assert.equal(await page.evaluate(() => JSON.stringify(db)), before);
  await assert.rejects(inspectPage(page, 'http://127.0.0.1:1'));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Task actions').click();
  await button('Record demo').press('Enter');
  await page.getByText(/open it in the separate local studio/).waitFor();
  assert.equal(await page.locator('[data-plan=rehearse],[data-plan=record]').count(), 0);
  assert.deepEqual(errors, []);
  await page.fill('[name=goal]', 'Send a task to review');
  await page.fill('[name=audience]', 'Project owners');
  await button('Suggest steps').click();
  assert.equal(await page.inputValue('[name=expected]'), 'In review');
  assert.equal(await page.inputValue('[name=caption]'), 'Send the task to review.');
  const focusedStep = () =>
    page.locator('[data-scenes] section').evaluateAll(rows =>
      rows.findIndex(row => row.querySelector('[name=control]') === document.activeElement)
    );
  await button('Add step').press('Enter');
  assert.equal(await focusedStep(), 1);
  await button('Move up').last().press('Enter');
  assert.equal(await focusedStep(), 0);
  await button('Move down').first().press('Enter');
  assert.equal(await focusedStep(), 1);
  await button('Remove').last().press('Enter');
  assert.equal(await focusedStep(), 0);
  assert.equal(await page.locator('[name=control]').inputValue(), 'Send to review');
  const saved = page.waitForEvent('download');
  await button('Download plan').press('Enter');
  const exported = JSON.parse(await readFile(await (await saved).path(), 'utf8'));
  assert.equal(propose(exported, [first]).readyForRehearsal, true);
  assert.equal(await page.evaluate(() => JSON.stringify(db)), before);
  await page.setViewportSize({ width: 390, height: 820 });
  await assertCheckboxSpacing(page);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1100, height: 760 });

  const loadPlan = (data) =>
    page.locator('[data-load-plan]').setInputFiles({
      name: 'demo.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(data)),
    });
  await loadPlan({ ...exported, goal: 'Another plan' });
  await page.getByText(/Download your current plan first/).waitFor();
  assert.equal(await page.inputValue('[name=goal]'), 'Send a task to review');
  await button('Cancel').click();
  await button('Task actions').click();
  await button('Record demo').click();
  await loadPlan({ ...exported, session: 'invalid' });
  await page.getByText(/Choose a valid version/).waitFor();
  assert.equal(await page.inputValue('[name=goal]'), '');
  await page.evaluate(() => {
    const original = File.prototype.text;
    File.prototype.text = function () {
      File.prototype.text = original;
      return new Promise(resolve => { window.finishEarlierRead = () => resolve('invalid'); });
    };
  });
  await loadPlan(exported);
  const later = { ...exported, start: 'form', steps: [{ ...exported.steps[0], input: 'example1' }] };
  await loadPlan(later);
  await page.getByText(/Plan opened/).waitFor();
  await page.evaluate(() => window.finishEarlierRead());
  assert.match(await page.innerText('[data-plan-status]'), /Plan opened/);
  const alias = page.locator('[data-scenes] [name=input]');
  assert.ok(await alias.isVisible());
  await alias.fill('');
  assert.ok(await alias.evaluate(field => field === document.activeElement));
  await alias.fill('example1');
  const copy = page.waitForEvent('download');
  await button('Download plan').press('Enter');
  assert.deepEqual(JSON.parse(await readFile(await (await copy).path(), 'utf8')), later);
  assert.equal(await page.inputValue('[name=expected]'), 'In review');
  assert.equal(await page.inputValue('[name=control]'), 'Send to review');
  await button('Create reusable skill').click();
  assert.equal(await page.inputValue('.screen [name=title]'), 'planning-a-demo');
  assert.deepEqual(errors, []);
  const form = (show) =>
    '<label>Delivery<select required><option>Collect</option><option>Ship</option></select></label><label ' +
    (show ? '' : 'hidden') +
    '>Address<input value="not saved"></label><label>Password<input type=password value="not saved"></label><button>Next</button><button>Next</button>';
  await page.setContent(form(false));
  const closed = await inspect();
  await page.setContent(form(true));
  const open = await inspect();
  assert.deepEqual(closed.controls[0].choices, ['Collect', 'Ship']);
  assert.equal(closed.controls[0].required, true);
  assert.equal(open.controls.length, closed.controls.length + 1);
  assert.doesNotMatch(JSON.stringify(open), /Password|not saved/);
  const request = {
    ...base,
    goal: 'Request delivery',
    steps: [
      { control: 'Delivery', input: 'ship', expected: 'Address is visible' },
      { control: 'Address', input: 'office', expected: 'Address entered', recovery: true },
    ],
  };
  const ready = propose(request, [closed, open]);
  assert.equal(ready.readyForRehearsal, true);
  assert.deepEqual(
    ready.scenes.map((s) => s.action),
    ['select', 'fill']
  );
  assert.deepEqual(JSON.parse(JSON.stringify(ready)), ready);
  assert.equal(propose(request, [closed, closed]).scenes[1].problem, 'Control missing.');
  request.steps.reverse();
  request.steps.push({ control: 'Next', expected: 'Open summary' });
  assert.match(propose(request, [open, closed, open]).scenes[2].problem, /More than one/);
  assert.throws(() => propose({ ...request, password: 'unsafe' }, []));
});

async function assertCheckboxSpacing(page) {
  const rows = await page.locator('.screen label.check').evaluateAll((labels) =>
    labels.map((label) => {
      const box = label.querySelector('input').getBoundingClientRect();
      const text = label.querySelector('span').getBoundingClientRect();
      return (
        box.width === 18 &&
        text.left - box.right === 10 &&
        Math.abs(text.top + text.height / 2 - box.top - box.height / 2) < 1
      );
    })
  );
  assert.ok(rows.length && rows.every(Boolean));
}

import { studio } from '../demo-studio.js';
test('changing the starting page makes Studio inspect a fresh task before suggesting review', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const p = await studio(browser, browser);
  p.setDefaultTimeout(12000);
  await p.fill('[name=goal]', 'Send this task for review');
  await p.getByText('Test setup', { exact: true }).click();
  await p.fill('[name=start]', 'task');
  await p.locator('[data-plan=suggest]').press('Enter');
  await p.waitForSelector('[data-scenes] [name=control]');
  assert.equal(await p.evaluate(() => document.activeElement.dataset.plan), 'suggest');
  assert.equal(await p.inputValue('[data-scenes] [name=control]'), 'Send to review');
  assert.equal(await p.inputValue('[data-scenes] [name=expected]'), 'In review');
  assert.equal(await p.locator('video').count(), 0);
  assert.equal(await p.isVisible('[data-plan=record]'), false);
});

test('suggestions match whole labels in order and stop on unavailable or overlapping controls', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const colorScheme of ['light', 'dark']) {
    const p = await browser.newPage({ colorScheme });
    await p.goto(server.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate(async (dark) => {
      if (isDark(db) !== dark) action('theme');
      const planner = await import('/demo-editor.js');
      const controls = ['Save', 'Save draft', 'Draft now', 'Next', 'Unpublish'].map((name) => ({
        name,
        action: 'click',
        disabled: name === 'Unpublish',
        choices: [],
      }));
      planner.openPlanner({ start: 'project', state: { controls, width: 1100, height: 760 } });
    }, colorScheme === 'dark');
    await p.context().setOffline(true);
    const suggest = async (goal) => {
      await p.fill('[name=goal]', goal);
      await p.click('[data-plan=suggest]');
      return p
        .locator('[data-scenes] [name=control]')
        .evaluateAll((els) => els.map((x) => x.value));
    };
    assert.deepEqual(await suggest('Choose Missing to see Next'), []);
    assert.match(await p.locator('[data-plan-status]').innerText(), /missing/);
    assert.deepEqual(await suggest('Fill in Next to see Save'), []);
    assert.match(await p.locator('[data-plan-status]').innerText(), /action/);
    assert.deepEqual(await suggest('Unpublish then Next'), []);
    assert.match(await p.locator('[data-plan-status]').innerText(), /unavailable/);
    assert.deepEqual(await suggest('Save draft now'), []);
    assert.match(await p.locator('[data-plan-status]').innerText(), /one label/);
    assert.deepEqual(await suggest('Nextcloud users choose Save draft then Next then Next'), [
      'Save draft', 'Next', 'Next',
    ]);
    await p.locator('[data-scenes] [name=expected]').last().fill('Final page');
    await p.locator('[data-scenes] [name=recovery]').last().check();
    assert.deepEqual(await suggest('Save'), [
      'Save draft', 'Next', 'Next',
    ]);
    assert.equal(await p.locator('[data-scenes] [name=expected]').last().inputValue(),'Final page');
    assert.ok(await p.locator('[data-scenes] [name=recovery]').last().isChecked());
    assert.match(await p.locator('[data-plan-status]').innerText(), /existing steps/);
    await p.locator('[data-plan=remove]').last().click();
    assert.deepEqual(await p.locator('[data-scenes] [name=control]').evaluateAll(els=>els.map(e=>e.value)), [
      'Save draft',
      'Next',
    ]);
    await p.close();
  }
});
