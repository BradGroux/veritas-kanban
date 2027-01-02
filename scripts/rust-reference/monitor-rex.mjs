import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { rexHost } from '../../standalone/rex-host.js';

const viewerScript = fileURLToPath(new URL('../../standalone/rex-viewer.js', import.meta.url));

async function checkout(dir) {
  const repository = join(dir, 'source');
  const worktree = join(dir, 'worktree');
  await mkdir(repository);
  await writeFile(join(repository, 'reference.txt'), 'Fictional inventory note\n');
  const git = (...args) => execFileSync('/usr/bin/git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args,
  ], {
    cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { HOME: dir, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_DATE: '2026-01-01T12:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T12:00:00Z' },
  }).trim();
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'Fixture');
  git('worktree', 'add', '--quiet', '--detach', worktree);
  return { worktree, revision: git('rev-parse', 'HEAD') };
}

async function rexBinary(dir, { socket, session, window, block, worktree }) {
  const binary = join(dir, 'rex-fixture.cjs');
  const log = join(dir, 'opens.jsonl');
  await writeFile(binary, `#!${process.execPath}
    const { appendFileSync } = require('node:fs');
    const { isDeepStrictEqual } = require('node:util');
    const options = ${JSON.stringify({ socket, session, window, block, worktree, log, viewerScript })};
    const args = process.argv.slice(2);
    if (isDeepStrictEqual(args, ['window', 'new', '--help'])) {
      console.log('--shell --cwd --json --session --focus');
      process.exit();
    }
    if (!isDeepStrictEqual(args.splice(0, 3), ['-S', 'unix://' + options.socket, '--autostart=false']))
      process.exit(2);
    if (isDeepStrictEqual(args, ['session', 'inspect', options.session, '--json'])) {
      console.log(JSON.stringify({
        session_id: options.session,
        windows: [{ window_id: options.window, focused_block_id: options.block }],
      }));
      process.exit();
    }
    const open = ['window', 'new', '-s', options.session, '--focus=false', '--shell=none',
      '--json', '--cwd', options.worktree, 'VERITAS', '--', process.execPath, options.viewerScript, '--monitor'];
    if (!isDeepStrictEqual(args.slice(0, -1), open) || !/^[a-f0-9-]{36}$/.test(args.at(-1))) process.exit(3);
    appendFileSync(options.log, JSON.stringify({ shell: args[5], focus: args[4], command: args.at(-2) }) + '\\n');
    console.log(JSON.stringify({ window_id: options.window, block_ids: [options.block] }));
  `, { mode: 0o700 });
  return { binary, log };
}

function startViewer(attempt, block) {
  const child = spawn(process.execPath, [viewerScript, '--monitor', attempt], {
    env: { REX_BLOCK: block }, stdio: ['ignore', 'pipe', 'pipe'], signal: AbortSignal.timeout(18000),
  });
  const output = [];
  const waiters = new Map();
  let buffer = '';
  child.stdout.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      output.push(line);
      waiters.get(line)?.();
    }
  });
  child.stderr.resume();
  const exited = once(child, 'close');
  return {
    output,
    exited,
    next(line) {
      if (output.includes(line)) return Promise.resolve();
      return Promise.race([
        new Promise(resolve => waiters.set(line, resolve)),
        exited.then(() => { throw Error('Rex viewer exited before publishing status'); }),
      ]);
    },
    stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      return exited;
    },
  };
}

// This starts the actual Rex host adapter and terminal viewer through a private
// Unix socket. The substitute terminal executable makes no network calls. Random
// attempt IDs only name the socket. The fixture's fixed link port is never bound.
export async function captureRexReconnect() {
  const dir = await realpath(await mkdtemp('/tmp/veritas-rs00-rex-'));
  const viewers = [];
  const background = createServer();
  const socket = join(dir, 'terminal.sock');
  const identity = {
    workspace: '899e55d4-b35e-4ee8-b068-5b27ec044460',
    client: 'b027bc60-4fbe-4aa7-82e3-01d484c35714',
    task: 1,
    attempt: randomUUID(),
    session: 'session:0d4c058a-c14c-492c-ad0c-db593a640c89',
  };
  const window = 'window:cbd2e6db-0d49-430a-9ea7-2337a19acabc';
  const block = 'block:cf7c54b8-49e1-4fc7-8dcb-892968931a00';
  const port = 7030;
  const events = [];
  let follows = 0;
  let active = true;
  let current = 'working';
  let hostClosed;
  function view(blockId = block) {
    const viewer = startViewer(identity.attempt, blockId);
    viewers.push(viewer);
    return viewer;
  }
  try {
    await new Promise((resolve, reject) => background.once('error', reject).listen(socket, resolve));
    const state = await checkout(dir);
    const { binary, log } = await rexBinary(dir, { socket, session: identity.session, window, block, worktree: state.worktree });
    const binding = { runner: 'reference-fixture' };
    const stopped = new Promise(resolve => { hostClosed = resolve; });
    const follow = await rexHost(JSON.stringify({ binary, socket, ...state }), {
      monitorIdentity() {
        follows++;
        return { identity, binding };
      },
      monitorStatus(candidate, target) {
        if (!active) {
          hostClosed();
          return undefined;
        }
        if (isDeepStrictEqual(candidate, identity) && target === binding) return current;
      },
    }, port);
    const pane = await follow('fixture-session', 1, 'reference', identity.session);
    events.push({ operation: 'launch terminal monitor', status: 'opened', selectedPane: pane.window === window && pane.block === block });
    const wrong = view('block:149524f3-68db-4e43-93f2-b5377092d92c');
    const [denied] = await wrong.exited;
    events.push({ operation: 'deny a different terminal block', status: denied, output: wrong.output });
    const first = view();
    await first.next('Working');
    const [, disconnected] = await first.stop();
    events.push({ operation: 'disconnect selected terminal', status: disconnected, output: first.output });
    current = 'permission';
    const second = view();
    await second.next('Permission needed in VERITAS');
    events.push({ operation: 'reconnect selected terminal', status: 'attached', output: [...second.output] });
    active = false;
    const [ended] = await second.exited;
    await stopped;
    events.push({ operation: 'revoke access during a poll', status: ended, output: [...second.output] });
    const revoked = view();
    const [refused] = await revoked.exited;
    events.push({ operation: 'deny retry after revocation', status: refused, output: [...revoked.output] });
    const opens = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    events.push({ operation: 'verify no new launch or command on reconnect', status: 'read',
      assignments: follows, opens, checkout: await readFile(join(state.worktree, 'reference.txt'), 'utf8') });
    return { source: 'issue:1920', surface: 'provider', scenario: 'rex-terminal-disconnect-and-reattach', events };
  } finally {
    active = false;
    await Promise.allSettled(viewers.map(viewer => viewer.stop()));
    if (background.listening) await new Promise(resolve => background.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
}
