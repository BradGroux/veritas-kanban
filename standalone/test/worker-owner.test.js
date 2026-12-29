import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { start, launch, signup } from './support.js';

test('local owner chooses each checklist worker, checks the packet and revokes access', async (t) => {
  const host = await start({
    VERITAS_CHECKLIST_PY: fileURLToPath(
      new URL('../../docs/v7/examples/open_items.py', import.meta.url)
    ),
  });
  const browser = await launch();
  t.after(async () => {
    await browser.close();
    await host.close();
  });
  const p = await browser.newPage({ viewport: { width: 390, height: 820 } });
  p.setDefaultTimeout(4000);
  const errors = [];
  p.on('pageerror', (error) => errors.push(error.message));
  await signup(p, host.url);
  const panel = p.locator('vk-callers');
  const press = (name) => panel.getByRole('button', { name, exact: true }).first().press('Enter');
  const text = '- [ ] Check price in Québec\n- [x] Compare shipping costs';
  for (const dark of [false, true]) {
    const worker = dark ? 'Checklist reader' : 'Open items';
    await p.evaluate((dark) => {
      if (isDark(db) !== dark) action('theme');
      go('settings');
    }, dark);
    await p.getByRole('button', { name: 'Access', exact: true }).click();
    await press('View connections');
    await press('Add checklist worker');
    await panel.locator('[name=worker]').selectOption(worker);
    await press('Add paused worker');
    await press('Resume connection');
    await press('Check a list');
    await panel.locator('textarea').fill(text);
    await press('Preview checklist');
    await panel.getByText(/16000 bytes/).waitFor();
    await panel.locator('textarea').fill(text + '!');
    assert.equal(await panel.getByText('Run checklist').count(), 0);
    await panel.locator('textarea').fill(text);
    await press('Preview checklist');
    await press('Run checklist');
    await panel
      .getByText('Checklist complete.', { exact: true })
      .waitFor()
      .catch(async (e) => {
        throw Error(await panel.innerText(), { cause: e });
      });
    await panel.getByText('- [ ] Check price in Québec', { exact: true }).waitFor();
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const receipt = await panel.getByText(/^Receipt .* · succeeded$/).innerText();
    const id = receipt.slice('Receipt '.length, -' · succeeded'.length);
    assert.ok(id);
    await press('Back to connections');
    // The old connection buttons stay in the DOM, disabled, until the list returns.
    await panel.getByRole('button', { name: 'Back to connections' }).waitFor({ state: 'detached' });
    const active = panel.locator('section.section').filter({
      has: p.getByRole('heading', { name: worker + ' · active', exact: true }),
    });
    await active.getByRole('button', { name: 'View requests' }).press('Enter');
    await active.getByText(/· succeeded/).waitFor();
    await active.getByText('Request details', { exact: true }).press('Enter');
    assert.equal(await active.locator('details[open] p').innerText(),
      'Source · ' + worker + '\nRequest attempt · ' + id);
    assert.equal(await panel.getByText('Replace code').count(), 0);
    const blocked = await p.evaluate(async (text) => {
      const send = (command, extra = {}) =>
        api('connections/owner', { workspace: session.workspace, version: 1, command, ...extra });
      const { grantId } = (await send('list')).entries[0];
      const input = { action: 'checklist.open', text };
      const attempt = async (f) => {
        try {
          await f();
          return false;
        } catch {
          return true;
        }
      };
      const { id } = await send('previewWorker', { grantId, input });
      await send('pause', { grantId });
      await send('resume', { grantId });
      const stale = await attempt(() => send('runWorker', { grantId, input, id }));
      const preview = await send('previewWorker', { grantId, input });
      const edited = await attempt(() =>
        send('runWorker', { grantId, input: { ...input, text: text + '!' }, id: preview.id })
      );
      return [
        stale,
        edited,
        await attempt(() => send('rotate', { grantId })),
        (await send('requests', { grantId })).entries.length,
      ];
    }, text);
    assert.deepEqual(blocked, [true, true, true, 1]);
    await press('Revoke access');
    await panel.getByText(worker + ' · revoked', { exact: true }).waitFor();
    await p.reload();
    await p.waitForSelector('header');
  }
  assert.deepEqual(errors, []);
});
