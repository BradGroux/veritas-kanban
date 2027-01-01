import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { measureTier } from './capacity-resources.mjs';

const supported = ['darwin', 'linux'].includes(process.platform);
const leaf = `
  const before = process.cpuUsage();
  let value = 1;
  while (process.cpuUsage(before).user < 60000) value = Math.sqrt(value + 1);
  process.send(value);
  setInterval(() => {}, 1000);
`;
const parent = `
  const { spawn } = require('node:child_process');
  const child = spawn(process.execPath, ['-e', ${JSON.stringify(leaf)}], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  child.on('message', () => process.send('ready'));
  process.once('message', () => {
    child.once('exit', () => process.disconnect());
    child.kill();
  });
`;

test('records wall, CPU and simultaneous RSS for the driver, child and grandchild',
  { skip: !supported, timeout: 10000 }, async () => {
    let child;
    let exited;
    try {
      const { tier, resources } = await measureTier(async () => {
        child = spawn(process.execPath, ['-e', parent], {
          stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        });
        exited = once(child, 'exit');
        const [message] = await once(child, 'message', { signal: AbortSignal.timeout(4000) });
        assert.equal(message, 'ready');
        // Leave this tree active for two interval opportunities. The sampler
        // must catch the grandchild even after its CPU work has stopped.
        await delay(650);
        return { tier: 2 };
      });
      assert.equal(tier, 2);
      assert.ok(resources.wallMs >= 600);
      assert.ok(resources.driverCpuMs > 0);
      assert.ok(resources.sampledDescendantCpuMs >= 40);
      assert.ok(resources.sampledTreeCpuMs >= resources.driverCpuMs);
      assert.equal(resources.failedSamples, 0);
      assert.equal(resources.successfulSamples, resources.samples.length);
      assert.ok(resources.samples.length >= 3);
      assert.equal(resources.samples[0].elapsedMs, 0);
      assert.equal(resources.samples.at(-1).elapsedMs, resources.wallMs);
      assert.equal(resources.peakProcessCount, 3);
      assert.equal(resources.sampledPeakTreeRssKiB, Math.max(...resources.samples.map((sample) => sample.rssKiB)));
      assert.ok(resources.sampledPeakTreeRssKiB > resources.samples[0].rssKiB);
      assert.deepEqual(Object.keys(resources.samples[0]).sort(),
        ['descendantCpuMs', 'elapsedMs', 'processCount', 'rssKiB']);
    } finally {
      if (child?.connected) child.send('stop');
      await exited;
    }
  });

test('rejects overlap and clears the sampler on workload rejection', { skip: !supported }, async () => {
  const failure = Error('fixture failure');
  await assert.rejects(measureTier(async () => {
    await assert.rejects(measureTier(() => assert.fail('Overlapping workload executed')), /already being measured/);
    throw failure;
  }), (error) => error === failure);
  const next = await measureTier(async () => ({ tier: 10 }));
  assert.equal(next.tier, 10);
  assert.ok(next.resources.samples.length >= 2);
});
