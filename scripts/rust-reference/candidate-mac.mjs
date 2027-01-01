// Frozen Mac projections from a trusted, operator-supplied debug executable
// with the Rust core linked, and its matching assembled Personal.html.
// Only the two copied files and a fresh bundle identity are launched here.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { workspaceFixture } from './identity-support.mjs';

const execute = promisify(execFile);
const personalLines = [
  'Offline personal board, save and reload passed.',
  'Legacy task link opened Results in the selected workspace.',
  'Checked the offline personal backup and task history.',
  'Personal erase and isolation of other website data passed.',
];
const hostedLines = [
  'Server sign-in, live socket, save and reload passed.',
  'Legacy task link opened Results in the selected workspace.',
  'Task-linked agent request and reply passed.',
  'Personal workspace link opened the local server inspector.',
  'Team hostname reached the originating window only.',
  'Returned to the existing Mac personal draft with the server task and connection intact.',
];

const nativeLine = 'Embedded Rust checked the Personal Board task save.';
function statuses(stdout, expected) {
  const lines = stdout.trim().split('\n');
  assert.ok(JSON.stringify(lines) === JSON.stringify(expected), 'Mac verification observations changed');
  return lines.filter(line => line !== nativeLine).map(status => ({ status }));
}

export function projectMac(personal, hosted, ownerStatus, calls) {
  assert.equal(ownerStatus, 200, 'Set up the fictional local owner');
  assert.equal(calls, 1, 'The local peer must receive one request');
  return [
    { source: 'issue:1948', surface: 'mac', scenario: 'mac-offline-debug-save-link-backup-and-erase',
      events: statuses(personal, [nativeLine, ...personalLines]) },
    { source: 'issue:1900', surface: 'mac', scenario: 'mac-debug-window-separation',
      events: [{ status: ownerStatus, action: 'fixture-owner-setup' }, ...statuses(hosted, hostedLines),
        { status: 'loopback-provider-called', count: calls }] },
  ];
}

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
export async function macArtifacts(debugBinary, personalAsset) {
  assert.ok([debugBinary, personalAsset].every(path => path && isAbsolute(path)), 'Choose absolute Mac fixture artifact paths');
  const [executable, html] = await Promise.all([readFile(debugBinary), readFile(personalAsset)]);
  return {
    executable, html, digests: { debugBinarySha256: hash(executable), personalAssetSha256: hash(html) },
  };
}

export async function captureMac(binary, { executable, html }) {
  assert.equal(process.platform, 'darwin', 'Mac candidate traces require macOS');
  const work = await mkdtemp(join(tmpdir(), 'vk-candidate-mac-'));
  const home = join(work, 'home');
  const bundle = join(work, 'Candidate.app', 'Contents');
  const path = join(bundle, 'MacOS', 'VeritasMac');
  let provider, host;
  try {
    await Promise.all([mkdir(home, { mode: 0o700 }), mkdir(join(bundle, 'MacOS'), { recursive: true }),
      mkdir(join(bundle, 'Resources'), { recursive: true })]);
    // Preserve the real development build metadata but never register a URL handler.
    const info = join(bundle, 'Info.plist');
    const original = await readFile(new URL('../../mac/Info.plist', import.meta.url));
    await writeFile(info, original, { mode: 0o600 });
    await execute('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string',
      'io.digitalmeld.veritas.candidate.' + randomUUID(), info]);
    await execute('/usr/bin/plutil', ['-remove', 'CFBundleURLTypes', info]);
    await Promise.all([
      writeFile(path, executable, { mode: 0o700 }),
      writeFile(join(bundle, 'Resources', 'Personal.html'), html, { mode: 0o600 }),
    ]);
    async function verify(stage, extra = {}) {
      const { stdout } = await execute(path, ['--verify'], {
        cwd: work, env: { PATH: '/usr/bin:/bin', HOME: home, ...extra },
        timeout: 60000, maxBuffer: 65536, killSignal: 'SIGKILL',
      }).catch((error) => {
        throw new Error('Isolated Mac ' + stage + ' verification failed (' + (error.code ?? error.signal ?? 'unknown') + ')');
      });
      return stdout;
    }
    const offline = await verify('offline');
    statuses(offline, [nativeLine, ...personalLines]);
    let calls = 0;
    provider = createServer((request, response) => {
      const chunks = [];
      let size = 0;
      request.on('data', (chunk) => {
        size += chunk.length;
        if (size > 65536) request.destroy();
        else chunks.push(chunk);
      });
      request.on('end', () => {
        let valid = false;
        try {
          const { messages } = JSON.parse(Buffer.concat(chunks));
          valid = request.method === 'POST' && request.url === '/v1/chat/completions' &&
            messages.at(-1)?.content === 'Mac agent check';
        } catch {}
        calls++;
        response.writeHead(valid ? 200 : 400, { 'content-type': 'application/json' });
        response.end(JSON.stringify(valid ? { choices: [{ message: { content: 'Mac provider reply' } }] } : {}));
      });
    }).listen(0, '127.0.0.1');
    await once(provider, 'listening');
    host = await workspaceFixture(work, 'mac', binary);
    await host.start({ teamMode: false, harness: 'http://127.0.0.1:' + provider.address().port + '/v1/chat/completions' });
    const setup = await host.client().call('setup', host.login, { remote: false });
    assert.equal(setup.status, 200, 'Set up the fictional local owner');
    const connected = await verify('hosted', {
      VK_VERIFY_PORT: new URL(host.origin).port, VK_FIXTURE_USER: host.login.username,
      VK_FIXTURE_PASSWORD: host.login.password,
    });
    return projectMac(offline, connected, setup.status, calls);
  } finally {
    await Promise.all([host?.stop(), provider && new Promise(resolve => {
      provider.close(resolve);
      provider.closeAllConnections();
    })]).finally(() => rm(work, { recursive: true, force: true }));
  }
}
