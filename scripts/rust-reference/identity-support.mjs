import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { sentence } from './refusals.mjs';

const standalone = fileURLToPath(new URL('../../standalone/', import.meta.url));
const require = createRequire(join(standalone, 'package.json'));
const WebSocket = require('ws');
const limit = 12000;

function ended(child) {
  return new Promise(resolveResult => {
    child.once('error', error => resolveResult({ code: error.code, signal: null }));
    child.once('close', (code, signal) => resolveResult({ code, signal }));
  });
}

export async function workspaceFixture(root, tag, binary) {
  const home = join(root, 'home-' + tag);
  await mkdir(home, { mode: 0o700 });
  const dir = join(root, 'data-' + tag);
  const host = 'board-' + tag + '.fixture.ts.net';
  const team = 'Fixture ' + tag;
  const username = 'fixture-owner';
  const login = { username, name: 'Fictional owner', password: 'Fictional operator phrase 41' };
  const env = { PATH: binary ? '' : '/usr/bin:/bin', HOME: home, VERITAS_DATA: dir, LC_ALL: 'C' };
  let child, closed, port = '0';
  const sockets = new Set();
  function invoke(action, args) {
    const command = binary ?? process.execPath;
    const argv = binary ? [action, ...args] :
      action === 'reset' ? ['server.js', action, ...args] : ['workspace.js', action, ...args];
    const p = spawn(command, argv, { cwd: binary ? root : standalone, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const result = ended(p);
    let stdout = '';
    p.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    p.stderr.resume();
    const timeout = setTimeout(() => p.kill('SIGKILL'), limit);
    const done = result.then(outcome => {
      clearTimeout(timeout);
      let body;
      if (stdout.trim()) {
        try { body = JSON.parse(stdout); } catch { throw Error('Expected a JSON operator reply'); }
      }
      return { ...outcome, body };
    });
    return { p, done };
  }
  const planArgs = [dir, host, team, username];
  const stop = async (signal = 'SIGTERM') => {
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    const kill = setTimeout(() => child.kill('SIGKILL'), limit);
    try {
      return await closed;
    } finally {
      clearTimeout(kill);
      for (const socket of sockets) socket.terminate();
    }
  };
  async function start({ teamMode = true, hostname = host, demo = false, checklist = undefined, harness = undefined, apps = undefined, reviewers = undefined } = {}) {
    const command = binary ?? process.execPath;
    const args = binary ? ['serve', '--data', dir, '--port', port] : ['server.js'];
    child = spawn(command, args, {
      cwd: binary ? root : standalone,
      env: {
        ...env, ...(binary ? {} : { PORT: port }),
        ...(teamMode ? { VERITAS_TEAM_HOST: hostname } : {}),
        ...(demo ? { VERITAS_DEMO_RUNNER: "1" } : {}),
        ...(checklist ? { VERITAS_CHECKLIST_PY: checklist } : {}),
        ...(apps ? { VERITAS_APPS_HOST: apps.host, VERITAS_APPS_PORT: String(apps.port) } : {}),
        ...(reviewers ? { VERITAS_REVIEWERS: reviewers } : {}),
        ...(harness ? { VERITAS_HARNESS_URL: harness, VERITAS_NATIVE_LOOPBACK_CHAT: '1' } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    closed = ended(child);
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    const ready = new Promise(resolveReady => {
      lines.on('line', line => {
        const match = /^VERITAS listening at http:\/\/127\.0\.0\.1:([1-9]\d*)$/.exec(line);
        if (match) resolveReady(match[1]);
      });
    });
    let timer;
    try {
      const bound = await Promise.race([
        ready,
        closed.then(result => { throw Error('Identity fixture failed to start (' + (result.code ?? result.signal) + ')'); }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Identity fixture startup timed out')), limit);
        }),
      ]);
      assert.ok(port === '0' || port === bound, 'Restart must preserve the fixture origin');
      port = bound;
    } catch (error) {
      await stop('SIGKILL');
      throw error;
    } finally {
      clearTimeout(timer);
      lines.close();
      child.stdout.resume();
    }
  }
  function headers(remote) {
    return remote ? { host, origin: 'https://' + host, 'x-forwarded-proto': 'https' } :
      { host: '127.0.0.1:' + port, origin: 'http://127.0.0.1:' + port };
  }
  function client(initial = {}) {
    let identity = { ...initial };
    function remember(reply) {
      if (reply.body.actor) identity.actor = reply.body.actor;
      if (reply.headers['set-cookie']) {
        const pair = reply.headers['set-cookie'][0].split(';', 1)[0];
        identity.cookie = pair.endsWith('=') ? undefined : pair;
      }
      return reply;
    }
    function authHeaders() {
      return {
        ...(identity.cookie ? { cookie: identity.cookie } : {}),
        ...(identity.actor ? { 'x-veritas-user': identity.actor } : {}),
      };
    }
    return {
      get session() { return { ...identity }; },
      remember,
      async call(route, body, options = {}) {
        const payload = body === undefined ? null : JSON.stringify(body);
        const reply = await new Promise((resolveReply, reject) => {
          const req = request({
            hostname: '127.0.0.1', port, path: '/api/' + route, method: payload === null ? 'GET' : 'POST',
            headers: {
              ...headers(options.remote ?? true), ...authHeaders(), ...options.headers,
              ...(payload === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
            },
            signal: AbortSignal.timeout(limit),
          });
          req.once('error', reject);
          req.once('response', res => {
            let text = '';
            res.setEncoding('utf8').on('data', chunk => { text += chunk; });
            res.once('error', reject);
            res.once('end', () => {
              let value;
              try { value = JSON.parse(text); } catch { value = {}; }
              try {
                resolveReply({ status: res.statusCode, headers: res.headers, body: sentence(res.statusCode, value) });
              } catch (error) { reject(error); }
            });
          });
          req.end(payload ?? undefined);
        });
        return options.remember === false ? reply : remember(reply);
      },
      live(workspace, options = {}) {
        const ws = new WebSocket('ws://127.0.0.1:' + port + '/live/' + workspace, {
          headers: { ...headers(options.remote ?? true), ...authHeaders(), ...options.headers },
          handshakeTimeout: limit,
        });
        sockets.add(ws);
        ws.on('error', () => {});
        const frames = [];
        const first = new Promise((resolveFrame, rejectFrame) => {
          const timeout = setTimeout(() => rejectFrame(Error('Live fixture frame timed out')), limit);
          ws.once('message', payload => {
            clearTimeout(timeout);
            try { resolveFrame(JSON.parse(payload.toString())); } catch { rejectFrame(Error('Expected a JSON live frame')); }
          });
          ws.once('close', () => {
            clearTimeout(timeout);
            rejectFrame(Error('Live fixture closed before sending state'));
          });
        });
        // The wrong-authorization fixture only reads the handshake rejection.
        first.catch(() => {});
        ws.on('message', () => frames.push(1));
        const closed = once(ws, 'close').then(([code]) => ({ code, frames: frames.length }));
        closed.catch(() => {});
        const handshake = Promise.race([
          once(ws, 'open').then(() => 101),
          once(ws, 'unexpected-response').then(([, res]) => {
            res.resume();
            ws.terminate();
            return res.statusCode;
          }),
        ]);
        handshake.catch(() => {});
        ws.once('close', () => sockets.delete(ws));
        return { first, handshake, closed, close: () => ws.terminate() };
      },
    };
  }
  return {
    tag, dir, host, login, planArgs, binary, invoke, start, stop, client,
    get pid() { return child?.pid; },
    get origin() { return 'http://127.0.0.1:' + port; },
  };
}

export async function privateKey(workspace, path) {
  assert.equal(typeof path, 'string', 'Operator returned a key-file path');
  assert.ok(dirname(resolve(path)) === workspace.dir, 'Key file must stay inside the isolated workspace');
  const metadata = await stat(path);
  assert.equal(metadata.mode & 0o777, 0o600, 'Operator key file must be private');
  const code = (await readFile(path, 'utf8')).trim();
  assert.ok(code.length >= 32, 'Operator returned a usable key');
  return code;
}

export function expect(reply, status, operation) {
  // Avoid logging response bodies or headers. One of these operations returns secrets.
  assert.equal(reply.status, status, operation);
  return reply.body;
}

export async function withDeadline(promise, operation) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Timed out: ' + operation)), limit);
    })]);
  } finally {
    clearTimeout(timer);
  }
}
