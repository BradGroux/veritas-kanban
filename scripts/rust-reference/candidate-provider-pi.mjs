// Run only the source-controlled inert executable against a disposable native host.
// Project the native API and durable status journal. Keep process internals private.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { captureWorkspace } from './candidate-invitation.mjs';
import { fileURLToPath } from 'node:url';
import { sentence } from './refusals.mjs';

const source = fileURLToPath(new URL(
  '../../crates/veritas-api/src/task/providers/pi_adapter/inert-peer.rs', import.meta.url));
const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const owner = Object.freeze({ username: 'fixture-owner', name: 'Fictional owner',
  password: 'Fictional local Pi operator password 49' });

async function fixture(binary, rustc, version, run, options = {}) {
  assert.equal(process.platform, 'darwin');
  assert.ok(isAbsolute(binary) && isAbsolute(rustc));
  const root = await mkdtemp(join(await realpath(tmpdir()), 'vk-candidate-pi-'));
  const executable = join(root, 'inert-pi');
  const canary = join(root, 'untouched');
  const scratch = join(root, 'scratch');
  const children = new Map();
  try {
    await mkdir(scratch, { mode: 0o700 });
    await writeFile(canary, 'Fictional canary', { mode: 0o600 });
    execFileSync(rustc, ['--edition=2024', source, '-o', executable], {
      cwd: root, env: {
        PATH: '/usr/bin:/bin', HOME: root, TMPDIR: scratch, LC_ALL: 'C',
        VK_PI_FIXTURE_CANARY: canary, VK_PI_FIXTURE_VERSION: version,
        ...(options.slow && { VK_PI_FIXTURE_SLOW_PROBE: '1' }),
        ...(options.discovery && { VK_PI_FIXTURE_DISCOVERY: options.discovery }),
      },
      timeout: 15000, stdio: 'ignore',
    });
    const pin = await digest(executable);
    async function start(model = 'fixture-native-pi', directory = join(root, randomUUID()), existing) {
      const child = spawn(binary, ['serve', '--data', directory, '--port', '0'], {
        cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: '/usr/bin:/bin', HOME: root, TMPDIR: scratch, LC_ALL: 'C',
          VERITAS_NATIVE_PI: '1', VERITAS_NATIVE_PI_EXECUTABLE: executable,
          VERITAS_NATIVE_PI_SHA256: pin, VERITAS_NATIVE_PI_MODEL: model,
          VK_PI_AMBIENT_MARKER: 'Fictional host canary',
        },
      });
      child.stderr.resume();
      const closed = once(child, 'close');
      children.set(child, closed);
      async function stop() {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await closed;
        children.delete(child);
      }
      const lines = createInterface({ input: child.stdout });
      let timer;
      try {
        const origin = await Promise.race([
          new Promise(resolve => lines.on('line', line => {
            const found = /^VERITAS listening at (http:\/\/127\.0\.0\.1:[1-9]\d*)$/.exec(line);
            if (found) resolve(found[1]);
          })),
          closed.then(() => { throw Error('Native Pi fixture exited before startup'); }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('Native Pi fixture startup timed out')), 5000);
          }),
        ]);
        async function call(route, body, session) {
          const response = await fetch(origin + '/api/' + route, {
            method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(20000),
            headers: {
              origin, ...(body !== undefined && { 'content-type': 'application/json' }),
              ...(session && { cookie: session.cookie, 'x-veritas-user': session.actor }),
            },
            body: JSON.stringify(body),
          });
          const value = sentence(response.status, await response.json());
          return { status: response.status, body: value,
            session: { cookie: response.headers.get('set-cookie')?.split(';', 1)[0], actor: value.actor } };
        }
        const setup = existing ? { session: existing } : await call('setup', owner);
        if (!existing) assert.equal(setup.status, 200);
        return {
          stop, session: setup.session, restart: () => start(model, directory, setup.session),
          async scratchDirectories() {
            const entries = await readdir(join(directory, '.pi-runtime'), { withFileTypes: true });
            const paths = await Promise.all(entries.filter(entry => entry.isDirectory() &&
              entry.name.startsWith('host-')).map(async entry => {
              const parent = join(directory, '.pi-runtime', entry.name);
              const rows = await readdir(parent);
              return rows.filter(name => name.startsWith('vk-pi-')).map(name => join(parent, name));
            }));
            return paths.flat();
          },
          call: (route, body, session = setup.session) => call(route, body, session),
        };
      } finally {
        clearTimeout(timer);
        lines.close();
        child.stdout.resume();
      }
    }
    return await run({
      start, change: () => appendFile(executable, 'Fictional drift'), remove: () => unlink(executable),
    });
  } finally {
    for (const child of children.keys()) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    try { await Promise.all(children.values()); } finally { await rm(root, { recursive: true, force: true }); }
  }
}

function probe(reply) {
  assert.equal(reply.status, 200);
  const { enabled, executable, version, protocol, model, policy, selection, qualification, synthetic } = reply.body;
  return { enabled, executable, version, protocol, model, policy,
    ...(synthetic !== undefined && { synthetic }), ...(selection && { selection }), ...(qualification && { qualification }) };
}

async function pairedProbe(host) {
  const pending = Promise.all([host.call('pi/check', {}), host.call('pi/check', {})]);
  const directories = new Set();
  let done = false;
  pending.then(() => { done = true; }, () => { done = true; });
  while (!done) {
    for (const path of await host.scratchDirectories()) directories.add(path);
    await pause(10);
  }
  const [first, second] = (await pending).map(probe);
  assert.deepEqual(first, second);
  assert.equal(directories.size, 1);
  return { ...first, sharedProbeCount: directories.size };
}

export async function capturePiDiscoveryScope(binary, rustc) {
  const basic = await fixture(binary, rustc, '1.8.0', async ({ start, change, remove }) => {
    const missing = await start('fixture-missing-model');
    const missingModel = await pairedProbe(missing);
    assert.equal(missingModel.model, 'missing');
    await missing.stop();
    const available = await start();
    const other = await available.call('login', owner, null);
    assert.equal(other.status, 200);
    const first = available.call('pi/check', {});
    const directories = new Set();
    let started = false;
    const observe = async () => {
      for (const name of await available.scratchDirectories()) {
        directories.add(name);
        try {
          const mark = await readFile(join(name, 'home', 'version-probe'), 'utf8');
          if (mark === 'fixture') started = true;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
    };
    for (let i = 0; !started && i < 100; i++) {
      await observe();
      if (!started) await pause(10);
    }
    assert.ok(started, 'The authorized probe should enter the inert executable');
    const valid = available.call('pi/check', {}, other.session);
    const alsoValid = available.call('pi/check', {}, other.session);
    const revoked = available.call('pi/check', {});
    // Probe waits remain tied to their own browser sessions even when the
    // installation report is shared with another signed-in owner browser.
    assert.equal((await available.call('logout', {})).status, 200);
    const observations = Promise.all([first, valid, alsoValid, revoked]);
    let settled = false;
    observations.then(() => { settled = true; }, () => { settled = true; });
    while (!settled) {
      await observe();
      await pause(10);
    }
    const [firstReply, validReply, alsoValidReply, revokedReply] = await observations;
    assert.equal(firstReply.status, 401);
    assert.equal(revokedReply.status, 401);
    const compatible = probe(validReply);
    assert.equal(compatible.policy, 'probe-only');
    assert.deepEqual(compatible, probe(alsoValidReply));
    assert.equal(directories.size, 1, 'Overlapping requests must share one probe scratch directory');

    await change();
    const changed = probe(await available.call('pi/check', {}, other.session));
    assert.equal(changed.policy, 'changed');
    await remove();
    const missingBinary = probe(await available.call('pi/check', {}, other.session));
    assert.equal(missingBinary.executable, 'missing');
    await available.stop();
    return { compatible, sharedProbeCount: directories.size, revokedStatus: revokedReply.status,
      changed, missingModel, missingBinary };
  }, { slow: true });
  const measure = (version, discovery) => fixture(binary, rustc, version, async ({ start }) => {
    const host = await start();
    return pairedProbe(host);
  }, { discovery, slow: true });
  const incompatible = await measure('1.8.0', 'bad-id');
  const unsupported = await measure('2.0.0');
  const timeout = await measure('1.8.0', 'hang');
  assert.equal(incompatible.protocol, 'incompatible');
  assert.equal(unsupported.protocol, 'unsupported');
  assert.equal(timeout.protocol, 'timeout');
  return {
    source: 'issue:1913', scenario: 'pi-offline-discovery-and-retry',
    scope: 'Pinned executable probe shares one task-free measurement across concurrent authorized browsers.',
    ...basic, incompatible, unsupported, timeout,
  };
}

export const capturePiDisabledScope = binary => captureWorkspace(binary, 'pi-disabled', async host => {
  const browser = host.client();
  const local = { remote: false };
  assert.equal((await browser.call('setup', host.login, local)).status, 200);
  const state = await browser.call('state', undefined, local);
  assert.equal(state.status, 200);
  const report = probe(await browser.call('pi/check', {}, local));
  assert.equal(report.enabled, false);
  assert.equal(report.executable, 'missing');
  assert.ok(!state.body.engines.includes('Pi'));
  const saved = await browser.call('save', {
    workspace: state.body.workspace, revision: state.body.revision, version: state.body.version,
    mutation: randomUUID(), name: host.login.name, data: {
      ...state.body.prefs, projects: ['Pi is optional'], types: ['Task'], tasks: [], templates: [], messages: [],
    },
  }, local);
  assert.equal(saved.status, 200);
  await host.stop('SIGKILL');
  await host.start({ teamMode: false });
  const reopened = await browser.call('state', undefined, local);
  assert.equal(reopened.status, 200);
  assert.deepEqual(reopened.body.shared.projects, ['Pi is optional']);
  assert.deepEqual(reopened.body.engines, state.body.engines);
  assert.ok(!(await readdir(host.dir)).includes('.pi-runtime'));
  return { source: 'issue:1913', disabled: report, freshBoardSaved: true, previousBoardReopened: true,
    providersUnchanged: true, noScratchCreated: true };
});

export async function capturePiStreamScope(binary, rustc, { checkTimeout = false } = {}) {
  return fixture(binary, rustc, '1.12.0', async ({ start, change }) => {
    let host = await start();
    assert.equal(probe(await host.call('pi/check', {})).enabled, true);
    async function call(route, body, status = 200, session) {
      const response = await host.call(route, body, session);
      assert.equal(response.status, status, route);
      return response.body;
    }
    const state = await call('state');
    const threadId = randomUUID();
    await call('save', {
      workspace: state.workspace, revision: state.revision, version: state.version,
      mutation: randomUUID(), name: owner.name, data: {
        ...state.prefs, projects: ['Fixture project'], types: ['Task'], messages: [], templates: [],
        tasks: [{ id: 7, title: 'Fixture task', p: 0, s: 0, type: 0, desc: '', bin: '', date: '', priority: 2, owner: -1,
          reviewer: -1, events: [], checks: [], minutes: 0, output: '' }],
        chats: [{ id: threadId, task: 7, project: 0, title: 'Fixture Chat', messages: [] }],
      },
    });
    async function request(content) {
      const preview = await call('agent/controls', { action: 'preview', engine: 'Pi' });
      const requestId = randomUUID();
      return { task: 7, threadId, requestId, engine: 'Pi', mode: 'start',
        messages: [{ role: 'user', content }],
        previewRevision: preview.revision, providerRevision: preview.providerRevision };
    }
    async function launch(mode) {
      const payload = await request('Fictional reviewed Pi prompt ' + mode);
      const { requestId } = payload;
      const row = await call('agent/launch', payload);
      assert.ok(row.attemptId && row.queueId);
      return { payload, ref: { threadId, requestId, queueId: row.queueId, attemptId: row.attemptId } };
    }
    async function waitFor(ref, satisfied, attempts = 160, interval = 25) {
      for (let i = 0; i < attempts; i++) {
        const row = await call('agent/status', ref);
        if (satisfied(row)) return row;
        await pause(interval);
      }
      assert.fail('Native Pi attempt did not reach its expected state');
    }
    async function waitForCleanup() {
      for (let i = 0; i < 100 && (await host.scratchDirectories()).length; i++) await pause(20);
      const remaining = (await host.scratchDirectories()).length;
      assert.equal(remaining, 0, 'The Pi host should release its scratch');
      return remaining;
    }
    function project(value) {
      const { status, progress, reply } = value;
      assert.ok(progress && Array.isArray(progress.events));
      return { status, phase: progress.phase, events: progress.events.map(row => row.event),
        usage: progress.usage, ...(reply !== undefined && { reply }) };
    }
    const publicReply = ({ status, body }) => ({ status, error: body.error });
    const oversized = await request('x'.repeat(16001));
    const tooLong = publicReply(await host.call('agent/launch', oversized));
    assert.equal(tooLong.status, 400);
    const oversizedLookup = publicReply(await host.call('agent/status', {
      requestId: oversized.requestId, threadId,
    }));
    assert.equal(oversizedLookup.status, 404);
    const oversizedMeasurements = (await host.scratchDirectories()).length;
    assert.equal(oversizedMeasurements, 0);
    const lost = await launch('transport-exit');
    const interrupted = project(await waitFor(lost.ref, row => row.status === 'interrupted'));
    const tool = await launch('unexpected-tool');
    const deniedTool = project(await waitFor(tool.ref, row => row.status === 'failed'));
    assert.equal(deniedTool.events.at(-1), 'unexpected_tool');
    const active = await launch('stall-for-stop-ignore');
    const first = await waitFor(active.ref, row => row.progress?.phase === 'streaming');
    const other = await host.call('login', owner, null);
    assert.ok(other.session.cookie && other.session.actor);
    const deniedSession = await host.call('agent/status', active.ref, other.session);
    assert.equal(deniedSession.status, 404);
    const retry = await call('agent/launch', active.payload);
    assert.equal(retry.attemptId, first.attemptId);
    const attached = { ...project(first), sameAttempt: retry.attemptId === first.attemptId };
    const concurrent = publicReply(await host.call('agent/launch', { ...active.payload, requestId: randomUUID() }));
    assert.equal(concurrent.status, 409);
    const wrongThread = publicReply(await host.call('agent/status', { ...active.ref, threadId: randomUUID() }));
    assert.equal(wrongThread.status, 404);
    const wrongQueue = publicReply(await host.call('agent/status', { ...active.ref, queueId: randomUUID() }));
    assert.equal(wrongQueue.status, 404);
    const foreignCancel = publicReply(await host.call('agent/cancel', active.ref, other.session));
    assert.equal(foreignCancel.status, 404);
    const activeScratch = await host.scratchDirectories();
    assert.equal(activeScratch.length, 1);
    const cancel = call('agent/cancel', active.ref);
    let lateMarker = false;
    const stoppedScratch = activeScratch[0];
    for (let i = 0; i < 80 && !lateMarker; i++) {
      try {
        lateMarker = (await readFile(join(stoppedScratch, 'home', 'late-frame-emitted'), 'utf8')) === 'fixture';
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (!lateMarker) await pause(10);
    }
    assert.equal((await cancel).status, 'cancelled');
    assert.ok(lateMarker, 'The inert cancelled provider wrote a late successful frame');
    const cancelled = project(await waitFor(active.ref, row => row.status === 'cancelled'));
    assert.equal(cancelled.reply, undefined);
    const cancelledScratchRemaining = await waitForCleanup();
    assert.deepEqual(project(await call('agent/status', active.ref)), cancelled, 'A late reply cannot revive a cancelled attempt');
    const cancelAfterCleanup = project(await call('agent/status', active.ref));
    const replacement = await launch('hold-review retry-and-compact');
    assert.notEqual(replacement.ref.attemptId, active.ref.attemptId);
    const replacementInitial = await waitFor(replacement.ref, row => row.progress?.phase === 'streaming');
    const stale = publicReply(await host.call('agent/status', { ...replacement.ref, attemptId: active.ref.attemptId }));
    assert.equal(stale.status, 404);
    const replacementResumed = await call('agent/status', replacement.ref);
    const replacementReplay = await call('agent/launch', replacement.payload);
    assert.equal(replacementResumed.attemptId, replacementInitial.attemptId);
    assert.equal(replacementReplay.attemptId, replacementInitial.attemptId);
    const replacementScratch = await host.scratchDirectories();
    assert.equal(replacementScratch.length, 1);
    await writeFile(join(replacementScratch[0], 'home', 'release-review'), 'fixture', { mode: 0o600, flag: 'wx' });
    const final = await waitFor(replacement.ref, row => row.status === 'completed');
    const settled = project(final);
    const sameInFlight = final.attemptId === replacementInitial.attemptId;
    assert.ok(sameInFlight);
    assert.equal(settled.reply, 'Inert Pi review reply.');
    const after = project(await call('agent/status', replacement.ref));
    assert.deepEqual(after, settled);
    assert.doesNotMatch(JSON.stringify({ interrupted, deniedTool, cancelled, settled }), /fixture private|partial Pi text/);

    await waitForCleanup();
    let activeTimeout;
    if (checkTimeout) {
      const timed = await launch('stall-for-stop-ignore');
      await waitFor(timed.ref, row => row.progress?.phase === 'streaming');
      const timedOut = await waitFor(timed.ref, row => row.progress?.phase === 'timeout', 110, 250);
      assert.equal(timedOut.status, 'failed');
      assert.equal(timedOut.notice, 'Agent request timed out.');
      activeTimeout = { ...project(timedOut), notice: timedOut.notice, scratchRemaining: await waitForCleanup() };
      assert.equal(activeTimeout.reply, undefined);
    }
    const inFlight = await launch('ignore-host-loss');
    const beforeCrash = project(await waitFor(inFlight.ref, row => row.progress?.phase === 'streaming'));
    const interruptedScratch = await host.scratchDirectories();
    assert.equal(interruptedScratch.length, 1);
    const pid = Number(await readFile(join(interruptedScratch[0], 'home', 'peer-id'), 'utf8'));
    assert.ok(Number.isSafeInteger(pid) && pid > 1);
    function peerExited() {
      try { process.kill(pid, 0); return false; }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    }
    assert.equal(peerExited(), false);
    await host.stop();
    for (let i = 0; i < 100 && !peerExited(); i++) await pause(20);
    const reaped = peerExited();
    assert.ok(reaped, 'Supervisor must reap a child that ignores closed input before restart');
    host = await host.restart();
    const afterCrash = project(await call('agent/status', inFlight.ref));
    assert.equal(afterCrash.status, 'interrupted');
    assert.deepEqual(afterCrash.events, beforeCrash.events);
    assert.equal(afterCrash.reply, undefined);
    const coldReplay = await call('agent/launch', inFlight.payload);
    assert.equal(coldReplay.attemptId, inFlight.ref.attemptId);
    assert.deepEqual(project(await call('agent/status', replacement.ref)), settled);
    const restartScratchRemaining = (await host.scratchDirectories()).length;
    assert.equal(restartScratchRemaining, 0, 'Restart reaps abandoned scratch for this workspace');
    const rechecked = probe(await host.call('pi/check', {}));
    assert.equal(rechecked.enabled, true);
    await change();
    const drift = await launch('completed');
    const driftResult = await waitFor(drift.ref, row => row.status === 'failed');
    assert.equal(driftResult.reply, undefined);
    assert.deepEqual(driftResult.progress?.events ?? [], []);
    const rejectedDrift = { status: driftResult.status, notice: driftResult.notice, events: [] };
    assert.equal((await call('state')).piReview, undefined);
    return {
      source: 'issue:1916', scenario: 'pi-stream-cancel-and-reattach',
      scope: 'Native durable journal retains settled status lookup and exposes phases and events without child exit details.',
      interrupted, deniedTool, deniedSession: publicReply(deniedSession),
      tooLong, oversizedLookup, oversizedMeasurements, attached, concurrent, wrongThread, wrongQueue, foreignCancel,
      cancelled, lateMarker, cancelAfterCleanup, cancelledScratchRemaining, stale, settled, after,
      replacementResumed: { ...project(replacementResumed), sameAttempt: replacementResumed.attemptId === replacementInitial.attemptId },
      sameInFlight,
      afterCrash, reaped, coldReplaySameAttempt: coldReplay.attemptId === inFlight.ref.attemptId, restartScratchRemaining, rejectedDrift,
      ...(activeTimeout && { activeTimeout }),
    };
  });
}


export function projectPiContracts(discovery, disabled, stream) {
  const measurement = (operation, report, status = report.protocol) => ({ operation, status, ...report });
  return [
    {
      source: discovery.source, surface: 'provider', scenario: discovery.scenario, events: [
        measurement('available', { ...discovery.compatible, sharedProbeCount: discovery.sharedProbeCount }),
        measurement('retry with changed executable', discovery.changed, discovery.changed.policy),
        measurement('missing', discovery.missingModel),
        measurement('bad-id', discovery.incompatible),
        measurement('unsupported', discovery.unsupported),
        measurement('hang', discovery.timeout),
        measurement('missing binary', discovery.missingBinary, discovery.missingBinary.executable),
        { operation: 'deny revoked probe browser', status: discovery.revokedStatus },
        { operation: 'read disabled profile and reopen board', status: disabled.disabled.policy,
          report: disabled.disabled, freshBoardSaved: disabled.freshBoardSaved,
          previousBoardReopened: disabled.previousBoardReopened, providersUnchanged: disabled.providersUnchanged,
          noScratchCreated: disabled.noScratchCreated },
      ],
    },
    {
      source: stream.source, surface: 'provider', scenario: stream.scenario, events: [
        { operation: 'deny oversized prompt', ...stream.tooLong, lookup: stream.oversizedLookup,
          scratchCount: stream.oversizedMeasurements },
        { operation: 'lose provider transport', ...stream.interrupted },
        { operation: 'deny provider tool event', ...stream.deniedTool },
        { operation: 'deny a different session', ...stream.deniedSession },
        { operation: 'attach to running attempt', ...stream.attached },
        { operation: 'deny concurrent run', ...stream.concurrent },
        { operation: 'deny changed thread and queue', status: stream.wrongThread.status,
          thread: stream.wrongThread, queue: stream.wrongQueue, foreignCancel: stream.foreignCancel },
        { operation: 'cancel while streaming', ...stream.cancelled },
        { operation: 'observe synthetic late frame', status: stream.lateMarker ? 'emitted' : 'missing',
          retained: stream.cancelAfterCleanup, scratchRemaining: stream.cancelledScratchRemaining },
        { operation: 'deny stale attempt on replacement', ...stream.stale },
        { operation: 'resume monitoring replacement', ...stream.replacementResumed },
        { operation: 'verify same in-flight completion', status: stream.settled.status, sameAttempt: stream.sameInFlight },
        { operation: 'publish only settled reply after retry', ...stream.settled },
        { operation: 'read receipt after settlement', ...stream.after },
        { operation: 'time out and clean up active peer', ...stream.activeTimeout },
        { operation: 'recover interrupted attempt after restart', ...stream.afterCrash,
          sameAttempt: stream.coldReplaySameAttempt, reaped: stream.reaped, scratchRemaining: stream.restartScratchRemaining },
        { operation: 'reject capability drift before prompt', ...stream.rejectedDrift },
      ],
    },
  ];
}

export async function capturePiContracts(binary, rustc) {
  const discovery = await capturePiDiscoveryScope(binary, rustc);
  const disabled = await capturePiDisabledScope(binary);
  const stream = await capturePiStreamScope(binary, rustc, { checkTimeout: true });
  return projectPiContracts(discovery, disabled, stream);
}
