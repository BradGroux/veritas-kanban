// Recompute RS20 evidence from saved observations without starting a workload.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compare } from '../rust-reference/compare-tiers.mjs';
import { compareScale } from '../rust-reference/compare-scale.mjs';

const [directory] = process.argv.slice(2);
assert.ok(directory && process.argv.length === 3, 'Expected the directory containing the six capacity logs');
const read = (name) => readFileSync(join(directory, name + '.jsonl'));
const scale = compareScale(read('scale-node').toString('utf8'), read('scale-rust').toString('utf8'));
const meta = scale.native.meta;
const report = { scale };
for (const workload of ['team', 'planning']) {
  const left = read(workload + '-node');
  const right = read(workload + '-rust');
  const result = compare(workload, left, right);
  // The comparison uses "node" for the reference results. Read the driver
  // version from the original header, already checked against the other engine.
  const header = JSON.parse(left.toString('utf8').split('\n', 1)[0]);
  for (const field of ['revision', 'platform', 'arch', 'node', 'cores'])
    assert.equal(header[field], meta[field], workload + ' ' + field);
  assert.equal(header.nodeSha256, meta.driverSha256);
  assert.equal(result.rust.executableSha256, meta.sha256);
  assert.equal(workload === 'team' ? header.os : header.release, meta.os);
  assert.equal(workload === 'team' ? header.model : header.cpu, meta.model);
  assert.equal(workload === 'team' ? header.memory : header.ram, meta.ram);
  report[workload] = result;
}
console.log(JSON.stringify(report, null, 2));
