import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { compareAgents, chooseAgent } from '../agent-comparison.js';
const file = '../docs/v7/examples/agent-comparison.json';
const load = () => JSON.parse(readFileSync(file));
test('offline comparison explains failures and cannot enable a profile', () => {
  const runs = load(),
    a = runs[0].profile;
  const native = process.env.VERITAS_TEST_CLI;
  const argv = ['compare-agents', file];
  const report = JSON.parse(execFileSync(native || process.execPath, native ? argv : ['vk.js', ...argv]));
  assert.deepEqual(report, compareAgents(runs));
  assert.equal(report[1].checks[1].passed, false);
  assert.equal(report[1].checks[1].actualCents, null);
  assert.throws(() => chooseAgent(runs, a, () => [a]), /eligible/);
});
test('require identical inputs and fixed version within each run', () => {
  for (const change of [
    { input: 'changed' },
    { input: load()[0].results[0].input + ' ' },
    { profile: { ...load()[0].profile, version: '2' } },
    { attempt: load()[1].results[1].attempt },
  ]) {
    const runs = load();
    Object.assign(runs[0].results[0], change);
    assert.throws(() => compareAgents(runs), /configuration/);
  }
});
test('selection checks eligibility again after configuration change or revocation', () => {
  const runs = load(),
    a = runs[0].profile,
    previous = { ...a };
  for (const r of runs) r.kind = 'observed';
  assert.deepEqual(
    chooseAgent(runs, a, () => [a]),
    a
  );
  assert.throws(() => chooseAgent(runs, a, () => []), /eligible/);
  for (const r of [runs[0], ...runs[0].results]) r.profile.settings = 'updated';
  assert.throws(() => chooseAgent(runs, a, () => [previous]), /eligible/);
  assert.deepEqual(
    chooseAgent(runs, a, () => [a]),
    a
  );
  runs[0].results[0].actualCents = null;
  assert.throws(() => chooseAgent(runs, a, () => [a]), /eligible/);
  runs[0].results[0].actualCents = 0;
  runs[0].results[0].output = 'wrong';
  assert.throws(() => chooseAgent(runs, a, () => [a]), /eligible/);
});

import { start, launch, synced, signup } from './support.js';
test('private comparisons in procedures, helper selection and Mac coding controls never launch work', async (t) => {
  const host = await start({ VERITAS_HARNESS_URL: 'http://127.0.0.1:1' });
  const browser = await launch();
  t.after(async () => {
    await browser.close();
    await host.close();
  });
  for (const personal of [true, false]) {
    const p = await browser.newPage({ colorScheme:personal?'dark':'light',viewport: { width: 390, height: 820 } });
    p.setDefaultTimeout(4000);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('request', (r) => {
      if (r.postData()?.includes('Fixture A')) errors.push('Sent comparison data');
    });
    if (personal) {
      await p.addInitScript(() => {
        window.webkit = {
          messageHandlers: {
            codingTask: {
              postMessage() {
                window.started = true;
              },
            },
          },
        };
      });
      await p.goto(host.url + '/?personal');
      await p.waitForSelector('header');
      await synced(p);
    } else await signup(p, host.url);
    await p.keyboard.press('n');
    await p.fill('.screen [name=title]', 'Verify launch');
    await p.click('.screen button.primary');
    await synced(p);
    await p.evaluate(() => {
      db.automation = true;
      render();
    });
    await p.locator('[data-a="taskSections"]').press('Enter');
    await p.locator('[data-a="section:Run"]').press('Enter');
    const check = async (root) => {
      await root.locator('summary').first().press('Enter');
      const upload = root.locator('input[type=file]');
      await upload.setInputFiles(file);
      await root.getByText('Fictional examples. No agent ran.').waitFor();
      const sections = root.locator('[data-comparison] section');
      const expected = compareAgents(load());
      assert.equal(await sections.count(), expected.length);
      for (const [index, run] of expected.entries()) {
        const section = sections.nth(index);
        const text = await section.textContent();
        assert.ok(text.includes(run.profile.provider + ' · Version ' + run.profile.version));
        assert.ok(text.includes('Case set ' + run.edition));
        for (const [i, check] of run.checks.entries()) {
          const item = section.locator('details').nth(i);
          await item.locator('summary').press('Enter');
          const visible = await item.innerText();
          const cost = n => n === null ? 'unknown' : (n/100).toFixed(2) + ' USD';
          for (const value of [check.passed ? 'Passed' : 'Failed', check.input,
              'Expected · ' + check.expected, 'Returned · ' + check.output,
              'Cost · ' + cost(check.actualCents), 'Estimate · ' + cost(check.estimateCents),
              check.timeMs + ' ms', 'Interventions · ' + check.interventions, check.uncertainty])
            assert.ok(visible.includes(value), value);
          await item.locator('summary').press('Enter');
        }
      }
      await root.getByText('Writing · Failed').press('Enter');
      await root.locator("details[open] > div > p").filter({hasText:/Cost · unknown/}).waitFor();
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const bad = load();
      bad[0].results[1].input = 'different';
      await upload.setInputFiles({
        name: 'bad.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(bad)),
      });
      await root.getByText(/Check the input/).waitFor();
      assert.equal(await root.locator('[data-comparison] section').count(), 0);
    };
    const picker = p.locator(personal ? '#coding-provider' : 'vk-helpers select');
    const before = await picker.inputValue();
    if (personal) await p.context().setOffline(true);
    await check(
      p.locator(
        personal
          ? '#coding-provider >> xpath=../following-sibling::vk-agent-comparison'
          : 'vk-helpers vk-agent-comparison'
      )
    );
    assert.equal(await picker.inputValue(), before);
    assert.ok(await p.evaluate(() => !window.started && !db.tasks[0].executor));
    if (!personal) {
      await p.evaluate(() => document.querySelector('vk-helpers').load());
      assert.equal(await p.locator('vk-helpers vk-agent-comparison details[open]').count(), 1);
      const state = await picker.evaluate(el => {
        const view = el.closest('vk-helpers');
        return [view.queue, view.candidates.map(c=>c.limits), view.querySelector('details[open]')?.className];
      });
      assert.equal(state[0]?.unverified, undefined, JSON.stringify(state));
      await picker.selectOption('My harness');
      const assign = p.getByRole('button', {name: 'Set task agent'});
      assert.equal(await assign.count(), 1, JSON.stringify(state));
      // A route can disappear while the user is reading a report.
      await p.evaluate(() => {
        window.originalRoutes = session.engines;
        session.engines = [];
      });
      await assign.press('Enter');
      await p.getByText('Availability changed. Check the helper before assigning.').waitFor();
      assert.ok(await p.evaluate(() => !task().executor));
      assert.equal(await assign.count(), 0);
      await p.evaluate(async () => {
        session.engines = window.originalRoutes;
        await document.querySelector('vk-helpers').load();
      });
      await picker.selectOption('My harness');
      await assign.press('Enter');
      await synced(p);
      assert.equal(await p.evaluate(() => task().executor), 'My harness');
      assert.equal(await p.evaluate(() => task().attempts?.length ?? 0), 0);
    }
    await p.evaluate(() => action('sop'));
    await p.selectOption('select[name=format]', 'agent');
    await check(p.locator('fieldset[data-format=agent] vk-agent-comparison'));
    assert.deepEqual(errors, []);
    await p.close();
  }
});
