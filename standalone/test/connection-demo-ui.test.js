import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced } from './support.js';

test('demo recording requires owner approval and keeps both scenes on the chosen task', async t => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const dark of [false, true]) {
    const host = await start({ VERITAS_DEMO_RUNNER: '1' });
    t.after(() => host.close());
    const page = await browser.newPage({ viewport: { width: dark ? 320 : 1100, height: 820 } });
    await signup(page, host.url);
    await page.click('header [data-a=new]');
    await page.fill('.screen [name=title]', 'Launch walkthrough');
    await page.click('.screen .primary');
    await synced(page);
    const { workspace, id } = await page.evaluate(dark => {
      const id = task().id;
      if (isDark(db) !== dark) action('theme');
      go('settings');
      return { workspace: session.workspace, id };
    }, dark);
    await synced(page);
    await page.getByRole('button', { name: 'Access', exact: true }).click();
    const panel = page.locator('vk-callers:not([data-inbox])');
    const press = name => panel.getByRole('button', { name, exact: true }).press('Enter');
    await press('View connections');
    if (dark) {
      await press('Connect an app');
      await panel.getByRole('combobox', { name: 'Input', exact: true }).selectOption('event');
      await panel.getByLabel('Allow requests to').selectOption('demo.record');
      assert.equal(await panel.getByLabel('Event type').count(), 0);
    } else {
      await press('Browse connections');
      await panel.getByRole('searchbox').fill('demo.record');
      await press('Check local access');
      await press('Preview access');
    }
    await panel.getByText(/The app chooses a sample scene/).waitFor();
    assert.equal(await panel.locator('[name=scope]').isVisible(), false);
    assert.equal(await panel.locator('[name=mode]').isVisible(), false);
    await panel.getByLabel('App name').fill('Training planner');
    await press('Create connection');
    const code = await panel.getByLabel('Connection code').inputValue();
    await press('Done');
    await press('Resume connection');
    await panel.getByText('Training planner · active').waitFor();
    await panel.getByText('Record a demo · Task number, Revision, Scene, Theme').waitFor();
    const send = async (action, body = {}) => {
      const res = await fetch(host.url + '/api/connections/caller/v1/' + action, {
        method: 'POST',
        headers: { origin: host.url, 'content-type': 'application/json', 'x-veritas-caller': code },
        body: JSON.stringify({ workspace, ...body }),
      });
      assert.equal(res.status, 200);
      return res.json();
    };
    const { project, revision } = await send('discover');
    const fields = {
      task: String(id), revision: String(revision),
      scene: dark ? 'skills' : 'review', theme: dark ? 'dark' : 'light',
    };
    const { id: job } = await send('demo.record', { project, key: 'training', fields });
    await press('View requests');
    await press('Review request');
    await panel.getByText(/Chrome on the team server/).waitFor();
    await panel.getByText('VK-' + id + ' · Launch walkthrough').waitFor();
    await panel.getByText(dark ? 'Open Skills · Dark' : 'Send to review · Light').waitFor();
    await panel.getByText(dark ? /Open Skills in the Library/ : /Check launch pricing/).waitFor();
    await panel.getByText(dark ? /Expected result — New skill/ : /Expected result — In review/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await press('Back');
    await press('Review request');
    await press('Record demo');
    await panel.getByText(/Give the app a reason/).waitFor();
    assert.equal((await send('status', { job })).status, 'pending approval');
    await panel.getByLabel(/Reason shared/).fill('Show this example to project members.');
    await press('Record demo');
    await panel.getByText(/Recording started/).waitFor();
    await press('View requests');
    await panel.getByText('training · running').waitFor();
    assert.equal(await panel.getByText(/Recording saved/).count(), 0);
    for (let attempt = 0; attempt < 80; attempt++) {
      if ((await send('status', { job })).status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.equal((await send('status', { job })).status, 'succeeded');
    await press('Check status');
    await panel.getByText('training · Recording saved on VK-' + id).waitFor();
    assert.equal(await panel.getByText('Manage file access').count(), 0);
    await press('Open task');
    await page.waitForFunction(id => task()?.id === id, id);
    await page.close();
  }
});
