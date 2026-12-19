import { createBrowserEnvironment } from './browser-test-environment.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { clearTimeout, setTimeout } from 'node:timers';

const { AbortSignal, FormData, Blob, WebSocket } = globalThis;
const source = fileURLToPath(new URL('../', import.meta.url));
const fixtures = [],
  sockets = [];
async function start(port) {
  const { environment, env } = await createBrowserEnvironment(source, {
    PATH: process.env.PATH,
    PLAYWRIGHT_API_PORT: port,
    PLAYWRIGHT_WEB_PORT: port + 1,
  });
  const child = spawn(process.execPath, [source + 'server/dist/index.js'], {
    cwd: environment.serverCwd,
    env: {
      ...env,
      PORT: String(port),
      HOST: '127.0.0.1',
      HOME: environment.root,
      NODE_ENV: 'test',
      VERITAS_STORAGE: 'sqlite',
      VERITAS_DISABLE_WATCHERS: '1',
      VERITAS_AUTH_ENABLED: 'true',
      LOG_LEVEL: 'silent',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  fixtures.push({ child, root: environment.root });
  child.stderr.resume();
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error('Failed to start disposable server');
    if (
      (
        await fetch(env.API_BASE_URL + '/api/health', { signal: AbortSignal.timeout(1000) }).catch(
          () => null
        )
      )?.ok
    ) {
      ready = true;
      break;
    }
    await delay(100);
  }
  assert.ok(ready && child.exitCode === null, 'Disposable server did not become ready');
  async function api(path, { data, key = env.VERITAS_ADMIN_KEY, expect, bytes } = {}) {
    const form = data instanceof FormData;
    const r = await fetch(env.API_BASE_URL + '/api/' + path, {
      headers: { 'x-api-key': key, ...(form ? {} : { 'Content-Type': 'application/json' }) },
      method: data ? 'POST' : 'GET',
      body: form ? data : JSON.stringify(data),
      signal: AbortSignal.timeout(5000),
    });
    if (expect !== undefined) {
      assert.equal(r.status, expect, path);
      return;
    }
    if (!r.ok) throw Error(path + ' returned ' + r.status);
    if (bytes) return r.text();
    const json = await r.json();
    return json.data ?? json;
  }
  const credential = await api('identity/workspaces/local/api-tokens', {
    data: { name: 'test-reader', scopes: ['task:read', 'workspace:read'] },
  });
  const events = [];
  const ws = new WebSocket(
    'ws://127.0.0.1:' + port + '/ws?api_key=' + encodeURIComponent(credential.secret)
  );
  sockets.push(ws);
  ws.onmessage = (e) => events.push(JSON.parse(e.data));
  await once(ws, 'open', { signal: AbortSignal.timeout(5000) });
  ws.send(JSON.stringify({ type: 'subscribe:tasks' }));
  for (let i = 0; i < 100 && !events.some((e) => e.type === 'tasks:subscribed'); i++)
    await delay(25);
  assert.ok(events.some((e) => e.type === 'tasks:subscribed'));
  return { api, events, ws, credential };
}
try {
  const a = await start(52331),
    b = await start(52333);
  const x = await a.api('tasks', { data: { title: 'Personal fixture' } });
  const y = await b.api('tasks', { data: { title: 'Shared fixture' } });
  assert.ok(x.id && y.id);
  for (const [current, other, own, foreign] of [
    [a, b, x, y],
    [b, a, y, x],
  ]) {
    await current.api('tasks/' + foreign.id, { expect: 404 });
    await current.api('tasks?workspaceId=other', { expect: 403 });
    await current.api('tasks', { key: other.credential.secret, expect: 401 });
    const form = new FormData();
    form.append('files', new Blob([own.title], { type: 'text/plain' }), 'note.txt');
    const added = await current.api('tasks/' + own.id + '/attachments', { data: form });
    const path = 'tasks/' + own.id + '/attachments/' + added.attachments[0].id + '/download';
    assert.equal(await current.api(path, { bytes: true }), own.title);
    await other.api(path, { expect: 404 });
    for (let i = 0; i < 100 && !current.events.some((e) => e.taskId === own.id); i++)
      await delay(25);
    assert.ok(
      current.events.some((e) => e.taskId === own.id),
      'Expected own task event'
    );
    assert.ok(!current.events.some((e) => e.taskId === foreign.id), 'Unexpected cross-store event');
  }
  const closed = once(a.ws, 'close', { signal: AbortSignal.timeout(3500) });
  await a.api('identity/workspaces/local/api-tokens/' + a.credential.token.id + '/revoke', {
    data: {},
  });
  assert.equal((await closed)[0].code, 4001);
  assert.equal(b.ws.readyState, WebSocket.OPEN);
  console.log(
    'PASS two independent SQLite servers, HTTP tasks, attachment bytes, credential isolation, live task events and targeted revocation'
  );
} finally {
  for (const ws of sockets) ws.close();
  for (const { child, root } of fixtures) {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await stopped;
      clearTimeout(timer);
    }
    await rm(root, { recursive: true, force: true });
  }
}
