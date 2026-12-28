import { test } from 'node:test';
import assert from 'node:assert/strict';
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
