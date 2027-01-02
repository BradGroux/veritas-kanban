// Exercise the installed debug app and NSUserUnixTask with a fixed local action.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

assert.equal(process.platform, 'darwin');
const [binary] = process.argv.slice(2);
assert.ok(binary && process.argv.length === 3, 'Supply the debug VeritasMac executable linked with the Rust bridge.');
const mac = resolve(import.meta.dirname, '..');
const bundle = `io.digitalmeld.veritas.codingfixture.${randomUUID().replaceAll('-', '')}`;
const root = mkdtempSync(join(tmpdir(), 'veritas-chat-coding-'));
const app = join(root, 'VERITAS Coding Fixture.app');
const resources = join(app, 'Contents/Resources');
const contents = join(app, 'Contents');
const executable = join(contents, 'MacOS/VeritasMac');
const library = join(homedir(), 'Library');
const scripts = join(library, 'Application Scripts', bundle);
const container = join(library, 'Containers', bundle);
const board = join(scripts, 'fixture-checkout');
const patch = 'diff --git a/price.cjs b/price.cjs\n--- a/price.cjs\n+++ b/price.cjs\n@@ -1 +1 @@\n-price + quantity\n+price * quantity\n';
const revision = '42'.repeat(20);
const args = ['--rehearse-release', '--coding-check', '--isolated-action', '--chat-coding-check'];
const command = (file, argv, options = {}) => execFileSync(file, argv, {
  encoding: 'utf8', timeout: 15_000, ...options,
});
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
let actionInstalled = false;
try {
  assert.ok(!existsSync(scripts) && !existsSync(container));
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  mkdirSync(resources);
  copyFileSync(resolve(binary), executable);
  const plist = join(contents, 'Info.plist');
  copyFileSync(join(mac, 'Info.plist'), plist);
  command('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', bundle, plist]);
  command('/usr/bin/plutil', ['-remove', 'CFBundleURLTypes', plist]);
  copyFileSync(join(mac, 'script/rehearsal.js'), join(resources, 'Rehearsal.js'));
  copyFileSync(join(mac, 'Veritas.icns'), join(resources, 'Veritas.icns'));
  command(process.execPath, ['script/assemble.mjs', join(resources, 'Personal.html')], {
    cwd: mac, env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ESBUILD: join(mac, 'node_modules/.bin/esbuild') },
  });
  command('/usr/bin/codesign', ['--sign', '-', '--force', '--options', 'runtime',
    '--entitlements', join(mac, 'Veritas.entitlements'), app]);
  command('/usr/bin/codesign', ['--verify', '--strict', app]);

  mkdirSync(board, { recursive: true, mode: 0o700 });
  actionInstalled = true;
  const source = join(board, 'price.cjs');
  const calls = join(scripts, 'calls');
  const patchFile = join(scripts, 'candidate.patch');
  writeFileSync(source, 'price + quantity\n');
  writeFileSync(patchFile, patch);
  command('/usr/bin/git', ['apply', '--check', patchFile], {
    cwd: board,
    env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  const setup = JSON.stringify({ result: { protocol: 'setup-v1', profile: 'codex-sdk', test: 'node',
    agent: 'available', verification: 'available', scratch: 'ready', evidence: 'attempt-v1', revision } });
  const result = JSON.stringify({ result: {
    attempt: 'ATTEMPT_VALUE', profile: 'codex-sdk', command: 'node --test', revision, exit: 0,
    diff: patch, log: 'fixture verifies multiplication',
  } });
  writeFileSync(join(scripts, 'veritas-run-rehearsal'), `#!/bin/sh
set -eu
IFS= read -r request
get() { printf '%s' "$request" | /usr/bin/plutil -extract "$1" raw -o - -; }
[ "$(get repository)" = ${quote(board)} ]
[ "$(get profile)" = codex-sdk ]
[ "$(get test)" = node ]
if operation=$(get operation); then
  [ "$operation" = check ]
  if get title >/dev/null; then exit 1; fi
  printf 'setup\\n' >> ${quote(calls)}
  printf '%s\\n' ${quote(setup)}
  exit
fi
[ "$(get expectedRevision)" = '${revision}' ]
attempt=$(get attempt)
printf '%s' "$attempt" | /usr/bin/grep -Eq '^[a-fA-F0-9-]{36}$'
case "$(get title)" in
  'Coding bridge fixture: mismatch') attempt=aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa; echo mismatch >> ${quote(calls)} ;;
  'Coding bridge fixture: complete') echo complete >> ${quote(calls)} ;;
  *) echo unexpected-dispatch >> ${quote(calls)}; exit 1 ;;
esac
printf '%s\\n' '{"status":"Checking changes"}'
printf '%s\\n' ${quote(result)} | /usr/bin/sed "s/ATTEMPT_VALUE/$attempt/"
`, { mode: 0o700, flag: 'wx' });

  const output = join(root, 'receipt');
  command('/usr/bin/open', ['-W', '-n', '-a', app, '--stdout', output, '--stderr', output,
    '--args', ...args], { timeout: 65_000 });
  const report = readFileSync(output, 'utf8').trim();
  assert.ok(report.startsWith('{'), report || 'App exited without a receipt.');
  assert.deepEqual(JSON.parse(report), {
    schema: 'veritas-mac-chat-coding-fixture-v1',
    checks: ['cancel-before-dispatch', 'reject-wrong-attempt', 'save-verified-evidence'],
  });
  assert.equal(readFileSync(calls, 'utf8'), 'setup\nsetup\nmismatch\nsetup\ncomplete\n');
  assert.equal(readFileSync(source, 'utf8'), 'price + quantity\n');
  console.log(report);
} finally {
  // Stop only this unique fixture if LaunchServices was interrupted or timed out.
  const processes = command('/bin/ps', ['-axww', '-o', 'pid=', '-o', 'command=']);
  for (const line of processes.split('\n')) {
    const row = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (row?.[2] === [executable, ...args].join(' ')) {
      try { process.kill(Number(row[1]), 'SIGTERM'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
  }
  if (actionInstalled) {
    rmSync(scripts, { recursive: true, force: true });
    rmSync(container, { recursive: true, force: true });
  }
  rmSync(root, { recursive: true, force: true });
}
