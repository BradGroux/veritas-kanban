import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';

const script = fileURLToPath(new URL('./check-gitleaks.mjs', import.meta.url));
for (const [signal, status] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  test('stops a running scanner and clears staged files on ' + signal, { timeout: 8000 }, async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'veritas-cancel-test-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const repo = join(directory, 'repo');
    const scratch = join(directory, 'scratch');
    mkdirSync(repo);
    mkdirSync(scratch);
    execFileSync('git', ['init', '--quiet'], { cwd: repo });
    writeFileSync(join(repo, 'source.txt'), 'A fixture without secrets.');
    const scanner = join(directory, 'scanner');
    const started = join(directory, 'started');
    const stopped = join(directory, 'stopped');
    writeFileSync(scanner, [
      '#!' + process.execPath,
      'const { writeFileSync } = require("node:fs");',
      'process.on("SIGTERM", () => { writeFileSync(process.env.STOPPED, "yes"); process.exit(0); });',
      'writeFileSync(process.env.STARTED, process.cwd());',
      'setInterval(() => {}, 1000);',
    ].join('\n'), { mode: 0o700 });

    const child = spawn(process.execPath, [script], {
      cwd: repo,
      env: { ...process.env, GITLEAKS_BIN: scanner, TMPDIR: scratch, STARTED: started, STOPPED: stopped },
    });
    t.after(() => child.kill());
    const completed = once(child, 'close');
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => output += chunk);
    for (let i = 0; i < 120 && !existsSync(started); i++) await setTimeout(25);
    assert.ok(existsSync(started), output);
    child.kill(signal);
    assert.deepEqual(await completed, [status, null]);
    assert.ok(existsSync(stopped), 'Scanner received SIGTERM before parent exited');
    assert.deepEqual(readdirSync(scratch), []);
    assert.match(output, /scan cancelled/);
    assert.doesNotMatch(output, /accepted the reviewed baseline/);
  });
}
