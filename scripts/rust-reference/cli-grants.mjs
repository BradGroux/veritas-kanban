// Exercise the CLI guide's machine grants with fictional data and a loopback host.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { fields as briefFields, nextDraft } from '../../standalone/public/brief-model.js';
import { credentials, start } from '../../standalone/test/support.js';

const [binary, ...checks] = process.argv.slice(2);
assert.ok(binary && isAbsolute(binary), 'Supply an absolute candidate vk path');
const selected = new Set(checks.length ? checks : ['grants', 'reviewer']);
assert.ok([...selected].every((check) => ['grants', 'reviewer'].includes(check)));
process.env.VERITAS_TEST_NATIVE = binary;
const directory = await mkdtemp(join(tmpdir(), 'vk-cli-grants-'));
const registry = join(directory, 'reviewers.json');
const inputFile = new URL('../../docs/v7/examples/README.md', import.meta.url);
const digest = (value) => createHash('sha256').update(value).digest('hex');
let host;

try {
  host = await start({ PATH: '', VERITAS_REVIEWERS: registry });
  const env = { HOME: directory, PATH: '', PORT: new URL(host.url).port, LC_ALL: 'C' };
  const ownerSession = join(directory, 'owner-session');
  const reviewerSession = join(directory, 'decision-owner-session');
  const absentSession = join(directory, 'no-browser-session');

  function run(session, args, body, status = 0) {
    const result = spawnSync(binary, args, {
      cwd: directory, env: { ...env, VERITAS_LINK_SESSION: session },
      input: body === undefined ? undefined : JSON.stringify(body),
      timeout: 12000, encoding: 'utf8',
    });
    const error = typeof body?.code === 'string' ? result.stderr?.replaceAll(body.code, '<fixture code>') : result.stderr;
    const operation = args.join(' ').replace(/(attachment\.download\/)[0-9a-f-]{36}/, '$1<fixture link>');
    assert.equal(result.status, status, [operation, error?.trim(), result.error?.code].filter(Boolean).join(': '));
    if (status !== 0) {
      assert.equal(result.stdout, '', operation + ' withheld response');
      assert.ok(error?.trim());
      return;
    }
    return result.stdout ? JSON.parse(result.stdout) : undefined;
  }

  const post = (session, route, body, status = 0) => run(session, ['api', route, '--stdin'], body, status);
  const api = (route, body, status = 0) => post(ownerSession, route, body, status);
  const state = () => run(ownerSession, ['api', 'state']);
  api('setup', credentials);
  const initial = state();
  const workspace = initial.workspace;
  run(ownerSession, ['initialize'], {
    workspace, revision: initial.revision, version: initial.version,
    project: 'Fictional local grant example', mutation: randomUUID(),
  });
  const scope = { workspace, version: 1 };
  const owner = (command, fields = {}, status = 0) => api('connections/owner', { ...scope, command, ...fields }, status);
  const grant = (action, fields) => owner('create', {
    policy: { action, fields, caller: 'Fictional CLI caller', project: '0', edition: '1', approval: true,
      maxRequests: 10, maxConcurrent: 1, maxMillis: 15000, maxCents: 0, expires: Date.now() + 120000 },
  });
  const machine = (route, code, request, status = 0, session = absentSession) =>
    post(session, route, { code, request }, status);
  const caller = (code, command, input = {}, status = 0) =>
    machine('connections/caller', code, { ...scope, command, ...input }, status);
  const named = (code, command, input = {}, status = 0, session = absentSession) =>
    machine('connections/caller/v1/' + command, code, { workspace, ...input }, status, session);
  const save = (before, task) => api('save', {
    workspace, revision: before.revision, version: before.version, mutation: randomUUID(),
    name: credentials.name,
    data: { ...before.shared, ...before.prefs,
      tasks: before.shared.tasks.map((prior) => prior.id === task.id ? task : prior) },
  });
  const approve = (connection, receipt) => {
    const ref = { grantId: connection.grantId, job: receipt.id };
    const preview = owner('preview', ref);
    return owner('accept', { ...ref, revision: preview.revision, reason: 'Reviewed this fictional request.' });
  };

  const results = {};
  if (selected.has('grants')) {
    const files = grant('task.create', ['title', 'revision']);
    owner('resume', { grantId: files.grantId });
    const request = { action: 'task.create', edition: '1', project: '0', key: 'fictional-file-job',
      fields: { title: 'Check fictional pricing', revision: String(state().revision) } };
    const pending = caller(files.code, 'submit', { request });
    assert.equal(pending.status, 'pending approval');
    assert.deepEqual(caller(files.code, 'submit', { request }), pending);
    const created = approve(files, pending);
    assert.equal(created.status, 'succeeded');
    // Verify that the machine branch also works in a shell with a saved browser
    // session. The host rejects mixed credentials, so that cookie must stay local.
    assert.deepEqual(named(files.code, 'status', { job: pending.id }, 0, ownerSession), created);

    const board = state();
    assert.equal(board.shared.tasks.length, 1);
    const [task] = board.shared.tasks;
    const fileName = 'fictional-example.txt';
    const text = 'A small fictional attachment.\n';
    const bytes = Buffer.from(text, 'utf8').toString('base64');
    const values = Object.fromEntries(Object.keys(briefFields).map((key) => [key, '']));
    Object.assign(values, {
      audience: 'Fictional launch team', problem: 'The price omits currency.',
      promise: 'Show the currency.', exclusions: 'Keep the plan.', evidence: 'Private board-only evidence',
    });
    const draft = nextDraft([], values, [{
      label: 'Show the currency', proof: 'TBD', verifier: 'Fictional human',
      targets: [], proposal: '', change: '',
    }], board.slot, workspace);
    save(board, { ...task, sources: [{ name: fileName, bytes }], briefs: [draft] });

    const target = { workspace, job: pending.id };
    const ref = { grantId: files.grantId, job: pending.id };
    named(files.code, 'attachment.link', { job: pending.id }, 1);
    const [available] = owner('files', ref).files;
    assert.equal(available.name, fileName);
    owner('shareFile', { ...ref, fingerprint: available.fingerprint, previous: null });
    const link = named(files.code, 'attachment.link', { job: pending.id });
    assert.match(link.url, /^\/api\/connections\/caller\/v1\/attachment\.download\/[0-9a-f-]{36}$/);
    assert.ok(link.expires > Date.now());
    const downloadPath = link.url.slice('/api/'.length);
    const downloaded = machine(downloadPath, files.code, target);
    assert.deepEqual(downloaded.attachment, { name: fileName, bytes });
    owner('withdrawFile', ref);
    machine(downloadPath, files.code, target, 1);
    owner('revoke', { grantId: files.grantId });
    named(files.code, 'status', { job: pending.id }, 1);

    const brief = grant('brief.review', ['task', 'revision', 'edition']);
    owner('resume', { grantId: brief.grantId });
    const check = named(brief.code, 'brief.review', {
      project: '0', key: 'fictional-brief-check',
      fields: { task: String(task.id), revision: String(state().revision), edition: String(draft.edition) },
    });
    const pull = { ...scope, command: 'pull' };
    machine('connections/worker', brief.code, pull, 1);
    const running = approve(brief, check);
    const packet = machine('connections/worker', running.workerCode, pull);
    assert.equal(packet.job, check.id);
    assert.ok(packet.attempt && packet.deadline > Date.now());
    assert.deepEqual(Object.keys(packet.brief).sort(), ['audience', 'edition', 'exclusions', 'outcomes', 'problem', 'promise']);
    assert.equal(packet.brief.outcomes[0].proof, 'TBD');
    assert.doesNotMatch(JSON.stringify(packet), /Private board-only evidence/);
    machine('connections/worker', running.workerCode, pull, 3);
    const complete = { ...scope, command: 'complete', job: packet.job, attempt: packet.attempt, missing: ['proof'] };
    const receipt = machine('connections/worker', running.workerCode, complete);
    assert.deepEqual(receipt, { version: 1, job: packet.job, status: 'succeeded' });
    assert.deepEqual(machine('connections/worker', running.workerCode, complete), receipt);
    machine('connections/worker', running.workerCode, { ...complete, missing: [] }, 3);
    assert.equal(named(brief.code, 'status', { job: check.id }).result, 'Missing: proof');
    owner('revoke', { grantId: brief.grantId });
    results.ownerAndCaller = { oneReceiptAndTask: true, machineIgnoresSavedBrowserSession: true };
    results.download = { documentedReturnedPath: true, bytesMatched: true, deniedBeforeShare: true,
      deniedAfterWithdrawal: true, revokedReceiptDenied: true };
    results.briefWorker = { scopedPreview: true, duplicatePullDenied: true, identicalCompletionReplayed: true,
      changedCompletionDenied: true, onlyMissingProofReturned: true };
  }

  const source = await readFile(inputFile, 'utf8');
  if (selected.has('reviewer')) {
    const { code } = api('invite', { label: 'Fictional decision owner' });
    post(reviewerSession, 'join', { ...credentials, code, name: 'Fictional decision owner', username: 'fixture-reviewer' });
    const inside = state();
    const title = 'Review the fictional currency label';
    run(ownerSession, ['create'], {
      workspace, revision: inside.revision, version: inside.version, mutation: randomUUID(), project: 0, title,
    });
    const board = state();
    const task = board.shared.tasks.find((row) => row.title === title);
    assert.ok(task);
    const slot = inside.accounts.findIndex((account) => account.username === 'fixture-reviewer');
    assert.notEqual(slot, -1);
    save(board, { ...task, s: 1, owner: inside.slot, reviewer: slot,
      output: '10 monthly', checks: [['Currency', true]] });

    const example = source.split('### Connect a local reviewer')[1].split('\n### ')[0];
    const [roster, reply] = [...example.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((match) => JSON.parse(match[1]));
    const key = randomBytes(32).toString('hex');
    const entry = roster.reviewers[0];
    roster.workspace = workspace;
    entry.keyHash = digest(key);
    entry.expires = Date.now() + 60000;
    entry.evidence = 'Synthetic local CLI reviewer vector';
    const writeRoster = () => writeFile(registry, JSON.stringify(roster), { mode: 0o600 });
    const rounds = (command, fields = {}) => post(reviewerSession, 'reviews', {
      workspace, apiVersion: 1, task: task.id, command, ...fields,
    });
    await writeRoster();
    assert.ok(rounds('read').unverifiedReviewers.includes(entry.profile.id));
    entry.profile.qualified = true;
    await writeRoster();
    const invitation = {
      mode: 'advice', revision: state().revision, previous: null, question: 'Is the currency clear?',
      deadline: Date.now() + 55000, seats: [],
      panel: { ids: [entry.profile.id], minimum: 1, required: [entry.profile.id], diversity: 'identity' },
    };
    const preview = rounds('preview', invitation);
    const { id: round } = rounds('open', { ...invitation, consent: preview.consent });
    const read = { ...scope, task: task.id, round, command: 'read' };
    // The operator registry and both local clients use the exact same key bytes.
    const direct = await fetch(host.url + '/api/connections/reviewer', {
      method: 'POST', signal: AbortSignal.timeout(8000), redirect: 'error',
      headers: { origin: host.url, 'content-type': 'application/json', 'x-veritas-reviewer': key },
      body: JSON.stringify(read),
    });
    assert.equal(direct.status, 200);
    const hexPacket = await direct.json();
    machine('connections/reviewer', randomBytes(32).toString('hex'), read, 1);
    const view = machine('connections/reviewer', key, read);
    assert.deepEqual(view, hexPacket);
    assert.equal(view.question, invitation.question);
    assert.deepEqual(view.checks.map((check) => check.key), [reply.body[0].check]);
    const submit = { ...read, command: 'submit', reply: { ...reply, attempt: view.attempt, revision: view.revision } };
    const recorded = machine('connections/reviewer', key, submit);
    assert.deepEqual(machine('connections/reviewer', key, submit), recorded);
    const result = rounds('read');
    assert.equal(result.agentProgress.received, 1);
    assert.equal(result.agentReplies[entry.profile.id].body[0].observation, reply.body[0].observation);
    roster.reviewers = [];
    await writeRoster();
    machine('connections/reviewer', key, read, 1);
    run(reviewerSession, ['logout']);
    results.reviewer = { wrongKeyDenied: true, oneRecordedReply: true, identicalReplyReplayed: true,
      withdrawnKeyDenied: true, httpAndCliMatchWithHexKey: true };
  }
  run(ownerSession, ['logout']);

  console.log(JSON.stringify({
    nativeSha256: digest(await readFile(binary)),
    cliGuideSha256: digest(await readFile(new URL('../../docs/CLI-GUIDE.md', import.meta.url))),
    reviewerExampleSha256: digest(source),
    fixtureSha256: digest(await readFile(new URL(import.meta.url))),
    results,
  }, null, 2));
} finally {
  try {
    await host?.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
