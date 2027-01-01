// Gate a disposable loopback response to observe launch and settlement separately.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { expect, withDeadline, workspaceFixture } from './identity-support.mjs';
import { openLive } from './live-support.mjs';

const local = { remote: false };
const engine = 'My harness';
const attachedTask = 17;

async function verify(directory, tag, binary, model, harness) {
  const fixture = await workspaceFixture(directory, tag, binary);
  const connections = [];
  try {
    await fixture.start({ teamMode: false, harness });
    const owner = fixture.client();
    const member = fixture.client();
    const admin = fixture.client();
    const observed = new Map();
    const call = async (client, action, body, status = 200) => {
      const reply = await client.call(action, body, local);
      const value = expect(reply, status, action);
      if (client === owner && action.startsWith('agent/')) {
        observed.set('POST /api/' + action + '|owner|valid', reply.status);
      }
      return value;
    };
    await call(owner, 'setup', fixture.login);
    const { code } = await call(owner, 'invite', { label: 'Live observer' });
    await call(member, 'join', {
      code,
      username: 'fixture-observer',
      name: 'Fixture observer',
      password: 'Fictional live observer phrase 101',
    });
    const adminInvite = await call(owner, 'invite', { label: 'Live administrator' });
    const joined = await call(admin, 'join', {
      code: adminInvite.code,
      username: 'fixture-admin',
      name: 'Fixture administrator',
      password: 'Fictional live administrator phrase 102',
    });
    await call(owner, 'role', { id: joined.actor, previous: 'member', role: 'admin' });
    const state = await call(owner, 'state');
    assert.ok(state.engines.includes(engine), 'Use only the configured loopback fixture');
    const thread = randomUUID();
    const detached = randomUUID();
    const workspace = state.workspace;
    const title = 'Fixture linked attempt';
    const save = (base, data) =>
      call(owner, 'save', {
        workspace,
        revision: base.revision,
        version: base.version,
        mutation: randomUUID(),
        name: fixture.login.name,
        data,
      });
    await save(state, {
      ...state.prefs,
      projects: ['Fixture'],
      types: ['Task'],
      templates: [],
      messages: [],
      tasks: [
        {
          id: attachedTask,
          p: 0,
          s: 0,
          type: 0,
          bin: '',
          title,
          desc: '',
          date: '',
          priority: 2,
          owner: -1,
          reviewer: -1,
          events: [],
          checks: [],
          minutes: 0,
        },
      ],
      chats: [{ id: thread, task: attachedTask, project: 0, title, messages: [] }],
    });
    for (const client of [owner, owner, member, admin]) {
      const live = openLive(fixture.origin, workspace, {
        Origin: fixture.origin,
        Cookie: client.session.cookie,
      });
      connections.push(live);
      assert.equal(await live.result, 101);
      await live.frame((value) => 'revision' in value);
    }

    async function launch(text, attached = true) {
      const context = await call(owner, 'agent/controls', { action: 'preview', engine });
      const launch = {
        requestId: randomUUID(),
        threadId: attached ? thread : detached,
        ...(attached ? { task: attachedTask } : {}),
        engine,
        mode: 'start',
        messages: [{ role: 'user', content: text }],
        previewRevision: context.revision,
        providerRevision: context.providerRevision,
      };
      const inFlight = once(model, 'fixture-request');
      const receipt = await call(owner, 'agent/launch', launch);
      assert.equal(receipt.status, 'running');
      const [job] = await withDeadline(
        inFlight,
        'loopback provider received the synthetic request'
      );
      assert.equal(job.message, text);
      return {
        job,
        launch,
        lookup: {
          requestId: launch.requestId,
          threadId: launch.threadId,
          queueId: receipt.queueId,
          attemptId: receipt.attemptId,
        },
      };
    }
    async function settled(lookup, expected) {
      for (let count = 0; count < 80; count++) {
        const receipt = await call(owner, 'agent/status', lookup);
        if (receipt.status !== 'running') {
          assert.equal(receipt.status, expected);
          return;
        }
        await pause(20);
      }
      assert.fail('The synthetic attempt did not settle');
    }
    const positions = () => connections.map(({ frames }) => frames.length);
    async function notice(from) {
      for (const [index, socket] of connections.slice(0, 2).entries()) {
        const value = await socket.frame((frame) => frame.attempts === true, from[index]);
        assert.ok(
          Object.keys(value).every((key) =>
            ['revision', 'version', 'chat', 'attempts'].includes(key)
          )
        );
      }
    }
    async function visibleCheckpoint(label) {
      const before = await call(owner, 'state');
      const receipt = await save(before, {
        ...before.shared,
        ...before.prefs,
        tasks: [{ ...before.shared.tasks[0], title: label }],
      });
      await Promise.all(
        connections.map((live) => live.frame((value) => value.revision === receipt.revision))
      );
    }

    const started = positions();
    const first = await launch('Fictional linked review');
    await notice(started);
    const finishing = positions();
    first.job.reply();
    await settled(first.lookup, 'completed');
    await notice(finishing);

    const silent = positions();
    const privateChat = await launch('Fictional detached conversation', false);
    privateChat.job.reply();
    await settled(privateChat.lookup, 'completed');
    await visibleCheckpoint('Checkpoint after detached conversation');
    for (const [index, { frames }] of connections.entries())
      assert.equal(
        frames.slice(silent[index]).some((frame) => 'attempts' in frame),
        false
      );

    const attaching = positions();
    const second = await launch('Fictional linked review cancelled');
    await notice(attaching);
    const stopping = positions();
    const cancelled = await call(owner, 'agent/cancel', second.lookup);
    assert.equal(cancelled.status, 'cancelled');
    await notice(stopping);
    await visibleCheckpoint('Checkpoint after cancelling review');
    assert.equal(
      connections[2].frames.some((frame) => 'attempts' in frame),
      false
    );
    if (process.argv[3]) {
      return JSON.parse(process.argv[3]).map((slug) => {
        assert.equal(observed.get(slug), 200, 'Missing owner attempt observation');
        return {
          case: slug,
          method: 'POST',
          engine: tag,
          httpStatus: observed.get(slug),
          contract: true,
          fixture: 'live-attempts.mjs',
        };
      });
    }
    console.log(
      tag +
        ' PASS two owner tabs receive task launch, finish and cancellation; member, admin and detached chat stay silent'
    );
  } finally {
    for (const socket of connections) socket.socket.terminate();
    await fixture.stop();
  }
}

const candidate = process.argv[2];
assert.ok(candidate && isAbsolute(candidate), 'Choose an absolute path to the built vk binary');
const directory = await mkdtemp(join(tmpdir(), 'vk-live-attempts-'));
const binary = join(directory, 'vk');
const server = createServer((request, response) => {
  let data = '';
  request.setEncoding('utf8').on('data', (chunk) => {
    data += chunk;
  });
  request.once('end', () => {
    assert.equal(request.url, '/v1/chat/completions');
    const { messages } = JSON.parse(data);
    assert.ok(Array.isArray(messages));
    server.emit('fixture-request', {
      message: messages.at(-1).content,
      reply() {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({ choices: [{ message: { content: 'Local fixture reply' } }] })
        );
      },
    });
  });
});
try {
  await cp(candidate, binary, { force: false });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const harness = 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions';
  const reference = await verify(directory, 'node', undefined, server, harness);
  const native = await verify(directory, 'native', binary, server, harness);
  if (process.argv[3]) console.log(JSON.stringify([...reference, ...native]));
} finally {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await rm(directory, { recursive: true, force: true });
}
