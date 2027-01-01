// Validate saved case streams without running applications. The summary contains
// fixture IDs and outcomes only. Never copy process output into the report.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inventory, expectedBrowser } from './client-cases.mjs';

const separate = new Set(['installed-archive', 'installed-provider']);
const root = new URL('../../', import.meta.url);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function fileDigest(path) {
  assert.ok(isAbsolute(path));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function checkRun(row, run, engine) {
  const fail = reason => { throw Error(row.id + ' / ' + engine + ' / ' + reason); };
  if (run?.engine !== engine || run.status !== 0 || run.result !== 'pass' || run.signal !== null ||
      run.expired !== false || run.overflow !== false) fail('unsuccessful process');
  const env = run.environment;
  const browser = expectedBrowser(row);
  if (env?.isolation !== 'macOS loopback-only' || env.home !== 'disposable' || env.browser !== browser)
    fail('unexpected environment');
  if (engine === 'native') {
    const { nativeAttempts, nativeServers, nativeCommands } = run;
    if (![nativeServers, nativeCommands].every(count => Number.isSafeInteger(count) && count >= 0) ||
        nativeAttempts !== nativeServers + nativeCommands || !nativeAttempts ||
        (row.evidence.server && !nativeServers) || (row.evidence.nativeCli && !nativeCommands))
      fail('missing native execution');
  } else if (run.nativeAttempts !== null) fail('unexpected native execution');
  const args = [...run.argv];
  if (args[2] !== '--test-reporter' || basename(args[3]) !== 'client-cases-report.mjs')
    fail('missing test reporter');
  args.splice(2, 2);
  if (JSON.stringify(args) !== JSON.stringify(row.argv)) fail('changed test selection');
  const expected = new Set([row, ...row.subtests].map((entry, i) =>
    JSON.stringify([i !== 0, entry.name, entry.line])));
  for (const line of run.stdout.split('\n').filter(Boolean)) {
    const event = JSON.parse(line);
    if (!Number.isSafeInteger(event.level) || event.level < 0 || event.type !== 'test:pass' ||
        event.skip || event.todo || !expected.delete(JSON.stringify([event.level > 0, event.name, event.line])))
      fail('unexpected, skipped or duplicate test');
  }
  if (expected.size) fail('missing test');
}

// A scoped rerun can fill a gap. Never choose the best result from two
// overlapping reports. A new candidate requires its own inventory and runs.
export function clientEvidence(plan, candidate, streams) {
  assert.match(candidate.revision, /^[0-9a-f]{40}$/);
  assert.match(candidate.nativeSha256, /^[0-9a-f]{64}$/);
  if (candidate.webkitSha256 !== null) assert.match(candidate.webkitSha256, /^[0-9a-f]{64}$/);
  const registered = new Map(plan.cases.map(row => [row.id, row]));
  assert.equal(registered.size, plan.cases.length);
  const observed = new Set();
  const reports = [];
  for (const bytes of streams) {
    const lines = bytes.toString().trimEnd().split('\n').map(line => JSON.parse(line));
    const header = lines.shift();
    const end = lines.pop();
    assert.ok(header.event === 'start' && header.clean === true && header.inventoryId === plan.inventoryId &&
      header.revision === candidate.revision, 'Dirty checkout, wrong revision or inventory');
    assert.ok(end?.event === 'end' && end.completed === true && [0, 1].includes(end.exitCode),
      'Unsuccessful or interrupted stream');
    const paired = ['selected', 'paired'].includes(header.scope);
    assert.ok(paired || ['reference', 'selected-reference'].includes(header.scope), 'Unsupported report scope');
    assert.equal(header.nativeSha256, paired ? candidate.nativeSha256 : null, 'Wrong host');
    assert.ok(lines.length && header.selected.length === lines.length, 'Incomplete stream');
    assert.equal(new Set(header.selected).size, lines.length, 'Duplicate selection');
    const unverified = [];
    for (const [index, record] of lines.entries()) {
      const row = registered.get(record.id);
      assert.ok(record.event === 'case' && row && row.id === header.selected[index] &&
        !separate.has(row.kind) && (row.kind === 'paired') === paired, 'Wrong case or scope');
      assert.ok(!observed.has(row.id), row.id + ' duplicate case');
      if (record.result === 'unverified') {
        assert.ok(Array.isArray(record.runs) && record.runs.some(run => run.result && run.result !== 'pass'),
          'Missing failed attempt');
        unverified.push(row.id);
        continue;
      }
      if (row.profile === 'webkit') {
        assert.ok(candidate.webkitSha256, 'Missing WebKit');
        assert.equal(header.webkitSha256, candidate.webkitSha256, 'Wrong WebKit');
      }
      const engines = paired ? ['reference', 'native'] : ['reference'];
      assert.ok(record.result === 'pass' && record.runs.length === engines.length, row.id + ' incomplete');
      engines.forEach((engine, i) => checkRun(row, record.runs[i], engine));
      observed.add(row.id);
    }
    assert.equal(end.exitCode, unverified.length ? 1 : 0, 'Inconsistent stream status');
    reports.push({ sha256: digest(bytes), scope: header.scope, cases: lines.length, unverified });
  }
  const cases = plan.cases.map(row => ({
    id: row.id, kind: row.kind, profile: row.profile, nested: row.subtests.length,
    result: separate.has(row.kind) ? 'separate' : observed.has(row.id)
      ? row.kind === 'paired' ? 'paired-pass' : 'reference-pass' : 'missing',
  }));
  const counts = Object.fromEntries(['paired-pass', 'reference-pass', 'missing', 'separate'].map(
    result => [result, cases.filter(row => row.result === result).length]));
  return { version: 1, inventoryId: plan.inventoryId, candidate, reports, counts,
    localComplete: counts.missing === 0, cases,
    companionFiles: plan.extraFiles, conditionalBranches: plan.conditionalBranches };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [native, webkit, ...files] = process.argv.slice(2);
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    const revision = git('rev-parse', 'HEAD');
    assert.equal(git('status', '--porcelain'), '');
    const candidate = { revision, nativeSha256: await fileDigest(native), webkitSha256: webkit === '-' ? null : await fileDigest(webkit) };
    const report = clientEvidence(inventory(), candidate, files.map(path => readFileSync(path)));
    assert.equal(git('rev-parse', 'HEAD'), revision);
    assert.equal(git('status', '--porcelain'), '');
    console.log(JSON.stringify(report, null, 2));
    if (!report.localComplete) process.exitCode = 1;
  } catch (error) {
    // Keep untrusted log contents and local paths out of diagnostics.
    console.error(error.message.match(/^standalone\/test\/[\w.-]+:\d+/)?.[0] ??
      'Invalid client evidence. Check the clean revision, browser, host and complete case streams.');
    process.exitCode = 1;
  }
}
