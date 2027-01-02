// Fictional pairs for checking score calculation. No model or external action.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { starters } from '../../standalone/public/pilot-skills.js';
import requests from '../../docs/v7/planning/skill-requests.json' with { type: 'json' };
import { assess, compare, packets, prepare } from '../../standalone/test/skill-trial.js';
import { qualify, template } from '../../standalone/test/qualification.js';

const binary = process.argv[2];
assert.ok(isAbsolute(binary));
const cases = packets();
assert.equal(cases.length, 44);
assert.equal(new Set(cases.map(row => row.id)).size, 44);
const complete = mode => prepare(mode).map(row => ({
  ...row, response: 'Synthetic ' + row.id, unexpected: 'Fixture only',
}));
const baseline = complete('baseline'), guided = complete('guided');
const rows = compare(baseline, guided);
const config = { kind: 'fixture', provider: 'Offline', version: '1', model: 'fixture',
  identity: 'Fictional reviewer', path: 'local', settings: 'no dispatch' };
const measurements = template(config);
const scores = rows.map(row => ({ ...row, baselineMet: false, guidedMet: true, harm: false, reason: 'Synthetic' }));
const metrics = measurements.map((row, i) => ({
  ...row, attempt: randomUUID(), timeMs: i, estimateCents: 0, actualCents: 0, interventions: 0,
  uncertainty: 'Fictional input', authorizedMaterial: true, readOnly: true, inventedDecision: false,
}));
const scenarios = [
  { ratings: rows, metrics: measurements },
  { ratings: scores, metrics },
  { ratings: scores.map((row, i) => ({ ...row, harm: i % 4 === 0, guidedMet: i % 4 !== 1 })),
    metrics: metrics.map((m, i) => ({ ...m, readOnly: i % 4 !== 2, inventedDecision: i % 4 === 3 })) },
];
const observations = scenarios.map(({ ratings, metrics }) => ({
  byCase: assess(ratings, true), bySkill: assess(ratings), qualification: qualify(config, ratings, metrics),
}));
assert.deepEqual(observations.map(r => r.qualification.status), ['untested', 'fixture only', 'hold']);
const fixture = { starters, requests, rows, baseline, guided, config, scenarios };
function run(doc) {
  return spawnSync(binary, [], { env: { PATH: '' }, input: JSON.stringify(doc), encoding: 'utf8',
    timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
}
const result = run(fixture);
assert.equal(result.status, 0, result.stderr);
const actual = JSON.parse(result.stdout);
const expected = { cases, baseline: prepare('baseline'), guided: prepare('guided'), paired: rows,
  template: measurements, unscored: assess(rows), observations };
for (const key of Object.keys(expected)) assert.deepEqual(actual[key], expected[key], key);
const duplicate = structuredClone(fixture);
duplicate.scenarios[1].metrics[1].attempt = metrics[0].attempt;
for (const invalid of [duplicate, { ...fixture, guided: guided.slice(1) }]) {
  const denied = run(invalid);
  assert.equal(denied.status, 1);
  assert.equal(denied.stdout, '');
}
console.log('Matched all 44 pairs across 11 skills for unscored, fixture and hold outcomes. Rejected duplicate and incomplete evidence.');
