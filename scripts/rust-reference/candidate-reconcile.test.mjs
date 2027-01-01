import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { candidateChecks } from './candidate-checks.mjs';
import { projectInvitation } from './candidate-invitation.mjs';
import { projectMac } from './candidate-mac.mjs';
import { candidatePlan, candidateReceipt, reviewCandidate } from './candidate-reconcile.mjs';

const reference = new URL('../../docs/v7/rust/reference/', import.meta.url);
const catalog = readFileSync(new URL('catalog.json', reference));
const frozen = readFileSync(new URL('traces.json', reference));
const trace = JSON.parse(frozen)[0];
const traceId = 'issue:1902/http/workspace-invitation';
const producer = candidateChecks[traceId].producer;
const candidate = { revision: '1'.repeat(40), binarySha256: '2'.repeat(64) };
const plan = candidatePlan(catalog, frozen);
const receipt = () => candidateReceipt(plan, candidate, producer, [structuredClone(trace)]);
const verify = (receipts, mapping = plan) => reviewCandidate(mapping, catalog, frozen, candidate, receipts);

test('maps every frozen scenario, counts every event, and shows missing projectors', () => {
  assert.equal(plan.scenarios.length, 43);
  assert.equal(plan.scenarios.reduce((count, row) => count + row.events, 0), 336);
  const result = verify([]);
  assert.equal(result.complete, false);
  assert.equal(result.matched, 0);
  assert.equal(result.scenarios.find(({ id }) => id === traceId).result, 'missing-receipt');
  const gaps = result.scenarios.filter(({ result: status }) => status === 'missing-projector');
  assert.deepEqual(gaps, []);
  assert.equal(plan.scenarios.reduce((count, row) => count + row.nativeEvents, 0), 352);
  const oversize = result.scenarios.find(({ id }) => id === 'issue:2482/worker/worker-oversize');
  assert.ok(oversize.checks.some(({ path }) => path.endsWith('/candidate-worker.mjs')));
  assert.equal(oversize.result, 'missing-receipt');
});

test('accepts the exact native projection but leaves all other scenarios pending', () => {
  const result = verify([receipt()]);
  assert.equal(result.complete, false);
  assert.equal(result.matched, 1);
  assert.equal(result.scenarios.find(({ id }) => id === traceId).result, 'matched');
});

test('a one-scenario fixture completes only when its whole frozen trace matches', () => {
  const input = JSON.stringify([trace]);
  const one = candidatePlan(catalog, input, { [traceId]: candidateChecks[traceId] });
  const observed = candidateReceipt(one, candidate, producer, [trace]);
  assert.equal(reviewCandidate(one, catalog, input, candidate, [observed]).complete, true);
});

test('rejects uncovered frozen scenarios, extra mappings, and a rehashed truncated plan', () => {
  const map = { ...candidateChecks };
  delete map[traceId];
  assert.throws(() => candidatePlan(catalog, frozen, map), /issue:1902\/http\/workspace-invitation missing candidate mapping/);
  assert.throws(() => candidatePlan(catalog, frozen, { ...candidateChecks, unexpected: {} }), /Unexpected mapping/);
  const { planSha256: ignored, ...truncated } = plan;
  truncated.scenarios = truncated.scenarios.slice(0, 1);
  const replaced = {
    ...truncated, planSha256: createHash('sha256').update(JSON.stringify(truncated)).digest('hex'),
  };
  assert.throws(() => verify([], replaced), /issue:1908\/http\/independent-clients-revision-conflict missing from candidate plan/);
});

test('rejects receipts for another plan, revision, executable, publisher, or producer', () => {
  for (const [change, reason] of [
    [(row) => { row.planSha256 = '3'.repeat(64); }, /Stale candidate trace plan/],
    [(row) => { row.candidate.revision = '3'.repeat(40); }, /different candidate/],
    [(row) => { row.candidate.binarySha256 = '3'.repeat(64); }, /different candidate/],
    [(row) => { row.engine = 'reference'; }, /native candidate trace receipt/],
    [(row) => { row.producer = { ...row.producer, sha256: '3'.repeat(64) }; }, /missing registered candidate projector/],
    [(row) => { row.traces = []; }, /no observed candidate traces/],
  ]) {
    const evidence = receipt();
    change(evidence);
    assert.throws(() => verify([evidence]), reason);
  }
});

test('rejects duplicate receipts and traces from other collectors', () => {
  assert.throws(() => verify([receipt(), receipt()]), /duplicate candidate evidence/);
  const evidence = receipt();
  evidence.traces.push(JSON.parse(frozen).find(row => row.scenario === 'worker-oversize'));
  assert.throws(() => verify([evidence]), /issue:2482\/worker\/worker-oversize missing registered candidate projector/);
});

test('preserves strict statuses and order and rejects undeclared or unsafe trace fields', () => {
  for (const [change, reason] of [
    [(events) => { events[0].status = 403; }, /event:0\/status changed/],
    [(events) => { [events[0], events[1]] = [events[1], events[0]]; }, /event:0\/status changed/],
    [(events) => { events.pop(); }, /event count changed/],
    [(events) => { events[0].extra = 'more'; }, /event:0 changed/],
    [(events) => { events[0].token = 'fictional'; }, /unsafe evidence field/],
  ]) {
    const evidence = receipt();
    change(evidence.traces[0].events);
    assert.throws(() => verify([evidence]), reason);
  }
});

test('invitation projector records observed replies without returning private inputs', async () => {
  const scripted = [
    [401, { error: 'Sign in again.' }],
    [403, { error: 'Unrecognized origin.' }],
    [200, { recovery: 'fictional recovery material' }],
    [409, { error: 'This workspace already has an owner.' }],
    [200, { code: 'fictional invitation material' }],
    [200, {}],
    [403, { error: 'Invalid or expired invitation.' }],
  ];
  const calls = [];
  let nextClient = 0;
  const observed = await projectInvitation({
    login: { username: 'fictional-owner' },
    client() {
      const slot = nextClient++;
      const session = {};
      return {
        session,
        async call(path, body, options) {
          const [status, reply] = scripted[calls.length];
          calls.push([slot, path, options.remote]);
          if (status === 200 && ['setup', 'join'].includes(path)) {
            session.actor = 'fictional actor ' + slot;
            session.cookie = 'fictional session';
          }
          if (path === 'join') assert.equal(body.code, 'fictional invitation material');
          return { status, body: reply };
        },
      };
    },
  });
  assert.deepEqual(calls, [
    [0, 'save', false], [0, 'setup', false], [1, 'setup', false], [0, 'setup', false],
    [1, 'invite', false], [2, 'join', false], [0, 'join', false],
  ]);
  assert.deepEqual(observed, trace);
  assert.doesNotMatch(JSON.stringify(observed), /fictional/);
});


test('Mac projection preserves exact line order and requires Rust and one loopback call', () => {
  const [personal, hosted] = JSON.parse(frozen).filter(row => row.surface === 'mac');
  const offline = ['Embedded Rust checked the Personal Board task save.', ...personal.events.map(row => row.status)].join('\n');
  const connected = hosted.events.slice(1, -1).map(row => row.status).join('\n');
  const evidence = projectMac(offline, connected, 200, 1);
  assert.deepEqual(evidence, [personal, hosted]);
  assert.throws(() => projectMac(offline.split('\n').slice(1).join('\n'), connected, 200, 1), /observations changed/);
  assert.throws(() => projectMac(offline, connected.split('\n').reverse().join('\n'), 200, 1), /observations changed/);
  assert.throws(() => projectMac(offline, connected, 200, 2), /must receive one request/);
});

test('Mac evidence requires matching debug executable and Personal bundle digests', () => {
  const traces = JSON.parse(frozen).filter(row => row.surface === 'mac');
  const path = candidateChecks['issue:1900/mac/mac-debug-window-separation'].producer;
  const native = { ...candidate, mac: { debugBinarySha256: '3'.repeat(64), personalAssetSha256: '4'.repeat(64) } };
  const observed = candidateReceipt(plan, native, path, traces);
  assert.throws(() => verify([observed]), /different Mac fixture/);
  for (const artifact of Object.keys(native.mac)) {
    const wrong = { ...native, mac: { ...native.mac, [artifact]: '5'.repeat(64) } };
    assert.throws(() => reviewCandidate(plan, catalog, frozen, wrong, [observed]), /different Mac fixture/);
  }
  assert.equal(reviewCandidate(plan, catalog, frozen, native, [receipt(), observed]).matched, 3);
});

test('native differences stay visible and cannot hide an old revision, an altered receipt or a failed stop', () => {
  const reference = JSON.parse(frozen);
  const native = structuredClone([reference[6], reference[7], reference[13], reference[15]]);
  const [backup, dispatcher, cli, caller] = native.map(row => row.events);
  backup[0].format = 'veritas-native-7.1';
  Object.assign(backup[1].inventory, { privateReviews: 0, workerJobs: 0, connectionRequests: 0, workflowRuns: 0 });
  backup[7].revision = 8;
  for (const event of dispatcher) if (event.dispatcher) event.dispatcher.synthetic = false;
  cli[5].status = 0;
  cli[12].stderr = 'Use a private session file owned by this user.\n';
  caller[10].status = 0;
  const publisher = candidateChecks['issue:1867/storage/backup-restore-without-old-access'].producer;
  const check = rows => verify([candidateReceipt(plan, candidate, publisher, rows)]);
  const result = check(native);
  assert.equal(result.nativeContracts, 4);
  assert.equal(result.matched, 0);
  assert.equal(result.complete, false);
  assert.equal(result.scenarios.filter(row => row.result === 'native-contract' && row.nativeDifference).length, 4);
  for (const alter of [
    rows => { rows[0].events[7].revision = 7; },
    rows => { rows[0].events[0].counts.audit--; },
    rows => { rows[0].events[1].inventory.workerJobs++; },
    rows => { rows[1].events[0].dispatcher.synthetic = true; },
    rows => { rows[1].events[1].dispatcher.revision++; },
    rows => { rows[2].events[5].status = 1; },
    rows => { rows[2].events[12].stderr = 'Other error'; },
    rows => { rows[3].events[10].status = 'SIGKILL'; },
  ]) {
    const rows = structuredClone(native);
    alter(rows);
    assert.throws(() => check(rows), /changed/);
  }
});

test('requires a single successful domain test and exactly one complete fixture record', async () => {
  const { domainRows } = await import('./candidate-domain.mjs');
  const row = JSON.parse(frozen).find(t => t.source === 'issue:1919');
  const marker = 'CANDIDATE_REX_TRACE ' + JSON.stringify(row) + '\n';
  const ok = 'test result: ok. 1 passed; 0 failed;';
  assert.deepEqual(domainRows('rex', marker + ok), [row]);
  for (const output of [ok, marker, marker + marker + ok, marker + ok.replace('1 passed', '0 passed'),
    marker.replace('issue:1919', 'issue:1920') + ok]) {
    assert.throws(() => domainRows('rex', output));
  }
  row.events[0].status = 'Finished';
  const evidence = candidateReceipt(plan, candidate, 'scripts/rust-reference/candidate-domain.mjs', [row]);
  assert.throws(() => verify([evidence]));
});
