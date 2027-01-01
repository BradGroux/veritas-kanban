// Run the published Caller Python commands against two disposable loopback hosts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { fields as briefFields, nextDraft } from '../../standalone/public/brief-model.js';
import { expect, workspaceFixture } from './identity-support.mjs';

const examples = fileURLToPath(new URL('../../docs/v7/examples/', import.meta.url));
const callerScripts = ['offline_tasks.py', 'receive-event.py', 'brief-worker.py', 'task-caller.py'];
const local = { remote: false };

function launchPython(home, script, args, code = '') {
  // Detach from any real terminal so getpass uses the disposable input pipe.
  const cwd = script === 'receive-event.py' ? home : script === 'task-caller.py' ? dirname(examples) : examples;
  const path = script === 'task-caller.py' ? 'examples/' + script : script;
  const child = spawn('python3', ['-B', path, ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: home, LC_ALL: 'C' },
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const first = Promise.withResolvers();
  const lines = [];
  let stderr = '';
  const output = createInterface({ input: child.stdout });
  output.on('line', (line) => {
    lines.push(line);
    first.resolve(line);
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.stdin.on('error', () => {});
  child.stdin.end(code ? code + '\n' : undefined);
  const timeout = setTimeout(() => child.kill('SIGKILL'), 50000);
  const done = once(child, 'close').then(([status, signal]) => ({
    status, signal, lines,
    error: code ? stderr.replaceAll(code, '<fixture code>') : stderr,
  })).finally(() => clearTimeout(timeout));
  return { child, first: first.promise, done };
}

async function python(home, script, args, code = '', expected = 0) {
  const result = await launchPython(home, script, args, code).done;
  assert.equal(result.status, expected,
    [script, args[0], result.signal, result.error.trim()].filter(Boolean).join(': '));
  return result;
}

function parse(result) {
  return JSON.parse(result.lines.join('\n'));
}

async function withBoard(root, label, binary, run) {
  const fixture = await workspaceFixture(root, label, binary);
  try {
    await fixture.start({ teamMode: false });
    const member = fixture.client();
    const anonymous = fixture.client();
    const call = async (route, body, status = 200) => {
      const reply = await member.call(route, body, local);
      return expect(reply, status, [body?.command ?? route, reply.body.error].filter(Boolean).join(': '));
    };
    await call('setup', fixture.login);
    const ready = await call('state');
    const workspace = ready.workspace;
    await call('workspace', {
      workspace, action: 'initialize', project: 'Fictional project', mutation: randomUUID(),
      revision: ready.revision, version: ready.version,
    });
    const owner = (command, extra = {}, status = 200) =>
      call('connections/owner', { version: 1, workspace, command, ...extra }, status);
    const grant = (action, fields, settings = {}, limits = {}) => owner('create', {
      policy: {
        caller: 'Fictional Caller', project: '0', edition: '1', action, fields,
        expires: Date.now() + 120000, maxRequests: 10, maxConcurrent: 1, maxMillis: 15000,
        maxCents: 0, approval: true, ...limits,
      },
      ...settings,
    });
    const caller = async (code, command, extra = {}, status = 200) =>
      expect(await anonymous.call('connections/caller', { version: 1, workspace, command, ...extra },
        { ...local, headers: { 'x-veritas-caller': code } }), status, command);
    const save = (board, tasks) => call('save', {
      name: fixture.login.name, workspace, revision: board.revision, version: board.version,
      mutation: randomUUID(), data: { ...board.shared, ...board.prefs, tasks },
    });
    async function addTask(title) {
      const board = await call('state');
      const id = Math.max(0, ...board.shared.tasks.map((task) => task.id)) + 1;
      const task = {
        id, p: 0, s: 0, type: 0, bin: '', title, desc: '', date: '', priority: 2, owner: -1, reviewer: -1,
        events: [], checks: [], minutes: 0, output: '',
      };
      await save(board, [...board.shared.tasks, task]);
      return id;
    }
    const home = join(root, 'home-' + label);
    return await run({
      home, call, owner, grant, caller, workspace, save, addTask,
      actor: member.session.actor, origin: fixture.origin, port: new URL(fixture.origin).port,
    });
  } finally {
    await fixture.stop();
  }
}

// Model one lost response after a real host accepts a mutation. For the signed
// receiver, the proxy first asks the host for the published deferred delivery.
async function withLostReply(board, command, fields, run) {
  let dropped = 0;
  const seen = [];
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/api/connections/caller');
      assert.equal(request.method, 'POST');
      let input = '';
      for await (const chunk of request.setEncoding('utf8')) input += chunk;
      const body = JSON.parse(input);
      seen.push(body.command);
      const interrupt = body.command === command && dropped === 0;
      const upstream = await fetch(board.origin + request.url, {
        method: 'POST', signal: AbortSignal.timeout(5000), redirect: 'error',
        headers: {
          origin: board.origin, 'content-type': 'application/json',
          'x-veritas-caller': request.headers['x-veritas-caller'],
        },
        body: interrupt ? JSON.stringify({ ...body, ...fields }) : input,
      });
      const payload = await upstream.text();
      if (interrupt && upstream.ok) {
        dropped++;
        response.destroy();
      } else {
        response.writeHead(upstream.status, { 'content-type': 'application/json' }).end(payload);
      }
    } catch {
      response.writeHead(502).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const result = await run(String(server.address().port), seen);
    assert.equal(dropped, 1);
    return result;
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function offline(board) {
  const { home, workspace, owner, caller } = board;
  const grant = await board.grant('task.create', ['title', 'revision']);
  await owner('resume', { grantId: grant.grantId });
  const caps = await caller(grant.code, 'discover');
  const cli = (args, code = '', status = 0) => python(home, 'offline_tasks.py', args, code, status);
  const draft = await cli(['draft', '--workspace', workspace, '--grant', caps.grantId,
    '--project', caps.project, '--revision', String(caps.revision), '--title', 'Check the annual price']);
  const [key] = draft.lines;
  assert.match(key, /^[0-9a-f-]{36}$/);
  assert.equal(parse(await cli(['list'])).state, 'draft');
  await cli(['confirm', key]);
  const title = 'Check the annual price and tax';
  await cli(['correct', key, '--revision', String(caps.revision), '--title', title]);
  const changed = parse(await cli(['list']));
  assert.equal(changed.title, title);
  assert.equal(changed.state, 'draft');
  assert.equal(changed.expiry, 0);
  await cli(['confirm', key]);
  const stored = parse(await cli(['list']));
  assert.equal(stored.state, 'confirmed');
  assert.ok(stored.expiry > Date.now() && stored.expiry <= Date.now() + 900000);
  assert.equal((await stat(join(home, '.veritas-requests.sqlite'))).mode & 0o777, 0o600);
  assert.equal((await caller(grant.code, 'history')).receipts.length, 0);

  const pending = await withLostReply(board, 'submit', {}, async (port, seen) => {
    await cli(['send', key, '--port', port], grant.code, 1);
    assert.equal(parse(await cli(['list'])).state, 'uncertain');
    const checked = parse(await cli(['check', key, '--port', port], grant.code));
    assert.deepEqual(seen, ['discover', 'submit', 'discover', 'history']);
    assert.equal(checked.requestKey, key);
    assert.equal(checked.status, 'pending approval');
    assert.deepEqual(parse(await cli(['send', key, '--port', port], grant.code)), checked);
    assert.deepEqual(seen.slice(4), ['discover', 'status']);
    return checked;
  });
  assert.equal((await board.call('state')).shared.tasks.length, 0);
  const identity = { grantId: grant.grantId, job: pending.id };
  const reviewed = await owner('preview', identity);
  const accepted = await owner('accept', { ...identity, revision: reviewed.revision, reason: 'Reviewed fictional title' });
  assert.equal(accepted.status, 'succeeded');
  assert.deepEqual(parse(await cli(['check', key, '--port', board.port], grant.code)), accepted);
  assert.deepEqual((await caller(grant.code, 'history')).receipts, [accepted]);
  assert.deepEqual((await board.call('state')).shared.tasks.map((task) => task.title), [title]);
  return { privateMode: '0600', correctionClearedConsent: true, lostReplyReconciled: true,
    realSubmissions: 1, finalReceipts: 1, createdTasks: 1 };
}

async function receiver(board) {
  const { home, workspace, owner } = board;
  const grant = await board.grant('events.read', ['task'], { events: ['task.created'] });
  await owner('resume', { grantId: grant.grantId });
  const task = await board.addTask('Check the received event');
  for (const name of ['receive-event.py', 'task-caller.py']) await cp(join(examples, name), join(home, name));
  const cli = (port, status = 0) => python(home, 'receive-event.py',
    [port, workspace, './received.sqlite'], grant.code, status);
  const pairing = parse(await cli(board.port));
  assert.match(pairing.status, /Verify subscriber/);
  assert.match(pairing.pairing, /^[0-9a-f]{10}$/);
  await owner('confirmSubscriber', { grantId: grant.grantId, pairing: pairing.pairing });

  const first = await withLostReply(board, 'ack', { retryAfterMs: 0 }, async (port, seen) => {
    const interrupted = await cli(port, 1);
    assert.match(interrupted.error, /No confirmed delivery/);
    assert.deepEqual(seen, ['discover', 'next', 'ack']);
    const db = new DatabaseSync(join(home, 'received.sqlite'), { readOnly: true });
    try {
      const rows = db.prepare('SELECT workspace, receipt, body FROM events').all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].workspace, workspace);
      const event = JSON.parse(rows[0].body);
      assert.equal(event.receipt, rows[0].receipt);
      assert.equal(event.attempt, 1);
      assert.deepEqual(event.types, ['task.created']);
      assert.deepEqual(event.fields, { task });
      return rows[0].receipt;
    } finally {
      db.close();
    }
  });
  await pause(1100);
  const retried = parse(await cli(board.port));
  assert.equal(retried.status, 'delivered');
  assert.equal(retried.receipt, first);
  assert.equal(retried.inserted, false);
  assert.equal(parse(await cli(board.port)).more, false);
  const db = new DatabaseSync(join(home, 'received.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS count FROM events').get().count, 1);
  } finally {
    db.close();
  }
  assert.equal((await stat(join(home, 'received.sqlite'))).mode & 0o777, 0o600);
  return { privateMode: '0600', pairingVerified: true, signedEventVerified: true,
    durableBeforeAcknowledgement: true, redeliveryDeduplicated: true, storedEvents: 1 };
}

async function brief(board) {
  const { home, port, workspace, owner } = board;
  const id = await board.addTask('Check the launch brief');
  const before = await board.call('state');
  const values = Object.fromEntries(Object.keys(briefFields).map((key) => [key, '']));
  Object.assign(values, {
    audience: 'Fictional launch team', problem: 'Missing launch date', promise: 'Show the date',
    exclusions: 'Do not change the plan', evidence: 'Private evidence must not leave the board',
  });
  const draft = nextDraft([], values, [{
    label: 'Show the date', proof: 'TBD', verifier: 'Fictional reviewer',
    targets: [], proposal: '', change: '',
  }], before.slot, workspace);
  await board.save(before, before.shared.tasks.map((task) => task.id === id ? { ...task, briefs: [draft] } : task));
  const grant = await board.grant('brief.review', ['task', 'revision', 'edition']);
  await owner('resume', { grantId: grant.grantId });
  const caller = async (args, status = 0) =>
    python(home, 'task-caller.py', [port, workspace, ...args], grant.code, status);
  const caps = parse(await caller(['discover']));
  assert.deepEqual(caps.caller, ['brief.review']);
  const fields = { task: String(id), revision: String(caps.revision), edition: String(draft.edition) };
  const request = { key: 'check-1', action: 'brief.review', edition: '1', project: caps.project, fields };
  const submit = ['submit', '--request', JSON.stringify(request)];
  const pending = parse(await caller(submit));
  assert.equal(pending.status, 'pending approval');
  assert.deepEqual(parse(await caller(submit)), pending);
  const approved = await owner('accept', {
    grantId: grant.grantId, job: pending.id, revision: caps.revision, reason: 'Review only the scoped brief',
  });
  const worker = (code, status = 0) => python(home, 'brief-worker.py', [port, workspace], code, status);
  assert.match((await worker(grant.code, 1)).error, /Worker stopped \(403\)/);
  assert.deepEqual(parse(await worker(approved.workerCode)),
    { version: 1, job: pending.id, status: 'succeeded' });
  assert.match((await worker(approved.workerCode, 1)).error, /Worker stopped \(409\)/);
  const finished = parse(await caller(['status', '--job', pending.id]));
  assert.equal(finished.result, 'Missing: proof');
  assert.doesNotMatch(JSON.stringify(finished), /Private evidence|Fictional launch team/);
  await owner('revoke', { grantId: grant.grantId });
  assert.match((await caller(['status', '--job', pending.id], 1)).error, /^401 Reconnect the caller\./);
  return { idempotentRequest: true, callerCannotActAsWorker: true,
    oneUseWorker: true, onlyMissingFieldReturned: true, revokedReceiptDenied: true };
}

async function workflow(board) {
  const { home, port, workspace, owner } = board;
  const before = await board.call('state');
  const sop = {
    name: 'Review the launch brief', author: board.actor, change: 'First edition',
    steps: ['List the decisions that need an owner', 'Check the launch date'],
    owner: 0, kind: 0, version: 1, history: [], tools: [], allowed: [],
  };
  const change = await board.call('workspace', {
    workspace, action: 'replace', resource: 'procedures', patch: { sops: [sop] },
    revision: before.revision, version: before.version, mutation: randomUUID(),
  });
  const grant = await board.grant('workflow.start', ['title', 'revision'], {
    workflow: 0, workflowVersion: sop.version, workflowName: sop.name, revision: change.revision,
  });
  const cli = async (...args) => parse(await python(home, 'task-caller.py', [port, workspace, ...args], grant.code));
  const testReceipt = await cli('testReceipt');
  assert.equal(testReceipt.status, 'paused');
  assert.match(testReceipt.testReceipt, /^[0-9a-f]{10}$/);
  assert.equal(testReceipt.testReceipt, grant.testReceipt);
  await owner('resume', { grantId: grant.grantId });
  const caps = await cli('discover');
  assert.deepEqual(caps.workflow, { name: sop.name, version: sop.version });
  const request = { key: 'brief-1', action: 'workflow.start', edition: '1', project: caps.project,
    fields: { title: sop.name, revision: String(caps.revision) } };
  const pending = await cli('submit', '--request', JSON.stringify(request));
  assert.equal(pending.status, 'pending approval');
  assert.deepEqual(await cli('submit', '--request', JSON.stringify(request)), pending);
  const ref = { grantId: grant.grantId, job: pending.id };
  const preview = await owner('preview', ref);
  assert.deepEqual(preview.workflow.steps, sop.steps);
  const approved = await owner('accept', { ...ref, revision: preview.revision, reason: 'Use the reviewed edition' });
  assert.equal(approved.status, 'succeeded');
  assert.deepEqual(await cli('status', '--job', pending.id), approved);
  const tasks = (await board.call('state')).shared.tasks.filter((task) => task.title === sop.name);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].procedure.version, sop.version);
  assert.deepEqual(tasks[0].checks, sop.steps.map((step) => [step, false]));
  return { pausedSetupReceiptMatched: true, repeatKeptReceipt: true,
    pinnedChecklist: true, createdTasks: 1 };
}

async function countTwice(board) {
  const { home, port, workspace, owner } = board;
  await board.addTask('First fictional count');
  const grant = await board.grant('project.summary', ['revision'], {}, { approval: false });
  await owner('resume', { grantId: grant.grantId });
  const count = launchPython(home, 'task-caller.py', [port, workspace, 'countTwice', '--interval', '30'], grant.code);
  const started = performance.now();
  try {
    const first = JSON.parse(await Promise.race([
      count.first,
      count.done.then((result) => { throw Error('Counter stopped before first receipt: ' + result.error.trim()); }),
    ]));
    assert.equal(first.result, 'Open 1 · Done 0');
    await board.addTask('Second fictional count');
    const result = await count.done;
    assert.equal(result.status, 0, result.error.trim());
    assert.equal(result.lines.length, 2);
    const elapsedMs = Math.round(performance.now() - started);
    assert.ok(elapsedMs >= 30000);
    const [repeat, second] = result.lines.map((line) => JSON.parse(line));
    assert.deepEqual(repeat, first);
    assert.equal(second.result, 'Open 2 · Done 0');
    assert.notEqual(first.id, second.id);
    assert.notEqual(first.requestKey, second.requestKey);
    assert.doesNotMatch(result.lines.join('\n'), /fictional count/);
    assert.equal((await board.caller(grant.code, 'history')).receipts.length, 2);
    return { secondsBetweenReads: 30, elapsedMs, openCounts: [1, 2], doneCounts: [0, 0],
      distinctReceipts: true, noTitlesReturned: true };
  } finally {
    if (count.child.exitCode === null && count.child.signalCode === null) count.child.kill();
    await count.done;
  }
}

const [binary, ...selection] = process.argv.slice(2);
assert.ok(binary && isAbsolute(binary), 'Supply an absolute candidate binary path');
const cases = { offline, receiver, brief, workflow, countTwice };
const selected = selection.length ? selection : Object.keys(cases);
assert.ok(new Set(selected).size === selected.length && selected.every((name) => Object.hasOwn(cases, name)),
  'Choose offline, receiver, brief, workflow or countTwice');
const temp = await mkdtemp(join(tmpdir(), 'vk-caller-examples-'));
const results = {};
const digest = async (path) => createHash('sha256').update(await readFile(path)).digest('hex');
try {
  const localBinary = join(temp, 'vk');
  await cp(binary, localBinary);
  for (const name of selected) {
    const pair = await Promise.allSettled([
      withBoard(temp, 'node-' + name, undefined, cases[name]),
      withBoard(temp, 'native-' + name, localBinary, cases[name]),
    ]);
    for (const [index, engine] of ['node', 'native'].entries()) {
      const outcome = pair[index];
      if (outcome.status === 'rejected') throw new Error(`${name} failed on ${engine}`, { cause: outcome.reason });
      (results[name] ??= {})[engine] = outcome.value;
    }
  }
  const sources = Object.fromEntries(await Promise.all(callerScripts.map(async (name) => [
    name, await digest(join(examples, name)),
  ])));
  sources['CONNECTION-CALLER.md'] = await digest(join(dirname(examples), 'CONNECTION-CALLER.md'));
  const runnerSha256 = await digest(fileURLToPath(import.meta.url));
  console.log(JSON.stringify({
    nativeSha256: await digest(localBinary), nodeVersion: process.version, runnerSha256, sources, results,
  }, null, 2));
} finally {
  await rm(temp, { recursive: true, force: true });
}
