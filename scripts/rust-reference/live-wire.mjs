// Compare the authenticated live protocol with the frozen standalone server.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { expect, withDeadline, workspaceFixture } from './identity-support.mjs';
import { openLive, liveObservations } from './live-support.mjs';

const local = { remote: false };

function rawUpgrade(fixture, workspace, headers, method = 'GET') {
  return withDeadline(
    new Promise((resolve, reject) => {
      const req = request(fixture.origin + '/live/' + workspace, {
        method,
        headers: {
          Upgrade: 'websocket',
          Connection: 'Upgrade',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version': '13',
          ...Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined)),
        },
        signal: AbortSignal.timeout(8_000),
      });
      req.on('response', (response) => {
        if (response.statusCode === 403) {
          let bytes = 0;
          response.on('data', (chunk) => (bytes += chunk.length));
          response.on('error', reject);
          response.on('end', () =>
            resolve({ status: 403, bytes, type: response.headers['content-type'] })
          );
          return;
        }
        response.resume();
        resolve({
          status: response.statusCode,
          versions: response.headers['sec-websocket-version'],
        });
      });
      req.on('upgrade', (_response, socket) => {
        socket.destroy();
        resolve({ status: 101 });
      });
      req.on('error', reject);
      req.end();
    }),
    'raw live upgrade'
  );
}

// Rust refusals also carry a stable code and say whether a retry can help.
const missing = (native) => ({
  error: 'Page not found.',
  ...(native ? { code: 'not_found', retryable: false } : {}),
});

async function check(temp, tag, binary) {
  const fixture = await workspaceFixture(temp, tag, binary);
  const foreign = await workspaceFixture(temp, tag + '-foreign', binary);
  const sockets = new Set();
  try {
    await fixture.start({ teamMode: false });
    await foreign.start({ teamMode: false });
    const owner = fixture.client();
    const second = foreign.client();
    expect(await owner.call('setup', fixture.login, local), 200, 'owner setup');
    expect(await second.call('setup', foreign.login, local), 200, 'separate workspace setup');
    const state = expect(await owner.call('state', undefined, local), 200, 'initial owner state');
    const other = expect(
      await second.call('state', undefined, local),
      200,
      'other workspace state'
    );
    const headers = { Origin: fixture.origin, Cookie: owner.session.cookie };
    const start = (path, fields = {}, options) => {
      const result = openLive(fixture.origin, path, { ...headers, ...fields }, options);
      sockets.add(result.socket);
      return result;
    };

    const plain = await fetch(fixture.origin + '/live/' + state.workspace, { headers });
    assert.equal(plain.status, 404);
    assert.deepEqual(await plain.json(), missing(binary));

    const accepted = start(state.workspace, {}, { perMessageDeflate: true });
    assert.equal(await accepted.result, 101);
    assert.equal(accepted.socket.extensions, '');
    const initial = await accepted.frame((value) => 'revision' in value);
    assert.deepEqual(initial, { revision: state.revision, version: state.version });

    const alias = fixture.origin.replace('127.0.0.1', 'localhost');
    const localAlias = start(state.workspace, { Host: new URL(alias).host, Origin: alias });
    assert.equal(await localAlias.result, 101);
    await localAlias.frame((value) => 'revision' in value);
    localAlias.socket.close();
    await localAlias.closed;

    const anchored = start(state.workspace, {
      Host: new URL(alias).host,
      Origin: fixture.origin,
    });
    assert.equal(await anchored.result, 403);
    const denied = [
      ['missing cookie', state.workspace, { Cookie: undefined }],
      ['foreign cookie', state.workspace, { Cookie: second.session.cookie }],
      ['wrong workspace URL', other.workspace, {}],
      ['wrong workspace without cookie', other.workspace, { Cookie: undefined }],
      ['query suffix', state.workspace + '?reconnect', {}],
      [
        'encoded workspace',
        '%' + Buffer.from(state.workspace[0]).toString('hex') + state.workspace.slice(1),
        {},
      ],
      ['missing Origin', state.workspace, { Origin: undefined }],
      ['foreign Origin', state.workspace, { Origin: 'https://outside.example' }],
      ['unapproved forwarded metadata', state.workspace, { 'X-Forwarded-Proto': 'https' }],
      ...['reader', 'caller', 'worker', 'reviewer'].map((kind) => [
        kind + ' credential on live route',
        state.workspace,
        { ['X-Veritas-' + kind]: 'fixture-marker' },
      ]),
      [
        'bearer credential on live route',
        state.workspace,
        { Authorization: 'Bearer fixture-marker' },
      ],
    ];
    for (const [label, path, fields] of denied) {
      assert.equal(await start(path, fields).result, 403, label);
      assert.deepEqual(
        await rawUpgrade(fixture, path, { ...headers, ...fields }),
        { status: 403, bytes: 0, type: undefined },
        label
      );
    }

    const slashSuffix = await start(state.workspace + '/').result;
    const v8 = start(state.workspace, {}, { protocolVersion: 8 });
    const version8 = await v8.result;
    if (version8 === 101) {
      assert.deepEqual(await v8.frame((value) => 'revision' in value), initial);
      v8.socket.close();
      await v8.closed;
    }
    const version12 = await rawUpgrade(fixture, state.workspace, {
      ...headers,
      'Sec-WebSocket-Version': '12',
    });
    const invalidKey = await rawUpgrade(fixture, state.workspace, {
      ...headers,
      'Sec-WebSocket-Key': 'not-a-websocket-key',
    });
    const postUpgrade = await rawUpgrade(fixture, state.workspace, headers, 'POST');

    const noRefreshBefore = accepted.frames.length;
    const pulse = JSON.stringify({ away: false, editing: null });
    const exact = pulse.padEnd(128);
    accepted.socket.send('refresh');
    accepted.socket.send(exact);
    const receipt = await accepted.frame((value) => Array.isArray(value.presence), noRefreshBefore);
    assert.deepEqual(receipt.presence, [{ slot: state.slot, away: false, editing: [] }]);
    assert.deepEqual(accepted.frames.slice(noRefreshBefore), [receipt]);

    const pong = once(accepted.socket, 'pong');
    accepted.socket.ping('local fixture');
    assert.equal((await withDeadline(pong, 'ping/pong'))[0].toString(), 'local fixture');
    const payloadLimit = [];
    const upgrades = {};
    for (const fragmented of [false, true]) {
      const oversize = start(state.workspace);
      assert.equal(await oversize.result, 101);
      upgrades['owner|oversize-message'] = await oversize.result;
      await oversize.frame((value) => 'revision' in value);
      const data = pulse.padEnd(129);
      if (fragmented) {
        oversize.socket.send(data.slice(0, 64), { fin: false });
        oversize.socket.send(data.slice(64));
      } else {
        oversize.socket.send(data);
      }
      payloadLimit.push(await withDeadline(oversize.closed, '129-byte presence closes socket'));
    }

    for (const invalid of [
      Buffer.from(pulse),
      '{"away":false,"editing":null,"field":"Private fixture notes"}',
      '{"away":false,"editing":1.5}',
      '{"away":false,"editing":9007199254740992}',
    ]) {
      const peer = start(state.workspace);
      assert.equal(await peer.result, 101);
      await peer.frame((value) => 'revision' in value);
      peer.socket.send(invalid);
      assert.deepEqual(await withDeadline(peer.closed, 'invalid presence closes socket'), {
        code: 1008,
        reason: 'Invalid presence',
      });
    }

    const invite = expect(
      await owner.call('invite', { label: 'Live member' }, local),
      200,
      'invite member'
    );
    const member = fixture.client();
    expect(
      await member.call(
        'join',
        {
          code: invite.code,
          username: 'fixture-member',
          name: 'Fixture member',
          password: 'Fictional live member phrase 51',
        },
        local
      ),
      200,
      'member join'
    );
    const joined = start(state.workspace, { Cookie: member.session.cookie });
    assert.equal(await joined.result, 101);
    const joinedInitial = await joined.frame((value) => 'revision' in value);
    assert.ok(joinedInitial.revision >= initial.revision);
    expect(
      await owner.call(
        'role',
        {
          id: member.session.actor,
          previous: 'member',
          role: 'viewer',
        },
        local
      ),
      200,
      'current member demotion'
    );
    assert.deepEqual(await withDeadline(joined.closed, 'demoted member closes'), {
      code: 4403,
      reason: 'Access changed',
    });
    const viewer = start(state.workspace, { Cookie: member.session.cookie });
    assert.equal(await viewer.result, 101);
    await viewer.frame((value) => 'revision' in value);
    // Every role change ends the old subscription, even a promotion.
    for (const [role, live] of [
      ['member', joined],
      ['owner', accepted],
      ['viewer', viewer],
    ]) {
      upgrades[role + '|valid'] = await live.result;
      upgrades[role + '|role-changed-live'] = await live.result;
    }
    let current = viewer;
    for (const [previous, role] of [
      ['viewer', 'reviewer'],
      ['reviewer', 'admin'],
      ['admin', 'viewer'],
    ]) {
      expect(
        await owner.call('role', { id: member.session.actor, previous, role }, local),
        200,
        previous + ' to ' + role
      );
      assert.deepEqual(await withDeadline(current.closed, previous + ' subscription ends'), {
        code: 4403,
        reason: 'Access changed',
      });
      upgrades[previous + '|role-changed-live'] = await current.result;
      current = start(state.workspace, { Cookie: member.session.cookie });
      assert.equal(await current.result, 101, role + ' reconnects');
      await current.frame((frame) => 'revision' in frame);
      upgrades[role + '|valid'] = await current.result;
    }
    // The owner role is fixed. A rejected self-demotion must keep the owner socket alive.
    expect(
      await owner.call(
        'role',
        { id: owner.session.actor, previous: 'owner', role: 'member' },
        local
      ),
      400,
      'owner role cannot change'
    );
    const oldCookie = member.session.cookie;
    expect(await member.call('logout', {}, local), 200, 'viewer logout');
    assert.deepEqual(await withDeadline(current.closed, 'signed-out viewer closes'), {
      code: 4401,
      reason: 'Sign in again',
    });

    assert.equal(await start(state.workspace, { Cookie: oldCookie }).result, 403);
    const stillLive = expect(
      await owner.call('state', undefined, local),
      200,
      'owner stays signed in'
    );
    const slow = start(state.workspace);
    assert.equal(await slow.result, 101);
    await slow.frame((frame) => 'revision' in frame);
    slow.socket.pause();
    const edited = expect(
      await owner.call(
        'save',
        {
          revision: stillLive.revision,
          version: stillLive.version,
          mutation: randomUUID(),
          name: fixture.login.name,
          data: {
            ...stillLive.prefs,
            projects: ['Fixture'],
            types: ['Task'],
            tasks: [],
            templates: [],
            messages: [],
          },
        },
        local
      ),
      200,
      'owner saves after sibling closure'
    );
    assert.equal(
      (await accepted.frame((value) => value.revision === edited.revision)).version,
      edited.version
    );
    assert.ok(!slow.frames.some((frame) => frame.revision === edited.revision));
    slow.socket.resume();
    assert.equal(
      (await slow.frame((frame) => frame.revision === edited.revision)).version,
      edited.version
    );
    upgrades['owner|stalled-reader'] = await slow.result;
    return { upgrades, slashSuffix, version8, version12, invalidKey, postUpgrade, payloadLimit };
  } finally {
    for (const socket of sockets) socket.terminate();
    await Promise.all([fixture.stop(), foreign.stop()]);
  }
}

const native = process.argv[2];
assert.ok(native && isAbsolute(native), 'Choose an absolute path to the built vk binary');
const temp = await mkdtemp(join(tmpdir(), 'vk-live-wire-'));
const binary = join(temp, 'vk');
try {
  await cp(native, binary, { force: false });
  const node = await check(temp, 'node', undefined);
  const rust = await check(temp, 'native', binary);
  assert.deepEqual(rust, node);
  if (process.argv[3]) {
    console.log(
      JSON.stringify(
        liveObservations(
          JSON.parse(process.argv[3]),
          { node: node.upgrades, native: rust.upgrades },
          'live-wire.mjs'
        )
      )
    );
  } else {
    console.log(JSON.stringify({ node, native: rust }));
    console.log(
      'PASS authenticated live wire, exact payload limit, refresh, access and protocol versions'
    );
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
