import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { findSecurityArtifactViolations } from './check-security-artifacts.mjs';

const privatePaths = [
  '.veritas-kanban/security.json',
  'data/veritas-rust.sqlite',
  'data/before-schema-7-11111111-1111-4111-8111-111111111111.sqlite',
  'data/.veritas-rust-Az09cD',
  'data/.upgrade-123AbC',
  'private-reviews.sqlite',
  'nested/veritas.sqlite',
].flatMap((name) =>
  name.endsWith('.json') ? [name] : ['', '-journal', '-wal', '-shm'].map((suffix) => name + suffix)
);

test('rejects private files even when forced into the index', () => {
  assert.deepEqual(findSecurityArtifactViolations(privatePaths), privatePaths);
  assert.deepEqual(findSecurityArtifactViolations(['DATA\\VERITAS-RUST.SQLITE-WAL']), [
    'DATA/VERITAS-RUST.SQLITE-WAL',
  ]);
  assert.deepEqual(
    findSecurityArtifactViolations([
      'veritas-rust.sqlite.md',
      'other-veritas.sqlite',
      '.upgrade-guide.md',
      'security.json',
    ]),
    []
  );
});

test('Git ignores the same runtime filenames before staging', () => {
  const ignored = execFileSync('git', ['check-ignore', '--no-index', '--stdin', '-z'], {
    encoding: 'utf8',
    input: privatePaths.join('\0') + '\0',
  });
  assert.deepEqual(ignored.split('\0').filter(Boolean), privatePaths);
});
