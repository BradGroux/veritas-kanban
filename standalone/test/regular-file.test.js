import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readConfig, readRegular } from '../regular-file.js';

test('configuration and rehearsal reads enforce regular files and byte limits', async t => {
  const root = mkdtempSync(join(tmpdir(), 'veritas-regular-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'sample');
  const link = join(root, 'alias');
  writeFileSync(file, '界');
  symlinkSync(file, link);
  for (const read of [readConfig, readRegular]) {
    assert.equal((await read(file, 3)).toString(), '界');
    await assert.rejects(async () => read(file, 2));
    await assert.rejects(async () => read(root, 3));
    await assert.rejects(async () => read(link, 3));
  }
});
