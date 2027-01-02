// RS00 calls the reservation, checklist and status APIs directly. Run their
// native equivalents at the declared checkout, separately from HTTP checks.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = {
  reservation: {
    pkg: 'veritas-storage', target: ['--lib'],
    test: 'task::connections::reservation::tests::durable_internal_reservation_matches_frozen_connection_trace',
    marker: 'CANDIDATE_CONNECTION_TRACE ', source: 'issue:2467', surface: 'connection',
    cases: ['durable-request-reconciliation'],
  },
  workers: {
    pkg: 'veritas-worker', target: ['--lib'],
    test: 'candidate_checklist::candidate_checklist_matches_four_frozen_worker_traces',
    marker: 'CANDIDATE_WORKER_TRACES ', source: 'issue:2482', surface: 'worker',
    cases: ['worker-builtin', 'worker-independent-stdio', 'worker-cancel', 'worker-oversize'],
  },
  rex: {
    pkg: 'veritas-worker', target: ['--test', 'providers'],
    test: 'rex_status_matches_frozen_provider_trace',
    marker: 'CANDIDATE_REX_TRACE ', source: 'issue:1919', surface: 'provider',
    cases: ['rex-sanitized-status'],
  },
};

export function domainRows(group, stdout) {
  const { marker, source, surface, cases } = fixtures[group];
  assert.equal(stdout.match(/^test result: ok\. 1 passed; 0 failed;/gm)?.length, 1);
  const records = stdout.split(/\r?\n/).filter(line => line.startsWith(marker));
  assert.equal(records.length, 1);
  const rows = [JSON.parse(records[0].slice(marker.length))].flat();
  assert.deepEqual(rows.map(row => [row.source, row.surface, row.scenario]).sort(),
    cases.map(name => [source, surface, name]).sort());
  return rows;
}

function checkSource(revision) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', 'HEAD'), revision);
  assert.equal(git('status', '--porcelain', '--untracked-files=normal'), '');
}

export function captureDomain(group, revision) {
  const { pkg, target, test } = fixtures[group];
  checkSource(revision);
  const stdout = execFileSync('cargo', [
    'test', '-j2', '--offline', '--locked', '-p', pkg, ...target, test, '--', '--exact', '--nocapture',
  ], { cwd, encoding: 'utf8', timeout: 180_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CARGO_NET_OFFLINE: 'true', RUST_TEST_THREADS: '2' } });
  checkSource(revision);
  return domainRows(group, stdout);
}
