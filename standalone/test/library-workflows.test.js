import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserFor } from './browser-fixture.js';
import { signup, start, synced } from './support.js';

test('Library saves workflow editions and reopens them from each workspace surface', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await signup(page, server.url);
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Workflows', exact: true }).click();
  await page.getByRole('button', { name: 'New workflow', exact: true }).click();
  await page.getByLabel('Workflow name').fill('Launch readiness');
  await page.getByRole('button', { name: 'Save workflow', exact: true }).click();
  await page.getByRole('heading', { name: 'Launch readiness', exact: true }).waitFor();
  await synced(page);
  await page.reload();
  await page.getByRole('heading', { name: 'Launch readiness', exact: true }).waitFor();

  for (const source of ['task', 'project', 'chat', 'automation']) {
    await page.evaluate((area) => action('libraryWorkflows:' + area), source);
    await page.getByRole('button', { name: 'Open workflow', exact: true }).click();
    assert.equal(await page.getByLabel('Workflow name').inputValue(), 'Launch readiness');
    assert.equal(await page.locator('[data-store]').count(), 0);
    await page.evaluate(() => { action('close'); action('close'); });
  }

  await page.getByRole('button', { name: 'Edit workflow' }).click();
  await page.getByLabel('Workflow name').fill('Launch readiness revised');
  await page.getByRole('button', { name: 'Save new edition' }).click();
  await page.getByRole('heading', { name: 'Launch readiness revised', exact: true }).waitFor();
  await synced(page);
  assert.deepEqual(await page.evaluate(() => db.workflows[0].editions.map(({ name, edition }) => [name, edition])),
    [['Launch readiness', 1], ['Launch readiness revised', 2]]);
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await synced(page);
  await page.evaluate(() => action('libraryWorkflows:automation'));
  await page.getByText('No workflows yet. Create one in Library.').waitFor();
  await page.evaluate(() => action('close'));
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await synced(page);
  await page.getByRole('button', { name: 'Edit workflow' }).waitFor();
});

test('Board tools draft a task in Chat and wait for the normal create step', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await signup(page, server.url);
  await page.locator('.chat-launch').click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Create a task to check the launch checklist');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Review task' }).click();
  const form = page.locator('.screen form[data-form="create:0"]');
  assert.equal(await form.locator('[name=title]').inputValue(), 'check the launch checklist');
  assert.equal(await page.evaluate(() => db.tasks.length), 0);
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await synced(page);
  assert.deepEqual(await page.evaluate(() => db.tasks.map(task => task.title)), ['check the launch checklist']);
});

test('Task Chat opens the existing coding controls when the personal Mac action is available', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.addInitScript(() => {
    window.webkit = { messageHandlers: { codingTask: { postMessage() { throw Error('Unexpected agent call'); } } } };
  });
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('header');
  await synced(page);
  await page.evaluate(() => {
    db.tasks.push({ id: 1, p: 0, title: 'Check build output', s: 0, owner: 0,
      reviewer: -1, type: 0, bin: '', checks: [], events: [], date: '', minutes: 0, desc: '', output: '' });
    commit();
    openTask(1);
  });
  await page.locator('.chat-launch').click();
  await page.getByRole('button', { name: 'Assign coding work', exact: true }).click();
  await page.getByRole('heading', { name: 'Assign coding work', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => task().id), 1);
});
