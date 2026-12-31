import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../../standalone/', import.meta.url));
const callerPath = fileURLToPath(new URL('../../docs/v7/examples/task-caller.py', import.meta.url));
const credentials = {
  username: 'rsreference',
  name: 'Reference Operator',
  password: 'Fictional reference passphrase 7',
};

function observeExit(child, input) {
  let stdout = '';
  let stderr = '';
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdin.end(input);
  return once(child, 'close').then(([status, signal]) => ({ status, signal, stdout, stderr }));
}

async function localHost(run) {
  const dir = await mkdtemp(join(tmpdir(), 'veritas-rs00-client-'));
  const env = { HOME: dir, PATH: '/usr/bin:/bin', VERITAS_DATA: dir };
  let child;
  let port = 0;
  const stop = async () => {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    const stopped = once(child, 'exit');
    child.kill('SIGTERM');
    const [exit, signal] = await stopped;
    return signal ?? exit;
  };
  const start = async () => {
    child = spawn(process.execPath, ['server.js'], {
      cwd,
      env: { ...env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit'],
      signal: AbortSignal.timeout(60000),
    });
    const lines = createInterface({ input: child.stdout });
    try {
      const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
      const match = /^VERITAS listening at http:\/\/127\.0\.0\.1:([1-9]\d*)$/.exec(line);
      if (!match || (port && Number(match[1]) !== port)) throw Error('Expected loopback server');
      port = Number(match[1]);
    } finally {
      lines.close();
    }
  };
  try {
    await start();
    return await run({ url: 'http://127.0.0.1:' + port, port, env, dir, start, stop });
  } finally {
    try {
      await stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

// Capture CLI exit codes, diagnostics and selected ordinary output. The bound port,
// credentials, session state and mutation UUIDs are inputs only. Compare the response
// across replay; omit workspace IDs and time fields from machine output.
export async function captureCli() {
  return localHost(async host => {
    const events = [];
    async function vk(operation, args, input = '', select) {
      const reply = await observeExit(spawn(process.execPath, [join(cwd, 'vk.js'), ...args], {
        cwd: host.dir,
        env: { ...host.env, PORT: String(host.port), VERITAS_LINK_SESSION: 'session' },
        signal: AbortSignal.timeout(10000),
      }), typeof input === 'string' ? input : JSON.stringify(input));
      const body = reply.status === 0 && reply.stdout && select ? JSON.parse(reply.stdout) : undefined;
      events.push({ operation, status: reply.status, signal: reply.signal, stderr: reply.stderr, ...(body ? select(body) : {}) });
      return body;
    }
    await vk('bootstrap', ['api', 'setup', '--stdin'], credentials);
    const state = await vk('initial state', ['list'], '', value => ({ revision: value.revision, resources: Object.keys(value.data) }));
    const allocate = (value, mutation) => ({ version: value.version, revision: value.revision, workspace: value.workspace, mutation });
    await vk('create project', ['initialize'], { ...allocate(state, '349d4b19-8632-42be-a1b3-201518c71d56'), project: 'Reference' });
    const project = await vk('read projects', ['read', 'projects'], '', value => ({ projects: value.data.projects }));
    const request = { ...allocate(project, 'ed3a6313-d4d9-4635-8e63-d3b87b8cdb46'), project: 0, title: 'Inventory' };
    const first = await vk('create task', ['create'], request, value => ({ revision: value.revision }));
    const signal = await host.stop();
    events.push({ operation: 'interrupt local server', status: signal });
    await host.start();
    await vk('replay create after restart', ['create'], request, value => ({
      revision: value.revision, sameResponse: JSON.stringify(value) === JSON.stringify(first),
    }));
    await vk('conflicting revision', ['create'], { ...request, mutation: 'd996655e-40e3-4bed-b9c4-03abbcf65670' });
    await vk('reject wrong workspace', ['create'], { ...request, workspace: 'other' });
    await vk('reject leading-zero task', ['preview-plan', '00']);
    await vk('read one task after replay', ['list'], '', value => ({
      revision: value.revision, titles: value.data.tasks.map(task => task.title),
    }));
    await vk('logout', ['logout']);
    await vk('read when signed out', ['list']);
    return { source: 'issue:2444', surface: 'cli', scenario: 'vk-workspace-restart-and-replay', events };
  });
}

// HTTP uses a real loopback host and the independent Python example. Workspace, grant,
// caller code, actor, and receipt IDs stay in memory. Generated receipt IDs are compared
// for equality, and the request clock controls only the temporary grant expiration.
export async function captureConnection() {
  return localHost(async host => {
    const events = [];
    let cookie, actor;
    async function call(operation, path, data, { code, select } = {}) {
      const res = await fetch(host.url + '/api/' + path, {
        method: data ? 'POST' : 'GET',
        headers: {
          origin: host.url,
          'content-type': 'application/json',
          ...(code ? { 'x-veritas-caller': code } : {}),
          ...(!code && cookie ? { cookie, 'x-veritas-user': actor } : {}),
        },
        body: data ? JSON.stringify(data) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      const result = await res.json();
      if (!code && res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      if (!code && result.actor) actor = result.actor;
      events.push({
        operation,
        status: res.status,
        ...(result.error ? { error: result.error } : {}),
        ...(res.headers.has('link') ? { link: res.headers.get('link') } : {}),
        ...(select ? select(result) : {}),
      });
      return result;
    }
    await call('bootstrap', 'setup', credentials);
    const { workspace, revision, version } = await call('read workspace', 'state');
    await call('create project', 'workspace', {
      workspace, revision, version, action: 'initialize',
      mutation: 'c1d0bd07-1765-4bfd-bb7c-63841ea45d29', project: 'Reference',
    });
    const owner = (command, options, select) => call(command, 'connections/owner', {
      workspace, version: 1, command, ...options,
    }, { select });
    const { grantId, code: firstCode } = await owner('create', { policy: {
      caller: 'Independent reference caller', project: '0', action: 'task.create',
      edition: '1', fields: ['title', 'revision'], maxRequests: 1, maxConcurrent: 1,
      maxMillis: 15000, maxCents: 0, expires: Date.now() + 120000, approval: true,
    }});
    let code = firstCode;
    if (!code || !grantId) throw Error('Missing reference grant');
    const caller = (operation, command, options, select) => call(operation, 'connections/caller', {
      workspace, version: 1, command, ...options,
    }, { code, select });
    await caller('deny paused caller', 'discover');
    await owner('resume', { grantId });
    await caller('deny unsupported version', 'discover', { version: 2 });
    const caps = await caller('discover capabilities', 'discover', {}, result => ({
      actions: result.caller, project: result.project, revision: result.revision,
    }));
    const request = {
      project: caps.project, action: caps.caller[0], edition: '1', key: 'reference-task',
      fields: { revision: String(caps.revision), title: 'Inventory' },
    };
    const first = await caller('submit for approval', 'submit', { request }, result => ({ receipt: result.status }));
    await call('verify no task before approval', 'state', undefined, { select: result => ({ taskCount: result.shared.tasks.length }) });
    const signal = await host.stop();
    events.push({ operation: 'interrupt before approval', status: signal });
    await host.start();
    async function independentRetry(operation) {
      const retry = await observeExit(spawn('/usr/bin/python3', [
        '-I', callerPath, String(host.port), workspace, 'submit', '--request', JSON.stringify(request),
      ], { cwd, env: host.env, signal: AbortSignal.timeout(10000) }), code + '\n');
      const recovered = retry.status === 0 ? JSON.parse(retry.stdout) : null;
      events.push({
        operation, status: retry.status, error: retry.stderr,
        ...(recovered ? { sameReceipt: first.id === recovered.id, receipt: recovered.status } : {}),
      });
    }
    await independentRetry('deny old caller code after restart');
    code = (await owner('rotate', { grantId })).code;
    if (!code) throw Error('Missing rotated reference grant');
    await owner('resume', { grantId });
    await independentRetry('independent retry after reconnect');
    const { revision: previewRevision } = await owner('preview', { grantId, job: first.id });
    await owner('accept', { grantId, job: first.id, revision: previewRevision, reason: 'Checked the request' },
      result => ({ receipt: result.status, sameReceipt: result.id === first.id }));
    await caller('replay approved receipt', 'submit', { request }, result => ({
      receipt: result.status, sameReceipt: result.id === first.id,
    }));
    await caller('deny a new request with the old revision', 'submit', { request: { ...request, key: 'stale' } });
    const current = await caller('read current revision', 'discover', {}, result => ({ revision: result.revision }));
    await caller('deny a new request over the limit', 'submit', {
      request: { ...request, key: 'over-limit', fields: { ...request.fields, revision: String(current.revision) } },
    });
    await call('verify one task after retries', 'state', undefined, { select: result => ({
      titles: result.shared.tasks.map(task => task.title),
    }) });
    await owner('revoke', { grantId });
    await caller('deny revoked receipt access', 'status', { job: first.id });
    return { source: 'issue:2479', surface: 'connection', scenario: 'local-caller-approval-and-restart', events };
  });
}
