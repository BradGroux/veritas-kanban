import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, copyFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { startFixture } from './client-browser.mjs';

const directory = fileURLToPath(new URL('../../mac/', import.meta.url));
const execute = promisify(execFile);

async function buildFixture(work) {
  // The caller may share a local SwiftPM cache across repeated captures.
  // SwiftPM still builds against this checkout and the app fixture is fresh.
  const scratch = process.env.VK_REFERENCE_SWIFT_CACHE ?? join(work, 'swift-build');
  const bundle = join(work, 'VERITAS Reference.app', 'Contents');
  const resources = join(bundle, 'Resources');
  await Promise.all([mkdir(resources, { recursive: true }), mkdir(join(bundle, 'MacOS'), { recursive: true })]);
  const binary = join(bundle, 'MacOS', 'VeritasMac');
  const info = join(bundle, 'Info.plist');
  const swift = ['build', '--scratch-path', scratch];
  await execute('swift', swift, { cwd: directory, timeout: 180_000 });
  const location = await execute('swift', [...swift, '--show-bin-path'], { cwd: directory });
  await Promise.all([
    copyFile(join(location.stdout.trim(), 'VeritasMac'), binary),
    copyFile(join(directory, 'Info.plist'), info),
    execute(process.execPath, ['script/assemble.mjs', join(resources, 'Personal.html')], {
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        ESBUILD: join(directory, 'node_modules', '.bin', 'esbuild'),
      },
    }),
  ]);
  // Keep system preferences and WebKit data separate from an installed app.
  // Remove URL registration. These checks call the app's own isolated debug
  // entry point directly and use nonpersistent WKWebsiteDataStore instances.
  await execute('plutil', ['-replace', 'CFBundleIdentifier', '-string',
    'io.digitalmeld.veritas.reference.' + randomUUID(), info]);
  await execute('plutil', ['-remove', 'CFBundleURLTypes', info]);
  return binary;
}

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

function receipt(stdout, expected) {
  const lines = stdout.trim().split('\n');
  assert.deepEqual(lines, expected);
  return lines.map(status => ({ status }));
}

export async function captureMac(work) {
  assert.equal(process.platform, 'darwin', 'Mac reference traces require a macOS host');
  const binary = await buildFixture(work);
  const env = { PATH: process.env.PATH, HOME: join(work, 'mac-home') };
  await mkdir(env.HOME);
  async function verify(extra = {}) {
    const { stdout } = await execute(binary, ['--verify'], {
      env: { ...env, ...extra }, timeout: 60_000,
    }).catch((error) => {
      // The original verification entry point can print diagnostic page
      // content. Surface only its exit code in a failed capture.
      throw new Error('VeritasMac isolated verification failed (' + error.code + ')');
    });
    return stdout;
  }
  const personal = receipt(await verify(), personalLines);
  const prompts = [];
  const endpoint = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const messages = JSON.parse(body).messages;
    prompts.push(messages.at(-1).content);
    response.end(JSON.stringify({ choices: [{ message: { content: 'Mac provider reply' } }] }));
  }).listen(0, '127.0.0.1');
  let host;
  try {
    await once(endpoint, 'listening');
    host = await startFixture(join(work, 'native-local-server'), {
      VERITAS_HARNESS_URL: 'http://127.0.0.1:' + endpoint.address().port + '/v1/chat/completions',
    });
    const owner = { username: 'reference', name: 'Reference owner', password: 'fictional reference password' };
    const setup = await fetch(host.origin + '/api/setup', {
      method: 'POST',
      headers: { origin: host.origin, 'content-type': 'application/json' },
      body: JSON.stringify(owner),
    });
    assert.equal(setup.status, 200);
    await setup.body.cancel();
    const connected = receipt(await verify({
      VK_VERIFY_PORT: new URL(host.origin).port,
      VK_FIXTURE_USER: owner.username,
      VK_FIXTURE_PASSWORD: owner.password,
    }), hostedLines);
    assert.deepEqual(prompts, ['Mac agent check']);
    return [
      { source: 'issue:1948', surface: 'mac', scenario: 'mac-offline-debug-save-link-backup-and-erase',
        events: personal },
      { source: 'issue:1900', surface: 'mac', scenario: 'mac-debug-window-separation',
        events: [{ status: setup.status, action: 'fixture-owner-setup' }, ...connected,
          { status: 'loopback-provider-called', count: prompts.length }] },
    ];
  } finally {
    const closed = once(endpoint, 'close');
    endpoint.close();
    await Promise.all([closed, host?.stop()]);
  }
}
