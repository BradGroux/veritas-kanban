import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline';
import { start, credentials } from '../../standalone/test/support.js';
import { storage } from '../../standalone/store.js';
import { inspect } from './inspect-signed.mjs';

const [channel, path, revision] = process.argv.slice(2);
assert.ok(['debug', 'direct', 'testflight'].includes(channel) && path);
const app = resolve(path);
if (channel !== 'debug') {
  assert.match(revision ?? '', /^[a-f0-9]{40}$/);
  assert.equal(inspect(app, channel === 'testflight').commit, revision);
  console.log(channel, revision);
}
process.chdir(fileURLToPath(new URL('../../standalone/', import.meta.url)));
const interrupt = process.argv.includes('--interrupt-signout');
const server = await start(
  interrupt ? { NODE_OPTIONS: '--import=' + new URL('./interrupt-signout.mjs', import.meta.url).href } : {}
);
const marker = join(server.dir, 'interrupt-signout');
try {
  const db = storage(server.dir);
  try {
    const owner = await db.auth('setup', credentials);
    const user = () => db.session(owner.key);
    const data = {
      projects: ['Launch recovery rehearsal', 'New launch'],
      types: ['Work'],
      messages: [],
      templates: [],
      tasks: Array.from({ length: 500 }, (_, i) => i + 1).map((id) => ({
        id,
        p: 0,
        title: id === 1 ? 'Release timing' : 'Deployment ' + id,
        output: id === 500 ? '<article data-sample>Release evidence</article>' : '',
        owner: -1,
        reviewer: -1,
        minutes: 0,
        s: 0,
        type: 0,
        checks: [],
        events: [],
        bin: '',
        date: '',
        block: id === 1 ? 'Waiting for sign-off' : '',
      })),
    };
    function save() {
      const state = db.read(user());
      db.write(user(), { ...state, name: credentials.name, data: { ...state.prefs, ...data } });
    }
    save();
    const response = await fetch(server.url);
    assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    for (const username of ['viewer', 'editor']) {
      const { code } = db.admin(user(), 'invite', { label: username });
      const member = await db.auth('join', { ...credentials, username, name: username, code });
      if (username === 'viewer') db.admin(user(), 'role', { id: member.actor, role: 'viewer' });
      const { key } = await db.auth('login', { username, password: credentials.password });
      if (username === 'editor') {
        const editor = db.session(key);
        for (let i = 0; i < 51; i++) {
          db.discussion.action(editor, {
            workspace: db.workspace, action: 'send', request: crypto.randomUUID(),
            project: 0, task: 2, body: 'Deployment update ' + i,
          });
        }
      }
      const proc = spawn(
        app + '/Contents/MacOS/VeritasMac',
        ['--rehearse-release', '--team-recovery', ...(process.argv.includes('--dark') ? ['--dark'] : [])],
        {
          env: {
            ...process.env,
            VK_REHEARSAL_PORT: new URL(server.url).port,
            VK_REHEARSAL_SESSION: key,
          },
          timeout: 140000,
          stdio: ['ignore', 'pipe', 'inherit'],
        }
      );
      const closed = once(proc, 'close');
      const expected =
        username === 'viewer'
          ? ['viewer denied']
          : ['stop', 'restart', 'archive', 'remove', 'signed out'];
      try {
        for await (const line of createInterface({ input: proc.stdout })) {
          console.log(line);
          const { state, done } = JSON.parse(line);
          assert.equal(state, expected.shift());
          assert.equal(Boolean(done), !expected.length);
          if (state === 'stop') await server.stop();
          if (state === 'restart') await server.restart();
          if (state === 'archive') {
            const response = await fetch(server.url + '/api/room', {
              method: 'POST',
              headers: {
                origin: server.url,
                'content-type': 'application/json',
                'x-veritas-user': owner.actor,
                cookie: 'vk7=' + owner.key,
              },
              body: JSON.stringify({
                workspace: db.workspace,
                action: 'list',
                project: 0,
                task: 1,
              }),
            });
            assert.equal(response.status, 200);
            assert.deepEqual(
              (await response.json()).messages.map((m) => m.body),
              ['Confirm release timing']
            );
            data.tasks[0].bin = 'archive';
            save();
            await server.restart();
          }
          if (state === 'remove') {
            if (interrupt) {
              await server.stop();
              writeFileSync(marker, 'armed');
            }
            db.admin(user(), 'remove', { id: member.actor });
            assert.ok(!db.session(key));
            await server.restart();
          }
        }
        if (interrupt && username === 'editor') assert.ok(existsSync(marker + '.observed'));
        assert.deepEqual(await closed, [0, null]);
        assert.deepEqual(expected, []);
      } finally {
        if (proc.exitCode === null) proc.kill();
        await closed;
      }
    }
  } finally {
    db.close();
  }
} finally {
  await server.close();
}
