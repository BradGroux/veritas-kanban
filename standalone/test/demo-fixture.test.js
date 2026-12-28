import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, appendFile, symlink, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { testApp } from '../demo-fixture.js';
import { createRunner } from '../demo-runner.js';
import { studio } from '../demo-studio.js';

async function sample(t) {
  const dir = await mkdtemp(join(tmpdir(), 'demo-form-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(new URL('../examples/request/', import.meta.url), dir, { recursive: true });
  return {
    dir,
    path: join(dir, 'app.json'),
    plan: JSON.parse(await readFile(join(dir, 'plan.json'))),
  };
}
test('only explicitly named fictional files are available', async (t) => {
  const { dir, path } = await sample(t);
  const data = JSON.parse(await readFile(path));
  assert.deepEqual([...(await testApp(path)).files.keys()], ['/request.html']);
  await symlink('request.html', join(dir, 'copy.html'));
  for (const change of [
    { fictional: false },
    { files: ['request.html', '../outside.js'] },
    { files: ['request.html', 'copy.html'] },
    { files: ['request.html', 'request.html'] },
    { entry: 'missing.html' },
  ]) {
    await writeFile(path, JSON.stringify({ ...data, ...change }));
    await assert.rejects(testApp(path));
  }
});
test('inspect before interaction, reveal the address, then stop on a changed form', async (t) => {
  const { dir, path, plan } = await sample(t);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const runner = createRunner(browser, () =>
    testApp(path, { method: 'Delivery', address: '12 Example Lane' })
  );
  const { goal, audience, version, steps, ...setup } = plan;
  const state = await runner.inspect(setup);
  assert.deepEqual(
    state.controls.map((c) => c.name),
    ['Delivery method', 'Place request']
  );
  assert.equal(state.controls[0].required, true);
  assert.ok(state.controls[0].choices.includes('Delivery'));
  const page = await studio(browser, browser, dir, path);
  await page.fill(
    '[name=goal]',
    'Select Delivery method to see Delivery address, then fill in Delivery address to see 12 Example Lane, then choose Place request to see Request saved'
  );
  await page.click('[data-plan=suggest]');
  await page.waitForSelector('[data-scenes] [name=control]');
  assert.equal(await page.inputValue('[data-scenes] [name=control]'), 'Delivery method');
  assert.equal(await page.inputValue('[data-scenes] [name=caption]'), 'Select Delivery method.');
  assert.equal(await page.inputValue('[data-scenes] [name=input]'), 'example1');
  const proposed = await page.locator('[data-scenes] section').evaluateAll((rows) =>
    rows.map((row) => {
      const value = (name) => row.querySelector('[name=' + name + ']').value;
      return {
        control: value('control'),
        caption: value('caption'),
        expected: value('expected'),
        ...(value('input') ? { input: value('input') } : {}),
      };
    })
  );
  assert.deepEqual(
    proposed.map((s) => s.expected),
    plan.steps.map((s) => s.expected)
  );
  assert.deepEqual(
    proposed.map((s) => s.control),
    plan.steps.map((s) => s.control)
  );
  assert.match(await page.locator('[data-plan-status]').innerText(), /missing/);
  await page.close();
  const fromGoal = createRunner(browser, () =>
    testApp(path, { example1: 'Delivery', example2: '12 Example Lane' })
  );
  assert.equal((await fromGoal.rehearse({ ...plan, steps: proposed })).steps, 3);
  assert.equal((await runner.rehearse(plan)).steps, 3);
  await appendFile(join(dir, 'request.html'), '<!-- changed -->');
  await assert.rejects(runner.record(plan), /revision/);
});

test('repair both a renamed control and a changed outcome from a fresh start', async (t) => {
  const { dir, path, plan } = await sample(t);
  const file = join(dir, 'request.html');
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const runner = createRunner(browser, () =>
    testApp(path, { method: 'Delivery', address: '12 Example Lane' })
  );
  const rehearse = () => runner.rehearse(plan, { timeout: 1000 });
  assert.equal((await rehearse()).steps, 3);
  await writeFile(file, (await readFile(file, 'utf8')).replace('Place request', 'Send request'));
  await assert.rejects(rehearse(), /Step 3.*Control missing.*Send request/);
  await assert.rejects(runner.record(plan), /Rehearse again/);
  plan.steps[2].control = 'Send request';
  assert.equal((await rehearse()).steps, 3);
  await writeFile(
    file,
    (await readFile(file, 'utf8')).replace('Request saved', 'Request received')
  );
  await assert.rejects(rehearse(), /Step 3.*expected result did not appear.*Request saved/i);
  await assert.rejects(runner.record(plan), /Rehearse again/);
  plan.steps[2].expected = 'Request received';
  assert.equal((await rehearse()).steps, 3);
});
