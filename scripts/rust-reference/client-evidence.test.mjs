import assert from 'node:assert/strict';
import test from 'node:test';
import { clientEvidence } from './client-evidence.mjs';

const candidate = { revision: 'a'.repeat(40), nativeSha256: 'b'.repeat(64), webkitSha256: 'c'.repeat(64) };
const base = { name: 'example', line: 12, evidence: {}, argv: ['node', '--test', 'case.test.js'],
  profile: 'default', subtests: [{ name: 'dark', line: 15 }, { name: 'light', line: 15 }] };
const plan = { inventoryId: 'd'.repeat(64), cases: [
  { ...base, id: 'paired', kind: 'paired', profile: 'webkit', evidence: { server: true, nativeCli: true } },
  { ...base, id: 'storage', kind: 'reference-storage' },
  { ...base, id: 'archive', kind: 'installed-archive' },
  { ...base, id: 'rust', kind: 'native-only', evidence: { server: true } },
], extraFiles: [{ kind: 'helper' }], conditionalBranches: [{ setting: 'TEST_PI' }] };
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
function stream(index) {
  const row = plan.cases[index];
  const rust = row.kind === 'native-only', paired = row.kind === 'paired' || rust;
  const runs = (rust ? ['native'] : paired ? ['reference', 'native'] : ['reference']).map(engine => ({
    engine, result: 'pass', status: 0, signal: null, expired: false, overflow: false,
    nativeAttempts: engine === 'native' ? 2 : null,
    ...(engine === 'native' ? { nativeCommands: 1, nativeServers: 1 } : {}),
    environment: { isolation: 'macOS loopback-only', home: 'disposable', browser: row.kind === 'paired' ? 'WebKit' : null },
    argv: ['node', '--test', '--test-reporter', '/private/client-cases-report.mjs', 'case.test.js'],
    stdout: jsonl([...row.subtests, row].map(({ name, line }, i) =>
      ({ name, line, level: i === 2 ? 0 : 1, type: 'test:pass' }))), stderr: 'private process log',
  }));
  return [
    { ...candidate, event: 'start', clean: true, inventoryId: plan.inventoryId, selected: [row.id],
      scope: paired ? 'selected' : 'reference', nativeSha256: paired ? candidate.nativeSha256 : null },
    { event: 'case', id: row.id, runs, result: 'pass' },
    { event: 'end', completed: true, exitCode: 0 },
  ];
}
const check = (...streams) => clientEvidence(plan, candidate, streams.map(jsonl));

test('keeps a separate result for each local and installed case', () => {
  assert.equal(check(stream(0)).localComplete, false);
  const report = check(stream(1), stream(0), stream(3));
  assert.equal(report.localComplete, true);
  assert.deepEqual(report.counts, { 'paired-pass': 1, 'native-pass': 1, 'reference-pass': 1, separate: 1, missing: 0 });
  assert.deepEqual(check(stream(1), stream(0)).cases[3].missingEngines, ['native']);
  const nodeOnly = stream(3);
  Object.assign(nodeOnly[0], { scope: 'reference', nativeSha256: null });
  assert.throws(() => check(nodeOnly), /Wrong case or scope/);
  assert.equal(report.cases[0].nested, 2);
  assert.deepEqual(report.conditionalBranches, plan.conditionalBranches);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.throws(() => check(stream(2)));
  assert.throws(() => check(stream(0), stream(0)), /duplicate case/);
});

test('rejects incomplete or mismatched streams even if the summary says pass', () => {
  for (const change of [
    log => log[0].clean = false, log => log.pop(), log => log[2].completed = false, log => log[2].exitCode = 1,
    log => log[0].nativeSha256 = '1'.repeat(64), log => log[0].webkitSha256 = '1'.repeat(64),
    log => log[0].revision = 'e'.repeat(40), log => log[0].inventoryId = 'f'.repeat(64),
    log => log[0].selected.push('other'), log => log[0].scope = 'reference',
    log => log[1].id = 'storage', log => log[1].runs.pop(), log => log[1].runs.reverse(),
    log => log[1].runs[1].nativeCommands = 0, log => log[1].runs[1].nativeServers = 0,
    log => log[1].runs[0].expired = true, log => log[1].runs[1].argv.pop(),
    log => log[1].runs[0].environment.browser = 'Chrome',
    log => log[1].runs[0].stdout = log[1].runs[0].stdout.replace('dark', 'light'),
    log => log[1].runs[1].stdout = log[1].runs[1].stdout.replace('test:pass', 'test:fail'),
    log => log[1].runs[0].stdout = log[1].runs[0].stdout.replace('{', '{"skip":true,'),
    log => log[1].runs[1].stdout = log[1].runs[1].stdout.split('\n').slice(1).join('\n'),
  ]) {
    const input = stream(0);
    change(input);
    assert.throws(() => check(input), String(change));
  }
});

test('keeps the failed attempt and accepts only a matching missing case on retry', () => {
  const failed = stream(1);
  failed[1].result = 'unverified';
  failed[1].runs[0].result = 'fail';
  failed[1].runs[0].status = 1;
  failed[2].exitCode = 1;
  const retry = stream(1);
  retry[0].scope = 'selected-reference';
  assert.equal(check(stream(0), stream(3), failed).counts.missing, 1);
  const result = check(stream(0), failed, retry, stream(3));
  assert.deepEqual(result.reports[1].unverified, ['storage']);
  assert.equal(result.localComplete, true);
  assert.throws(() => check(retry, failed), /duplicate case/);
  assert.throws(() => check([...failed.slice(0, 2), { event: 'invalid' }, failed[2]], retry));
  failed[2].exitCode = 0;
  assert.throws(() => check(failed, retry));
  const partial = stream(0);
  partial[0].scope = 'selected-reference';
  partial[0].nativeSha256 = null;
  partial[1].runs.pop();
  assert.throws(() => check(partial, retry));
  const noWebkit = { ...candidate, webkitSha256: null };
  assert.throws(() => clientEvidence(plan, noWebkit, [jsonl(stream(0))]));
  assert.equal(clientEvidence(plan, noWebkit, [jsonl(retry)]).counts['reference-pass'], 1);
});

test('a split retry fills only the failed engine and keeps the original pair', () => {
  for (const index of [0, 1]) {
    const failed = stream(0);
    const engine = failed[1].runs[index].engine;
    failed[1].result = 'unverified';
    failed[1].runs[index].result = 'fail';
    failed[1].runs[index].status = 1;
    failed[2].exitCode = 1;
    const retry = stream(0);
    retry[0].scope = 'selected-' + engine;
    if (index === 0) retry[0].nativeSha256 = null;
    retry[1].runs = [retry[1].runs[index]];
    assert.deepEqual(check(failed).cases[0].missingEngines, [engine]);
    const report = check(failed, retry);
    assert.equal(report.cases[0].result, 'paired-pass');
    assert.deepEqual(report.reports[0].unverified, ['paired']);
    assert.throws(() => check(retry));
    assert.throws(() => check(failed, stream(0)));
    assert.throws(() => check(failed, retry, retry));
    retry[0].webkitSha256 = '0'.repeat(64);
    assert.throws(() => check(failed, retry));
  }
});
