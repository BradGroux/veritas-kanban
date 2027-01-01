// Keep the participating executables and checkout identifiable without storing paths.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import os from 'node:os';
import { isAbsolute } from 'node:path';

function digest(path) {
  const hash = createHash('sha256');
  // Keep executable size out of the driver's resident memory baseline.
  const chunk = Buffer.alloc(65536);
  const fd = openSync(path, 'r');
  try {
    for (;;) {
      const bytes = readSync(fd, chunk);
      if (!bytes) break;
      hash.update(chunk.subarray(0, bytes));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

export const raw = process.env.VERITAS_CAPACITY_RAW === '1';

export function identify(workload, fixture) {
  if (!raw) return {};
  const binary = process.env.VERITAS_TEST_NATIVE;
  if (binary) assert.ok(isAbsolute(binary), 'Use the absolute native executable path.');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const nodeSha256 = digest(process.execPath);
  return {
    workload,
    fixture,
    engine: binary ? 'rust' : 'node',
    revision: git('rev-parse', 'HEAD'),
    clean: !git('status', '--porcelain', '--untracked-files=normal'),
    arch: os.arch(),
    platform: os.platform(),
    nodeSha256,
    executableSha256: binary ? digest(binary) : nodeSha256,
  };
}

export async function recordTier(run) {
  if (!raw) return run();
  const { measureTier } = await import('./capacity-resources.mjs');
  return measureTier(run);
}
