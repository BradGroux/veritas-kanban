import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';

const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', timeout: 90000, ...options }).trim();

export function inspect(path, beta) {
  const app = resolve(path);
  const contents = app + '/Contents';
  const identity = beta
    ? 'certificate leaf[field.1.2.840.113635.100.6.1.25.1] exists and entitlement["com.apple.developer.team-identifier"] = "RLBHD62MPW"'
    : 'certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "RLBHD62MPW"';
  run('codesign', [
    '--verify',
    '--deep',
    '--strict',
    '--all-architectures',
    '-R',
    '=anchor apple generic and identifier "io.digitalmeld.veritas.mac" and ' + identity,
    app,
  ]);
  const entitlements = run('codesign', ['-d', '--entitlements', '-', '--xml', app]);
  for (const key of ['com.apple.security.app-sandbox', ...(beta ? ['beta-reports-active'] : [])]) {
    assert.equal(
      run('plutil', ['-extract', key.replaceAll('.', '\\.'), 'raw', '-'], { input: entitlements }),
      'true'
    );
  }
  const grants = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', '-'], { input: entitlements }));
  assert.equal(grants['com.apple.security.network.client'], true);
  assert.ok(!grants['com.apple.security.network.server'], 'Unexpected incoming network entitlement');
  if (beta) assert.ok(statSync(contents + '/_MASReceipt/receipt').size);
  const read = (key) => run('plutil', ['-extract', key, 'raw', contents + '/Info.plist']);
  return {
    binary: contents + '/MacOS/VeritasMac',
    build: Number(read('CFBundleVersion')),
    commit: read('VeritasSourceRevision'),
  };
}
