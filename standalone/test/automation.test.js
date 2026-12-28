import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advancePreview, simulate, compile } from '../public/automation.js';
const flow = {
  name: 'Review stock',
  edition: 1,
  trigger: 'task',
  steps: [
    { kind: 'condition', field: 'units', equals: 0, yes: 1, no: 5 },
    { kind: 'agent', label: 'Stock checker', field: 'title', next: 2, retries: 1 },
    { kind: 'wait', seconds: 10, next: 3 },
    { kind: 'approval', label: 'Sales lead', next: 4 },
    { kind: 'result', field: 'reply2', label: 'Plan' },
    { kind: 'result', field: 'units', label: 'Available' },
  ],
};
const sample = { title: 'Desk', units: 0, ready: true };
test('separate branches, typed data, retry delays, restart at approval and single completion', () => {
  const original = JSON.stringify([flow, sample]);
  const start = advancePreview(null, flow, sample, 'owner');
  let state = start;
  const run = (action) => (state = advancePreview(state, flow, sample, 'owner', action));
  run('fail');
  run('answer');
  run('advance');
  run('pause');
  assert.equal(state.state.status, 'paused');
  const { key, commands } = JSON.parse(JSON.stringify(state));
  state = { key, commands };
  run('resume');
  assert.equal(state.state.status, 'approval');
  assert.equal(state.state.seconds, 12);
  run('approve');
  assert.equal(state.state.result, 'Example reply from Stock checker');
  assert.equal(state.state.trace.filter((t) => t.summary.startsWith('Received')).length, 1);
  assert.throws(() => run('approve'));
  assert.equal(simulate(flow, { ...sample, units: 3 }, 'owner').result, 3);
  assert.equal(simulate(flow, sample, 'owner', ['fail', 'fail']).status, 'failed');
  assert.equal(simulate(flow, sample, 'owner', ['answer', 'advance', 'reject']).status, 'rejected');
  assert.equal(simulate(flow, sample, 'owner', ['cancel']).status, 'cancelled');
  assert.equal(JSON.stringify([flow, sample]), original);
  for (const args of [
    [flow, sample, 'reader'],
    [{ ...flow, edition: 2 }, sample, 'owner'],
    [flow, { ...sample, title: 'Chair' }, 'owner'],
  ])
    assert.throws(() => advancePreview(start, ...args, 'answer'), /changed/);
});
test('reject loops, hidden steps, mismatched types, excessive retries and missing branch values', () => {
  for (const [index, patch] of [
    [2, { next: 1 }],
    [0, { yes: 2 }],
    [0, { equals: '0' }],
    [1, { retries: 10 }],
    [0, { no: 4 }],
    [5, { field: 'reply2' }],
  ]) {
    const changed = structuredClone(flow);
    Object.assign(changed.steps[index], patch);
    assert.throws(() => compile(changed));
  }
  const slow = structuredClone(flow);
  slow.steps[2].seconds = 3600;
  assert.equal(simulate(slow, sample, 'owner', ['fail', 'answer', 'advance']).status, 'expired');
});

import { start, launch, signup, synced } from './support.js';
import { readFile } from 'node:fs/promises';
test('workflow preview retains a paused decision in a new page without writing project data or contacting a provider', async (t) => {
  const host = await start();
  t.after(() => host.close());
  const b = await launch();
  t.after(() => b.close());
  for (const personal of [true, false]) {
    const p = await b.newPage({
      colorScheme: personal ? 'dark' : 'light',
      viewport: { width: personal ? 320 : 1280, height: 850 },
    });
    p.setDefaultTimeout(3200);
    const errors = [],
      requests = [];
    p.on('pageerror', (e) => errors.push(e.message));
    if (personal) {
      await p.goto(host.url + '/?personal');
      await p.waitForSelector('header');
    } else await signup(p, host.url);
    await synced(p);
    const open = async () => {
      await p.evaluate(() => go('settings', 3));
      await p.locator('[data-a=automationEditor]').press('Enter');
      await p.locator('[data-steps]').waitFor();
    };
    const press = (name) => p.getByRole('button', { name, exact: true }).first().press('Enter');
    const before = await p.evaluate(() => JSON.stringify(db.tasks));
    p.on('request', (req) => {
      if (!req.url().startsWith(host.url) || req.url().includes('/connections/'))
        requests.push(req.url());
    });
    await open();
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.ok(
      await p
        .locator('[data-ready]')
        .evaluate((input) => input.getBoundingClientRect().width === 18)
    );
    await press('List');
    await p.locator('[data-steps] summary').first().press('Enter');
    await p.locator('[data-k=no]').first().selectOption('2');
    await press('Preview workflow');
    await p.getByText(/needs a value from every/).waitFor();
    await p.reload();
    await p.waitForSelector('header');
    await synced(p);
    await open();
    await p.locator('[data-steps] summary').first().press('Enter');
    assert.equal(await p.locator('[data-k=no]').first().inputValue(), '2');
    await p.locator('[data-k=no]').first().selectOption('4');
    await press('Map');
    await press('Preview workflow');
    await press('Use example reply');
    await press('Pause');
    await p.reload();
    await p.waitForSelector('header');
    await synced(p);
    await open();
    await press('Resume');
    await press('Simulate approval');
    await p.getByText(/Simulation · complete/).waitFor();
    assert.equal(
      await p.locator('[data-report]').getByText('2. Received an example reply').count(),
      1
    );
    await p.locator('[data-ready]').uncheck();
    await press('Preview workflow');
    await p.getByText('5. Incomplete request · Review launch pricing').waitFor();
    const download = p.waitForEvent('download');
    await press('Download workflow');
    const file = await readFile(await (await download).path(), 'utf8');
    assert.doesNotMatch(file, /Review launch pricing/);
    compile(JSON.parse(file));
    assert.equal(await p.evaluate(() => JSON.stringify(db.tasks)), before);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
    await p.close();
  }
});
