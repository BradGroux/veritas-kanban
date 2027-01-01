import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { start, launch, signup, synced } from './support.js';

test('owner shares one brief edition with a separate worker and checks the result', async t => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const dark of [false, true]) {
    const host = await start();
    t.after(() => host.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await signup(page, host.url);
    const pressPage = name => page.getByRole('button', { name, exact: true }).first().press('Enter');
    await page.click('header [data-a=new]');
    await page.fill('.screen [name=title]', 'Review pricing');
    await page.click('.screen .primary');
    await synced(page);
    await pressPage('Prepare a brief');
    const fields = {
      audience: 'Buyers', problem: 'Renewal dates vary.', promise: 'Show the next renewal.',
      exclusions: dark ? '' : 'Keep the price.', label: 'Display the date',
      proof: 'Compare the invoice.', verifier: 'Billing lead',
    };
    for (const [key, value] of Object.entries(fields))
      await page.fill('.screen [name=' + key + ']', value);
    await pressPage('Save edition');
    await synced(page);
    const { workspace, id } = await page.evaluate(dark => {
      const id = task().id;
      if (isDark(db) !== dark) action('theme');
      go('settings');
      return { workspace: session.workspace, id };
    }, dark);
    await synced(page);
    await page.setViewportSize({ width: dark ? 320 : 1100, height: 820 });
    await page.getByRole('button', { name: 'Access', exact: true }).click();
    const panel = page.locator('vk-callers:not([data-inbox])');
    const press = name => panel.getByRole('button', { name, exact: true }).press('Enter');
    const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await press('View connections');
    await press('Connect an app');
    await panel.getByLabel('App name').fill('Pricing desk');
    await panel.getByLabel('Allow requests to').selectOption('brief.review');
    await panel.getByText(/You start the worker separately/).waitFor();
    assert.equal(await panel.locator('[name=scope]').isVisible(), false);
    await press('Create connection');
    const code = await panel.getByLabel('Connection code').inputValue();
    await press('Done');
    await press('Resume connection');
    await panel.getByText('Pricing desk · active').waitFor();
    await panel.getByText('Check a brief · Task number, Revision, Brief edition').waitFor();
    const send = async (action, body = {}) => {
      const res = await fetch(host.url + '/api/connections/caller', {
        method: 'POST',
        headers: { origin: host.url, 'content-type': 'application/json', 'x-veritas-caller': code },
        body: JSON.stringify({ workspace, command: action, version: 1, ...body }),
      });
      assert.equal(res.status, 200);
      return res.json();
    };
    const { project, revision } = await send('discover');
    const { id: job } = await send('submit', {request: { action: 'brief.review', edition: '1',
      project, key: 'pricing', fields: { task: String(id), revision: String(revision), edition: '1' },
    }});
    const prefix = 'pricing · VK-' + id + ' · Edition 1 · ';
    await press('View requests');
    await panel.getByText(prefix + 'pending approval').waitFor();
    await press('Review request');
    await panel.getByText('VK-' + id + ' · Review pricing · Edition 1').waitFor();
    await panel.getByText(/Brief checker reads only/).waitFor();
    for (const value of Object.values(fields)) await panel.getByText(value || 'Missing').first().waitFor();
    await fits();
    await press('Back');
    await press('Review request');
    await press('Approve brief check');
    await panel.getByText(/Give the app a reason/).waitFor();
    assert.equal((await send('status', { job })).status, 'pending approval');
    await panel.getByLabel(/Reason shared/).fill('Check this edition only.');
    await press('Approve brief check');
    const secret = panel.getByLabel('Worker code', { exact: true });
    const workerCode = await secret.inputValue();
    assert.ok(workerCode && workerCode !== code);
    assert.equal(await secret.getAttribute('type'), 'password');
    const port = new URL(host.url).port;
    await panel.getByText('python3 brief-worker.py ' + port + ' ' + workspace).waitFor();
    await fits();
    // Keep the test code off the system clipboard.
    await secret.evaluate((field, fail) => {
      Object.defineProperty(navigator, 'clipboard', { value: { async writeText(value) {
        if (fail || field.value !== value) throw Error('Copy unavailable');
      } } });
    }, dark);
    await press('Copy code');
    await panel.getByText(dark ? 'Copy failed. Show the code and copy it by hand.' : 'Worker code copied.').waitFor();
    await press('Show code');
    await press('Hide code');
    await press('Done');
    await press('View requests');
    await panel.getByText(prefix + 'running').waitFor();
    assert.equal(await secret.count(), 0);
    const running = await send('status', { job });
    assert.equal(running.status, 'running');
    assert.ok(!JSON.stringify(running).includes(workerCode));
    const script = fileURLToPath(new URL('../../docs/v7/examples/brief-worker.py', import.meta.url));
    const proc = spawn('python3', [script, port, workspace], { stdio: ['pipe', 'ignore', 'ignore'] });
    proc.stdin.end(workerCode + '\n');
    assert.equal((await once(proc, 'close'))[0], 0);
    await press('Check status');
    const receipt = await send('status', { job });
    assert.equal(receipt.status, 'succeeded');
    assert.match(receipt.result, dark ? /^Missing: exclusions$/i : /^No missing fields$/);
    await panel.getByText(prefix + 'succeeded · ' + receipt.result).waitFor();
    assert.equal(await panel.getByText('Manage file access').count(), 0);
    await fits();
    if (dark) {
      const fresh = await send('discover');
      await send('submit', { request: {
        action: 'brief.review', edition: '1', project, key: 'earlier',
        fields: { task: String(id), revision: String(fresh.revision), edition: '1' },
      } });
      const editor = await context.newPage();
      editor.setDefaultTimeout(6000);
      await editor.goto(host.url + '/task/' + id);
      await editor.getByRole('button', { name: 'Edit brief' }).click();
      await editor.fill('.screen [name=exclusions]', 'Keep all prices.');
      await editor.getByRole('button', { name: 'Save edition' }).click();
      await synced(editor);
      await editor.close();
      await press('View requests');
      await press('Review request');
      await panel.getByText(/This edition can no longer be shared/).waitFor();
      assert.equal(await panel.getByRole('button', { name: 'Approve brief check' }).count(), 0);
      assert.doesNotMatch(await panel.innerText(), /undefined|Keep all prices/);
      await panel.getByLabel(/Reason shared/).fill('Please use the new edition.');
      await press('Return for changes');
      await panel.getByText('Returned for changes.').waitFor();
    }
    await context.close();
  }
});
