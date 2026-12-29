import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { client } from './round-client.js';
import { independentCaller } from './local-caller.js';
import { start, launch, signup, synced, credentials } from './support.js';

test('read-only task counts require separate activation and show the saved result in both themes', async t => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const dark of [false, true]) {
    const host = await start();
    t.after(() => host.close());
    const page = await browser.newPage({ viewport: { width: dark ? 320 : 1100, height: 820 } });
    await signup(page, host.url);
    await page.click('header [data-a=new]');
    await page.fill('.screen [name=title]', 'Launch walkthrough');
    await page.click('.screen .primary');
    await synced(page);
    const { workspace } = await page.evaluate(dark => {
      if (isDark(db) !== dark) action('theme');
      go('settings');
      return { workspace: session.workspace };
    }, dark);
    await synced(page);
    await page.getByRole('button', { name: 'Access', exact: true }).click();
    const panel = page.locator('vk-callers:not([data-inbox])');
    const press = name => panel.getByRole('button', { name, exact: true }).press('Enter');
    await press('View connections');
    if (dark) {
      await press('Connect an app');
      await panel.getByRole('combobox', { name: 'Input', exact: true }).selectOption('event');
      await panel.getByLabel('Allow requests to').selectOption('project.summary');
      assert.equal(await panel.getByLabel('Event type').count(), 0);
    } else {
      await press('Browse connections');
      await panel.getByRole('searchbox').fill('project.summary');
      await press('Check local access');
      await press('Preview access');
    }
    await panel.getByText(/Share open and completed/).waitFor();
    assert.equal(await panel.locator('[name=scope]').isVisible(), false);
    assert.equal(await panel.locator('[name=mode]').isVisible(), false);
    await panel.getByLabel('App name').fill('Status reader');
    await panel.getByText(/15 minutes start when you create.*without asking again/).waitFor();
    assert.equal(await panel.getByText(/You review each request/).count(),0);
    await press('Create connection');
    const code = await panel.getByLabel('Connection code').inputValue();
    await press('Done');
    await press('Resume connection');
    await panel.getByText('Status reader · active').waitFor();
    await panel.getByText('Read task counts without further approval · Revision').waitFor();
    const send = async (action, body = {}) => {
      const res = await fetch(host.url + '/api/connections/caller/v1/' + action, {
        method: 'POST',
        headers: { origin: host.url, 'content-type': 'application/json', 'x-veritas-caller': code },
        body: JSON.stringify({ workspace, ...body }),
      });
      assert.equal(res.status, 200);
      return res.json();
    };
    const { project, revision, approval } = await send('discover');
    assert.equal(approval,false);
    const request = { project, key:'morning', fields:{revision:String(revision)} };
    const receipt = await send('project.summary',request);
    assert.equal(receipt.result,'Open 1 · Done 0');
    assert.deepEqual(await send('project.summary', request), receipt);
    await press('View requests');
    await panel.getByText('Request details', { exact: true }).press('Enter');
    const info = panel.locator('details[open] > p').filter({ hasText: receipt.id });
    assert.equal(await info.textContent(), 'Source · Status reader\nRequest attempt · ' + receipt.id);
    await panel.getByText('morning · succeeded · Open 1 · Done 0').waitFor();
    assert.equal(await panel.getByText('Manage file access').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    // Simulate a second scheduled call after the board changes.
    await page.click('header [data-a=new]');
    await page.fill('.screen [name=title]', 'Private launch budget');
    await page.click('.screen .primary');
    await synced(page);
    const latest = await send('discover');
    assert.notEqual(latest.revision, revision);
    const next = {
      project,
      key: 'next-check',
      fields: { revision: String(latest.revision) },
    };
    const updated = await send('project.summary', next);
    assert.notEqual(updated.id, receipt.id);
    assert.equal(updated.result, 'Open 2 · Done 0');
    assert.deepEqual(await send('project.summary', request), receipt);
    assert.deepEqual(await send('project.summary', next), updated);
    const history = await send('history');
    assert.deepEqual(history.receipts, [updated, receipt]);
    assert.doesNotMatch(JSON.stringify(history), /Private launch budget|Launch walkthrough/);
    await page.close();
  }
});

test('the local counter reads twice on a timer and stops on lost access', async t => {
  const host = await start();
  t.after(() => host.close());
  const member = client(host);
  await member('setup', credentials);
  const { workspace } = await member('state');
  const write = async change => {
    const { version, revision } = await member('state');
    return member('workspace', { workspace, version, revision, mutation: crypto.randomUUID(), ...change });
  };
  await write({ action: 'initialize', project: 'Launch' });
  await write({ action: 'create', title: 'Private date', project: 0 });
  const owner = (command, data) => member('connections/owner', { command, workspace, version: 1, ...data });
  const policy = {
    caller: 'Counter', project: '0', action: 'project.summary', fields: ['revision'],
    edition: '1', maxRequests: 2, maxConcurrent: 1, maxMillis: 15000, maxCents: 0,
    expires: Date.now() + 120000, approval: false,
  };
  const { code, grantId } = await owner('create', { policy });
  await owner('resume', { grantId });
  const run = (secret, ...args) => independentCaller(host, workspace, secret, 'countTwice', ...args);
  await assert.rejects(run(code, '--interval', '0'), /Set --interval/);
  await assert.rejects(run(code, '--interval', '600'), /before access expires/);
  assert.deepEqual((await owner('requests', { grantId })).entries, []);
  const script = fileURLToPath(new URL('../../docs/v7/examples/task-caller.py', import.meta.url));
  const schedule = secret => {
    const proc = spawn('python3', [script, new URL(host.url).port, workspace, 'countTwice', '--interval', '1']);
    t.after(() => { if (proc.exitCode === null) proc.kill(); });
    const exited = once(proc, 'close');
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    proc.stdin.end(secret + '\n');
    return { lines, exited };
  };
  const { lines, exited } = schedule(code);
  const first = JSON.parse((await lines.next()).value);
  assert.equal(first.result, 'Open 1 · Done 0');
  await write({ action: 'create', title: 'Private price', project: 0 });
  const second = JSON.parse((await lines.next()).value);
  assert.equal(second.result, 'Open 2 · Done 0');
  assert.notEqual(first.requestKey, second.requestKey);
  assert.ok(second.created - first.created >= 1000);
  assert.equal((await lines.next()).done, true);
  assert.equal((await exited)[0], 0);
  const history = await independentCaller(host, workspace, code, 'history');
  assert.deepEqual(history.receipts, [second, first]);
  assert.doesNotMatch(JSON.stringify(history), /Private date|Private price/);

  const other = await owner('create', { policy: { ...policy, caller: 'Second counter' } });
  await owner('resume', { grantId: other.grantId });
  const stopped = schedule(other.code);
  const initial = JSON.parse((await stopped.lines.next()).value);
  assert.equal(initial.result, second.result);
  await owner('revoke', { grantId: other.grantId });
  assert.equal((await stopped.lines.next()).done, true);
  assert.equal((await stopped.exited)[0], 1);
  assert.deepEqual((await owner('requests', { grantId: other.grantId })).entries.map(r => r.id), [initial.id]);
});
