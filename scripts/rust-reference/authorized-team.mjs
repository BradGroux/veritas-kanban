// Reuse the private reference edge. Only the local proxy sees requests and
// the one-day certificate is trusted solely by this fixture's HTTPS client.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateKey, workspaceFixture } from './identity-support.mjs';
import { certificate, connection, proxy, transport } from './network.mjs';

const hostActions = new Map([
  ['backups', null],
  ['git', 'Local owner required.'],
  ['pi/check', 'Local owner required.'],
  ['tailscale', 'Check from the host as owner.'],
]);
const tailscalePrograms = [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/opt/homebrew/bin/tailscale', '/usr/bin/tailscale', '/usr/local/bin/tailscale',
];
const canary = '/usr/bin/true';

export function hostScope(slug) {
  const [route, actor, scene] = slug.split('|');
  return actor === 'team-owner' && scene === 'team-scope' && route.startsWith('POST /api/')
    && hostActions.has(route.slice(10));
}

export async function hostSandbox() {
  assert.equal(process.platform, 'darwin', 'The team host-action fixture requires macOS process isolation.');
  const paths = [canary, ...tailscalePrograms];
  for (const path of tailscalePrograms) {
    try {
      paths.push(await realpath(path));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const targets = [...new Set(paths)].map(path => `(literal ${JSON.stringify(path)})`).join(' ');
  return `(version 1)(allow default)(deny process-exec ${targets})`;
}

export async function checkHostScope(owner, fixture, engine, action, workspace) {
  if (!hostActions.has(action)) return false;
  const body = action === 'backups' ? { verify: true } : action === 'git'
    ? { workspace, action: 'link', task: 1, ref: 'ffff' } : {};
  const reply = await owner.call(action, body, { 'x-veritas-workspace': workspace });
  if (!reply.authorized || reply.cookie) return false;
  const message = hostActions.get(action);
  if (message) return reply.status === 403 && reply.body.error === message;
  if (action !== 'backups' || reply.status !== 200 || reply.body.error !== false
    || reply.body.restoredAt !== null || typeof reply.body.last !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(reply.body.last)) return false;
  const backup = join(fixture.dir, 'automatic-backups', reply.body.last + (engine === 'native' ? '.vknative' : '.json'));
  const entry = await stat(backup).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return !!entry && entry.isFile() && entry.size > 0 && (entry.mode & 0o077) === 0;
}

function cookieMatches(value, name, cleared = false) {
  if (!value) return false;
  const [pair, ...flags] = value.split(/;\s*/);
  return (
    pair.startsWith(name + '=') &&
    (pair === name + '=') === cleared &&
    flags.length === 5 &&
    ['HttpOnly', 'Secure', 'Path=/', 'SameSite=Lax', 'Max-Age=' + (cleared ? 0 : 1209600)].every(
      (f) => flags.includes(f)
    )
  );
}

async function run(root, engine, binary, selected) {
  const fixture = await workspaceFixture(root, engine, binary);
  const { host, login, planArgs, invoke } = fixture;
  const plan = await invoke('plan-team', planArgs).done;
  assert.equal(plan.code, 0);
  const { workspace } = plan.body;
  const enrollment = await invoke('enroll-team', [...planArgs, workspace]).done;
  assert.equal(enrollment.code, 0);
  const code = await privateKey(fixture, enrollment.body.keyFile);
  const tls = await certificate(root, host);
  let edge;
  try {
    await fixture.start();
    edge = await proxy({ url: fixture.origin }, tls, host);
    const base = 'https://' + edge.base;
    const send = transport(request, base, { host, origin: 'https://' + host }, edge.options);
    const owner = connection(send);
    const name = binary ? 'vk7_preview_' + workspace.replaceAll('-', '') : 'vk7_' + workspace;
    const observations = [];
    function record(route, scene, reply, valid) {
      const slug = route + '|team-owner|' + scene;
      if (selected.includes(slug))
        observations.push({
          case: slug,
          engine,
          method: route.split(' ')[0],
          httpStatus: reply.status,
          contract: reply.authorized === true && valid === true,
          fixture: 'authorized-collect.py',
        });
    }
    const setup = await send('setup', login);
    record('POST /api/setup', 'team-cookie', setup, setup.status === 403 && !setup.cookie);
    const recovery = await owner.call('recover', { ...login, code });
    record(
      'POST /api/recover',
      'team-cookie',
      recovery,
      recovery.status === 200 && cookieMatches(recovery.cookie, name)
    );
    const signedIn = await owner.call('login', login);
    record(
      'POST /api/login',
      'team-cookie',
      signedIn,
      signedIn.status === 200 &&
        cookieMatches(signedIn.cookie, name) &&
        recovery.cookie !== signedIn.cookie
    );
    const initial = await owner.call('state');
    assert.ok(
      initial.authorized &&
        initial.status === 200 &&
        initial.body.workspace === workspace &&
        initial.body.remoteLogin === true &&
        initial.body.local === false &&
        initial.body.accounts[initial.body.slot].role === 'owner'
    );
    const foreign = randomUUID();
    for (const slug of selected) {
      const [route, , scene] = slug.split('|');
      const [method, path] = route.split(' ');
      if (scene === 'team-denied') {
        assert.ok(['/personal-core.js', '/personal-core.wasm', '/personal/', '/personal/worker.js'].includes(path));
        const reply = await new Promise((resolve, reject) => {
          request(
            base + path,
            {
              ...edge.options,
              agent: false,
              headers: {
                host,
                origin: 'https://' + host,
                cookie: owner.cookie,
                'x-veritas-user': owner.actor,
              },
              signal: AbortSignal.timeout(10000),
            },
            (res) => {
              const authorized = res.socket.authorized;
              res
                .on('error', reject)
                .on('end', () =>
                  resolve({ authorized, status: res.statusCode, cookie: res.headers['set-cookie'] })
                )
                .resume();
            }
          )
            .on('error', reject)
            .end();
        });
        record(route, scene, reply, reply.status === 403 && !reply.cookie);
      }
      if (scene !== 'team-scope') continue;
      assert.match(path, /^\/api\/[A-Za-z0-9/-]+$/);
      const action = path.slice(5);
      const reply = await owner.call(
        action,
        method === 'GET' ? undefined : { workspace: foreign },
        { 'x-veritas-workspace': foreign }
      );
      let valid =
        reply.status === 404 && reply.body.error === 'Unknown workspace.' && !reply.cookie;
      if (hostScope(slug)) {
        valid = (await checkHostScope(owner, fixture, engine, action, workspace)) && valid;
      }
      if (['agent', 'connections/owner', 'personal'].includes(action)) {
        const input =
          action === 'personal'
            ? undefined
            : action === 'agent'
              ? {}
              : { workspace, version: 1, command: 'list' };
        const local = await owner.call(action, input);
        valid = valid && local.authorized && local.status === 403 && !local.cookie;
      }
      record(route, scene, reply, valid);
    }
    const current = await owner.call('state');
    assert.ok(
      current.authorized &&
        current.body.workspace === workspace &&
        current.body.revision === initial.body.revision
    );
    const changed = await owner.call('password', {
      current: login.password,
      password: 'Fictional replacement operator phrase 54',
    });
    record(
      'POST /api/password',
      'team-cookie',
      changed,
      changed.status === 200 &&
        cookieMatches(changed.cookie, name) &&
        changed.cookie !== signedIn.cookie
    );
    const logout = await owner.call('logout', {});
    record(
      'POST /api/logout',
      'team-cookie',
      logout,
      logout.status === 200 && cookieMatches(logout.cookie, name, true)
    );
    assert.equal(observations.length, selected.length);
    return observations;
  } finally {
    try {
      await edge?.close();
    } finally {
      await fixture.stop();
    }
  }
}

export async function observe(native, selected) {
  if (selected.some(hostScope)) {
    const blocked = spawnSync(canary, [], { stdio: 'ignore', timeout: 5000 });
    assert.ok(['EACCES', 'EPERM'].includes(blocked.error?.code), 'Team host fixture is outside its process sandbox.');
  }
  const root = await mkdtemp(join(tmpdir(), 'vk-team-routes-'));
  try {
    const observations = [];
    for (const [engine, binary] of [['node', undefined], ['native', native]]) {
      const cases = selected.filter((slug) => binary || !slug.endsWith('|team-denied'));
      if (cases.length) observations.push(...(await run(root, engine, binary, cases)));
    }
    return observations;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [native, raw] = process.argv.slice(2);
  const selected = JSON.parse(raw);
  if (selected.some(hostScope)) {
    const source = `import { observe } from ${JSON.stringify(import.meta.url)};
      console.log(JSON.stringify(await observe(process.argv[1], JSON.parse(process.argv[2]))));`;
    const result = spawnSync('/usr/bin/sandbox-exec', ['-p', await hostSandbox(), process.execPath,
      '--input-type=module', '-e', source, native, raw], { encoding: 'utf8', timeout: 120_000 });
    assert.ok(result.status === 0, 'Isolated private HTTPS host fixture failed.');
    process.stdout.write(result.stdout);
  } else {
    console.log(JSON.stringify(await observe(native, selected)));
  }
}
