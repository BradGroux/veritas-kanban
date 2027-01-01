// Exercise the native viewer against a fictional private Unix socket.
// The frozen unsupported input produces a clear frame in the reference
// formatter. Native IPC refuses malformed input and clears on disconnect.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);

const names = ['working', 'blocked', 'permission', 'finished', 'failed'];
const target = 'http://127.0.0.1:7030/#task/VK-7';
const terminal = `
import errno, os, pty, subprocess, sys
master, slave = pty.openpty()
child = subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=slave, stderr=subprocess.DEVNULL)
os.close(slave)
try:
    while True:
        chunk = os.read(master, 4096)
        if not chunk:
            break
        sys.stdout.buffer.write(chunk)
except OSError as error:
    if error.errno != errno.EIO:
        raise
finally:
    os.close(master)
sys.exit(child.wait(timeout=2))
`;

async function observeViewer(binary, frames) {
  const root = await mkdtemp(join(await realpath('/tmp'), 'vk-rex-candidate-'));
  const socket = join(root, 'viewer.sock');
  const attempt = randomUUID();
  const block = 'block:' + randomUUID();
  let server, child;
  const sockets = new Set();
  let handshake = false;
  try {
    server = createServer(peer => {
      sockets.add(peer);
      peer.setEncoding('utf8');
      peer.on('close', () => sockets.delete(peer));
      peer.on('error', () => peer.destroy());
      let input = '';
      peer.on('data', data => {
        input += data;
        if (input.length > 100) return peer.destroy();
        if (!input.endsWith('\n')) return;
        handshake = input === attempt + ' ' + block + '\n';
        if (!handshake) return peer.destroy();
        peer.end(frames.map(state => state + ' ' + target + '\n').join(''));
      });
    }).listen(socket);
    await once(server, 'listening');
    await chmod(socket, 0o600);
    child = spawn('/usr/bin/python3', ['-I', '-c', terminal, binary, 'rex-viewer', socket, attempt], {
      cwd: root, env: { HOME: root, PATH: '', TERM: 'xterm', REX_BLOCK: block },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output = [];
    let length = 0;
    child.stdout.on('data', chunk => {
      length += chunk.length;
      if (length > 4096) child.kill('SIGKILL');
      else output.push(chunk);
    });
    child.stderr.resume();
    const limit = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      const [exit, signal] = await once(child, 'close');
      assert.ok(handshake, 'Native Rex viewer must identify the fixture attempt and pane');
      assert.equal(signal, null);
      const stdout = Buffer.concat(output).toString().replace(/\r+\n/g, '\n');
      const rows = stdout.split('\n').filter(line => line && line !== target);
      return { exit, rows };
    } finally {
      clearTimeout(limit);
    }
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    for (const peer of sockets) peer.destroy();
    try {
      if (server?.listening) await new Promise(resolve => server.close(resolve));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}

export async function captureRexStatusScope(binary) {
  assert.ok(isAbsolute(binary));
  const known = await observeViewer(binary, names);
  assert.equal(known.exit, 0);
  assert.equal(known.rows.length, names.length + 1);
  function frame(line, operation) {
    const match = /^(\x1b\]7501;state=[a-z=:-]+:app=veritas:msg=[A-Za-z0-9+/]+=*\x1b\\)([A-Za-z ]+)$/.exec(line);
    assert.ok(match, 'Only a fixed OSC program frame and label may be included');
    return { operation, status: match[2], programStatus: match[1] };
  }
  const frames = known.rows.map((line, i) => frame(line, names[i] ?? 'disconnect'));
  const refused = await observeViewer(binary, ['unknown']);
  assert.equal(refused.exit, 1);
  assert.deepEqual(refused.rows, []);
  const malformed = await observeViewer(binary, ['working', 'unknown']);
  assert.equal(malformed.exit, 1);
  assert.deepEqual(malformed.rows, [known.rows[0], known.rows.at(-1)]);
  return {
    source: 'issue:1919', surface: 'provider', scenario: 'rex-sanitized-status',
    scope: 'Native viewer emits OSC clear after disconnect or a malformed frame and refuses initial unsupported state.',
    frames, unsupportedState: { exit: refused.exit, emittedStatus: refused.rows.length !== 0 },
    malformedAfterStatus: { exit: malformed.exit,
      frames: malformed.rows.map((line, i) => frame(line, i === 0 ? 'working' : 'clear after malformed frame')) },
  };
}

async function captureRexSession(binary, mode, scenario, eventCount) {
  assert.ok(binary && isAbsolute(binary), 'Choose the absolute native binary path');
  const fixture = fileURLToPath(new URL(
    '../../crates/veritas-api/src/task/providers/rex_adapter/verify-rex-executable.mjs', import.meta.url));
  const { stdout } = await execute(process.execPath, [fixture, binary, mode], {
    timeout: 45_000, maxBuffer: 32_768,
  });
  const trace = JSON.parse(stdout);
  assert.equal(trace.source, 'issue:1920');
  assert.equal(trace.surface, 'provider');
  assert.equal(trace.scenario, scenario);
  assert.equal(trace.events.length, eventCount);
  return trace;
}

export const captureRexReconnect = binary =>
  captureRexSession(binary, '--trace', 'rex-terminal-disconnect-and-reattach', 7);

export const captureRexQueueScope = binary =>
  captureRexSession(binary, '--queue', 'rex-live-queue-approval-status', 4);
