// Rehearse local Caller screens with real isolated hosts and a download client.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { launch, synced } from '../../standalone/test/support.js';
import { workspaceFixture } from './identity-support.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const guide = 'docs/v7/CONNECTION-CALLER.md';
const python = 'docs/v7/examples/task-caller.py';
const description = 'docs/v7/examples/local-connection.json';
const title = 'Review the launch brief';
const steps = ['List the decisions that need an owner', 'Check the launch date'];
const output = 'Approved fictional result. Confirm the launch date.';
const reviewer = {
  username: 'fixture-reviewer', name: 'Fictional reviewer', password: 'Fictional local reviewer 561!',
};
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const press = (scope, name) => button(scope, name).press('Enter');

async function download(home, origin, workspace, code, job, status = 0) {
  const child = spawn('python3', ['-B', 'examples/task-caller.py', new URL(origin).port, workspace,
    'download', '--job', job], {
    cwd: join(repo, 'docs/v7'),
    env: { HOME: home, PATH: process.env.PATH, LC_ALL: 'C' },
    detached: true,
    signal: AbortSignal.timeout(8000),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.stdin.on('error', () => {});
  child.stdin.end(code + '\n');
  const [exit] = await once(child, 'close');
  assert.equal(exit, status, 'The documented download command exit status');
  return status === 0 ? JSON.parse(stdout) : stderr.trim();
}

async function exercise(browser, temp, engine, binary) {
  const host = await workspaceFixture(temp, engine, binary);
  const contexts = [];
  const errors = [];
  try {
    await host.start({ teamMode: false });
    async function client(width) {
      const context = await browser.newContext({ viewport: { width, height: 820 }, serviceWorkers: 'block' });
      contexts.push(context);
      context.setDefaultTimeout(8000);
      await context.route('**/*', (route) => new URL(route.request().url()).origin === host.origin
        ? route.continue() : route.abort());
      let actor, workspace;
      const call = async (route, data, status = 200, headers) => {
        const response = await context.request.fetch(host.origin + '/api/' + route, {
          method: data === undefined ? 'GET' : 'POST',
          headers: {
            origin: host.origin, ...(actor ? { 'x-veritas-user': actor } : {}),
            ...(workspace ? { 'x-veritas-workspace': workspace } : {}), ...headers,
          },
          ...(data === undefined ? {} : { data }), maxRedirects: 0,
        });
        const body = await response.json();
        assert.equal(response.status(), status, [route, body.error].filter(Boolean).join(': '));
        actor = body.actor ?? actor;
        workspace = body.workspace ?? workspace;
        return body;
      };
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.name));
      return { context, page, call };
    }
    const owner = await client(1440);
    const setup = await owner.call('setup', host.login);
    const initial = await owner.call('state');
    const { workspace } = initial;
    await owner.call('workspace', {
      workspace, action: 'initialize', project: 'Fictional launch', mutation: randomUUID(),
      revision: initial.revision, version: initial.version,
    });
    const ready = await owner.call('state');
    await owner.call('workspace', {
      workspace, action: 'replace', resource: 'procedures', mutation: randomUUID(),
      revision: ready.revision, version: ready.version,
      patch: { sops: [{
        name: title, author: setup.actor, change: 'First edition', steps,
        owner: 0, kind: 0, version: 1, history: [], tools: [], allowed: [],
      }] },
    });
    const { page } = owner;
    const panel = page.locator('vk-callers:not([data-inbox])');
    const card = (label) => panel.locator('section.section').filter({
      has: page.getByRole('heading', { name: label, exact: true }),
    });
    const fit = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const access = async () => {
      await page.goto(host.origin);
      await page.locator('main header').waitFor();
      await synced(page);
      await page.evaluate(() => go('settings'));
      await press(page, 'Access');
      await press(panel, 'View connections');
    };
    const activate = async (name) => {
      const field = panel.getByLabel('Connection code', { exact: true });
      await field.waitFor();
      assert.equal(await field.getAttribute('type'), 'password');
      const code = await field.inputValue();
      assert.ok(code);
      await press(panel, 'Done');
      await press(card(name + ' · paused'), 'Resume connection');
      await card(name + ' · active').waitFor();
      assert.equal(await field.count(), 0);
      return code;
    };
    const caller = async (code, command, body = {}, status = 200) => {
      const response = await fetch(host.origin + '/api/connections/caller', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { origin: host.origin, 'content-type': 'application/json', 'x-veritas-caller': code },
        body: JSON.stringify({ version: 1, workspace, command, ...body }),
      });
      assert.equal(response.status, status, command);
      if (status === 200 && ['submit', 'event'].includes(command))
        assert.equal(response.headers.get('link'), '</api/connections/caller/v1/status>; rel="monitor"');
      return response.json();
    };
    await access();
    const countConnections = async () => (await owner.call('connections/owner',
      { version: 1, workspace, command: 'list' })).entries.length;
    await press(panel, 'Browse connections');
    await panel.getByRole('searchbox').fill('reviewer');
    await panel.getByText(/Unavailable until this role passes verification/).waitFor();
    await panel.getByLabel('Open an app description').setInputFiles(join(repo, description));
    await panel.getByText('Launch planner · Requested actions only', { exact: true }).waitFor();
    const createTask = card('Create tasks');
    await press(createTask, 'Check local access');
    await panel.getByText('The local host supports this action. No access has been granted.', { exact: true }).waitFor();
    await press(createTask, 'Preview access');
    assert.equal(await panel.getByLabel('App name').inputValue(), 'Launch planner');
    assert.equal(await countConnections(), 0);
    await press(panel, 'Create connection');
    await panel.getByLabel('Connection code', { exact: true }).waitFor();
    await press(panel, 'Done');
    await card('Launch planner · paused').waitFor();
    assert.equal(await countConnections(), 1);

    const workflowName = 'Fictional workflow caller';
    await press(panel, 'Connect an app');
    await panel.getByLabel('App name').fill(workflowName);
    await panel.getByLabel('Allow requests to').selectOption('workflow.start');
    await panel.getByLabel('Procedure').selectOption({ label: title + ' · Version 1' });
    await press(panel, 'Create connection');
    const workflowField = panel.getByLabel('Connection code', { exact: true });
    await workflowField.waitFor();
    const beforeResume = await caller(await workflowField.inputValue(), 'testReceipt');
    await panel.getByText('Test receipt · ' + beforeResume.testReceipt, { exact: true }).waitFor();
    const workflowCode = await activate(workflowName);

    await page.setViewportSize({ width: 390, height: 820 });
    const subscriberName = 'Fictional signed receiver';
    await press(panel, 'Add subscriber');
    await panel.getByLabel('App name').fill(subscriberName);
    await panel.getByLabel('Task created', { exact: true }).press('Space');
    await panel.getByLabel('Task number', { exact: true }).press('Space');
    await press(panel, 'Create connection');
    const subscriberCode = await activate(subscriberName);
    const delivery = await caller(subscriberCode, 'discover');
    const receiving = card(subscriberName + ' · active');
    await receiving.getByLabel('Verification number from the receiving app').fill(delivery.pairing);
    await press(receiving, 'Verify subscriber');
    await receiving.getByText('Receiving app verified', { exact: true }).waitFor();

    const webhookName = 'Fictional webhook sender';
    await press(panel, 'Connect an app');
    await panel.getByLabel('App name').fill(webhookName);
    await panel.getByLabel('Allow requests to').selectOption('task.create');
    await panel.locator('[name=scope]').selectOption('title');
    await panel.locator('[name=mode]').selectOption('event');
    const mapping = panel.locator('[data-mapping]');
    await mapping.getByLabel('Event type', { exact: true }).fill('order.changed');
    await mapping.getByLabel('Title', { exact: true }).fill('subject');
    await mapping.getByLabel('Board revision', { exact: true }).fill('revision');
    const boardBeforeMapping = await owner.call('state');
    await press(mapping, 'Test mapping');
    await mapping.getByText(/Preview only\. Nothing was sent or saved/).waitFor();
    assert.equal((await owner.call('state')).revision, boardBeforeMapping.revision);
    assert.ok(await fit(), 'Mobile connection configuration fits');
    await press(panel, 'Create connection');
    const webhookCode = await activate(webhookName);
    const webhookCaps = await caller(webhookCode, 'discover');
    assert.deepEqual(webhookCaps.source, { type: 'order.changed', map: { title: 'subject', revision: 'revision' } });
    assert.deepEqual((await caller(webhookCode, 'history')).receipts, []);

    await page.setViewportSize({ width: 1440, height: 820 });
    const caps = await caller(workflowCode, 'discover');
    const pending = await caller(workflowCode, 'submit', {
      request: { key: 'brief-1', action: 'workflow.start', project: caps.project,
        edition: '1', fields: { title, revision: String(caps.revision) } },
    });
    assert.equal(pending.status, 'pending approval');
    const workflowCard = card(workflowName + ' · active');
    await press(workflowCard, 'View requests');
    await workflowCard.getByText('Request details', { exact: true }).press('Enter');
    await workflowCard.getByText(new RegExp(pending.id)).waitFor();
    await press(workflowCard, 'Review request');
    for (const step of steps) await workflowCard.getByText(step, { exact: true }).waitFor();
    await workflowCard.getByLabel(/Reason shared/).fill('Reviewed both fictional steps.');
    await press(workflowCard, 'Start workflow');
    await panel.getByText('Task created.', { exact: true }).waitFor();

    const receipt = await caller(workflowCode, 'status', { job: pending.id });
    assert.equal(receipt.status, 'succeeded');
    const completed = (await owner.call('state')).shared.tasks.find((task) => task.title === title);
    assert.ok(completed);
    assert.deepEqual(completed.checks, steps.map((step) => [step, false]));
    const event = await caller(subscriberCode, 'next');
    const envelope = JSON.parse(event.body);
    assert.deepEqual(envelope.types, ['task.created']);
    assert.deepEqual(envelope.fields, { task: completed.id });
    await caller(subscriberCode, 'ack', { event: envelope.id, attempt: envelope.attempt });

    const webhookRevision = (await caller(webhookCode, 'discover')).revision;
    const deliveryEvent = { id: 'order-17-change-1', type: 'order.changed', at: Date.now(),
      fields: { subject: 'Check annual pricing', revision: String(webhookRevision) } };
    const proposed = await caller(webhookCode, 'event', { event: deliveryEvent });
    assert.equal(proposed.status, 'pending approval');
    assert.deepEqual(await caller(webhookCode, 'event', { event: deliveryEvent }), proposed);
    const webhookCard = card(webhookName + ' · active');
    await press(webhookCard, 'View requests');
    await press(webhookCard, 'Review request');
    await webhookCard.getByText('Check annual pricing', { exact: true }).first().waitFor();
    await webhookCard.getByLabel(/Reason shared/).fill('Verified the fictional order change.');
    await press(webhookCard, 'Create task');
    await panel.getByText('Task created.', { exact: true }).waitFor();
    assert.equal((await caller(webhookCode, 'status', { job: proposed.id })).status, 'succeeded');

    const invite = await owner.call('invite', { label: 'Fictional reviewer' });
    const peer = await client(390);
    await peer.call('join', { code: invite.code, ...reviewer });
    const beforeReview = await owner.call('state');
    const reviewerSlot = beforeReview.accounts.findIndex((account) => account.username === reviewer.username);
    assert.ok(reviewerSlot >= 0);
    const submitted = { ...completed, s: 2, owner: beforeReview.slot, reviewer: reviewerSlot,
      output, checks: steps.map((step) => [step, true]) };
    await owner.call('save', {
      name: host.login.name, workspace, revision: beforeReview.revision, version: beforeReview.version,
      mutation: randomUUID(), data: { ...beforeReview.shared, ...beforeReview.prefs,
        tasks: beforeReview.shared.tasks.map((task) => task.id === submitted.id ? submitted : task) },
    });
    const home = join(temp, 'home-' + engine);
    const read = (status = 0) => download(home, host.origin, workspace, workflowCode, pending.id, status);
    assert.match(await read(1), /^403 /);
    await peer.page.goto(host.origin);
    await peer.page.locator('main header').waitFor();
    await peer.page.evaluate((id) => openTask(id), submitted.id);
    await press(peer.page, 'Results');
    await press(peer.page, 'Approve and complete');
    await press(peer.page.locator('form[data-form="approve"]'), 'Approve');
    await synced(peer.page);
    const reviewed = (await owner.call('state')).shared.tasks.find((task) => task.id === submitted.id);
    assert.equal(reviewed.decision, 'Approved');
    assert.equal(reviewed.output, output);
    assert.match(await read(1), /^403 /, 'Approval alone does not share');

    await access();
    await press(workflowCard, 'View requests');
    await press(workflowCard, 'Manage file access');
    const approvedFile = workflowCard.getByText(/Approved result · VK-\d+-approved\.txt/);
    await approvedFile.waitFor();
    await press(workflowCard, 'Share file');
    await button(workflowCard, 'Stop sharing').waitFor();
    const file = (await read()).attachment;
    assert.equal(file.name, `VK-${reviewed.id}-approved.txt`);
    assert.equal(Buffer.from(file.bytes, 'base64').toString('utf8'), output);
    await press(workflowCard, 'Stop sharing');
    await button(workflowCard, 'Share file').waitFor();
    assert.match(await read(1), /^403 /);
    await press(workflowCard, 'Revoke access');
    await card(workflowName + ' · revoked').waitFor();
    await caller(workflowCode, 'status', { job: pending.id }, 401);
    assert.ok(await fit(), 'Desktop connection controls fit');
    assert.deepEqual(errors, []);
    return {
      descriptionOnlyPreview: true, catalogCreatedPausedGrant: true, workflowSetupReceiptMatched: true, webhookPreviewMadeNoWrite: true, webhookTitleAndRevisionScope: true, webhookApprovedOnce: true,
      subscriberVerifiedAndDelivered: true, browserWorkflowApproval: true, exactChecklistPreserved: true,
      separateBrowserReviewerApproved: true, approvalAloneDeniedDownload: true, sharedOnlyExactApprovedText: true,
      withdrawalDeniedDownload: true, revocationDeniedReceipt: true, widths: [390, 1440],
    };
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await host.stop();
  }
}

const [candidate, ...engines] = process.argv.slice(2);
assert.ok(candidate && isAbsolute(candidate), 'Supply an absolute candidate file path');
const selected = engines.length ? engines : ['node', 'native'];
assert.ok(new Set(selected).size === selected.length && selected.every((engine) => ['node', 'native'].includes(engine)));
const temp = await mkdtemp(join(tmpdir(), 'vk-caller-browser-'));
let browser;
try {
  const binary = join(temp, 'vk');
  await cp(candidate, binary);
  browser = await launch();
  const results = {};
  for (const engine of selected) results[engine] = await exercise(browser, temp, engine, engine === 'native' ? binary : undefined);
  const digest = async (path) => createHash('sha256').update(await readFile(path)).digest('hex');
  console.log(JSON.stringify({
    nativeSha256: await digest(binary), browserVersion: browser.version(),
    guideSha256: await digest(join(repo, guide)), pythonSha256: await digest(join(repo, python)),
    descriptionSha256: await digest(join(repo, description)), fixtureSha256: await digest(fileURLToPath(import.meta.url)), results,
  }, null, 2));
} finally {
  await browser?.close();
  await rm(temp, { recursive: true, force: true });
}
