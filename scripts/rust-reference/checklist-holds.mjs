// A real owner browser supervises an inert checklist worker on loopback.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { expect, workspaceFixture } from './identity-support.mjs';

const [binary] = process.argv.slice(2);
assert.ok(isAbsolute(binary ?? '') && process.argv.length === 3,
  'Usage: node scripts/rust-reference/checklist-holds.mjs /absolute/path/to/vk');
const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const { chromium } = require('playwright');
const root = await mkdtemp(join(tmpdir(), 'vk-checklist-holds-'));
const privateInput = `Private checklist ${randomUUID()}`;
const privateOutput = `Private worker reply ${randomUUID()}`;
const evidence = 'Checked the fictional task. The checklist worker made no changes.';
let providerCalls = 0;
const provider = createServer((request, response) => {
  providerCalls++;
  request.resume();
  response.writeHead(503, { 'content-type': 'application/json' }).end('{}');
});
let fixture, browser;

try {
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  fixture = await workspaceFixture(root, 'checklist-hold', binary);
  await fixture.start({ teamMode: false, harness: `http://127.0.0.1:${provider.address().port}/v1/chat/completions` });
  const owner = fixture.client(), workerClient = fixture.client();
  const call = async (route, body, status = 200) =>
    expect(await owner.call(route, body, { remote: false }), status, route);
  await call('setup', fixture.login);
  const initial = await call('state');
  const { workspace } = initial;
  assert.ok(workspace && owner.session.cookie, 'Expected an authorized local workspace');
  const envelope = command => ({ workspace, version: 1, command });
  const jobs = async command => {
    const reply = await call('native/jobs', envelope(command));
    assert.equal(reply.version, 1);
    assert.ok(Object.hasOwn(reply, 'data'));
    return reply.data;
  };
  const { worker, token } = await jobs({ action: 'enroll', kind: 'remote' });
  assert.ok(worker && typeof token === 'string' && token.length === 43, 'Expected a disposable worker grant');
  const send = async (command, status = 200) => {
    const reply = expect(await workerClient.call('native/worker', envelope(command), {
      remote: false, remember: false, headers: { 'x-veritas-worker': token },
    }), status, 'Worker ' + command.action);
    if (status === 200) assert.equal(reply.version, 1);
    return reply.data;
  };
  await jobs({ action: 'pause', paused: false });
  await call('workspace', { workspace, revision: initial.revision, version: initial.version,
    action: 'initialize', project: 'Fictional release', mutation: randomUUID() });
  const state = async () => {
    const body = await call('state');
    const serialized = JSON.stringify(body);
    assert.ok(![token, privateInput, privateOutput].some(value => serialized.includes(value)),
      'Browser state must omit worker credentials, input and late output');
    return body;
  };
  assert.ok((await state()).engines.includes('My harness'), 'Expected the isolated provider route to be enabled');

  browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true,
    args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'] });
  for (const width of [1280, 390]) {
    const title = `Check the release at ${width}px`;
    const prior = await state();
    await call('workspace', { workspace, revision: prior.revision, version: prior.version,
      action: 'create', project: 0, title, mutation: randomUUID() });
    const task = (await state()).shared.tasks.find(row => row.title === title)?.id;
    assert.ok(Number.isSafeInteger(task), 'Expected a newly saved task');
    const context = await browser.newContext({ viewport: { width, height: 850 },
      reducedMotion: 'reduce', serviceWorkers: 'block' });
    try {
      const outside = [], pageErrors = [], commands = [];
      const socketOrigin = fixture.origin.replace(/^http:/, 'ws:');
      await context.route('**/*', route => {
        if (new URL(route.request().url()).origin === fixture.origin) return route.continue();
        outside.push('HTTP');
        return route.abort();
      });
      await context.routeWebSocket('**/*', socket => {
        if (new URL(socket.url()).origin === socketOrigin) socket.connectToServer();
        else {
          outside.push('WebSocket');
          socket.close();
        }
      });
      const separator = owner.session.cookie.indexOf('=');
      assert.ok(separator > 0);
      await context.addCookies([{ name: owner.session.cookie.slice(0, separator),
        value: owner.session.cookie.slice(separator + 1), url: fixture.origin, httpOnly: true }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', () => pageErrors.push('uncaught browser exception'));
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/native/jobs' && request.method() === 'POST') {
          commands.push(request.postDataJSON().command);
        }
      });
      await page.goto(fixture.origin);
      await page.locator('main header').first().waitFor();
      await page.evaluate(() => go('project', 0));
      const opener = page.locator(`.card[data-a="open:${task}"]`);
      await opener.waitFor();

      const request = { worker, project: 0, task, edition: 1,
        input: { action: 'checklist.open', text: '- [ ] ' + privateInput },
        limits: { maxMillis: 5000, maxBytes: 256, maxCents: 0 } };
      const preview = await jobs({ action: 'preview', request });
      assert.equal(preview.cents, 0);
      const queued = await jobs({ action: 'submit', key: randomUUID(), consent: preview.consent, request });
      assert.equal(queued.status, 'queued');
      const run = queued.id;
      const dispatched = await send({ action: 'claim', worker });
      assert.ok(isDeepStrictEqual(dispatched?.request, request), 'Lease must match the reviewed checklist');
      const { lease } = dispatched;
      assert.equal(lease.run, run);
      await send({ action: 'begin', lease });

      const hold = page.locator('vk-checklist-hold');
      await opener.press('Enter');
      await page.locator('[data-a="taskSections"]').press('Enter');
      await page.locator('[data-a="section:Run"]').press('Enter');
      const running = (await state()).checklistHolds?.[task];
      assert.deepEqual(running, { run, attempt: lease.attempt, status: 'running', kind: 'remote' });
      const runningLabel = hold.getByText(/Checklist worker\s*·\s*Running/i).first();
      if (!(await runningLabel.isVisible())) await page.evaluate(() => syncWorkspace());
      await runningLabel.waitFor({timeout:2000});
      for (const role of ['button', 'link']) {
        assert.equal(await hold.getByRole(role, { name: /transfer|handoff/i }).count(), 0);
      }
      const panel = hold.locator('.note').first();
      const fits = () => panel.evaluate(element => {
        const { left, right } = element.getBoundingClientRect();
        return left >= -1 && right <= innerWidth + 1 && element.scrollWidth <= element.clientWidth + 1;
      });
      assert.ok(await fits(), 'Running hold fits the viewport');

      async function activate(control, status) {
        const [response] = await Promise.all([
          page.waitForResponse(reply => {
            const request = reply.request();
            if (new URL(reply.url()).pathname !== '/api/native/jobs' || request.method() !== 'POST') return false;
            const command = request.postDataJSON()?.command;
            return command?.action === 'resolve-task-hold' && command.status === status;
          }),
          control.press('Enter'),
        ]);
        assert.equal(response.status(), 200, 'Resolve the ' + status + ' hold');
        const body = await response.json();
        assert.equal(body.version, 1);
        assert.equal(body.data?.id, run);
        return body.data;
      }

      const cancelled = await activate(hold.locator('[data-hold-cancel]'), 'running');
      assert.equal(cancelled.status, 'uncertain');
      const uncertain = (await state()).checklistHolds?.[task];
      assert.deepEqual(uncertain, { ...running, status: 'uncertain' });
      await hold.getByText(/Checklist worker\s*·\s*Uncertain outcome/i).first().waitFor();
      const note = hold.locator('[data-hold-evidence]');
      await page.waitForFunction(() => document.activeElement.matches('vk-checklist-hold [data-hold-evidence]'));
      assert.ok(await fits(), 'Uncertain hold and its controls fit the viewport');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.equal(await note.inputValue(), '', 'Reconciliation evidence must be written by the owner');

      await send({ action: 'finish', lease, outcome: { succeeded: { output: privateOutput, cents: 0 } } }, 403);
      assert.equal((await jobs({ action: 'status', run })).status, 'uncertain');
      const resolution = hold.locator('[data-hold-resolution]');
      const values = await resolution.locator('option').evaluateAll(options => options.map(option => option.value).filter(Boolean).sort());
      assert.deepEqual(values, ['cancelled', 'confirmed', 'no-effect']);
      await resolution.selectOption('cancelled');
      await note.fill(evidence);
      const recorded = await activate(hold.locator('[data-hold-save]'), 'uncertain');
      assert.equal(recorded.status, 'cancelled');
      await hold.waitFor({ state: 'hidden' });
      assert.equal((await state()).checklistHolds?.[task], undefined);
      assert.equal((await jobs({ action: 'status', run })).status, 'cancelled');
      assert.deepEqual(await jobs({ action: 'handoffs', run }), []);
      assert.deepEqual(await send({ action: 'pending-handoffs', worker }), []);
      const observed = commands.filter(command => !['status', 'attempts', 'handoffs', 'history'].includes(command?.action));
      const scope = { action: 'resolve-task-hold', task, run, attempt: lease.attempt };
      assert.deepEqual(observed, [
        { ...scope, status: 'running' },
        { ...scope, status: 'uncertain', resolution: { cancelled: { evidence } } },
      ]);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(outside, []);
      assert.equal(providerCalls, 0, 'Managing a checklist hold must not dispatch a provider');
      console.log(`Verified the checklist hold, keyboard focus and layout at ${width}px.`);
    } finally {
      await context.close();
    }
  }
  await jobs({ action: 'revoke', worker });
} finally {
  try {
    await browser?.close();
  } finally {
    try { await fixture?.stop(); }
    finally {
      provider.closeAllConnections();
      await new Promise(resolve => provider.close(resolve));
      await rm(root, { recursive: true, force: true });
    }
  }
}
