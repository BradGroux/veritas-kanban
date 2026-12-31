// Reuse the private reference edge. Only the local proxy sees requests and
// the one-day certificate is trusted solely by this fixture's HTTPS client.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateKey, workspaceFixture } from './identity-support.mjs';
import { certificate, connection, proxy, transport } from './network.mjs';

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
        assert.ok(['/personal-core.js', '/personal-core.wasm'].includes(path));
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

const root = await mkdtemp(join(tmpdir(), 'vk-team-routes-'));
try {
  const selected = JSON.parse(process.argv[3]);
  const observations = [];
  for (const [engine, binary] of [
    ['node', undefined],
    ['native', process.argv[2]],
  ]) {
    const cases = selected.filter((slug) => binary || !slug.endsWith('|team-denied'));
    if (cases.length) observations.push(...(await run(root, engine, binary, cases)));
  }
  console.log(JSON.stringify(observations));
} finally {
  await rm(root, { recursive: true, force: true });
}
