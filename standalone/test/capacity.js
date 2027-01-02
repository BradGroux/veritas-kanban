import { identify, raw, recordTier } from "../../scripts/rust-reference/capacity-report.mjs";
import { nativeTier } from "./native-capacity.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "ws";
import {
  prepareTeam,
  storage,
  backupWorkspace,
  restoreWorkspace,
} from "../store.js";
import { reviewEvidence } from "../public/review.js";
import { start, credentials } from "./support.js";
const now = () => performance.now();
const elapsed = (start) => Math.ceil(now() - start);
const budgets = { read: 500, write: 750, lag: 1500, reconnect: 3000 };
const host = "capacity.test.ts.net";
const summary = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  return {
    n: values.length,
    p95: sorted[Math.ceil(0.95 * values.length) - 1],
    max: sorted.at(-1),
  };
};
async function wait(test) {
  const start = now();
  while (!test()) {
    if (elapsed(start) > 10000) throw Error("Live update timed out");
    await pause(5);
  }
}
// Terminate a disposable enrollment after commit and key delivery but before
// the operator sees a response. A retry must not mint a second key.
function interruptEnrollment(dir, workspace) {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import fs from "node:fs";
    import {syncBuiltinESMExports} from "node:module";
    const write = fs.writeFileSync;
    fs.writeFileSync = (path,...args) => {
      write(path,...args);
      if (path.endsWith(".key")) process.exit(72);
    };
    syncBuiltinESMExports();
    const {prepareTeam} = await import("./store.js");
    prepareTeam(...process.argv.slice(1));
  `,
      dir,
      host,
      "Studio",
      credentials.username,
      workspace,
    ],
    { timeout: 10000 },
  );
  assert.equal(child.status, 72);
  const files = readdirSync(dir).filter((name) => name.endsWith(".key"));
  assert.equal(files.length, 1);
  const sql = new DatabaseSync(join(dir, "veritas.sqlite"));
  try {
    assert.equal(
      sql.prepare("SELECT owner FROM installation").get().owner,
      sql.prepare("SELECT id FROM users WHERE role='owner' AND slot=0").get()
        .id,
    );
    assert.equal(sql.prepare("SELECT count(*) AS n FROM users").get().n, 1);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM audit").get().n, 1);
  } finally {
    sql.close();
  }
  return readFileSync(join(dir, files[0]), "utf8").trim();
}
async function tier(n) {
  const root = mkdtempSync(join(os.tmpdir(), "vk-cap-")),
    dir = join(root, "data");
  let server, db;
  const clients = [],
    reads = [],
    agentReads = [],
    reviewWrites = [],
    writes = [],
    lag = [],
    reconnect = [],
    agents = [],
    sent = new Set();
  const disconnect = () => clients.forEach((c) => c.ws?.terminate());
  try {
    const reviewerSlots = n === 2 ? [0, 1] : [2, 3];
    const board = (prefs) => ({
      ...prefs,
      projects: ["Workshop"],
      types: ["Content"],
      templates: [],
      messages: [],
      tasks: Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        p: 0,
        type: 0,
        title: "Assignment " + i,
        s: i === 1 || i === 2 ? 2 : 0,
        owner: i === 2 ? 0 : 1,
        reviewer: reviewerSlots[i - 1] ?? 0,
        checks: [],
        minutes: 0,
        events: [],
        bin: "",
        date: "",
      })),
    });
    let workspace, owner, native;
    if (process.env.VERITAS_TEST_NATIVE) {
      native = await nativeTier(root, n, clients, agents, board);
      ({ workspace, server } = native);
      owner = clients[0];
    } else {
      const plan = (id) =>
        prepareTeam(dir, host, "Studio", credentials.username, id);
      ({ workspace } = plan());
      const delivered = interruptEnrollment(dir, workspace);
      assert.equal(plan().workspace, workspace);

      assert.equal(plan(workspace).status, "already enrolled");
      db = storage(dir);
      owner = await db.auth("recover", { ...credentials, code: delivered });
      await assert.rejects(
        db.auth("recover", { ...credentials, code: delivered }),
        { status: 403 },
      );
      clients.push(owner);
      const current = () => db.session(owner.key);
      for (let i = 1; i < n; i++) {
        const name = "user" + i;
        const { code } = db.admin(current(), "invite", {
          username: name,
          label: name,
          verified: true,
          role: i === 2 || i === 3 ? "reviewer" : "member",
        });
        const user = { ...credentials, username: name, name };
        await db.auth("join", { ...user, code });
        clients.push(await db.auth("login", user));
      }
      const state = db.read(current());
      db.write(current(), {
        ...state,
        name: credentials.name,
        data: board(state.prefs),
      });
      for (let i = 0; i < 2; i++)
        agents.push(
          db.admin(current(), "issueToken", {
            label: "Counts " + i,
            revision: db.read(current()).revision,
          }).code,
        );
      db.close();
      db = null;
      server = await start({ VERITAS_DATA: dir, VERITAS_TEAM_HOST: host });
    }
    const url = server.url;
    const headers = (c) => ({
      origin: url,
      cookie: c.cookie ?? "vk7_" + workspace + "=" + c.key,
      "x-veritas-user": c.actor,
      "content-type": "application/json",
    });
    async function call(c, path, body, status = 200, sample) {
      const t = now();
      const res = await fetch(url + "/api/" + path, {
        headers:
          typeof c === "string" ? { authorization: "Bearer " + c } : headers(c),
        method: body ? "POST" : "GET",
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      const result = await res.json();
      if (status === "race") {
        assert.ok(
          [200, 409].includes(res.status),
          path + " returned " + res.status,
        );
        return res.status;
      }
      assert.equal(res.status, status, path + " returned " + res.status);
      if (path === "state") assert.equal(result.workspace, workspace);
      if (sample) sample.push(elapsed(t));
      return result;
    }
    async function connect() {
      await Promise.all(
        clients.map(async (c) => {
          c.chat = 0;
          c.present = 0;
          c.editing = false;
          c.revision = -1;
          c.closed = 0;
          const ws = (c.ws = new WebSocket(
            url.replace("http:", "ws:") + "/live/" + workspace,
            { headers: headers(c) },
          ));
          ws.on("open", () =>
            ws.send(JSON.stringify({ editing: 1, away: false })),
          );
          ws.on("message", (raw) => {
            const msg = JSON.parse(raw);
            if (c.ws !== ws) return;
            if (msg.revision != null) c.revision = msg.revision;
            if (msg.chat) c.chat = msg.chat;
            if (msg.presence) {
              c.present = msg.presence.length;
              c.editing = msg.presence.some(
                (person) => person.slot === 1 && person.editing.includes(1),
              );
            }
          });
          ws.on("close", (code) => {
            if (c.ws === ws) c.closed = code;
          });
          ws.on("error", () => ws.terminate());
          await wait(() => c.present === n && c.editing);
        }),
      );
    }
    await connect();
    const message = () => ({
      workspace,
      action: "send",
      project: 0,
      task: 1,
      body: "Review",
      request: crypto.randomUUID(),
    });
    let last;
    for (let round = 0; round < 5; round++) {
      const t = now();
      const sends = clients.map((c) => {
        const body = message();
        sent.add(body.request);
        if (c === owner) last = body;
        return call(c, "room", body, 200, writes);
      });
      const [receipts] = await Promise.all([
        Promise.all(sends),
        Promise.all(
          clients.map((c) => call(c, "state", undefined, 200, reads)),
        ),
        Promise.all(
          agents.map((a) =>
            call(a, "agent/summary", undefined, 200, agentReads),
          ),
        ),
      ]);
      const seq = Math.max(...receipts.map((r) => r.seq));
      await wait(() => clients.every((c) => c.chat === seq));
      lag.push(elapsed(t));
    }
    const change = async (c, apply) => {
      const { revision, version, shared, prefs, accounts, slot } = await call(
        c,
        "state",
      );
      apply(shared.tasks, slot);
      return {
        workspace,
        revision,
        version,
        name: accounts[slot].name,
        data: { ...shared, ...prefs },
        mutation: crypto.randomUUID(),
      };
    };
    const edit = (c, title) =>
      change(c, (tasks) => {
        tasks[0].title = title;
      });
    const reviewers = reviewerSlots.map((slot) => clients[slot]);
    const approve = (c, i) =>
      change(c, (tasks, slot) => {
        const task = tasks[i + 1];
        assert.equal(task.reviewer, slot);
        assert.equal(task.s, 2);
        task.events.push([
          slot,
          "Approved",
          "today",
          "decision",
          reviewEvidence(task),
        ]);
        task.s = 3;
        task.decision = "Approved";
      });
    const pendingReviews = await Promise.all(reviewers.map(approve));
    assert.equal(pendingReviews[0].revision, pendingReviews[1].revision);
    async function submitReview(c, body) {
      const start = now();
      const status = await call(c, "save", body, "race");
      reviewWrites.push(elapsed(start));
      return status;
    }
    const reviewStart = now();
    const reviewStatuses = await Promise.all(
      reviewers.map((c, i) => submitReview(c, pendingReviews[i])),
    );
    assert.deepEqual(reviewStatuses.toSorted(), [200, 409]);
    const retry = reviewStatuses.indexOf(409);
    const refreshed = await approve(reviewers[retry], retry);
    assert.deepEqual(
      refreshed.data.tasks[retry + 1],
      pendingReviews[retry].data.tasks[retry + 1],
    );
    assert.equal(await submitReview(reviewers[retry], refreshed), 200);
    await wait(() =>
      clients.every((c) => c.revision === pendingReviews[0].revision + 2),
    );
    const reviewLagMs = elapsed(reviewStart);
    const verifyReviews = (tasks, retired = []) => {
      for (const [i, review] of pendingReviews.entries()) {
        const task = tasks[i + 1];
        assert.equal(task.s, 3);
        assert.equal(
          task.decision,
          retired.includes(task.reviewer)
            ? "Earlier decision · review updated work"
            : "Approved",
        );
        assert.deepEqual(task.events, review.data.tasks[i + 1].events);
      }
    };
    verifyReviews((await call(owner, "state")).shared.tasks);
    const editors = clients.slice(0, 2);
    const changes = await Promise.all(
      editors.map((c, i) => edit(c, "Revision " + i)),
    );
    const contentionStart = now();
    const statuses = await Promise.all(
      editors.map((c, i) => call(c, "save", changes[i], "race")),
    );
    const contentionMs = elapsed(contentionStart);
    assert.deepEqual(statuses.toSorted(), [200, 409]);
    const winner = changes[statuses.indexOf(200)].data.tasks[0].title;
    const unsent = await edit(owner, "Unsent draft across recovery");
    const held = await edit(owner, "Pending review");
    disconnect();
    const restart = now();
    await server.restart();
    const restartMs = elapsed(restart);
    const t = now();
    await connect();
    reconnect.push(elapsed(t));
    assert.equal((await call(owner, "state")).shared.tasks[0].title, winner);
    await call(owner, "save", held);
    await call(owner, "save", held);
    assert.equal((await call(owner, "state")).revision, held.revision + 1);
    await call(owner, "room", last);
    const pending = message();
    const heldEdit = await edit(clients[1], "Held before role change");
    assert.ok(clients.every((c) => c.editing));
    await call(owner, "role", {
      id: clients[1].actor,
      role: "viewer",
      previous: "member",
    });
    await wait(() => clients[1].closed === 4403);
    await wait(() => clients.every((c) => c === clients[1] || !c.editing));
    await call(clients[1], "room", pending, 403);
    await call(clients[1], "save", heldEdit, 409);
    await call(clients[1], "save", await edit(clients[1], "Viewer write"), 403);
    disconnect();
    await server.stop();
    const file = join(root, "backup.json"),
      dest = join(root, "restored");
    const sizes = native
      ? await native.recover(file, unsent, verifyReviews, reviewerSlots, sent)
      : {};
    if (!native) {
      backupWorkspace(dir, file);
      sizes.archiveBytes = statSync(file).size;
      sizes.dbBytes = statSync(join(dir, "veritas.sqlite")).size;
      restoreWorkspace(file, dest);
      db = storage(dest);
      for (const c of clients) assert.equal(db.session(c.key), undefined);
      const renewed = await db.auth("recover", {
        ...credentials,
        password: "replacement test phrase 52",
        code: db.operatorReset(credentials.username),
      });
      const actor = db.session(renewed.key);
      const restored = db.read(actor);
      assert.equal(restored.shared.tasks[0].title, "Pending review");
      assert.throws(() => db.write(actor, unsent), { status: 409 });
      assert.equal(unsent.data.tasks[0].title, "Unsent draft across recovery");
      const latest = db.read(actor);
      assert.equal(latest.revision, restored.revision);
      assert.deepEqual(latest.shared, restored.shared);
      db.close();
      db = null;
      for (const location of [dir, dest]) {
        const sql = new DatabaseSync(join(location, "veritas.sqlite"), {
          readOnly: true,
        });
        const tasks = JSON.parse(
          sql.prepare("SELECT data FROM board").get().data,
        ).tasks;
        verifyReviews(
          tasks,
          location === dest ? reviewerSlots.filter(Boolean) : [1],
        );
        assert.equal(tasks[0].title, "Pending review");
        const ids = sql
          .prepare("SELECT request FROM room_messages")
          .all()
          .map((r) => r.request);
        sql.close();
        assert.equal(ids.length, sent.size);
        assert.deepEqual(new Set(ids), sent);
      }
    }
    const metrics = {
      ...sizes,
      ...(raw
        ? {
            samples: {
              reads,
              agentReads,
              reviewWrites,
              writes,
              lag,
              reconnect,
            },
          }
        : {}),
      clients: n,
      interruptedEnrollmentRecovered: true,
      staleDraftRejectedAfterRestore: true,
      reads: summary([...reads, ...agentReads]),
      agentReads: summary(agentReads),
      reviewWrites: summary(reviewWrites),
      reviewLagMs,
      approvalsRestored: reviewers.length,
      reviewConflicts: reviewStatuses.filter((s) => s === 409).length,
      writes: summary(writes),
      lag: summary(lag),
      reconnect: summary(reconnect),
      restartMs,
      contentionMs,
      staleEditsRejected: statuses.filter((s) => s === 409).length,
      unique: sent.size,
      lost: 0,
      duplicates: 0,
      unexpectedDenials: 0,
      deniedAfterDemotion: 2,
      staleEditsAfterDemotion: 1,
    };
    metrics.pass =
      metrics.reads.p95 <= budgets.read &&
      metrics.agentReads.p95 <= budgets.read &&
      metrics.reviewWrites.max <= budgets.write &&
      metrics.reviewLagMs <= budgets.lag &&
      metrics.writes.p95 <= budgets.write &&
      metrics.lag.p95 <= budgets.lag &&
      metrics.reconnect.p95 <= budgets.reconnect;
    return metrics;
  } finally {
    disconnect();
    db?.close();
    await server?.close();
    rmSync(root, { recursive: true, force: true });
  }
}
const smoke = process.argv[2] === "--fixture-check";
console.log(
  JSON.stringify({
    ...identify("team", smoke),
    budgets,
    os: os.release(),
    model: os.cpus()[0].model,
    cores: os.cpus().length,
    memory: os.totalmem(),
    node: process.version,
  }),
);
if (smoke) console.log(JSON.stringify({ timings: "fixture check only" }));
for (const n of smoke ? [2] : [2, 10, 25]) {
  const result = await recordTier(() => tier(n));
  console.log(JSON.stringify(result));
  if (!result.pass) process.exitCode = 1;
}
