import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyAssignments } from './coding-results.mjs';

test('each independent profile runs once and failures survive a later success', () => {
  const good = profile => ({ status: 0, stdout: JSON.stringify({ agent: profile, passed: true }) });
  const runs = {
    timed: { error: { code: 'ETIMEDOUT' }, status: null },
    malformed: { status: 31, stdout: 'private output' },
    wrong: good('other'),
    stopped: { ...good('stopped'), status: 1 },
    setup: { status: 31, stdout: '{"agent":"setup","passed":false,"reason":"SETUP-01"}' },
    hidden: { status: 31, stdout: '{"agent":"hidden","reason":"private output"}' },
    last: good('last'),
  };
  const rows = [];
  assert.equal(verifyAssignments(Object.keys(runs), id => runs[id], row => rows.push(row)), false);
  assert.deepEqual(rows.map(r => r.profile), Object.keys(runs));
  assert.deepEqual(rows.map(r => r.reason), [
    'timeout', 'missing or invalid result', 'profile mismatch', 'app exited unsuccessfully',
    'SETUP-01', 'unverified evidence', null,
  ]);
  assert.equal(rows.at(-1).passed, true);
  assert.ok(!JSON.stringify(rows).includes('private output'));
  assert.equal(verifyAssignments(['first'], good, () => {}), true);
});

test('a failed installation check stops dispatch for all remaining profiles', () => {
  const attempts = [];
  assert.throws(() => verifyAssignments(['first', 'second'], id => {
    attempts.push(id);
    throw Error('action changed');
  }, () => assert.fail()), /action changed/);
  assert.deepEqual(attempts, ['first']);
});
