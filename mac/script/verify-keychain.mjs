// Only UUID-scoped fictional markers. Never send data to a provider.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inspect } from './inspect-signed.mjs';

const [channel, app, revision] = process.argv.slice(2);
let binary;
if (channel === 'debug' && !app && !revision) {
  binary = fileURLToPath(new URL('../dist/VERITAS.app/Contents/MacOS/VeritasMac', import.meta.url));
} else {
  assert.ok(['direct', 'testflight'].includes(channel) && app);
  assert.match(revision ?? '', /^[a-f0-9]{40}$/);
  const signed = inspect(app, channel === 'testflight');
  assert.equal(signed.commit, revision);
  const source = fileURLToPath(new URL('..', import.meta.url));
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim(), revision);
  binary = signed.binary;
}

const id = randomUUID();
const run = (phase) => {
  const output = execFileSync(binary, ['--verify-keychain', id, phase], {
    timeout: 30000,
    encoding: 'utf8',
  });
  assert.equal(output.trim(), 'Keychain rehearsal passed ' + phase);
};
try {
  for (const phase of ['reload', 'remember', 'replace', 'disconnect', 'empty']) {
    run(phase);
    console.log(channel, 'Keychain restart check passed', phase);
  }
  for (const phase of ['remember', 'cancel', 'session', 'remember', 'forget']) {
    const output = execFileSync(binary, ['--rehearse-release', '--cloud-settings', id, phase], {
      timeout: 30000,
      encoding: 'utf8',
    });
    assert.equal(output.trim(), 'Cloud settings passed ' + phase);
    console.log(channel, 'Cloud settings passed', phase);
  }
  run('empty');
} finally {
  run('cleanup');
}
