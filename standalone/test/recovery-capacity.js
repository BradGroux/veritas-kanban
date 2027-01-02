// Isolate private restore from the ten-minute delivery exercise.
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { connectionRuns } from '../connection-runs.js';
import { readPrivate, validatePrivate, restorePrivate } from '../private-backup.js';
import { identify, raw } from '../../scripts/rust-reference/capacity-report.mjs';
const preflight = process.argv[2] === '--preflight';
assert.equal(process.argv.length, preflight ? 3 : 2);
const build = identify('recovery', preflight);
assert.ok(!build.engine || build.engine === 'node', 'Unset VERITAS_TEST_NATIVE for reference storage');
const count = preflight ? 12 : 60000,
  dir = mkdtempSync(join(os.tmpdir(), 'veritas-capacity-'));
try {
  const db = connectionRuns(dir, 'local', () => true);
  const { grantId, generation } = db.manage('owner', 'create', {
    caller: 'local',
    project: 'launch',
    action: 'fixture',
    edition: '1',
    fields: ['text'],
    maxConcurrent: 1,
    maxMillis: 30000,
    maxCents: 0,
    maxRequests: count,
    approval: false,
    expires: Date.now() + 3600000,
  });
  const identity = { caller: 'local', project: 'launch', grantId, generation };
  db.manage('owner', 'resume', grantId);
  function request(i) {
    const input = {
      key: String(i),
      project: 'launch',
      action: 'fixture',
      edition: '1',
      fields: { text: '' },
    };
    input.fields.text = 'x'.repeat(4096 - Buffer.byteLength(JSON.stringify(input)));
    return input;
  }
  const input = request(100000);
  const receipt = db.submit(identity, input, 0);
  db.advance(grantId, receipt.id, 'start');
  db.close();
  const snapshot = readPrivate(dir, 'local');
  const jobs = snapshot.connection_jobs;
  const policy = snapshot.connection_policies[0];
  policy.used = count;
  for (let i = 1; i < count; i++) {
    const id = randomUUID(),
      key = String(100000 + i);
    jobs.push({ ...jobs[0], seq: i + 1, id, requestKey: key, status: 'succeeded', result: id });
    snapshot.connection_inputs.push({ job: id, payload: JSON.stringify({ ...input, key }) });
  }
  validatePrivate(snapshot, []);
  const restored = join(dir, 'restored');
  mkdirSync(restored);
  const start = performance.now();
  restorePrivate(restored, 'local', snapshot);
  assert.equal(policy.state, 'active');
  assert.equal(jobs[0].status, 'running');
  const result = {
    count,
    restoreMs: performance.now() - start,
    peakKiB: process.resourceUsage().maxRSS,
  };
  console.log(raw ? JSON.stringify({
    ...build, ...result, case: 'recovery', preflight, verified: jobs.length,
    uncertain: jobs.filter(job => job.status === 'running').length,
    node: process.version, os: os.release(), cpu: os.cpus()[0].model,
  }) : result);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
