import assert from 'node:assert/strict';
import test from 'node:test';
import { compare } from './compare-tiers.mjs';

import { capacityFixtures, jsonl, tierReport as inputs } from './capacity-fixtures.mjs';
import { compareScale } from './compare-scale.mjs';

const encode = (rows) => Buffer.from(jsonl(rows));

test('release fixtures use the same source, native executable and driver across full tiers', () => {
  const revision = '1234567890'.repeat(4);
  const binary = 'a'.repeat(64);
  const logs = capacityFixtures(revision, binary);
  assert.deepEqual(Object.keys(logs), [
    'team-node', 'team-rust', 'planning-node', 'planning-rust', 'scale-node', 'scale-rust',
  ]);
  const headers = Object.entries(logs).map(([name, log]) => {
    assert.ok(log.endsWith('\n'), name);
    const header = JSON.parse(log.split('\n', 1)[0]);
    assert.equal(header.revision, revision, name);
    const driver = header.nodeSha256 ?? header.driverSha256;
    assert.notEqual(driver, binary, name);
    assert.equal(header.executableSha256 ?? header.sha256,
      name.endsWith('-node') ? driver : binary, name);
    return driver;
  });
  assert.equal(new Set(headers).size, 1);
  for (const workload of ['team', 'planning']) {
    assert.equal(compare(workload, Buffer.from(logs[workload + '-node']),
      Buffer.from(logs[workload + '-rust'])).rust.results.length, 3);
  }
  const scale = compareScale(logs['scale-node'], logs['scale-rust']);
  assert.equal(scale.boards.length, 6);
  assert.equal(scale.workers.length, 4);
});

for (const workload of ['team', 'planning']) {
  test(workload + ' requires complete paired tiers and matching measurements', () => {
    const node = encode(inputs(workload, 'node'));
    const check = (mutate) => {
      const rust = inputs(workload, 'rust');
      mutate(rust);
      return compare(workload, node, encode(rust));
    };
    assert.equal(check(() => {}).rust.results.length, 3);
    for (const mutate of [
      (a) => a.pop(),
      (a) => (a[0].clean = false),
      (a) => (a[0].fixture = true),
      (a) => (a[0].arch = 'x64'),
      (a) => (a[0].engine = 'node'),
      (a) => a[2].resources.failedSamples++,
      (a) => a[3].resources.samples.pop(),
      (a) => (a[1].resources.samples[1].rssKiB = 101),
      (a) => Object.values(a[2].samples)[0].pop(),
      (a) => (Object.values(a[3].samples)[0][0] = -1),
    ])
      assert.throws(() => check(mutate));
    if (workload === 'team') {
      assert.throws(() => check((a) => a[1].duplicates++));
      assert.throws(() => check((a) => a[2].reviewLagMs++));
      assert.throws(() => check((a) => a[3].reads.p95++));
      assert.throws(() => check((a) => a[0].budgets.read++));
    } else {
      assert.throws(() => check((a) => (a[3].disk = 100000000)));
      assert.throws(() => check((a) => a[2].rounds--));
      assert.deepEqual(inputs('planning', 'rust').slice(1).map((row) => row.conflicts), [1, 10, 19]);
      assert.throws(() => check((a) => (a[2].conflicts = 1)));
      assert.throws(() => check((a) => a[3].samples.contest.pop()));
      assert.throws(
        () =>
          check((a) => {
            a[1].samples.restore[0] = 5000.001;
            a[1].metrics.restore = { count: 1, p95ms: 5000, maxms: 5000 };
          }),
        /restore budget exceeded/
      );
    }
  });
}
