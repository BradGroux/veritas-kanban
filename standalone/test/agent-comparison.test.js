import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { compareAgents, chooseAgent } from '../agent-comparison.js';
const file = '../docs/v7/examples/agent-comparison.json';
const load = () => JSON.parse(readFileSync(file));
test('offline comparison explains failures and cannot enable a profile', () => {
  const runs = load(),
    a = runs[0].profile;
  const report = JSON.parse(execFileSync(process.execPath, ['vk.js', 'compare-agents', file]));
  assert.deepEqual(report, compareAgents(runs));
  assert.equal(report[1].checks[1].passed, false);
  assert.equal(report[1].checks[1].actualCents, null);
  assert.throws(() => chooseAgent(runs, a, () => [a]), /eligible/);
});
test('require identical inputs and fixed version within each run', () => {
  for (const change of [
    { input: 'changed' },
    { profile: { ...load()[0].profile, version: '2' } },
    { attempt: load()[1].results[1].attempt },
  ]) {
    const runs = load();
    Object.assign(runs[0].results[0], change);
    assert.throws(() => compareAgents(runs), /configuration/);
  }
});
test('selection checks eligibility again after configuration change or revocation', () => {
  const runs = load(),
    a = runs[0].profile,
    previous = { ...a };
  for (const r of runs) r.kind = 'observed';
  assert.deepEqual(
    chooseAgent(runs, a, () => [a]),
    a
  );
  assert.throws(() => chooseAgent(runs, a, () => []), /eligible/);
  for (const r of [runs[0], ...runs[0].results]) r.profile.settings = 'updated';
  assert.throws(() => chooseAgent(runs, a, () => [previous]), /eligible/);
  assert.deepEqual(
    chooseAgent(runs, a, () => [a]),
    a
  );
  runs[0].results[0].actualCents = null;
  assert.throws(() => chooseAgent(runs, a, () => [a]), /eligible/);
  runs[0].results[0].actualCents = 0;
  runs[0].results[0].output = 'wrong';
  assert.throws(() => chooseAgent(runs, a, () => [a]), /eligible/);
});
