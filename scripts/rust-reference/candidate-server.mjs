import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { projectBoard } from './candidate-board.mjs';
import { scenario, captureWorkspace } from './candidate-invitation.mjs';
import { workspaceFixture, privateKey } from './identity-support.mjs';
import { captureAutomation, captureReconciliationBoundary } from './candidate-server-automation.mjs';
import { certificate, connection, proxy, transport } from './network.mjs';
import { sentence } from './refusals.mjs';

// Generated IDs and clock fields are inspected through presence and equality.
// Native error text, status codes and stable response fields remain observable.
const run = promisify(execFile);
const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const limit = 10000;
const timeout = limit;
const owner = { username: "reference-owner", name: "Reference Owner", password: "Fictional Reference Passphrase 42" };
const editor = { ...owner, username: "reference-editor", name: "Reference Editor" };
const member = { ...editor, username: 'network-editor' };
const credentials = { ...owner, username: 'rsreference', name: 'Reference Operator' };
const cwd = fileURLToPath(new URL('../../standalone/', import.meta.url));
const callerPath = fileURLToPath(new URL('../../docs/v7/examples/task-caller.py', import.meta.url));
function client(server) {
  const session = server.client();
  let workspace;
  return {
    get workspace() { return workspace; },
    get cookie() { return session.session.cookie; },
    get actor() { return session.session.actor; },
    async call(path, input, headers) {
      const remember = ['setup', 'join', 'login', 'logout', 'recover'].includes(path);
      const result = await session.call(path, input, { remote: false, headers, remember });
      if (path === 'state' && result.body.workspace) workspace = result.body.workspace;
      return result;
    },
  };
}

async function withHost(binary, label, action) {
  const root = await mkdtemp(join(tmpdir(), 'vk-candidate-server-'));
  const host = await workspaceFixture(root, label, binary);
  try { return await action(host, root); }
  finally {
    try { await host.stop(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
}

function recordTrace(traces, issue, surface, name) {
  return scenario(traces, issue, surface, name).record;
}

async function utility(binary, data, ...args) {
  const result = await run(binary, args, {
    env: { PATH: '', HOME: data, VERITAS_DATA: data },
    timeout: limit,
  });
  return { status: 0, body: JSON.parse(result.stdout) };
}

async function captureRecovery(traces, host, root) {
  await host.start({ teamMode: false });
  const { original } = await projectBoard(host, owner);
  await exerciseRecovery(traces, root, host, original);
}

async function exerciseRecovery(traces, root, host, original) {
  const recovery = scenario(traces, 1867, "storage", "backup-restore-without-old-access");
  const archive = join(root, "workspace.vknative");
  const dest = join(root, "data-recovered");
  const backup = await utility(host.binary, host.dir, "backup", archive);
  recovery.record("export", backup, { counts: backup.body.counts, format: backup.body.format, excluded: backup.body.excluded });
  const verified = await utility(host.binary, host.dir, "verify", archive);
  recovery.record("verify-export", verified, { counts: verified.body.counts, revision: verified.body.revision, inventory: verified.body.inventory });
  const restored = await utility(host.binary, host.dir, "restore", archive, dest);
  recovery.record("restore-separate-directory", restored, { owner: restored.body.owner });
  const prior = await original.session.call("state");
  assert.equal(prior.status, 200);
  const originalWorkspace = original.session.workspace;
  const recovered = await workspaceFixture(root, "recovered", host.binary);
  assert.equal(recovered.dir, dest);
  await recovered.start({ teamMode: false });
  try {
    const post = client(recovered);
    const oldSession = await post.call("state", undefined, { cookie: original.session.cookie });
    recovery.record("old-session-is-locked", oldSession, { state: oldSession.body });
    recovery.record("old-password-rejected", await post.call("login", owner));
    await recovered.stop();
    const reset = await utility(host.binary, dest, "reset", owner.username);
    const code = await privateKey(recovered, reset.body.keyFile);
    recovery.record("operator-reset", reset, { createdRecoveryKey: code.length > 0 });
    await recovered.start({ teamMode: false });
    const reply = await post.call("recover", { ...owner, password: owner.password + " renewed", code });
    recovery.record("recover-owner", reply, { issuedSession: !!post.cookie, issuedRecovery: !!reply.body.recovery });
    const board = await post.call("state");
    recovery.record("read-restored-board", board, {
      workspacePreserved: board.body.workspace === originalWorkspace,
      revision: board.body.revision,
      roles: board.body.accounts.map(({ role }) => role),
      projects: board.body.shared.projects,
      tasks: board.body.shared.tasks.map(({ id, title, desc }) => ({ id, title, desc })),
    });
    recovery.record("old-feed-cursor-rejected", await post.call("changes?cursor=" + encodeURIComponent(original.cursor)));
    // Keep the restored account version current to isolate the revision check.
    // A new mutation with the old base must fail. Only the refreshed base may save.
    assert.equal(board.body.revision, verified.body.revision + 1);
    const data = structuredClone({ ...board.body.prefs, ...board.body.shared });
    data.tasks[0].title = "Reviewed draft";
    const change = { workspace: originalWorkspace, name: owner.name, data, mutation: randomUUID(),
      version: board.body.version, revision: verified.body.revision };
    assert.equal((await post.call("save", change)).status, 409);
    assert.deepEqual((await post.call("state")).body.shared, board.body.shared);
    const reviewed = await post.call("save", { ...change, revision: board.body.revision });
    assert.equal(reviewed.status, 200);
    assert.equal((await post.call("state")).body.shared.tasks[0].title, "Reviewed draft");
  } finally {
    await recovered.stop();
  }
  const state = await original.session.call("state");
  recovery.record("original-still-accessible", state, {
    revision: state.body.revision,
    sameBoard: JSON.stringify(state.body.shared) === JSON.stringify(prior.body.shared),
  });
}

async function waitFor(read, ready) {
  const deadline = Date.now() + limit;
  do {
    const result = await read();
    if (ready(result)) return result;
    await pause(20);
  } while (Date.now() < deadline);
  throw new Error("Reference dispatcher timed out");
}

async function exerciseDispatcher(traces, host) {
  const calls = [];
  const provider = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const text = JSON.parse(raw).messages.at(-1).content;
    calls.push(text);
    if (text === "Hold until interruption") return;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { content: "Reply for " + text } }] }));
  });
  provider.listen(0, "127.0.0.1");
  let server = host;
  try {
    await once(provider, "listening", { signal: AbortSignal.timeout(limit) });
    const options = { teamMode: false, harness: `http://127.0.0.1:${provider.address().port}/v1/chat/completions` };
    await server.start(options);
    const current = client(server);
    assert.equal((await current.call("setup", owner)).status, 200);
    const work = scenario(traces, 2439, "http", "dispatcher-interruption-and-queue-retry");
    const preview = await current.call("agent/controls", { action: "preview", engine: "My harness" });
    assert.equal(preview.status, 200);
    const turn = (content) => ({
      requestId: randomUUID(), threadId: randomUUID(),
      engine: "My harness", mode: "start", messages: [{ role: "user", content }],
      previewRevision: preview.body.revision, providerRevision: preview.body.providerRevision,
    });

    const held = turn("Hold until interruption");
    const pending = turn("Resume queued work");
    async function ticket(step, route, input, expected, prior) {
      const reply = await current.call("agent/" + route, input);
      const { queueId, attemptId, threadId, enqueuedAt, ...result } = reply.body;
      assert.equal(result.status, expected, step);
      assert.ok(queueId && attemptId && Number.isFinite(Date.parse(enqueuedAt)));
      // Keep the native execution marker in the evidence. The Node receipt
      // omits it, so the exact comparison continues to report this difference.
      assert.equal(result.synthetic, false, 'Loopback receipt must identify its execution mode');
      work.record(step, reply, {
        dispatcher: result,
        sameThread: threadId === input.threadId,
        ...(prior ? { sameQueue: queueId === prior.queueId, sameAttempt: attemptId === prior.attemptId } : {}),
      });
      return reply.body;
    }

    const running = await ticket("launch-held-request", "launch", held, "running");
    await waitFor(() => calls.length, (n) => n === 1);
    const queued = await ticket("launch-queued-request", "launch", pending, "queued");
    await ticket("retry-queued-request", "launch", pending, "queued", queued);
    work.record("changed-payload-same-key", await current.call("agent/launch", { ...pending, messages: held.messages }));
    const other = client(server);
    assert.equal((await other.call("login", owner)).status, 200);
    work.record("other-session-cannot-read-ticket", await other.call("agent/status", pending));
    work.record("interrupt-running-provider", { status: (await server.stop("SIGKILL")).signal }, { calls: [...calls] });
    await server.start(options);
    await ticket("report-interrupted-attempt", "status", held, "interrupted", running);
    await waitFor(() => current.call("agent/status", pending), (reply) => reply.body.status === "completed");
    await ticket("read-resumed-queue-result", "status", pending, "completed", queued);
    const completed = await ticket("retry-completed-request", "launch", pending, "completed", queued);
    work.record("read-provider-dispatches", { status: completed.status }, { calls: [...calls] });
  } finally {
    try {
      await server?.stop();
    } finally {
      provider.closeAllConnections();
      await new Promise((resolve) => provider.close(resolve));
    }
  }
}

async function exerciseWorkflow(traces, server) {
  try {
    const a = client(server), b = client(server);
    assert.equal((await a.call("setup", owner)).status, 200);
    const invitation = await a.call("invite", { label: "Reference editor" });
    assert.equal((await b.call("join", { ...editor, code: invitation.body.code })).status, 200);
    const workflow = scenario(traces, 2571, "http", "saved-workflow-edition-and-durable-approval");
    const id = randomUUID(), runId = randomUUID();
    const edition = { edition: 1, name: "Release review", trigger: "manual", steps: [
      { kind: "approval", label: "Release owner", next: 1 },
      { kind: "result", label: "Reviewed", field: "title" },
    ] };
    async function saveEditions(step, editions) {
      const { body: state } = await a.call("state");
      const result = await a.call("save", {
        workspace: state.workspace, revision: state.revision, version: state.version,
        mutation: randomUUID(), name: owner.name,
        data: {
          projects: ["Release"], types: ["Writing"], tasks: [], messages: [], templates: [],
          ...state.shared, ...state.prefs, workflows: [{ id, archived: false, editions }],
        },
      });
      assert.equal(result.status, 200, step);
      workflow.record(step, result, result.body);
    }
    function receipt(step, response, record = response.body) {
      assert.ok(Number.isSafeInteger(record.due));
      const events = record.events.map(({ at, actor, ...event }) => {
        assert.ok(Number.isSafeInteger(at));
        if (actor == null) return actor === null ? { ...event, actor } : event;
        assert.ok(actor === a.actor || actor === b.actor, "Unknown workflow event actor");
        return { ...event, actor: actor === a.actor ? owner.username : editor.username };
      });
      workflow.record(step, response, {
        runStatus: record.status, revision: record.revision, definition: record.definition, events,
        ...(record.run?.result === undefined ? {} : { result: record.run.result }),
        workflowMatches: record.workflow === id, runMatches: record.id === runId,
        creatorMatches: record.actor === b.actor, approverMatches: record.approver === a.actor,
      });
      return record;
    }

    await saveEditions("save-first-edition", [edition]);
    const submit = (who, input) => who.call("workflow/runs", { workspace: a.workspace, ...input });
    const schedule = {
      action: "schedule", id: runId, workflow: id, edition: 1, approver: a.actor,
      due: Date.now(), project: 0, event: { title: "Verify the launch", units: 0, ready: true },
    };
    receipt("schedule-approved-edition", await submit(b, schedule));
    await saveEditions("publish-next-edition", [edition, { ...edition, edition: 2, name: "Revised review" }]);
    await waitFor(() => submit(b, { action: "list", workflow: id }),
      (reply) => reply.body[0]?.status === "approval");
    const requested = receipt("retry-returns-same-run", await submit(b, schedule));
    const approval = { action: "approve", id: runId, revision: requested.revision };
    workflow.record("member-approval-denied", await submit(b, approval));
    receipt("assigned-owner-approves", await submit(a, approval));
    workflow.record("repeat-approval-rejected", await submit(a, approval));

    workflow.record("interrupt-host", { status: (await server.stop("SIGKILL")).signal });
    await server.start({ teamMode: false });
    const list = await submit(b, { action: "list", workflow: id });
    workflow.record("one-restored-run", list, { count: list.body.length });
    receipt("read-original-edition-and-decision", list, list.body[0]);
  } finally {
    await server.stop();
  }
}

function subscribe(edge, session, host, workspace) {
  const WebSocket = require("ws");
  const ws = new WebSocket("wss://" + edge.base + "/live/" + workspace, {
    ...edge.options, origin: "https://" + host,
    headers: { host, cookie: session.cookie },
    handshakeTimeout: timeout,
  });
  const next = name => once(ws, name, { signal: AbortSignal.timeout(timeout) });
  const upgraded = new Promise((resolve, reject) => {
    ws.once("upgrade", (reply) => resolve(reply.statusCode));
    ws.once("unexpected-response", (req, reply) => {
      reply.resume();
      resolve(reply.statusCode);
      req.destroy();
    });
    ws.once("error", reject);
  });
  ws.on("error", () => {});
  return {
    upgraded, next,
    terminate: () => ws.terminate(),
  };
}

async function captureTeam(traces, server, dir) {
  const { host } = server, origin = "https://" + host;
  const planArgs = [...server.planArgs.slice(0, 3), owner.username];
  const enrollment = await server.invoke('plan-team', planArgs).done;
  assert.equal(enrollment.code, 0);
  const { workspace } = enrollment.body;
  const enrolled = await server.invoke('enroll-team', [...planArgs, workspace]).done;
  assert.equal(enrolled.code, 0);
  const otherHost = await workspaceFixture(dir, 'other', server.binary);
  const other = (await otherHost.invoke('plan-team', otherHost.planArgs).done).body;
  assert.notEqual(workspace, other.workspace);
  const tls = await certificate(dir, host);
  await server.start();
  const localOwner = server.client();
  const key = await privateKey(server, enrolled.body.keyFile);
  assert.equal((await localOwner.call('recover', { ...owner, code: key }, { remote: false })).status, 200);
  const invitation = await localOwner.call('invite', {
    label: 'Network editor', username: member.username, role: 'member', verified: true,
  }, { remote: false });
  assert.equal(invitation.status, 200);
  const joined = await server.client().call('join', { ...member, code: invitation.body.code });
  assert.equal(joined.status, 200);
  let edge;
  try {
    edge = await proxy({ url: server.origin }, tls, host);
    const send = transport(httpsRequest, "https://" + edge.base, { host, origin }, edge.options);
    const direct = transport(httpRequest, server.origin, { host, origin });
    const record = recordTrace(traces, 1864, "http", "private-https-proxy-and-workspace-scope");
    record("reject-plaintext-proxy", await direct("login", owner, { "x-forwarded-proto": "http" }));
    record("reject-missing-proxy-scheme", await direct("login", owner));
    record("reject-foreign-origin", await send("login", owner, { origin: "https://other.test.ts.net" }));
    record("reject-missing-origin", await send("login", owner, { origin: undefined }));
    record("reject-wrong-host", await send("login", owner, { host: "other.test.ts.net" }));
    record("reject-forwarded-header", await send("login", owner, { forwarded: "proto=https" }));
    const forwarded = await send("state", undefined, {
      "x-forwarded-for": "192.0.2.4", "tailscale-user-login": "fixture@example.invalid",
    });
    record("forwarded-identity-does-not-sign-in", forwarded, { state: forwarded.body });
    const a = connection(send), b = connection(send);
    const signedIn = await a.call("login", owner);
    assert.ok(signedIn.cookie && a.actor);
    record("owner-login-through-tls", signedIn, {
      tlsVerified: signedIn.authorized,
      secure: /; Secure\b/.test(signedIn.cookie),
      httpOnly: /; HttpOnly\b/.test(signedIn.cookie),
      sameSiteLax: /; SameSite=Lax\b/.test(signedIn.cookie),
    });
    const initial = await a.call("state");
    record("scoped-owner-state", initial, {
      workspaceMatches: initial.body.workspace === workspace,
      local: initial.body.local, remoteLogin: initial.body.remoteLogin, role: initial.body.accounts[0].role,
    });
    const initialize = await a.call("workspace", {
      workspace, action: "initialize", project: "Network fixture",
      mutation: randomUUID(), revision: initial.body.revision, version: initial.body.version,
    });
    record("write-through-private-proxy", initialize, initialize.status === 200 ? initialize.body : {});
    assert.equal(initialize.status, 200);
    record("deny-other-installation-read", await a.call("state", undefined, { "x-veritas-workspace": other.workspace }));
    record("deny-other-installation-write", await a.call("save", { workspace: other.workspace }));
    record("deny-local-only-agent", await a.call("agent", {}));
    record("deny-local-only-connection-owner", await a.call("connections/owner", { workspace, version: 1, command: "list" }));

    const live = recordTrace(traces, 1866, "websocket", "private-wss-role-and-session-revocation");
    const login = await b.call("login", member);
    live("member-login-through-tls", login, { issuedSession: !!b.cookie });
    const unknown = subscribe(edge, b, host, other.workspace);
    try {
      live("reject-wrong-workspace-upgrade", { status: await unknown.upgraded });
    } finally {
      unknown.terminate();
    }
    let ws = subscribe(edge, b, host, workspace);
    try {
      const first = ws.next("message");
      live("upgrade-private-wss", { status: await ws.upgraded });
      const [frame] = await first;
      live("read-revision-through-wss", { status: "message" }, { frame: JSON.parse(frame.toString()) });
      const denied = ws.next("close");
      live("demote-to-viewer", await a.call("role", { id: b.actor, role: "viewer", previous: "member" }));
      const [code, reason] = await denied;
      live("role-change-closes-wss", { status: code }, { reason: reason.toString() });
      ws.terminate();

      const view = await b.call("state");
      live("viewer-still-reads-board", view, { role: view.body.accounts[view.body.slot].role });
      ws = subscribe(edge, b, host, workspace);
      live("viewer-reopens-wss", { status: await ws.upgraded });
      const revoked = ws.next("close");
      live("owner-removes-viewer", await a.call("remove", { id: b.actor, previous: "viewer" }));
      const [close, explanation] = await revoked;
      live("removal-closes-wss", { status: close }, { reason: explanation.toString() });
      const ended = await b.call("state");
      live("removed-account-loses-board", ended, { state: ended.body });
      live("removed-account-cannot-read-history", await b.call("history", { workspace, task: 1 }));
    } finally {
      ws.terminate();
    }
  } finally {
    try {
      await edge?.close();
    } finally {
      await server.stop();
    }
  }
}

async function captureWebhooks(traces, server) {
  try {
    const send = transport(httpRequest, server.origin, { origin: server.origin });
    const account = connection(send);
    assert.equal((await account.call("setup", owner)).status, 200);
    const { body: initial } = await account.call("state");
    const { workspace, revision, version } = initial;
    const initialized = await account.call("workspace", {
      workspace, revision, version, action: "initialize", mutation: randomUUID(), project: "Intake",
    });
    assert.equal(initialized.status, 200);
    const manage = (command, params) => account.call("connections/owner", { workspace, version: 1, command, ...params });
    const caller = (code, command, params) => send(
      "connections/caller", { workspace, version: 1, command, ...params }, { "x-veritas-caller": code },
    );
    const policy = {
      project: "0", edition: "1", approval: true, expires: Date.now() + 120000,
      maxRequests: 10, maxConcurrent: 1, maxMillis: 15000, maxCents: 0,
    };
    const route = recordTrace(traces, 2469, "http", "registered-webhook-validates-maps-and-deduplicates");
    const delivery = recordTrace(traces, 2470, "http", "paired-loopback-notification-delivery-and-retry");
    const registered = await manage("create", {
      policy: {
        ...policy, caller: "Incoming reference", action: "task.create", fields: ["title", "revision"],
        source: { type: "order.changed", map: { title: "subject", revision: "rev" } },
      },
    });
    assert.ok(registered.body.grantId && registered.body.code);
    const { grantId, code } = registered.body;
    route("create-paused-webhook-policy", registered);
    route("resume-webhook-policy", await manage("resume", { grantId }));

    const listening = await manage("create", {
      policy: { ...policy, caller: "Receiving reference", action: "events.read", fields: ["task"] },
      events: ["task.created"],
    });
    assert.ok(listening.body.grantId && listening.body.code);
    const receiver = listening.body;
    delivery("create-paused-subscriber", listening);
    delivery("resume-subscriber", await manage("resume", { grantId: receiver.grantId }));
    const poll = (command, input) => caller(receiver.code, command, input);
    const pairing = await poll("discover");
    assert.ok(pairing.body.cursor && pairing.body.pairing);
    delivery("discover-confirmation-required", pairing, {
      fields: pairing.body.fields, subscriber: pairing.body.subscriber, version: pairing.body.version,
      asksForPairing: !!pairing.body.pairing,
    });
    delivery("unconfirmed-poll-denied", await poll("next", { cursor: pairing.body.cursor }));
    delivery("wrong-pairing-denied", await manage("confirmSubscriber", { grantId: receiver.grantId, pairing: "incorrect" }));
    const confirmation = await manage("confirmSubscriber", { grantId: receiver.grantId, pairing: pairing.body.pairing });
    delivery("owner-confirms-receiver", confirmation, { confirmed: confirmation.body.confirmed });

    const capable = await caller(code, "discover");
    const event = {
      id: "reference-order", at: Date.now(), type: "order.changed",
      fields: { subject: "Verify fictional order", rev: String(capable.body.revision) },
    };
    const receive = (value, credential = code) => caller(credential, "event", { event: value });
    route("reject-unsupported-event-type", await receive({ ...event, type: "unregistered.changed" }));
    route("reject-stale-event", await receive({ ...event, at: event.at - 301000 }));
    route("reject-unregistered-field", await receive({ ...event, fields: { ...event.fields, arbitrary: "extra" } }));
    route("reject-over-limit-event", await receive({ ...event, fields: { ...event.fields, subject: "a".repeat(66000) } }));
    route("deny-unregistered-credential", await receive(event, "not-a-grant"));
    const first = await receive(event);
    assert.ok(first.body.id);
    route("propose-registered-event", first, { receiptStatus: first.body.status });
    const repeated = await receive({ ...event, id: "relayed-order", originalId: event.id });
    route("retry-original-event-through-relay", repeated, {
      receiptStatus: repeated.body.status, sameReceipt: repeated.body.id === first.body.id,
    });
    const before = await account.call("state");
    route("wait-for-owner-before-creating-task", before, { tasks: before.body.shared.tasks.length });
    const preview = await manage("preview", { grantId, job: first.body.id });
    route("preview-explicit-field-mapping", preview, { title: preview.body.title, revision: preview.body.revision });
    const accepted = await manage("accept", {
      grantId, job: first.body.id, revision: preview.body.revision, reason: "Checked fictional order",
    });
    route("approve-and-create-task", accepted, { receiptStatus: accepted.body.status });
    const final = await receive(event);
    route("retry-returns-completed-receipt", final, { receiptStatus: final.body.status, sameReceipt: final.body.id === first.body.id });
    const after = await account.call("state");
    route("read-created-task-once", after, { tasks: after.body.shared.tasks.map(({ id, title }) => ({ id, title })) });

    function notice(step, response, previous) {
      const envelope = JSON.parse(response.body.body);
      const { id, receipt, at, ...body } = envelope;
      assert.ok(id && receipt && Number.isSafeInteger(at));
      delivery(step, response, {
        envelope: body,
        signatureVerified: response.body.signature === createHmac("sha256", receiver.code).update(response.body.body).digest("hex"),
        cursorRetained: response.body.cursor === pairing.body.cursor,
        ...(previous ? { sameEvent: id === previous.id, sameReceipt: receipt === previous.receipt } : {}),
      });
      return envelope;
    }
    delivery("deny-extra-read-fields", await poll("next", { cursor: pairing.body.cursor, fields: ["title"] }));
    const event1 = notice("read-signed-notification", await poll("next", { cursor: pairing.body.cursor }));
    route("deny-reflected-notification", await receive({ ...event, id: "reflected-order", originalId: event1.receipt }));
    const ack = (attempt, params) => poll("ack", { event: event1.id, attempt, ...params });
    delivery("reject-wrong-attempt", await ack(event1.attempt + 1));
    const delay = 2000;
    const defer = await ack(event1.attempt, { retryAfterMs: delay });
    delivery("defer-receiver-attempt", defer, { deliveryStatus: defer.body.status });
    const throttled = await poll("next", { cursor: pairing.body.cursor });
    delivery("enforce-backoff", throttled, { retryDelayWithinBound: throttled.body.retryAfterMs > 0 && throttled.body.retryAfterMs <= delay });
    assert.ok(Number.isSafeInteger(throttled.body.retryAfterMs) && throttled.body.retryAfterMs > 0 && throttled.body.retryAfterMs <= delay);
    await pause(throttled.body.retryAfterMs + 50);
    const event2 = notice("redeliver-same-event", await poll("next", { cursor: pairing.body.cursor }), event1);
    const done = await ack(event2.attempt);
    delivery("acknowledge-and-advance", done, { deliveryStatus: done.body.status, cursorAdvanced: done.body.cursor !== pairing.body.cursor });
    const repeatAck = await ack(event2.attempt);
    delivery("repeat-ack-idempotent", repeatAck, { deliveryStatus: repeatAck.body.status, cursorRetained: repeatAck.body.cursor === done.body.cursor });
    delivery("reject-stale-cursor", await poll("next", { cursor: pairing.body.cursor }));
    const exhausted = await poll("next", { cursor: done.body.cursor });
    delivery("no-duplicate-delivery", exhausted, { more: exhausted.body.more });
    delivery("owner-revokes-receiver", await manage("revoke", { grantId: receiver.grantId }));
    delivery("revoked-receiver-denied", await poll("next", { cursor: done.body.cursor }));
  } finally {
    await server.stop();
  }
}


function cliHost(host) {
  return {
    get url() { return host.origin; },
    get port() { return new URL(host.origin).port; },
    dir: host.dir,
    env: { HOME: host.dir, PATH: '', VERITAS_DATA: host.dir },
    start: () => host.start({ teamMode: false }),
    stop: async () => { const result = await host.stop(); return result.signal ?? result.code; },
  };
}
function observeExit(child, input) {
  let stdout = '';
  let stderr = '';
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdin.end(input);
  return once(child, 'close').then(([status, signal]) => ({ status, signal, stdout, stderr }));
}

async function captureCli(binary) {
  return withHost(binary, "cli", async fixture => {
    const host = cliHost(fixture);
    await host.start();
    const events = [];
    async function vk(operation, args, input = '', select) {
      const reply = await observeExit(spawn(binary, args, {
        cwd: host.dir,
        env: { ...host.env, PORT: String(host.port), VERITAS_LINK_SESSION: join(host.dir, 'session') },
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
async function captureConnection(binary) {
  return withHost(binary, "caller", async fixture => {
    const host = cliHost(fixture);
    await host.start();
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
      const result = sentence(res.status, await res.json());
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

const groups = {
  recovery: (binary, traces) => withHost(binary, 'original', (host, root) => captureRecovery(traces, host, root)),
  dispatcher: (binary, traces) => withHost(binary, 'dispatcher', host => exerciseDispatcher(traces, host)),
  workflow: (binary, traces) => captureWorkspace(binary, 'workflow', host => exerciseWorkflow(traces, host)),
  team: (binary, traces) => withHost(binary, 'team', (host, root) => captureTeam(traces, host, root)),
  webhook: (binary, traces) => captureWorkspace(binary, 'webhook', host => captureWebhooks(traces, host)),
  cli: async (binary, traces) => { traces.push(await captureCli(binary)); },
  caller: async (binary, traces) => { traces.push(await captureConnection(binary)); },
  automation: async (binary, traces) => { traces.push(await captureAutomation(binary)); },
};

export async function captureServer(binary, names = Object.keys(groups)) {
  const traces = [];
  for (const name of names) {
    assert.ok(Object.hasOwn(groups, name), 'Unknown native server projection');
    await groups[name](binary, traces);
  }
  return traces;
}

export { captureReconciliationBoundary };
