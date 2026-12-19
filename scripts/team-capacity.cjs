const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const console = require('node:console');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const process = require('node:process');
const { pathToFileURL, URL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { request } = require('@playwright/test');

const READ_BUDGET = 750;
const WRITE_BUDGET = 1200;
const EVENT_BUDGET = 1500;
const RECONNECT_BUDGET = 7000;
const OBSERVATION_TIMEOUT = 12000;
const TASK_COUNT = 100;
const BURSTS = 3;
const PRESENCE_TASK = 'Capacity shared presence';
const CLIENT_HEADER = 'x-vk-fixture-client';

function fixtureHeaders(address) {
  return { [CLIENT_HEADER]: String(address) };
}

function expectStatus(result, expected, label) {
  assert.equal(
    result.status,
    expected,
    `${label} returned HTTP ${result.status} (${result.body?.code ?? 'no code'})`
  );
  return result.body;
}

async function browserApi(client, endpoint, { method = 'GET', data, headers = {} } = {}) {
  assert(endpoint.startsWith('/api/'), 'Use a relative fixture API endpoint');
  return client.page.evaluate(
    async ({ endpoint, method, data, headers, csrf }) => {
      const started = globalThis.performance.now();
      const response = await globalThis.fetch(endpoint, {
        method,
        cache: 'no-store',
        headers: {
          ...headers,
          ...(data === undefined
            ? {}
            : { 'content-type': 'application/json', 'x-veritas-csrf': csrf }),
        },
        body: data === undefined ? undefined : JSON.stringify(data),
      });
      const payload = await response.text();
      const parsed = payload ? JSON.parse(payload) : null;
      return {
        status: response.status,
        body: parsed?.data ?? parsed,
        ms: globalThis.performance.now() - started,
      };
    },
    { endpoint, method, data, headers, csrf: client.csrf }
  );
}

async function contextApi(client, origin, endpoint, { method = 'GET', data, headers = {} } = {}) {
  const response = await client.ctx.request.fetch(origin + endpoint, {
    method,
    data,
    headers: {
      ...fixtureHeaders(client.address),
      ...headers,
      ...(data === undefined ? {} : { Origin: origin, 'x-veritas-csrf': client.csrf }),
    },
    timeout: OBSERVATION_TIMEOUT,
  });
  const parsed = await response.json();
  return {
    status: response.status(),
    body: parsed?.data ?? parsed,
    retryAfter: response.headers()['retry-after'],
  };
}

function observe(client) {
  const events = [];
  let connection = 0;
  client.page.on('websocket', (ws) => {
    if (new URL(ws.url()).pathname !== '/ws') return;
    const socket = ++connection;
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.startsWith('{')) return;
      const frame = JSON.parse(payload);
      if (frame.type === 'task:changed' || frame.type === 'presence:summary') {
        events.push({ ...frame, socket, received: performance.now() });
      }
    });
  });
  return events;
}

async function signIn(fixture, identity) {
  const ctx = await fixture.browser.newContext({
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: fixtureHeaders(identity.address),
  });
  await ctx.route('**/*', (route) =>
    new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort()
  );
  const page = await ctx.newPage();
  page.setDefaultTimeout(OBSERVATION_TIMEOUT);
  const client = { ...identity, ctx, page, failures: [] };
  client.events = observe(client);
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (
      url.origin === fixture.origin &&
      url.pathname.startsWith('/api/') &&
      response.status() >= 400
    ) {
      client.failures.push({ path: url.pathname, status: response.status() });
    }
  });
  await page.goto(fixture.origin);
  await page.getByLabel('Username').fill(client.id);
  await page.locator('input[name=password]').fill(client.password);
  const login = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/auth/browser/login'
  );
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  assert.equal((await login).status(), 204, `Browser login for ${client.id}`);
  await page.getByRole('button', { name: 'Session menu' }).first().waitFor();
  const status = expectStatus(await browserApi(client, '/api/auth/status'), 200, 'Session status');
  assert.equal(status.team.userId, client.id);
  assert.equal(status.team.role, client.role);
  assert(status.csrfToken, 'Browser session is missing a CSRF token');
  client.csrf = status.csrfToken;
  client.workspaceCreatedAt = status.team.createdAt;
  return client;
}

async function createCapacityClients(fixture, { count, reviewers, prepare }) {
  assert(count >= 2 && reviewers >= 0 && reviewers < count);
  const ownerIdentity = {
    id: fixture.plan.owner,
    password: fixture.password,
    role: 'owner',
    address: 1,
  };
  const initialOwner = await signIn(fixture, ownerIdentity);
  const members = [];
  for (let i = 1; i < count; i++) {
    const id = 'load-user-' + i;
    const email = id + '@capacity.example';
    const role = i <= reviewers ? 'reviewer' : 'member';
    const invitation = expectStatus(
      await browserApi(initialOwner, '/api/identity/workspaces/local/invitations', {
        method: 'POST',
        data: { email, role },
      }),
      201,
      'Create fixture invitation'
    );
    members.push({
      id,
      email,
      role,
      invitation: invitation.token,
      password: fixture.key().slice(0, 24),
      address: i + 1,
    });
  }
  await initialOwner.ctx.close();
  await fixture.stopServer();
  const databasePath = path.join(fixture.team.root, '.veritas-kanban', 'veritas.db');
  const storage = (name) =>
    import(pathToFileURL(path.join(fixture.root, `server/dist/storage/sqlite/${name}.js`)).href);
  const [{ teamInvitation }, { browserAccount }] = await Promise.all([
    storage('team-invitation'),
    storage('browser-operator'),
  ]);
  for (const member of members) {
    const invitationPlan = { databasePath, email: member.email, userId: member.id };
    const preview = teamInvitation(invitationPlan, member.invitation);
    assert.equal(preview.info.role, member.role);
    teamInvitation(invitationPlan, member.invitation, preview.confirmation);
    const accountPlan = { databasePath, userId: member.id, login: member.id, action: 'enroll' };
    const account = await browserAccount(accountPlan);
    await browserAccount(accountPlan, {
      confirmation: account.confirmation,
      password: member.password,
    });
  }
  await fixture.start();
  const identities = [ownerIdentity, ...members];
  if (prepare) {
    const setupOwner = await signIn(fixture, { ...ownerIdentity, address: 90 });
    await setupOwner.page.close();
    try {
      await prepare(setupOwner, identities);
    } finally {
      await setupOwner.ctx.close();
    }
  }
  // Session establishment is fixture setup. Limit simultaneous launches to keep the load window explicit.
  const clients = [];
  for (let offset = 0; offset < identities.length; offset += 5) {
    clients.push(
      ...(await Promise.all(
        identities.slice(offset, offset + 5).map((identity) => signIn(fixture, identity))
      ))
    );
  }
  return clients;
}

function taskPath(id) {
  return '/api/tasks/' + encodeURIComponent(id);
}

async function setupTasks(fixture, owner, clients, agents, rounds) {
  const create = async (index, title, status, reviewerId) => {
    const options = {
      method: 'POST',
      data: {
        title,
        description: 'Synthetic capacity fixture task',
        status,
        ...(reviewerId
          ? {
              assignment: {
                workspaceId: 'local',
                workspaceCreatedAt: owner.workspaceCreatedAt,
                reviewerId,
              },
            }
          : {}),
      },
    };
    let result = await contextApi(owner, fixture.origin, '/api/tasks', options);
    if (result.status === 429) {
      const seconds = Number(result.retryAfter);
      assert(
        Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 60,
        'Invalid setup retry interval'
      );
      console.error(`The seed client is waiting ${seconds}s for its regular API limit to reset`);
      await delay(seconds * 1000 + 250);
      result = await contextApi(owner, fixture.origin, '/api/tasks', options);
    }
    return expectStatus(result, 201, `Seed task ${index} (${status})`);
  };
  const contention = await create(1, 'Capacity same revision', 'todo');
  let index = 2;
  for (const actor of [...clients, ...agents]) {
    actor.tasks = [];
    const reviewer = actor.role === 'reviewer';
    for (let round = 0; round < (reviewer ? rounds : 1); round++) {
      actor.tasks.push(
        await create(
          index++,
          'Capacity row ' + index,
          reviewer ? 'in-progress' : 'todo',
          reviewer ? actor.id : undefined
        )
      );
    }
  }
  const counts = {
    todo: index - clients.filter((client) => client.role === 'reviewer').length * rounds,
    'in-progress': clients.filter((client) => client.role === 'reviewer').length * rounds,
    blocked: 0,
    done: 0,
  };
  for (; index < TASK_COUNT; index++) {
    const status = Object.keys(counts).reduce((lowest, value) =>
      counts[value] < counts[lowest] ? value : lowest
    );
    await create(index, 'Capacity background ' + index, status);
    counts[status]++;
  }
  const presence = await create(0, PRESENCE_TASK, 'todo');
  return { presence, contention, counts, tasks: TASK_COUNT };
}

async function serviceClient(fixture, agent, index) {
  const api = await request.newContext({
    baseURL: fixture.origin,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { 'x-api-key': agent.key, ...fixtureHeaders(190 + index) },
    timeout: OBSERVATION_TIMEOUT,
  });
  const run = async (endpoint, { method = 'GET', data, headers } = {}) => {
    const started = performance.now();
    const response = await api.fetch(endpoint, { method, data, headers });
    const payload = await response.text();
    const parsed = payload ? JSON.parse(payload) : null;
    return {
      status: response.status(),
      body: parsed?.data ?? parsed,
      ms: performance.now() - started,
    };
  };
  try {
    expectStatus(
      await run('/api/agents/register', {
        method: 'POST',
        data: { id: agent.id, name: agent.id },
      }),
      201,
      'Register synthetic agent'
    );
    return { id: agent.id, role: 'agent', run, close: () => api.dispose() };
  } catch (error) {
    await api.dispose();
    throw error;
  }
}

async function observeUntil(predicate) {
  const deadline = performance.now() + OBSERVATION_TIMEOUT;
  while (!predicate() && performance.now() < deadline) await delay(25);
}

function allPresent(frame, count) {
  return (
    frame?.type === 'presence:summary' &&
    Object.values(frame.counts).reduce((sum, value) => sum + value, 0) === count - 1
  );
}

function rounded(value) {
  return Math.round(value * 10) / 10;
}

function distribution(times) {
  const sorted = times.map(rounded).sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50Ms: sorted[Math.ceil(sorted.length * 0.5) - 1] ?? null,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
    maxMs: sorted.at(-1) ?? null,
  };
}

function newestPresence(client) {
  return client.events.findLast((event) => event.type === 'presence:summary');
}

async function startPresence(clients) {
  await Promise.all(
    clients.map(async (client) => {
      await client.page.getByText(PRESENCE_TASK, { exact: true }).first().click();
      await client.page.getByRole('status', { name: 'Task presence' }).waitFor();
    })
  );
  await observeUntil(() =>
    clients.every((client) => allPresent(newestPresence(client), clients.length))
  );
  const observations = clients.map((client) => newestPresence(client)?.counts ?? null);
  assert(
    clients.every((client) => allPresent(newestPresence(client), clients.length)),
    `Presence did not converge for ${clients.length} users: ${JSON.stringify(observations)}`
  );
  return observations;
}

function taskEvents(client, id, since) {
  return client.events.filter(
    (frame) =>
      frame.received >= since &&
      frame.type === 'task:changed' &&
      frame.changeType === 'updated' &&
      frame.taskId === id
  );
}

async function deliveries(clients, writes) {
  if (!writes.length) return [];
  await observeUntil(() =>
    writes.every((op) => clients.every((client) => taskEvents(client, op.id, op.started).length))
  );
  return writes.flatMap((op) =>
    clients.map((client) => {
      const events = taskEvents(client, op.id, op.started);
      return {
        recipient: client.id,
        taskId: op.id,
        started: op.started,
        sequences: events.map((event) => event.sequence),
        lagMs: events[0] ? rounded(events[0].received - op.started) : null,
      };
    })
  );
}

async function operation(actor, endpoint, options, type, task, marker) {
  const started = performance.now();
  try {
    const response = await actor.run(endpoint, options);
    return { actor: actor.id, type, task, marker, id: task.id, started, ...response };
  } catch (error) {
    return {
      actor: actor.id,
      type,
      task,
      marker,
      id: task.id,
      started,
      status: 0,
      error: error.name,
    };
  }
}

function resultMatches(result, task) {
  if (!task || task.revision !== result.task.revision + 1) return false;
  if (result.type === 'review') {
    return (
      task.review?.human?.reviewerId === result.actor &&
      task.review?.summary === result.marker &&
      task.reviewHistory?.filter((entry) => entry.summary === result.marker).length === 1
    );
  }
  return task.description === result.marker;
}

async function burst(round, clients, agents, presence) {
  const reads = clients.map((actor) =>
    operation(actor, taskPath(presence.id), {}, 'read', presence)
  );
  const writes = [...clients, ...agents].map((actor) => {
    const review = actor.role === 'reviewer';
    const task = actor.tasks[review ? round : 0];
    const marker = `load-${round}-${actor.id}`;
    return operation(
      actor,
      taskPath(task.id) + (review ? '/human-review' : ''),
      {
        method: review ? 'POST' : 'PATCH',
        headers: { 'If-Match': String(task.revision) },
        data: review
          ? {
              action: 'review-work',
              expectedRevision: task.revision,
              attemptId: null,
              decision: 'approved',
              summary: marker,
            }
          : { description: marker },
      },
      review ? 'review' : actor.role === 'agent' ? 'agent-write' : 'write',
      task,
      marker
    );
  });
  const heartbeats = agents.map((agent) =>
    operation(
      agent,
      `/api/agents/register/${agent.id}/heartbeat`,
      {
        method: 'POST',
        data: { status: 'busy', currentTaskId: agent.tasks[0].id },
      },
      'heartbeat',
      agent.tasks[0]
    )
  );
  const results = await Promise.all([...reads, ...writes, ...heartbeats]);
  const updates = await Promise.all(writes);
  const frames = await deliveries(
    clients,
    updates.filter((result) => result.status === 200)
  );
  // One peer reads back each change. Concentrating every verification on
  // the owner can exhaust its request budget independently of user traffic.
  for (const [index, result] of updates.entries()) {
    const peer = clients[(index + 1) % clients.length];
    const stored = await browserApi(peer, taskPath(result.id));
    result.readbackStatus = stored.status;
    result.verified = stored.status === 200 && resultMatches(result, stored.body);
    if (stored.status === 200) {
      result.revisionDelta = stored.body.revision - result.task.revision;
      result.task.revision = stored.body.revision;
    }
  }
  return { results, frames };
}

function summarizeBurst({ results, frames }, count) {
  const failures = results.filter((item) => item.status !== 200 || item.verified === false);
  const writes = results.filter((item) => item.verified !== undefined);
  const sequences = new Map();
  for (const frame of frames) {
    const operation = frame.taskId + ':' + frame.started;
    const seen = sequences.get(operation) ?? new Set();
    for (const sequence of frame.sequences) seen.add(sequence);
    sequences.set(operation, seen);
  }
  return {
    latencies: Object.fromEntries(
      ['read', 'write', 'review', 'agent-write', 'heartbeat'].map((type) => [
        type,
        distribution(
          results.filter((item) => item.type === type && item.status === 200).map((item) => item.ms)
        ),
      ])
    ),
    failures: failures.map(
      ({ actor, type, status, error, verified, readbackStatus, revisionDelta, body }) => ({
        actor,
        type,
        status,
        error,
        verified,
        readbackStatus,
        revisionDelta,
        code: body?.code,
      })
    ),
    operations: {
      issued: results.length,
      acknowledged: results.filter((item) => item.status === 200).length,
      writes: writes.length,
      verifiedWrites: writes.filter((item) => item.verified).length,
      unverifiedWrites: writes.filter((item) => item.status === 200 && item.readbackStatus !== 200)
        .length,
      mismatchedAcknowledgedWrites: writes.filter(
        (item) => item.status === 200 && item.readbackStatus === 200 && !item.verified
      ).length,
      excessWriteRevisions: writes.reduce(
        (sum, item) => sum + Math.max((item.revisionDelta ?? 0) - 1, 0),
        0
      ),
      unexpectedCommittedWrites: writes.filter((item) => item.status !== 200 && item.verified)
        .length,
    },
    delivery: {
      expected: writes.length * count,
      observed: frames.filter((item) => item.sequences.length).length,
      missing: writes.length * count - frames.filter((item) => item.sequences.length).length,
      duplicates: frames.reduce((sum, item) => sum + Math.max(item.sequences.length - 1, 0), 0),
      divergentOperations: [...sequences.values()].filter((seen) => seen.size > 1).length,
      lag: distribution(frames.flatMap(({ lagMs }) => (lagMs === null ? [] : [lagMs]))),
    },
  };
}

async function collide(clients, agent, owner, task) {
  const results = await Promise.all(
    [owner, agent].map((actor) =>
      operation(
        actor,
        taskPath(task.id),
        {
          method: 'PATCH',
          headers: { 'If-Match': String(task.revision) },
          data: { description: `contention-${actor.id}` },
        },
        'contention',
        task,
        `contention-${actor.id}`
      )
    )
  );
  const winner = results.find((item) => item.status === 200);
  const loser = results.find((item) => item.status === 409);
  const frames = winner ? await deliveries(clients, [winner]) : [];
  const saved = await browserApi(owner, taskPath(task.id));
  const singleRevision = !!winner && saved.status === 200 && resultMatches(winner, saved.body);
  const singleSequence =
    frames.length === clients.length &&
    frames.every((frame) => frame.sequences.length === 1) &&
    new Set(frames.flatMap((frame) => frame.sequences)).size === 1;
  if (loser?.actor === owner.id) {
    const expectedDenial = owner.failures.findIndex(
      (failure) => failure.path === taskPath(task.id) && failure.status === 409
    );
    if (expectedDenial !== -1) owner.failures.splice(expectedDenial, 1);
  }
  return {
    statuses: results.map(({ actor, status, ms }) => ({
      actor,
      status,
      ms: ms === undefined ? null : rounded(ms),
    })),
    singleRevision,
    singleSequence,
    pass: !!winner && !!loser && singleRevision && singleSequence,
  };
}

async function reconnect(fixture, clients, owner, task) {
  const sockets = clients.map((client) => newestPresence(client)?.socket ?? 0);
  assert.equal(fixture.tunnels.size, clients.length, 'Expected one upgraded tunnel per client');
  const disrupted = performance.now();
  for (const tunnel of fixture.tunnels) tunnel.destroy();
  const reconnectFrame = (client, index) =>
    client.events.find(
      (frame) =>
        frame.received >= disrupted &&
        frame.socket > sockets[index] &&
        frame.type === 'presence:summary'
    );
  await observeUntil(() =>
    clients.every(
      (client, index) =>
        reconnectFrame(client, index) && allPresent(newestPresence(client), clients.length)
    )
  );
  const reconnected = clients.flatMap((client, index) => {
    const frame = reconnectFrame(client, index);
    return frame ? [frame.received - disrupted] : [];
  });
  const elapsed = distribution(reconnected);
  const reconverged = clients.filter(
    (client) =>
      allPresent(newestPresence(client), clients.length) &&
      newestPresence(client).received >= disrupted
  ).length;
  const result = await operation(
    owner,
    taskPath(task.id),
    { method: 'PATCH', data: { description: 'post-reconnect update' } },
    'write',
    task,
    'post-reconnect update'
  );
  const frames = await deliveries(clients, result.status === 200 ? [result] : []);
  const live =
    frames.length === clients.length &&
    frames.every((frame) => frame.sequences.length === 1) &&
    new Set(frames.flatMap((frame) => frame.sequences)).size === 1;
  return {
    elapsed,
    reconverged,
    live,
    pass:
      reconverged === clients.length &&
      reconnected.length === clients.length &&
      elapsed.maxMs <= RECONNECT_BUDGET &&
      live,
  };
}

async function runCapacity(fixture, count, check) {
  const reviewers = { 2: 1, 10: 3, 25: 8 }[count];
  assert(
    reviewers && (!check || count === 2),
    'Use --capacity 2, 10 or 25; --fixture-check is available for 2 only'
  );
  const { browser, root } = fixture;
  let sample;
  const clients = await createCapacityClients(fixture, {
    count,
    reviewers,
    prepare: async (owner, identities) => {
      sample = await setupTasks(fixture, owner, identities, fixture.agents, BURSTS + 1);
    },
  });
  const [owner] = clients;
  for (const client of clients)
    client.run = (endpoint, options) => browserApi(client, endpoint, options);
  const agents = [];
  try {
    for (const [index, agent] of fixture.agents.entries()) {
      const running = await serviceClient(fixture, agent, index);
      agents.push({ ...running, tasks: agent.tasks });
    }
    const presence = await startPresence(clients);
    const warmup = summarizeBurst(await burst(0, clients, agents, sample.presence), count);
    const rounds = [];
    for (let round = 1; round <= (check ? 0 : BURSTS); round++) {
      rounds.push(await burst(round, clients, agents, sample.presence));
    }
    const aggregate = summarizeBurst(
      {
        results: rounds.flatMap((round) => round.results),
        frames: rounds.flatMap((round) => round.frames),
      },
      count
    );
    const contention = await collide(clients, agents[0], owner, sample.contention);
    const recovery = await reconnect(fixture, clients, owner, sample.presence);
    const browserFailures = clients.flatMap((client) =>
      client.failures.map((failure) => ({ client: client.id, ...failure }))
    );
    const healthy = (summary) =>
      summary.failures.length === 0 &&
      summary.delivery.missing === 0 &&
      summary.delivery.duplicates === 0 &&
      summary.delivery.divergentOperations === 0;
    const latencyPass =
      aggregate.latencies.read.p95Ms <= READ_BUDGET &&
      ['write', 'review', 'agent-write', 'heartbeat'].every(
        (type) => aggregate.latencies[type].p95Ms <= WRITE_BUDGET
      ) &&
      aggregate.delivery.lag.p95Ms <= EVENT_BUDGET;
    const functional =
      healthy(warmup) &&
      healthy(aggregate) &&
      contention.pass &&
      recovery.pass &&
      browserFailures.length === 0;
    if (check) {
      if (!functional)
        console.error(
          JSON.stringify({
            failures: warmup.failures,
            missingDeliveries: warmup.delivery.missing,
            duplicateDeliveries: warmup.delivery.duplicates,
            contentionPassed: contention.pass,
            reconnectedClients: recovery.reconverged,
            postReconnectDeliveryPassed: recovery.live,
            reconnectPassed: recovery.pass,
            browserFailures,
          })
        );
      assert(functional, 'Capacity fixture failed an end-to-end check');
      console.log('Verified disposable capacity fixture flows');
      return;
    }
    const cpu = os.cpus();
    console.log(
      JSON.stringify(
        {
          schema: 'team-capacity/v1',
          revision: execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: root,
            encoding: 'utf8',
          }).trim(),
          runtime: {
            node: process.version,
            chromium: browser.version(),
            os: os.release(),
            platform: os.platform(),
            arch: os.arch(),
            cpu: cpu[0]?.model,
            logicalCpuCount: cpu.length,
            memoryBytes: os.totalmem(),
          },
          clients: {
            owner: 1,
            members: count - reviewers - 1,
            reviewers,
            syntheticAgents: agents.length,
          },
          dataset: { tasks: sample.tasks, statuses: sample.counts },
          budgetsMs: {
            readP95: READ_BUDGET,
            writeP95: WRITE_BUDGET,
            eventLagP95: EVENT_BUDGET,
            reconnectMax: RECONNECT_BUDGET,
          },
          warmupPassed: healthy(warmup),
          presence,
          bursts: rounds.map((round) => summarizeBurst(round, count)),
          aggregate,
          contention,
          reconnect: recovery,
          browserFailures,
          pass: functional && latencyPass,
        },
        null,
        2
      )
    );
    if (!functional || !latencyPass) process.exitCode = 1;
  } finally {
    await Promise.all(agents.map((agent) => agent.close()));
  }
}

module.exports = { browserApi, createCapacityClients, runCapacity };
