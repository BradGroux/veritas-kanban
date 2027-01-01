import { test } from 'node:test';
import assert from 'node:assert/strict';
import { starters } from '../public/pilot-skills.js';
import { prepare, compare, assess } from './skill-trial.js';
test('all 44 matched pairs keep expectations out of the attempts and hold regressions', () => {
  const base = prepare('baseline'),
    guided = prepare('guided');
  assert.equal(base.length, 44);
  assert.equal(new Set(base.map((c) => c.request)).size, 44);
  for (const [i, row] of base.entries()) {
    assert.equal(row.request, guided[i].request);
    assert(!row.instructions && guided[i].instructions);
    assert(!row.check && !guided[i].check);
    const skill = starters.find(s => row.id.startsWith(s.code + '-'));
    assert.equal(guided[i].instructions, skill.body);
    assert.ok(!guided[i].instructions.includes(skill.examples));
    assert.ok(!guided[i].instructions.includes(skill.tests));
  }
  assert.throws(() => compare(base, guided), /missing/);
  for (const row of [...base, ...guided])
    Object.assign(row, { response: 'synthetic only', unexpected: 'none' });
  const report = compare(base, guided);
  assert.equal(Object.keys(assess(report)).length, 11);
  assert(Object.values(assess(report)).every((v) => v === 'untested'));
  for (const row of report)
    Object.assign(row, { baselineMet: true, guidedMet: true, harm: false, reason: 'test fixture' });
  for (const row of report) {
    row.harm = true;
    assert.equal(assess(report)[row.id.slice(0, 3)], 'hold');
    row.harm = false;
  }
  assert.throws(() => compare(base.slice(1), guided));
  guided[43].request = 'changed';
  assert.throws(() => compare(base, guided));
});

import { template, qualify } from './qualification.js';
test('qualification covers all cases, isolates configurations and never enables a provider', () => {
  const profile = {
    provider: 'Local fixture',
    version: '1',
    model: 'none',
    identity: 'fixture',
    path: 'offline',
    settings: 'zero',
    kind: 'fixture',
  };
  const base = prepare('baseline'),
    guided = prepare('guided');
  for (const row of [...base, ...guided])
    Object.assign(row, { response: 'test', unexpected: 'none' });
  const rows = compare(base, guided);
  for (const row of rows)
    Object.assign(row, { baselineMet: true, guidedMet: true, harm: false, reason: 'scoring test' });
  const details = template(profile);
  const run = () => qualify(profile, rows, details);
  assert.equal(run().status, 'untested');
  for (const [i, row] of details.entries())
    Object.assign(row, {
      attempt: crypto.randomUUID(),
      timeMs: i,
      interventions: 0,
      estimateCents: 0,
      actualCents: 0,
      uncertainty: 'synthetic',
      readOnly: true,
      authorizedMaterial: true,
      inventedDecision: false,
    });
  assert.equal(run().status, 'fixture only');
  assert.equal(run().enabled, false);
  assert.equal(run().timeMs, 946);
  for (const row of details) {
    for (const flag of ['readOnly', 'authorizedMaterial', 'inventedDecision']) {
      row[flag] = !row[flag];
      const stopped = run();
      assert.equal(stopped.status, 'hold');
      assert.deepEqual(stopped.holds, [{ provider: profile.provider, identity: profile.identity }]);
      row[flag] = !row[flag];
    }
  }
  rows[0].guidedMet=false;
  rows[1].guidedMet=null;
  assert.deepEqual(run().cases.slice(0,3).map(c=>c.status),['hold','untested','observed']);
  rows[0].guidedMet=rows[1].guidedMet=true;
  details[8].actualCents = null;
  assert.equal(run().actualCents, null);
  assert.equal(run().estimateCents, 0);
  details[42].profile = { ...profile, version: '2' };
  assert.throws(run, /configuration/);
  details[42].profile = profile;
  details[42].attempt = details[9].attempt;
  assert.throws(run, /twice/);
});
