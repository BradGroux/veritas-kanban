import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const directory = fileURLToPath(new URL("../../standalone/", import.meta.url));
const require = createRequire(new URL("../../standalone/package.json", import.meta.url));
const run = promisify(execFile);
const limit = 10000;
const owner = { username: "reference-owner", name: "Reference Owner", password: "Fictional Reference Passphrase 42" };
const editor = { ...owner, username: "reference-editor", name: "Reference Editor" };

// Session cookies, passwords, recovery/invitation codes, backup digests and
// absolute paths are private inputs, never trace output. Generated workspace and
// account IDs, cursor tokens, ETags and dispatch IDs are inspected through exact
// equality or round trips. Fixtures assert their presence when first used.
// Clock fields are omitted after checking their shape. Revisions, versions,
// slots, sequence numbers, payload fields, errors and event order are retained.
async function fixture(data, extra = {}) {
  const env = { PATH: process.env.PATH, VERITAS_DATA: data, ...extra };
  let child, exited, port = 0;

  async function stop(signal = "SIGTERM") {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    return (await exited).signal;
  }

  async function start() {
    child = spawn(process.execPath, ["server.js"], {
      cwd: directory,
      env: { ...env, PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    exited = new Promise((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
      child.once("error", () => resolve({}));
    });
    child.stderr.resume();
    const output = createInterface({ input: child.stdout });
    let watchdog;
    try {
      await new Promise((resolve, reject) => {
        watchdog = setTimeout(() => reject(new Error("Reference server startup timed out")), limit);
        exited.then(() => reject(new Error("Reference server exited during startup")));
        output.on("line", (line) => {
          const match = /^VERITAS listening at http:\/\/127\.0\.0\.1:([1-9]\d*)$/.exec(line);
          if (!match) return;
          const bound = Number(match[1]);
          if (port && port !== bound) return reject(new Error("Reference server changed origin"));
          port = bound;
          resolve();
        });
      });
    } catch (error) {
      await stop();
      throw error;
    } finally {
      clearTimeout(watchdog);
      output.close();
      child.stdout.resume();
    }
  }

  await start();
  return { url: `http://127.0.0.1:${port}`, start, stop };
}

function client(server) {
  let cookie = "", actor = "", workspace;
  return {
    get actor() { return actor; },
    get cookie() { return cookie; },
    get workspace() { return workspace; },
    async call(path, input, headers = {}) {
      const response = await fetch(server.url + "/api/" + path, {
        method: input === undefined ? "GET" : "POST",
        signal: AbortSignal.timeout(limit),
        headers: { origin: server.url, cookie, "x-veritas-user": actor, "content-type": "application/json", ...headers },
        body: input === undefined ? undefined : JSON.stringify(input),
      });
      const savedCookie = response.headers.get("set-cookie");
      if (savedCookie) cookie = savedCookie.split(";")[0];
      const body = response.status === 304 ? {} : await response.json();
      if (savedCookie && body.actor) actor = body.actor;
      if (path === "state" && body.workspace) workspace = body.workspace;
      return { status: response.status, body, etag: response.headers.get("etag") };
    },
  };
}

function scenario(traces, source, surface, name) {
  const events = [];
  traces.push({ source: "issue:" + source, surface, scenario: name, events });
  return {
    record(step, result, fields = {}) {
      events.push({ step, status: result.status, ...(result.body?.error ? { error: result.body.error } : {}), ...fields });
      return result.body;
    },
  };
}

function openSocket(server, session, workspace) {
  const WebSocket = require("ws");
  const url = server.url.replace(/^http:/, "ws:") + "/live/" + workspace;
  const ws = new WebSocket(url, { origin: server.url, headers: { cookie: session.cookie }, handshakeTimeout: limit });
  const get = (name) => once(ws, name, { signal: AbortSignal.timeout(limit) });
  const handshake = new Promise((resolve, reject) => {
    ws.once("upgrade", (response) => resolve(response.statusCode));
    ws.once("unexpected-response", (request, response) => {
      response.resume();
      resolve(response.statusCode);
      request.destroy();
    });
    ws.once("error", reject);
  });
  ws.on("error", () => {});
  return {
    handshake,
    async message() {
      const [raw] = await get("message");
      return JSON.parse(raw.toString());
    },
    async closed() {
      const [code, reason] = await get("close");
      return { status: code, reason: reason.toString() };
    },
    send: (data) => ws.send(data),
    dispose: () => ws.terminate(),
  };
}

async function exerciseBoard(traces, server) {
  const anonymous = client(server), a = client(server), b = client(server);
  const auth = scenario(traces, 1902, "http", "workspace-invitation");
  auth.record("anonymous-save", await anonymous.call("save", {}));
  auth.record("foreign-origin-setup", await anonymous.call("setup", owner, { origin: "https://reference.invalid" }));
  const setup = await a.call("setup", owner);
  assert.ok(a.cookie && a.actor && setup.body.recovery);
  auth.record("setup-owner", setup, { issuedSession: !!a.cookie, issuedRecovery: !!setup.body.recovery });
  auth.record("repeat-setup", await anonymous.call("setup", owner));
  const invitation = await a.call("invite", { label: "Reference editor" });
  assert.ok(invitation.body.code);
  auth.record("invite-member", invitation);
  const joinRequest = { ...editor, code: invitation.body.code };
  const joined = await b.call("join", joinRequest);
  assert.ok(b.cookie && b.actor && b.actor !== a.actor);
  auth.record("join-member", joined, { issuedSession: !!b.cookie, distinctActor: b.actor !== a.actor });
  auth.record("reuse-invitation", await anonymous.call("join", { ...joinRequest, username: "reference-other" }));

  const conflicts = scenario(traces, 1908, "http", "independent-clients-revision-conflict");
  const initial = await a.call("state");
  assert.equal(initial.status, 200);
  assert.ok(a.workspace);
  const task = {
    id: 1, p: 0, title: "Reference title", desc: "Initial description", owner: -1, reviewer: -1,
    s: 0, type: 0, minutes: 0, date: "", bin: "", checks: [], events: [],
  };
  const data = { ...initial.body.prefs, projects: ["Reference project"], types: ["Writing"], messages: [], templates: [], tasks: [task] };
  const save = (who, state, taskData, mutation = randomUUID()) => ({
    workspace: state.workspace, revision: state.revision, version: state.version, mutation,
    name: who.name, data: { ...data, ...state.prefs, tasks: [taskData] },
  });
  const receipts = scenario(traces, 1891, "storage", "durable-board-receipt-and-history");
  const first = await a.call("save", save(owner, initial.body, task));
  conflicts.record("create-task", first, first.body);
  assert.equal(first.status, 200);
  const stale = await b.call("state");
  assert.equal(stale.status, 200);

  const live = scenario(traces, 1907, "websocket", "presence-revision-and-role-change");
  const badSocket = openSocket(server, anonymous, a.workspace);
  let socket;
  try {
    live.record("anonymous-upgrade", { status: await badSocket.handshake });
    socket = openSocket(server, b, a.workspace);
    const firstFrame = socket.message();
    live.record("member-upgrade", { status: await socket.handshake });
    live.record("initial-revision", { status: "message" }, { frame: await firstFrame });
    const presence = socket.message();
    socket.send(JSON.stringify({ away: false, editing: 1, field: "Title" }));
    live.record("editing-pulse", { status: "message" }, { frame: await presence });

    const edited = { ...task, title: "Owner title" };
    const revisionFrame = socket.message();
    const editRequest = save(owner, { ...initial.body, ...first.body }, edited);
    const changed = await a.call("save", editRequest);
    conflicts.record("owner-edits-title", changed, changed.body);
    live.record("committed-revision", { status: "message" }, { frame: await revisionFrame });

    const draft = { ...task, desc: "Member draft" };
    const pending = save(editor, stale.body, draft);
    conflicts.record("reject-stale-save", await b.call("save", pending));
    const read = await b.call("state");
    const latest = read.body.shared.tasks[0];
    conflicts.record("read-latest-values", read, { revision: read.body.revision, title: latest.title, desc: latest.desc });
    const rebased = await b.call("save", save(editor, read.body, { ...latest, desc: draft.desc }));
    conflicts.record("retry-current-revision", rebased, rebased.body);
    const committed = await b.call("state");
    const saved = committed.body.shared.tasks[0];
    conflicts.record("read-competing-edits", committed, { revision: committed.body.revision, title: saved.title, desc: saved.desc });

    const role = scenario(traces, 1901, "http", "role-write-denial-and-workspace-boundary");
    const close = socket.closed();
    role.record("demote-to-viewer", await a.call("role", { id: b.actor, role: "viewer", previous: "member" }));
    const notice = await close;
    live.record("role-invalidates-socket", notice, { reason: notice.reason });
    const viewer = await b.call("state");
    role.record("viewer-sees-board", viewer, { role: viewer.body.accounts[viewer.body.slot].role, tasks: viewer.body.shared.tasks.length });
    role.record("viewer-write", await b.call("save", save(editor, viewer.body, { ...saved, title: "Denied title" })));
    role.record("viewer-invites", await b.call("invite", { label: "Denied invitation" }));
    role.record("unknown-workspace", await a.call("history", { workspace: randomUUID(), task: 1 }));
    const removed = openSocket(server, b, a.workspace);
    try {
      const opened = removed.message();
      live.record("viewer-reconnects", { status: await removed.handshake });
      live.record("viewer-revision", { status: "message" }, { frame: await opened });
      const remove = removed.closed();
      role.record("remove-viewer", await a.call("remove", { id: b.actor, previous: "viewer" }));
      const revoked = await remove;
      live.record("removal-invalidates-socket", revoked, { reason: revoked.reason });
      const gated = await b.call("state");
      role.record("removed-browser-state", gated, { state: gated.body });
      role.record("removed-browser-history", await b.call("history", { task: 1 }));
    } finally {
      removed.dispose();
    }

    const feed = scenario(traces, 1939, "http", "change-feed-bounds-and-cursor-retry");
    async function page(step, query, headers) {
      const result = await a.call("changes" + query, undefined, headers);
      if (result.status === 200) {
        assert.ok(result.body.cursor && result.etag);
        const events = result.body.events.map(({ actor, at, ...event }) => {
          assert(Number.isSafeInteger(at));
          const author = actor === a.actor ? owner.username : actor === b.actor ? editor.username : null;
          assert.ok(author, "Unexpected change-feed actor");
          return { ...event, author };
        });
        feed.record(step, result, { events, more: result.body.more, workspaceMatches: result.body.workspace === a.workspace });
      } else {
        feed.record(step, result);
      }
      return result;
    }
    const firstPage = await page("minimum-page", "?limit=1");
    const nextPage = "?cursor=" + encodeURIComponent(firstPage.body.cursor);
    await page("resume", nextPage);
    await page("retry-cursor", nextPage);
    const max = await page("maximum-page", "?limit=200");
    await page("unchanged-etag", "?limit=200", { "if-none-match": max.etag });
    await page("below-minimum", "?limit=0");
    await page("above-maximum", "?limit=201");
    await page("unknown-cursor", "?cursor=reference-invalid");
    await page("unsupported-version", "", { "x-veritas-connection-version": "2" });

    const replay = await a.call("save", editRequest);
    receipts.record("identical-write-retry", replay, { ...replay.body, sameReceipt: JSON.stringify(replay.body) === JSON.stringify(changed.body) });
    receipts.record("different-write-same-key", await a.call("save", { ...editRequest, name: "Different name" }));
    receipts.record("interrupt-host", { status: await server.stop("SIGKILL") });
    await server.start();
    const coldReplay = await a.call("save", editRequest);
    receipts.record("retry-after-restart", coldReplay, { ...coldReplay.body, sameReceipt: JSON.stringify(coldReplay.body) === JSON.stringify(changed.body) });
    const history = await a.call("history", { task: 1 });
    const rows = history.body.rows.map(({ actor, at, ...row }) => {
      assert(Number.isSafeInteger(at));
      const author = actor === a.actor ? owner.username : actor === b.actor ? editor.username : null;
      assert.ok(author, "Unexpected history actor");
      return { ...row, author };
    });
    receipts.record("read-one-history-row-per-commit", history, { rows, revision: history.body.revision, more: history.body.more });
    return { session: a, cursor: firstPage.body.cursor };
  } finally {
    badSocket.dispose();
    socket?.dispose();
  }
}

async function utility(data, file, ...args) {
  const result = await run(process.execPath, [file, ...args], {
    cwd: directory,
    env: { PATH: process.env.PATH, VERITAS_DATA: data },
    timeout: limit,
  });
  return { status: 0, body: JSON.parse(result.stdout) };
}

async function exerciseRecovery(traces, root, data, original) {
  const recovery = scenario(traces, 1867, "storage", "backup-restore-without-old-access");
  const archive = join(root, "workspace.json");
  const dest = join(root, "recovered");
  const backup = await utility(data, "workspace.js", "backup", archive);
  recovery.record("export", backup, { counts: backup.body.counts, format: backup.body.format, excluded: backup.body.excluded });
  const verified = await utility(data, "workspace.js", "verify", archive);
  recovery.record("verify-export", verified, { counts: verified.body.counts, revision: verified.body.revision, inventory: verified.body.inventory });
  const restored = await utility(data, "workspace.js", "restore", archive, dest);
  recovery.record("restore-separate-directory", restored, { owner: restored.body.owner });
  const prior = await original.session.call("state");
  assert.equal(prior.status, 200);
  const originalWorkspace = original.session.workspace;
  const recovered = await fixture(dest);
  try {
    const post = client(recovered);
    const oldSession = await post.call("state", undefined, { cookie: original.session.cookie });
    recovery.record("old-session-is-locked", oldSession, { state: oldSession.body });
    recovery.record("old-password-rejected", await post.call("login", owner));
    const reset = await utility(dest, "server.js", "reset", owner.username);
    const code = (await readFile(reset.body.keyFile, "utf8")).trim();
    recovery.record("operator-reset", reset, { createdRecoveryKey: code.length > 0 });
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

async function exerciseDispatcher(traces, data) {
  const calls = [];
  const provider = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const text = JSON.parse(raw).messages.at(-1).content;
    calls.push(text);
    if (text === "Hold until interruption") return;
    response.end(JSON.stringify({ choices: [{ message: { content: "Reply for " + text } }] }));
  });
  provider.listen(0, "127.0.0.1");
  let server;
  try {
    await once(provider, "listening", { signal: AbortSignal.timeout(limit) });
    server = await fixture(data, {
      VERITAS_HARNESS_URL: `http://127.0.0.1:${provider.address().port}/v1/chat/completions`,
      VERITAS_HARNESS_NAME: "reference-harness",
    });
    const current = client(server);
    assert.equal((await current.call("setup", owner)).status, 200);
    const work = scenario(traces, 2439, "http", "dispatcher-interruption-and-queue-retry");
    const turn = (content) => ({
      requestId: randomUUID(), threadId: randomUUID(),
      engine: "My harness", mode: "start", messages: [{ role: "user", content }],
    });

    const held = turn("Hold until interruption");
    const pending = turn("Resume queued work");
    async function ticket(step, route, input, expected, prior) {
      const reply = await current.call("agent/" + route, input);
      const { queueId, attemptId, threadId, enqueuedAt, ...result } = reply.body;
      assert.equal(result.status, expected, step);
      assert.ok(queueId && attemptId && Number.isFinite(Date.parse(enqueuedAt)));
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
    work.record("interrupt-running-provider", { status: await server.stop("SIGKILL") }, { calls: [...calls] });
    await server.start();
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

async function exerciseWorkflow(traces, data) {
  const server = await fixture(data);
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
        if (actor !== undefined) {
          assert.ok(actor === a.actor || actor === b.actor, "Unknown workflow event actor");
          return { ...event, actor: actor === a.actor ? owner.username : editor.username };
        }
        return event;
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
    const requested = receipt("retry-returns-same-run", await submit(b, schedule));
    const approval = { action: "approve", id: runId, revision: requested.revision };
    workflow.record("member-approval-denied", await submit(b, approval));
    receipt("assigned-owner-approves", await submit(a, approval));
    workflow.record("repeat-approval-rejected", await submit(a, approval));

    workflow.record("interrupt-host", { status: await server.stop("SIGKILL") });
    await server.start();
    const list = await submit(b, { action: "list", workflow: id });
    workflow.record("one-restored-run", list, { count: list.body.length });
    receipt("read-original-edition-and-decision", list, list.body[0]);
  } finally {
    await server.stop();
  }
}

export async function capture() {
  const root = await mkdtemp(join(tmpdir(), "veritas-rust-reference-"));
  const traces = [], data = join(root, "workspace");
  try {
    const server = await fixture(data);
    try {
      const original = await exerciseBoard(traces, server);
      await exerciseRecovery(traces, root, data, original);
    } finally {
      await server.stop();
    }
    await exerciseDispatcher(traces, join(root, "dispatcher"));
    await exerciseWorkflow(traces, join(root, "workflow"));
    return traces;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
