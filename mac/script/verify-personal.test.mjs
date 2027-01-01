import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyPersonal } from './verify-personal.mjs';

const revision = 'a'.repeat(40);
const build = 123;
function fixture() {
  const rows = [];
  for (const channel of ['direct', 'testflight'])
    for (const dark of [false, true])
      for (const resume of [false, true])
        rows.push({
          channel, dark, resume, bundle: 'io.digitalmeld.veritas.mac', version: '7.0.0', revision, build,
          history: 'b'.repeat(64), plan: 'c'.repeat(64), planBytes: 353,
          checks: ['brief', 'self', 'apply', 'planner', 'plan-export', 'plan-import'],
        });
  return { schema: 'veritas-personal-v1', revision, build, rows };
}
test('personal evidence covers all signed channel, appearance and relaunch combinations', () => {
  verifyPersonal(fixture(), revision, build);
  for (let i = 0; i < 8; i++) {
    const report = fixture();
    report.rows.splice(i, 1);
    assert.throws(() => verifyPersonal(report, revision, build));
    const duplicate = fixture();
    duplicate.rows[i] = duplicate.rows[(i + 1) % 8];
    assert.throws(() => verifyPersonal(duplicate, revision, build));
  }
});
test('each personal result needs an exact app identity, both digests and all interactions', () => {
  for (const key of Object.keys(fixture().rows[0])) {
    const report = fixture();
    delete report.rows[7][key];
    assert.throws(() => verifyPersonal(report, revision, build));
  }
  for (const change of [
    { history: 'd'.repeat(64) }, { plan: 'd'.repeat(64) }, { planBytes: 0 }, { passed: false },
    { build: build - 1 }, { revision: 'e'.repeat(40) }, { version: '7.0.1' }, { bundle: 'other' },
  ]) {
    const report = fixture();
    Object.assign(report.rows[1], change);
    assert.throws(() => verifyPersonal(report, revision, build));
  }
  for (let i = 0; i < 6; i++) {
    const report = fixture();
    report.rows[4].checks.splice(i, 1);
    assert.throws(() => verifyPersonal(report, revision, build));
  }
});
