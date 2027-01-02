import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { test } from 'node:test';
import { browserFor } from '../../standalone/test/browser-fixture.js';
import { credentials, saveKey, signup, synced, watchPage } from '../../standalone/test/support.js';
import { expect, privateKey, workspaceFixture } from './identity-support.mjs';

const title = 'Fictional release handoff';
const manualSteps = [
  ['Approve delivery', 'Reviewed the handoff.'],
  ['Confirm destination', 'Keep the previous edition.'],
  ['Outcome unknown', 'Check the local example before retrying.'],
  ['Record delivery', 'Recorded the outcome after checking.'],
  ['Verify delivery', 'Checked the delivered edition.'],
  ['Report problem', 'Fictional internal incident notes.'],
  ['Record response', 'Recorded the internal response.'],
  ['Record correction or rollback', 'Recorded the correction.'],
  ['Verify recovery', 'Confirmed the recovered edition.'],
];

const button = (page, name) => page.getByRole('button', { name, exact: true }).first();
const state = page => page.evaluate(() => api('state'));

async function publishReference(page) {
  await page.evaluate(title => {
    db.tasks.push({ id: 1, title, desc: '', owner: -1, reviewer: -1, minutes: 0,
      type: 0, date: '', bin: '', p: 0, s: 3, events: [], checks: [], output: 'Fictional public handoff notes.' });
    commit();
    openTask(1);
    switchSection('Results');
  }, title);
  await synced(page);
  const submit = async () => {
    await page.locator('dialog .primary').press('Enter');
    await synced(page);
    await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  };
  // Exercise the same review, interruption and correction controls as the
  // retained browser delivery test. The recorded outcomes are fictional.
  await button(page, 'Prepare delivery').press('Enter');
  await page.locator('dialog [name=target]').fill('Fictional readers');
  await page.locator('dialog [name=channel]').fill('Fictional handoff');
  await page.locator('dialog [name=summary]').fill(title);
  await submit();
  const delivery = page.locator('details[data-delivery]');
  const expand = async () => {
    if (!await delivery.evaluate(el => el.open)) await delivery.locator('summary').first().press('Enter');
  };
  for (const [label, note] of manualSteps) {
    await expand();
    await button(page, label).press('Enter');
    await page.locator('dialog [name=note]').fill(note);
    const version = page.locator('dialog [name=version]');
    if (await version.count()) await version.fill('v1');
    if (label === 'Confirm destination') await page.locator('dialog input[type=checkbox]').check();
    if (label === 'Report problem') await page.locator('dialog [name=task]').selectOption('create');
    await submit();
  }
  await expand();
  await button(page, 'Draft Library reference').press('Enter');
  await page.locator('.screen [name=body]').waitFor();
  assert.match(await page.locator('.screen [name=body]').inputValue(), /^Source · VK-1 → Results/);
  await page.locator('.screen [name=sops][value="0"]').check();
  await button(page, 'Save reference').press('Enter');
  await synced(page);
}

async function followReference(page, reference, deliveryId) {
  await page.evaluate(() => go('library', 1));
  await button(page, 'Read SOP').press('Enter');
  await button(page, reference.name).press('Enter');
  await button(page, 'Open VK-1 results').press('Enter');
  const delivery = page.locator('details[data-delivery][open]');
  await delivery.waitFor();
  assert.equal(await page.evaluate(() => task().id), 1);
  assert.equal(await delivery.getAttribute('data-delivery'), deliveryId);
  assert.match(await delivery.innerText(), /Recovery verified/);
}

async function operator(fixture, ...args) {
  const result = await fixture.invoke('operator', args).done;
  assert.equal(result.code, 0, `Native operator ${args[0]} must succeed.`);
  return result.body;
}

test('Native shared backup and restore preserves Library Reference provenance', async (t) => {
  const binary = process.env.VERITAS_TEST_NATIVE;
  assert.ok(binary && isAbsolute(binary), 'Choose an absolute path to the native host.');
  const root = await mkdtemp(join(tmpdir(), 'vk-library-restore-'));
  let source, restore;
  t.after(async () => {
    try { await Promise.all([source?.stop(), restore?.stop()]); }
    finally { await rm(root, { recursive: true, force: true }); }
  });
  source = await workspaceFixture(root, 'library-source', binary);
  restore = await workspaceFixture(root, 'library-restore', binary);
  const browser = await browserFor(t);
  const outside = [];
  async function pageFor(origin) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, colorScheme: 'dark' });
    watchPage(t, page);
    await page.context().route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      outside.push(url.origin);
      return route.abort();
    });
    return page;
  }

  await source.start({ teamMode: false });
  const original = await pageFor(source.origin);
  const oldRecovery = await signup(original, source.origin);
  await publishReference(original);
  const before = await state(original);
  assert.equal(before.shared.resources.length, 1);
  const [reference] = before.shared.resources;
  const [firstDelivery] = before.shared.deliveries;
  assert.deepEqual(reference.sops, [0]);
  assert.doesNotMatch(reference.body, /internal incident notes|internal response/i);
  assert.equal(before.shared.deliveries.at(-1).kind, 'recovered');
  await followReference(original, reference, firstDelivery.id);
  await original.close();
  await source.stop();

  const archive = join(root, 'library.vknative');
  const backup = await operator(source, 'backup', archive);
  assert.deepEqual(await operator(restore, 'verify', archive), backup);
  const restored = await operator(restore, 'restore', archive, restore.dir);
  assert.equal(restored.locked, 1);
  assert.equal(restored.owner, credentials.username);
  assert.equal(restored.revision, before.revision);
  const reset = await operator(restore, 'reset', restored.owner);
  const code = await privateKey(restore, reset.keyFile);
  await restore.start({ teamMode: false });
  const probe = restore.client();
  expect(await probe.call('login', credentials, { remote: false }), 403, 'Old password must fail');
  expect(await probe.call('recover', { ...credentials, code: oldRecovery }, { remote: false }), 403, 'Old recovery key must fail');

  const copy = await pageFor(restore.origin);
  await copy.goto(restore.origin);
  await button(copy, 'Forgot password?').press('Enter');
  const password = 'Other fictional fixture passphrase 58';
  await copy.getByLabel('Username').fill(credentials.username);
  await copy.getByLabel('Recovery key').fill(code);
  await copy.getByLabel('New password').fill(password);
  await copy.getByLabel('Confirm password').fill(password);
  await button(copy, 'Reset password').press('Enter');
  await copy.waitForSelector('[data-save-key] code');
  await saveKey(copy);
  await copy.waitForSelector('header');
  await synced(copy);
  const after = await state(copy);
  assert.equal(after.workspace, before.workspace);
  assert.equal(after.accounts[after.slot].id, before.accounts[before.slot].id);
  for (const collection of ['resources', 'deliveries', 'sops', 'tasks']) {
    assert.deepEqual(after.shared[collection], before.shared[collection], collection);
  }
  await followReference(copy, reference, firstDelivery.id);

  // Archive the source in the restored copy. The Reference remains readable
  // and its stale source can no longer be opened.
  await copy.evaluate(() => action('archive'));
  await synced(copy);
  const archived = await state(copy);
  assert.equal(archived.shared.tasks.find(row => row.id === 1).bin, 'archive');
  await copy.evaluate(() => go('library', 4));
  await button(copy, 'Read reference').press('Enter');
  assert.equal(await button(copy, 'Open VK-1 results').count(), 0);
  await copy.getByRole('heading', { name: reference.name, exact: true }).waitFor();
  await copy.close();
  await restore.stop();

  // The restored copy has separate storage. The source produces the original
  // archive digest after the restored copy is changed.
  const independent = await operator(source, 'backup', join(root, 'source-after.vknative'));
  assert.equal(independent.sha256, backup.sha256);
  assert.deepEqual(outside, []);
});
