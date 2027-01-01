// Candidate board projections follow the frozen scenario sequence. The
// invitation setup uses disposable accounts and a private loopback host.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { captureWorkspace, invitation, scenario } from './candidate-invitation.mjs';
import { openLive } from './live-support.mjs';

function openSocket(host, client, workspace) {
  return openLive(host.origin, workspace, { origin: host.origin, cookie: client.session.cookie });
}

export async function projectBoard(host, owner = { ...host.login, username: 'reference-owner', name: 'Reference Owner' }) {
  const editor = { ...owner, username: 'reference-editor', name: 'Reference Editor' };
  const { trace, ownerClient, memberClient, anonymous } = await invitation(host, owner, editor);
  const traces = [trace];
  const local = (client) => ({
    get actor() { return client.session.actor; },
    get session() { return client.session; },
    call(path, body, headers) { return client.call(path, body, { remote: false, headers }); },
  });
  const a = local(ownerClient), b = local(memberClient);
  const conflicts = scenario(traces, 1908, "http", "independent-clients-revision-conflict");
  const initial = await a.call("state");
  const workspace = initial.body.workspace;
  assert.equal(initial.status, 200);
  assert.ok(workspace);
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
  const badSocket = openSocket(host, anonymous, workspace);
  let socket;
  try {
    live.record("anonymous-upgrade", { status: await badSocket.result });
    socket = openSocket(host, b, workspace);
    const firstFrame = socket.frame((frame) => frame.revision !== undefined);
    live.record("member-upgrade", { status: await socket.result });
    live.record("initial-revision", { status: "message" }, { frame: await firstFrame });
    const presence = socket.frame((frame) => Array.isArray(frame.presence));
    socket.socket.send(JSON.stringify({ away: false, editing: 1, field: "Title" }));
    live.record("editing-pulse", { status: "message" }, { frame: await presence });

    const edited = { ...task, title: "Owner title" };
    const revisionFrame = socket.frame((frame) => frame.revision > initial.body.revision + 1);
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

    const memberAudit = await b.call("audit", { category: "workspace" });
    assert.equal(memberAudit.status, 403);
    assert.equal(memberAudit.body.error, "Owner or admin access required.");
    const role = scenario(traces, 1901, "http", "role-write-denial-and-workspace-boundary");
    const close = socket.closed;
    role.record("demote-to-viewer", await a.call("role", { id: b.actor, role: "viewer", previous: "member" }));
    const notice = await close;
    live.record("role-invalidates-socket", { status: notice.code }, { reason: notice.reason });
    const viewer = await b.call("state");
    role.record("viewer-sees-board", viewer, { role: viewer.body.accounts[viewer.body.slot].role, tasks: viewer.body.shared.tasks.length });
    role.record("viewer-write", await b.call("save", save(editor, viewer.body, { ...saved, title: "Denied title" })));
    role.record("viewer-invites", await b.call("invite", { label: "Denied invitation" }));
    role.record("unknown-workspace", await a.call("history", { workspace: randomUUID(), task: 1 }));
    const removed = openSocket(host, b, workspace);
    try {
      const opened = removed.frame((frame) => frame.revision !== undefined);
      live.record("viewer-reconnects", { status: await removed.result });
      live.record("viewer-revision", { status: "message" }, { frame: await opened });
      const remove = removed.closed;
      role.record("remove-viewer", await a.call("remove", { id: b.actor, previous: "viewer" }));
      const revoked = await remove;
      live.record("removal-invalidates-socket", { status: revoked.code }, { reason: revoked.reason });
      const gated = await b.call("state");
      role.record("removed-browser-state", gated, { state: gated.body });
      role.record("removed-browser-history", await b.call("history", { task: 1 }));
    } finally {
      removed.socket.terminate();
    }

    const feed = scenario(traces, 1939, "http", "change-feed-bounds-and-cursor-retry");
    async function page(step, query, headers) {
      const result = await a.call("changes" + query, undefined, headers);
      if (result.status === 200) {
        assert.ok(result.body.cursor && result.headers.etag);
        const events = result.body.events.map(({ actor, at, ...event }) => {
          assert(Number.isSafeInteger(at));
          const author = actor === a.actor ? owner.username : actor === b.actor ? editor.username : null;
          assert.ok(author, "Unexpected change-feed actor");
          return { ...event, author };
        });
        feed.record(step, result, { events, more: result.body.more, workspaceMatches: result.body.workspace === workspace });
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
    await page("unchanged-etag", "?limit=200", { "if-none-match": max.headers.etag });
    await page("below-minimum", "?limit=0");
    await page("above-maximum", "?limit=201");
    await page("unknown-cursor", "?cursor=reference-invalid");
    await page("unsupported-version", "", { "x-veritas-connection-version": "2" });

    const replay = await a.call("save", editRequest);
    receipts.record("identical-write-retry", replay, { ...replay.body, sameReceipt: isDeepStrictEqual(replay.body, changed.body) });
    receipts.record("different-write-same-key", await a.call("save", { ...editRequest, name: "Different name" }));
    receipts.record("interrupt-host", { status: (await host.stop("SIGKILL")).signal });
    await host.start({ teamMode: false });
    const coldReplay = await a.call("save", editRequest);
    receipts.record("retry-after-restart", coldReplay, { ...coldReplay.body, sameReceipt: isDeepStrictEqual(coldReplay.body, changed.body) });
    const history = await a.call("history", { task: 1 });
    const rows = history.body.rows.map(({ actor, at, ...row }) => {
      assert(Number.isSafeInteger(at));
      const author = actor === a.actor ? owner.username : actor === b.actor ? editor.username : null;
      assert.ok(author, "Unexpected history actor");
      return { ...row, author };
    });
    receipts.record("read-one-history-row-per-commit", history, { rows, revision: history.body.revision, more: history.body.more });
    const audit = await a.call("audit", { category: "workspace" });
    assert.equal(audit.status, 200);
    assert.deepEqual(audit.body.items.map(row => [row.category, row.action, row.actor === a.actor]),
      [["workspace", "workspaceCreated", true]]);
    const access = await a.call("audit", { category: "access" });
    assert.equal(access.status, 200);
    assert.deepEqual(access.body.items.map(row => row.action).sort(),
      ["denied", "invite", "join", "remove", "role", "setup"]);
    return { traces, original: {
      session: { call: a.call, cookie: a.session.cookie, workspace },
      cursor: firstPage.body.cursor,
    } };
  } finally {
    badSocket.socket.terminate();
    socket?.socket.terminate();
  }
}

export async function captureBoard(binary) {
  const { traces: [, ...traces] } = await captureWorkspace(binary, 'board', projectBoard);
  return traces;
}
