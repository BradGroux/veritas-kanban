import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { backupWorkspace, verifyWorkspaceBackup } from '../store.js';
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
  await page.getByText("Archive (1)", { exact: true }).click();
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

test('Chat applies a confirmed task rename through the workspace task API', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await signup(page, server.url);
  await page.evaluate(() => {
    db.tasks.push({ id: 1, p: 0, title: 'Check launch', s: 0, owner: 0,
      reviewer: -1, type: 0, bin: '', checks: [], events: [], date: '', minutes: 0, desc: '', output: '' });
    commit();
    openTask(1);
  });
  await synced(page);
  await page.locator('.chat-launch').click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Rename this task to Verify launch checklist');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Review title change', exact: true }).click();
  assert.equal(await page.evaluate(() => task().title), 'Check launch');
  await page.getByRole('button', { name: 'Apply title change', exact: true }).click();
  await page.waitForFunction(() => task()?.title === 'Verify launch checklist');
  await page.reload();
  await page.waitForSelector('header');
  await page.waitForFunction(() => db?.tasks.some(task => task.title === 'Verify launch checklist'));
});

test('A saved workflow runs from the Automation picker and keeps a server receipt', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await signup(page, server.url);
  await page.evaluate(() => {
    db.workflows = [{ id: crypto.randomUUID(), archived: false, editions: [{
      name: 'Check rollout', trigger: 'manual', edition: 1,
      steps: [{ kind: 'result', label: 'Ready', field: 'title' }],
    }] }];
    commit();
    go('settings', 3);
  });
  await synced(page);
  await page.getByRole('button', { name: 'Library workflows', exact: true }).click();
  await page.getByRole('button', { name: 'Open workflow', exact: true }).click();
  await page.getByRole('button', { name: 'Preview workflow', exact: true }).click();
  await page.getByRole('button', { name: 'Run now', exact: true }).click();
  await page.getByText('Check rollout · Edition 1 · complete', { exact: true }).waitFor();
  await page.evaluate(() => { action('close'); action('close'); });
  await page.reload();
  await page.waitForSelector('header');
  await page.evaluate(() => go('settings', 3));
  await page.getByRole('button', { name: 'Library workflows', exact: true }).click();
  await page.getByRole('button', { name: 'Open workflow', exact: true }).click();
  await page.getByText('Check rollout · Edition 1 · complete', { exact: true }).waitFor();
  const backup = join(server.dir, 'workflow-verification.json');
  backupWorkspace(server.dir, backup);
  assert.equal(verifyWorkspaceBackup(backup).inventory.workflowRuns, 1);
  const workflowId = await page.evaluate(() => db.workflows[0].id);
  await page.goto(server.url + '/#library/workflows/' + workflowId);
  await page.getByText('Check rollout · Edition 1 · complete', { exact: true }).waitFor();
});

test('Chat starts a task using the reviewed published SOP edition', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await signup(page, server.url);
  const procedure = await page.evaluate(() => ({ name: procedures()[0].name, edition: sopVersion(procedures()[0]) }));
  await page.locator('.chat-launch').click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Start SOP ' + procedure.name);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Review procedure task', exact: true }).click();
  const form = page.locator('.screen form[data-form="create:0"]');
  assert.equal(await form.locator('[name=title]').inputValue(), procedure.name);
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await synced(page);
  const saved = await page.evaluate(() => db.tasks[0].procedure);
  assert.equal(saved.name, procedure.name);
  assert.equal(saved.version ?? 1, procedure.edition);
});


test('A Library skill is previewed and sent with the exact local harness request', async (t) => {
  let request;
  const model = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    request = JSON.parse(body);
    res.end(JSON.stringify({ choices: [{ message: { content: 'Checked with the selected skill.' } }] }));
  }).listen(0, '127.0.0.1');
  t.after(() => model.close());
  await once(model, 'listening');
  const server = await start({ VERITAS_HARNESS_URL: 'http://127.0.0.1:' + model.address().port + '/chat' });
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await signup(page, server.url);
  await page.evaluate(() => {
    db.resources = [{
      id: crypto.randomUUID(), kind: 'Skill', name: 'check-launch', summary: 'Launch check',
      body: 'Read the rollout notes.', examples: 'Private example', tests: 'Private test',
      references: [], sops: [],
    }];
    commit();
  });
  await synced(page);
  await page.locator('.chat-launch').click();
  await page.getByLabel('Agent', { exact: true }).selectOption('My harness');
  await page.getByLabel('Agent skill', { exact: true }).selectOption({ label: 'check-launch' });
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Check rollout');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const preview = page.locator('.cloud-preview pre');
  await preview.filter({ hasText: 'Read the rollout notes.' }).waitFor();
  const expected = JSON.parse(await preview.innerText());
  assert.equal(request, undefined);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Checked with the selected skill.', { exact: true }).waitFor();
  assert.deepEqual(request.messages, expected);
  assert.doesNotMatch(JSON.stringify(request), /Private example|Private test/);
});
