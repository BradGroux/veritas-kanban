import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced } from './support.js';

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
    await panel.getByText(/without asking again/).waitFor();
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
