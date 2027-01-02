import { browserFor } from "./browser-fixture.js";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { admission } from "../admission.js";
import { digest, storage } from "../store.js";
import { saveKey, boardAccounts, submitLogin, credentials, start, signup, synced } from "./support.js";

const turn = (content, mode = "start") => ({
  requestId: randomUUID(),
  threadId: randomUUID(),
  mode,
  engine: "My harness",
  messages: [{ role: "user", content }],
});
async function fixture(t) {
  const calls = [],
    held = new Map();
  const answer = (res, label) =>
    res.end(
      JSON.stringify({ choices: [{ message: { content: "reply " + label } }] }),
    );
  const fake = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const label = JSON.parse(raw).messages.at(-1).content;
    calls.push(label);
    res.setHeader("content-type", "application/json");
    if (label.startsWith("hold headers")) res.flushHeaders();
    if (label.startsWith("hold")) held.set(label, res);
    else answer(res, label);
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  t.after(() => {
    fake.closeAllConnections();
    fake.close();
  });
  const server = await start({
    ...(process.env.VERITAS_TEST_NATIVE ? { VERITAS_NATIVE_LOOPBACK_CHAT: "1" } : {}),
    VERITAS_HARNESS_URL:
      "http://127.0.0.1:" + fake.address().port + "/v1/chat/completions",
  });
  t.after(() => server.close());
  return { server, calls, release: (label) => answer(held.get(label), label) };
}
async function connect(server, action, account = credentials) {
  const headers = { origin: server.url, "content-type": "application/json" };
  const post = (path, body) =>
    fetch(server.url + "/api/" + path, {
      headers,
      method: "POST",
      body: JSON.stringify(body),
    });
  const r = await post(action, account);
  assert.equal(r.status, 200);
  headers.cookie = r.headers.get("set-cookie").split(";")[0];
  headers["x-veritas-user"] = (await r.json()).actor;
  return async (path, body, status = 200) => {
    const res = await post(path, body);
    const data = await res.json();
    assert.equal(res.status, status, path + " " + JSON.stringify(data));
    return data;
  };
}
// Native task and profile launches require the current provider preview.
// Keep the old five-field tickets for the reference and the legacy queue cases.
async function reviewedLaunch(post, input) {
  if (!process.env.VERITAS_TEST_NATIVE) return input;
  const preview = await post("agent/controls", { action: "preview", engine: input.engine });
  assert.ok(preview.providerRevision);
  return { ...input, previewRevision: preview.revision, providerRevision: preview.providerRevision };
}
async function reviewMessage(page, text) {
  if (!process.env.VERITAS_TEST_NATIVE) return;
  const panel = page.locator(".cloud-preview");
  if (!(await panel.evaluate(element => element.open))) await panel.locator("summary").press("Enter");
  await panel.locator("pre").filter({ hasText: text }).waitFor();
}
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await pause(40);
  }
  assert.fail("Timed out waiting for dispatch");
}
test("Queue preserves admission across restart and never replays interrupted or cancelled turns", async (t) => {
  const { server, calls } = await fixture(t);
  const post = await connect(server, "setup");
  const first = turn("hold first");
  assert.equal((await post("agent/launch", first)).status, "running");
  await until(() => calls.length === 1);
  assert.deepEqual(await post("agent/capacity", {}), {
    full: false,
    busy: ["My harness"],
  });
  const waiting = [];
  for (const mode of ["start", "follow-up", "resume", "fork", "acp"]) {
    const input = turn(mode, mode);
    const info = await post("agent/launch", input, 201);
    assert.equal(info.status, "queued");
    assert.ok(info.queueId && info.attemptId && info.retryAfterMs);
    assert.equal(info.limitingScopes[0].scope, "global");
    assert.deepEqual(await post("agent/launch", input, 201), info);
    waiting.push({ ...input, ...info });
  }
  const ticket = waiting[0];
  await post(
    "agent/launch",
    { ...ticket, messages: turn("changed").messages },
    409,
  );
  await post("agent/status", { ...ticket, threadId: randomUUID() }, 404);
  await post("agent/cancel", { ...ticket, attemptId: randomUUID() }, 404);
  const other = await connect(server, "login");
  await other("agent/status", ticket, 404);
  const cancel = turn("cancel me");
  const ids = await post("agent/launch", cancel, 201);
  await post("agent/cancel", cancel, 409);
  assert.equal(
    (await post("agent/cancel", { ...cancel, ...ids })).status,
    "cancelled",
  );
  assert.deepEqual(calls, ["hold first"]);
  await server.restart();
  assert.equal((await post("agent/status", first)).status, "interrupted");
  for (const pending of waiting) {
    let result;
    await until(async () => {
      result = await post("agent/status", pending);
      return result.status === "completed";
    });
    assert.equal(result.attemptId, pending.attemptId);
    assert.equal(result.reply, "reply " + pending.mode);
  }
  assert.deepEqual(calls, ["hold first", ...waiting.map((x) => x.mode)]);
  assert.deepEqual(await post("agent", turn("legacy")), {
    reply: "reply legacy",
  });
});
test("Reply-only and ticket clients can take turns on the same saturated dispatcher", async (t) => {
  const { server, calls, release } = await fixture(t);
  const post = await connect(server, "setup");
  const { engine, messages } = turn("hold old client");
  const original = post("agent", { engine, messages });
  await until(() => calls.length === 1);
  const next = turn("hold new client", "follow-up");
  const queued = await post("agent/launch", next, 201);
  assert.equal(queued.status, "queued");
  assert.deepEqual(calls, ["hold old client"]);
  release("hold old client");
  assert.deepEqual(await original, { reply: "reply hold old client" });
  await until(() => calls.length === 2);
  const admitted = await post("agent/launch", next);
  assert.equal(admitted.status, "running");
  assert.equal(admitted.queueId, queued.queueId);
  assert.equal(admitted.attemptId, queued.attemptId);
  assert.equal(admitted.revision, queued.revision + 1);
  release("hold new client");
  await until(
    async () => (await post("agent/status", next)).status === "completed",
  );
  const result = await post("agent/launch", next);
  assert.equal(result.revision, admitted.revision + 1);
  assert.equal(result.reply, "reply hold new client");
  assert.deepEqual(
    await post("agent", { engine, messages: turn("rollback").messages }),
    {
      reply: "reply rollback",
    },
  );
  assert.deepEqual(calls, ["hold old client", "hold new client", "rollback"]);
});

test("Same agent cannot complete a newer turn with stale, ambiguous or repeated acknowledgements", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "admission-"));
  const store = storage(dir);
  const { key } = await store.auth("setup", credentials);
  const pending = [];
  const q = admission(
    dir,
    store,
    {
      "My harness": { target: new URL("http://127.0.0.1:8888"), model: "mock" },
    },
    () => new Promise((resolve) => pending.push(resolve)),
  );
  t.after(async () => {
    q.close();
    store.close();
    await rm(dir, { force: true, recursive: true });
  });
  const a = turn("first"),
    b = { ...turn("second"), threadId: a.threadId };
  const old = q.submit(key, a);
  await until(() => pending.length === 1);
  q.inspect(key, { ...a, ...old }, true);
  const current = q.submit(key, b);
  await until(() => pending.length === 2);
  for (const stale of [
    old,
    old,
    { ...current, attemptId: old.attemptId },
    { ...current, revision: 0 },
    { ...current, agent: "unknown" },
  ])
    assert.equal(q.acknowledge(stale, "late").accepted, false);
  assert.match(q.acknowledge({}, "ambiguous").reason, /attempt ID/);
  assert.deepEqual(q.inspect(key, b), current);
  pending[1]({ reply: "correct" });
  await until(() => q.inspect(key, b).status === "completed");
  pending[0]({ reply: "late" });
  await pause(10);
  assert.equal(q.acknowledge(current, "duplicate").accepted, false);
  assert.equal(q.inspect(key, b).reply, "correct");
  assert.equal(q.inspect(key, b).revision, current.revision + 1);
});
test("Chat shows queue ownership after reload, cancels and delivers only to the intended thread", async (t) => {
  const { server, calls, release } = await fixture(t);
  const browser = await browserFor(t);
  const page = await browser.newPage();
  await signup(page, server.url);
  await page.click(".chat-launch");
  async function send(value) {
    await page.selectOption(".agent-choice", "My harness");
    await page.fill("[name=text]", value);
    await reviewMessage(page, value);
    await page.press("[name=text]", "Enter");
  }
  await send("hold chat");
  await page.locator(".turn-status").filter({ hasText: "Working" }).waitFor();
  await page.click("[data-a=newChat]");
  await send("cancel this");
  const queued = page.locator(".turn-status").filter({ hasText: "Queued" });
  await queued.waitFor();
  const id = await queued.locator("small").innerText();
  await synced(page);
  await page.reload();
  await page.click(".chat-launch");
  assert.equal(await queued.locator("small").innerText(), id);
  assert.equal(await page.inputValue(".agent-choice"), "My harness");
  if (process.env.QUEUE_DIR) {
    await mkdir(process.env.QUEUE_DIR, { recursive: true });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 820 });
      await page.screenshot({
        path: join(process.env.QUEUE_DIR, "queue-" + width + ".png"),
      });
    }
  }
  await page.click("[data-a=cancelTurn]");
  await page.getByText("Request cancelled.").waitFor();
  await send("next");
  await queued.waitFor();
  await until(() => calls.length === 1);
  release("hold chat");
  await page.getByText("reply next", { exact: true }).waitFor();
  assert.deepEqual(calls, ["hold chat", "next"]);
  assert.equal(
    await page.getByText("reply hold chat", { exact: true }).count(),
    0,
  );
});

test("Chat keeps queue identity through a lost launch response, offline polling and server restart", async (t) => {
  const { server, calls, release } = await fixture(t);
  const browser = await browserFor(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
  await signup(page, server.url);
  const post = await connect(server, "login");
  const blocker = turn("hold first");
  await post("agent/launch", blocker);
  await until(() => calls.length === 1);
  let launched,
    launches = 0,
    offline = false;
  const polls = [];
  await page.route("**/api/agent/launch", async (route) => {
    launches++;
    const response = await route.fetch();
    launched = await response.json();
    await route.abort();
  });
  await page.route("**/api/agent/status", async (route) => {
    polls.push(route.request().postDataJSON());
    if (offline) return route.abort();
    return route.continue();
  });
  await page.click(".chat-launch");
  await page.selectOption(".agent-choice", "My harness");
  await page.fill("[name=text]", "hold second");
  await reviewMessage(page, "hold second");
  await page.press("[name=text]", "Enter");
  const status = page.locator(".turn-status");
  async function capture(name) {
    if (!process.env.QUEUE_DIR) return;
    await mkdir(process.env.QUEUE_DIR, { recursive: true });
    await page.screenshot({ path: join(process.env.QUEUE_DIR, name + ".png") });
  }
  await status.filter({ hasText: "Queued" }).waitFor();
  assert.equal(launched.status, "queued");
  assert.equal(
    await status.locator("small").innerText(),
    "Queue · " + launched.queueId,
  );
  offline = true;
  await status.filter({ hasText: "Reconnecting" }).waitFor();
  assert.equal(
    await status.locator("small").innerText(),
    "Queue · " + launched.queueId,
  );
  assert.deepEqual(calls, ["hold first"]);
  await capture("reconnecting");
  offline = false;
  await status.filter({ hasText: "Queued" }).waitFor({ timeout: 12000 });
  await status.locator("[data-a=cancelTurn]").waitFor();
  await capture("still-queued");
  await server.restart();
  await until(() => calls.length === 2);
  await status.filter({ hasText: "Working" }).waitFor({ timeout: 12000 });
  assert.equal(
    await status.locator("small").innerText(),
    "Attempt · " + launched.attemptId,
  );
  await capture("working");
  release("hold second");
  await page.getByText("reply hold second", { exact: true }).waitFor();
  assert.equal(launches, 1);
  assert.deepEqual(calls, ["hold first", "hold second"]);
  assert.ok(polls.length >= 3);
  for (const poll of polls.slice(1)) {
    assert.equal(poll.requestId, polls[0].requestId);
    assert.equal(poll.queueId, launched.queueId);
    assert.equal(poll.attemptId, launched.attemptId);
  }
});

test("Ending the submitting session prevents queued dispatch even after restart", async (t) => {
  const { server, calls } = await fixture(t);
  const post = await connect(server, "setup");
  await post("agent/launch", turn("hold logout"));
  await until(() => calls.length === 1);
  const waiting = turn("private");
  await post("agent/launch", waiting, 201);
  await post("logout", {});
  await server.restart();
  const login = await connect(server, "login");
  await login("agent/status", waiting, 404);
  assert.deepEqual(await login("agent", turn("new session")), {
    reply: "reply new session",
  });
  assert.deepEqual(calls, ["hold logout", "new session"]);
});

test("Removing the configured agent discards waiting work before a later reconfiguration", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "disabled-"));
  const store = storage(dir);
  const { key } = await store.auth("setup", credentials);
  const engines = {
    "My harness": { target: new URL("http://127.0.0.1:8888"), model: "mock" },
  };
  let calls = 0;
  const run = () => {
    calls++;
    return new Promise(() => {});
  };
  let q = admission(dir, store, engines, run);
  t.after(async () => {
    q.close();
    store.close();
    await rm(dir, { force: true, recursive: true });
  });
  const a = turn("first"),
    b = turn("waiting");
  q.submit(key, a);
  q.submit(key, b);
  await until(() => calls === 1);
  q.close();
  q = admission(dir, store, {}, run);
  assert.equal(q.inspect(key, a).status, "interrupted");
  assert.equal(q.inspect(key, b).status, "cancelled");
  q.close();
  q = admission(dir, store, engines, run);
  await pause(20);
  assert.equal(calls, 1);
  assert.equal(q.inspect(key, b).status, "cancelled");
});

test("Agent events refresh and retries observe private runs without dispatching", async (t) => {
  const { server, calls, release } = await fixture(t);
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  page.on("pageerror", (e) => console.error(e.message));
  await signup(page, server.url);
  await page.click(".chat-launch");
  await page.selectOption(".agent-choice", "My harness");
  await page.fill("[name=text]", "hold squad");
  await reviewMessage(page, "hold squad");
  await page.press("[name=text]", "Enter");
  await until(() => calls.length === 1);
  await page.click("[data-a=newChat]");
  await page.fill("[name=text]", "private draft");
  await page.route("**/api/squad", (route) => route.abort(), { times: 1 });
  await page.evaluate(() => action("go:squad"));
  const pane = page.locator("vk-squad");
  await pane.getByRole("button", { name: "Retry" }).press("Enter");
  await pane.getByText("My harness · local · Working").waitFor();
  assert.ok(!(await pane.innerText()).includes("hold squad"));
  await page.click("[data-a=boardChat]");
  await page.fill(".chat-panel textarea", "board draft");
  release("hold squad");
  await pane.getByText("reply hold squad").waitFor({ timeout: 12000 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForFunction(() => !document.querySelector("vk-squad").busy);
  assert.equal(await pane.locator("article").count(), 1);
  await page.click("[data-a=room]");
  assert.equal(await page.inputValue(".chat-panel textarea"), "board draft");
  // The Ask AI draft belongs to the project it was written in.
  await page.evaluate(() => go("project"));
  await page.evaluate(() => action("askAI"));
  assert.equal(await page.inputValue("[name=text]"), "private draft");
  assert.deepEqual(calls, ["hold squad"]);
});

test("Reassign a task during a private attempt without transferring its controls", async (t) => {
  const { server, calls, release } = await fixture(t);
  const browser = await browserFor(t);
  const page = await browser.newPage();
  await signup(page, server.url);
  const code = await page.evaluate(
    async () => (await api("invite", { label: "Helper" })).code,
  );
  const member = await connect(server, "join", {
    ...credentials,
    username: "writer",
    name: "My harness",
    code,
  });
  await page.reload();
  await page.waitForSelector("header");
  await page.keyboard.press("n");
  await page.fill(".screen [name=title]", "Review project notes");
  await page.selectOption("[name=assignee]", "0");
  await page.click(".screen button.primary");
  const click = (a) => page.click('[data-a="' + a + '"]');
  await click("taskSections");
  await click("section:Overview");
  await page.check('[data-change="watcher:1"]');
  await synced(page);
  await click("taskSections");
  await click("section:Run");
  await page.selectOption("vk-helpers select", "My harness");
  await page.getByRole("button", { name: "Set task agent" }).press("Enter");
  await synced(page);
  assert.deepEqual(calls, []);
  assert.equal(await page.evaluate(() => task().owner), 0);
  const preview = await page.innerText("[data-preview]");
  assert.match(preview, /My harness\s+· Ready for preview/);
  assert.ok(
    preview.includes(
      await page.evaluate(
        () =>
          (session.team?.name || "Local workspace") +
          " / " +
          db.projects[task().p],
      ),
    ),
  );
  assert.match(
    preview,
    /Sending it to a provider starts the session. Approval rules still apply/,
  );
  // Replay holder notifications independently of the owner and the executor.
  for (const state of ["Queued", "Working", "Waiting", "Expired", "Interrupted", "Released"]) {
    const rendered = await page.evaluate((state) => {
      const t = task(),
        previous = session.holders;
      updateHolders({
        [t.id]: { state, agent: "My harness", session: "ab4567cd90" },
      });
      const data = [
        document.querySelector(".task-holder:not([hidden])").innerText,
        sessionBusy(t),
        t.owner,
        t.executor,
      ];
      updateHolders(previous);
      return data;
    }, state);
    assert.deepEqual(rendered, [
      "My harness · " + state + " · Session ab4567cd90",
      ["Queued", "Working", "Waiting"].includes(state),
      0,
      "My harness",
    ]);
  }
  if (process.env.ACTOR_DIR) {
    await mkdir(process.env.ACTOR_DIR, { recursive: true });
    await page.screenshot({ path: join(process.env.ACTOR_DIR, "agent.png") });
    await click("taskSections");
    await click("section:Overview");
    await page.screenshot({
      path: join(process.env.ACTOR_DIR, "watchers.png"),
    });
    await click("taskSections");
    await click("section:Run");
  }
  await click("askTask");
  assert.equal(await page.inputValue(".agent-choice"), "My harness");
  await page.fill(".chat-panel textarea", "hold private");
  await reviewMessage(page, "hold private");
  await page.press(".chat-panel textarea", "Enter");
  await page.locator(".turn-status").filter({ hasText: "Working" }).waitFor();
  const ticket = await page.evaluate(() => {
    const c = db.chats[0];
    return {
      ...turnRef(c, pendingTurns.get(c.id)),
      requestId: c.pending.requestId,
      threadId: c.id,
    };
  });
  await click("chatClose");
  await page.selectOption("[data-change=owner]", "1");
  await synced(page);
  await member("agent/capacity", {}, 403);
  await member("agent/attempts", { task: 1 }, 403);
  await member("agent/status", ticket, 403);
  await member("agent/cancel", ticket, 403);
  assert.equal(await page.evaluate(() => task().executor), "My harness");
  assert.equal(await page.evaluate(() => task().owner), 1);
  const workspace = await page.evaluate(() => session.workspace);
  const list = { workspace, action: "list", task: 1 };
  const snapshot = await member("assignments", list);
  assert.equal(snapshot.executor, "My harness");
  assert.deepEqual(snapshot.watchers, [snapshot.owner]);
  const change = {
    workspace,
    action: "assign",
    task: 1,
    patch: { owner: null, reviewer: snapshot.owner },
    mutation: crypto.randomUUID(),
    revision: snapshot.revision,
    version: snapshot.version,
  };
  const other = await start();
  t.after(() => other.close());
  await connect(other, "setup");
  const foreign = await boardAccounts(t, other);
  const account = await foreign.auth("login", credentials);
  const foreignWorkspace = (await foreign.read(account)).workspace;
  assert.notEqual(workspace, foreignWorkspace);
  assert.ok(account.actor && foreignWorkspace);
  await member("assignments", { ...change, workspace: foreignWorkspace }, 404);
  for (const patch of [
    { owner: account.actor },
    { reviewer: account.actor },
    { watchers: [account.actor] },
  ]) {
    await member("assignments", { ...change, patch }, 400);
  }
  assert.deepEqual(await member("assignments", list), snapshot);
  await member("assignments", change);
  await member("assignments", { ...change, mutation: randomUUID() }, 409);
  const after = await member("assignments", list);
  assert.equal(after.owner, null);
  assert.equal(after.reviewer, snapshot.owner);
  assert.equal(after.executor, snapshot.executor);
  assert.deepEqual(after.watchers, snapshot.watchers);
  await member("agent/status", ticket, 403);
  await member("agent/cancel", ticket, 403);
  release("hold private");
  await page.waitForFunction(() =>
    db.chats[0].messages.some((m) => m.body === "reply hold private"),
  );
  assert.deepEqual(calls, ["hold private"]);
});

async function reservation(t, clock) {
  const dir = await mkdtemp(join(tmpdir(), "holder-"));
  const store = storage(dir);
  const { key } = await store.auth("setup", credentials);
  const other = (await store.auth("login", credentials)).key;
  const owner = () => store.session(key);
  const engines = {
    "My harness": {
      target: new URL("http://127.0.0.1:8888"),
      model: "fixture",
    },
  };
  const calls = [];
  const run = (data, signal, ticket, wait) =>
    new Promise((resolve, reject) =>
      calls.push({ ticket, wait, resolve, reject, signal }),
    );
  let queue = admission(dir, store, engines, run, undefined, clock);
  t.after(async () => {
    queue.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const first = { ...turn("first"), task: 1 },
    second = { ...turn("second"), task: 1 },
    later = { ...turn("later"), task: 2 };
  const tasks = [1, 2].map((id) => ({
    id,
    p: 0,
    title: "Work " + id,
    s: 0,
    minutes: 0,
    checks: [],
    owner: 0,
    reviewer: -1,
    date: "",
    type: 0,
    bin: "",
    events: [],
  }));
  function save(data) {
    const u = owner(),
      s = store.read(u);
    return store.write(
      u,
      {
        name: u.name,
        revision: s.revision,
        version: s.version,
        data: { ...s.prefs, ...s.shared, ...data },
      },
      false,
      false,
      [],
      { reserved: queue.reservations() },
    );
  }
  save({
    tasks,
    projects: ["Launch"],
    types: ["Writing"],
    messages: [],
    templates: [],
    chats: [first, second, later].map((c) => ({
      id: c.threadId,
      title: "Work",
      project: 0,
      task: c.task,
      messages: [],
    })),
  });
  return {
    dir,
    store,
    key,
    other,
    owner,
    engines,
    calls,
    run,
    first,
    second,
    later,
    tasks,
    save,
    get queue() {
      return queue;
    },
    restart() {
      queue = admission(dir, store, engines, run, undefined, clock);
      return queue;
    },
  };
}
test("One task reservation across two owner sessions, stale saves, expiry and restart", async (t) => {
  const fixture = await reservation(t);
  const {
    dir,
    store,
    key,
    other,
    owner,
    calls,
    first,
    second,
    later,
    tasks,
    save,
  } = fixture;
  let { queue } = fixture;
  const summary = () => queue.holders(owner());
  const ticket = queue.submit(key, first);
  assert.deepEqual(queue.submit(key, first), ticket);
  assert.throws(() => queue.submit(other, first), /unavailable/);
  assert.throws(() => queue.submit(other, second), /already holds/);
  assert.throws(
    () => queue.submit(other, { ...second, task: 2 }),
    /unavailable/,
  );
  assert.throws(
    () => queue.inspect(other, { ...first, ...ticket }, true),
    /unavailable/,
  );
  assert.equal(queue.submit(other, later).status, "queued");
  await until(() => calls.length === 1);
  const holder = summary()[1];
  assert.equal(holder.state, "Working");
  assert.equal(summary()[2].state, "Queued");
  assert.deepEqual(Object.keys(holder).sort(), ["agent", "session", "state"]);
  assert.match(holder.session, /^[a-f0-9]{10}$/);
  for (const secret of [
    ticket.attemptId,
    ticket.queueId,
    key,
    first.requestId,
    first.threadId,
  ])
    assert.ok(!JSON.stringify(summary()).includes(secret));
  calls[0].wait();
  assert.equal(summary()[1].state, "Waiting");
  assert.throws(() => save({ archived: [0] }), /Finish or cancel/);
  assert.throws(
    () =>
      save({
        tasks: [
          { ...tasks[0], bin: "archive", archivedAt: Date.now() },
          tasks[1],
        ],
      }),
    /Finish or cancel/,
  );
  queue.inspect(key, { ...first, ...ticket }, true);
  assert.equal(summary()[1].state, "Released");
  assert.equal(calls[0].signal.aborted, true);
  await until(() => calls.length === 2);
  calls[1].reject(new DOMException("Deadline", "TimeoutError"));
  await until(() => summary()[2].state === "Expired");
  queue.submit(other, second);
  await until(() => calls.length === 3);
  assert.notEqual(summary()[1].session, holder.session);
  assert.equal(queue.acknowledge(ticket, "stale").accepted, false);
  calls[0].wait();
  assert.equal(summary()[1].state, "Working");
  queue.close();
  queue = fixture.restart();
  assert.equal(summary()[1].state, "Interrupted");
  assert.equal(queue.acknowledge(calls[2].ticket, "late").accepted, false);
  save({ tasks: tasks.map((t) => ({ ...t, holder })), holders: { 1: holder } });
  assert.equal(summary()[1].state, "Interrupted");
  assert.equal(store.read(owner()).shared.tasks[0].holder, undefined);
  save({ archived: [0] });
  assert.throws(
    () => queue.submit(key, { ...first, requestId: randomUUID() }),
    /unavailable/,
  );
  assert.equal(calls.length, 3);
  save({ archived: [] });
  queue.submit(key, turn("background"));
  await until(() => calls.length === 4);
  const queued = { ...first, requestId: randomUUID() };
  assert.equal(queue.submit(key, queued).status, "queued");
  queue.close();
  const old = new DatabaseSync(join(dir, "admission.sqlite"));
  old.exec("DROP INDEX task_turn; ALTER TABLE requests DROP COLUMN task");
  old.close();
  queue = fixture.restart();
  await until(() => calls.length === 5);
  assert.equal(summary()[1].state, "Working");
  assert.throws(
    () => queue.submit(other, { ...second, requestId: randomUUID() }),
    /already holds/,
  );
  calls[4].resolve({ reply: "finished" });
  await until(() => summary()[1].state === "Released");
  assert.equal(queue.inspect(key, queued).status, "completed");
});

for (const width of [320, 1440])
  test(
    "Read-only agent session in Run, Board and List at " + width,
    async (t) => {
      const { server, calls, release } = await fixture(t);
      const browser = await browserFor(t);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(7000);
      await signup(page, server.url);
      if (width === 320) await page.evaluate(() => action("theme"));
      await synced(page);
      await page.keyboard.press("n");
      await page.fill(".screen [name=title]", "Check the release notes");
      await page.click(".screen button.primary");
      const press = (a) => page.press('[data-a="' + a + '"]', "Enter");
      await press("taskSections");
      await press("section:Run");
      await press("askTask");
      await page.selectOption(".agent-choice", "My harness");
      const message = width === 320 ? "hold headers" : "hold run";
      await page.fill(".chat-panel textarea", message);
      await reviewMessage(page, message);
      await page.press(".chat-panel textarea", "Enter");
      await until(() => calls.length === 1);
      await press("chatClose");
      const status = width === 320 ? "Waiting" : "Working";
      const label = page.locator(".task-holder:visible").first();
      await label.filter({ hasText: status }).waitFor();
      const text = await label.innerText();
      assert.match(
        text,
        /My harness · (Working|Waiting) · Session [a-f0-9]{10}$/,
      );
      const dir = process.env.HOLDER_DIR;
      await page.evaluate(
        await readFile("node_modules/axe-core/axe.min.js", "utf8"),
      );
      async function verify(view) {
        assert.equal(await label.innerText(), text);
        assert.deepEqual(
          await page.evaluate(async () =>
            (
              await axe.run(document, {
                runOnly: {
                  type: "tag",
                  values: [
                    "wcag2a",
                    "wcag2aa",
                    "wcag21a",
                    "wcag21aa",
                    "wcag22aa",
                  ],
                },
              })
            ).violations.map((v) => [v.id, v.nodes[0].target]),
          ),
          [],
        );
        assert.ok(
          await label.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        if (dir) {
          await mkdir(dir, { recursive: true });
          await label.scrollIntoViewIfNeeded();
          await page.screenshot({
            path: join(dir, view + "-" + width + ".png"),
          });
        }
      }
      await verify("run");
      await press("back");
      await verify("board");
      await press("tab:1");
      await verify("list");
      await synced(page);
      release(message);
      await label.filter({ hasText: "Released" }).waitFor();
      assert.equal(await label.innerText(), text.replace(status, "Released"));
      assert.deepEqual(calls, [message]);
    },
  );

test("Atomic transfer to one of two browsers fences old replies, denial, expiry, recovery and disconnect", async (t) => {
  let now = Date.now();
  const f = await reservation(t, () => now);
  const { store, key, other, owner, calls, first, second } = f;
  let { queue } = f;
  const third = (await store.auth("login", credentials)).key;
  const state = (k = key) => queue.holders(owner(), k)[1];
  const act = (k, action, id, session = state().session) =>
    queue.handoff(k, { task: 1, session, action, id })[1];
  const request = (k) => act(k, "request").transfers.find((r) => r.mine).id;
  const old = queue.submit(key, first);
  await until(() => calls.length === 1);
  const original = state().session;
  assert.throws(() => request(key), /different/);
  assert.throws(() => request("not a session"), /owner/);
  const denied = request(other);
  assert.throws(() => act(other, "accept", denied), /cannot/);
  assert.throws(() => act(third, "cancel", denied), /cannot/);
  act(key, "deny", denied);
  const cancelled = request(other);
  act(other, "cancel", cancelled);
  assert.throws(() => act(key, "accept", cancelled), /expired or resolved/);
  assert.equal(state().session, original);
  const expired = request(third);
  now += 60001;
  assert.throws(() => act(key, "accept", expired), /expired/);
  assert.deepEqual(
    state().transfers.map((r) => r.status),
    ["Expired", "Cancelled", "Denied"],
  );
  const winner = request(other),
    loser = request(third);
  assert.equal(state().session, original);
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].signal.aborted);
  assert.equal(queue.inspect(key, first).status, "running");
  act(key, "accept", winner);
  assert.throws(() => act(key, "accept", loser, original), /changed/);
  assert.throws(() => act(third, "recover", loser), /resolved/);
  assert.ok(calls[0].signal.aborted);
  assert.ok(state(other).mine);
  assert.equal(state().transfers[0].status, "Superseded");
  assert.equal(state().transfers[1].successor, state().session);
  assert.throws(() => queue.inspect(key, first), /unavailable/);
  assert.throws(() => queue.inspect(third, first), /unavailable/);
  assert.throws(
    () => queue.inspect(other, { ...first, ...old }, true),
    /unavailable/,
  );
  assert.equal(queue.acknowledge(old, "stale").accepted, false);
  calls[0].resolve({ reply: "stale" });
  await until(() => calls.length === 2);
  assert.deepEqual(queue.reservations(), [1]);
  assert.equal(queue.inspect(other, first).status, "running");
  calls[1].resolve({ reply: "new" });
  await until(() => state().state === "Released");
  assert.equal(queue.inspect(other, first).reply, "new");
  queue.submit(key, second);
  await until(() => calls.length === 3);
  const lost = request(other);
  const disconnected = state().session;
  const initiated = now;
  assert.throws(() => act(third, "recover", lost), /cannot decide/);
  assert.throws(() => act(other, "recover", lost), /Wait/);
  now += 30001;
  act(other, "recover", lost);
  assert.ok(calls[2].signal.aborted);
  assert.deepEqual(queue.reservations(), []);
  assert.equal(state().transfers[0].status, "Recovered");
  queue.submit(key, { ...first, requestId: randomUUID() });
  await until(() => calls.length === 4);
  request(other);
  calls[3].reject(Error("disconnected"));
  await until(() => state().state === "Released");
  queue.close();
  queue = f.restart();
  assert.deepEqual(
    state()
      .transfers.slice(0, 2)
      .map((r) => r.status),
    ["Ended", "Recovered"],
  );
  assert.equal(calls.length, 4);
  store.logout(key);
  store.logout(other);
  const history = queue.holders(store.session(third), third)[1];
  assert.equal(history.session, undefined);
  assert.equal(history.transfers[1].status, "Recovered");
  const label = (key) => digest("handoff/" + digest(key)).slice(0, 10);
  for (const [id, session, status] of [
    [cancelled, original, "Cancelled"],
    [lost, disconnected, "Recovered"],
  ]) {
    const row = history.transfers.find(r => r.id === id);
    assert.equal(row.status, status);
    assert.equal(row.session, session);
    assert.equal(row.holder, label(key));
    assert.equal(row.requester, label(other));
    assert.equal(row.mine, false);
    assert.equal(row.successor, null);
    assert.equal(row.resolved - row.created, id === lost ? 30001 : 0);
    if (id === lost) assert.equal(row.created, initiated);
    for (const secret of [key, other, third]) assert.ok(!JSON.stringify(row).includes(secret));
  }
});

test("Run shows a pending handoff and only the accepting browser's recipient receives the reply", async (t) => {
  const native = Boolean(process.env.VERITAS_TEST_NATIVE);
  const { server, calls, release } = await fixture(t);
  const browser = await browserFor(t);
  const a = await browser.newPage({ viewport: { width: 1440, height: 900 } }),
    b = await browser.newPage({ viewport: { width: 320, height: 900 } });
  for (const p of [a, b]) p.setDefaultTimeout(6000);
  await signup(a, server.url);
  await a.keyboard.press("n");
  await a.fill(".screen [name=title]", "Review the announcement");
  await a.click(".screen button.primary");
  const press = (p, action) => p.press('[data-a="' + action + '"]', "Enter");
  await press(a, "taskSections");
  await press(a, "section:Run");
  await press(a, "askTask");
  await a.selectOption(".agent-choice", "My harness");
  const message = "hold transfer";
  await a.fill(".chat-panel textarea", message);
  await reviewMessage(a, message);
  const launch = a.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/agent/launch",
  );
  await a.press(".chat-panel textarea", "Enter");
  const started = await launch;
  const admitted = await started.json();
  assert.equal(started.status(), 200, admitted.error);
  const { requestId } = started.request().postDataJSON();
  const { queueId, attemptId, threadId } = admitted;
  const ticket = { requestId, queueId, attemptId, threadId };
  await until(() => calls.length === 1);
  await press(a, "chatClose");
  await b.goto(server.url);
  await submitLogin(b, credentials.username);
  await b.evaluate(() => {
    openTask(1);
    switchSection("Run");
  });
  await synced(b);
  const desktop = a.viewportSize();
  const phone = b.viewportSize();
  const checkRequester = async () => {
    const panel = b.locator("vk-transfer");
    await panel.getByText(
      native
        ? "If accepted, this browser will control the existing request. No message will be sent again."
        : "Acceptance restarts the saved message in this browser with the same agent.",
      { exact: true },
    ).waitFor();
    await panel.getByRole("button", { name: "Request control", exact: true }).waitFor();
  };
  await checkRequester();
  await b.setViewportSize(desktop);
  await checkRequester();
  await b.setViewportSize(phone);
  const decide = (p, kind) => p.press("[data-transfer=" + kind + "]", "Enter");
  await decide(b, "request");
  await a.waitForSelector("[data-transfer=accept]");
  await b.waitForSelector("[data-transfer=cancel]");
  const checkHolder = async () => {
    const panel = a.locator("vk-transfer");
    await panel.getByText(
      native
        ? "The other browser will control this request. The message stays with the same agent and will not be sent again."
        : "Accepting stops this attempt and resends its saved message to My harness. The provider may still process the original message.",
      { exact: true },
    ).waitFor();
    const accept = panel.getByRole("button", {
      name: native ? "Transfer control" : "Accept and restart",
      exact: true,
    });
    await accept.waitFor();
    assert.ok(await accept.isEnabled());
  };
  await checkHolder();
  await a.setViewportSize(phone);
  await checkHolder();
  await a.setViewportSize(desktop);
  const before = await a.evaluate(() => session.version);
  for (const p of [a, b]) {
    if (p === b) {
      await a.focus("[data-transfer=accept]");
      await p.evaluate(() => action("theme"));
      await synced(p);
    }
    assert.equal(await p.evaluate(() => isDark(db)), p === b);
    const panel = p.locator("vk-transfer");
    assert.match(await panel.innerText(), /Current holder[\s\S]*Pending/);
    if (p === b) await panel.getByRole("button", { name: "Cancel request", exact: true }).waitFor();
    await p.evaluate(
      await readFile("node_modules/axe-core/axe.min.js", "utf8"),
    );
    assert.deepEqual(
      await p.evaluate(async () =>
        (
          await axe.run(document.querySelector("vk-transfer"), {
            runOnly: {
              type: "tag",
              values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"],
            },
          })
        ).violations.map((v) => v.id),
      ),
      [],
    );
    assert.equal(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    if (process.env.HANDOFF_DIR) {
      await mkdir(process.env.HANDOFF_DIR, { recursive: true });
      await panel.scrollIntoViewIfNeeded();
      await p.screenshot({
        path: join(process.env.HANDOFF_DIR, p.viewportSize().width + ".png"),
      });
    }
  }
  assert.equal(calls.length, 1);
  await b.click(".chat-launch");
  await b
    .locator(".turn-status")
    .filter({ hasText: "Another browser" })
    .waitFor();
  await press(b, "chatClose");
  // The requesting browser's preference save can replace the holder's drawer.
  await a.evaluate(() => syncWorkspace());
  assert.ok(await a.evaluate(() => session.version) > before);
  assert.equal(await a.evaluate(() => document.activeElement.dataset.transfer), "accept");
  // A different request in that slot must never inherit the decision.
  assert.equal(await a.evaluate(() => {
    const panel = document.querySelector("vk-transfer");
    const row = session.holders[panel.dataset.task].transfers.find(r => r.status === "Pending");
    const id = row.id;
    row.id = "replacement";
    panel.draw();
    const neutral = document.activeElement === panel.firstElementChild;
    row.id = id;
    panel.draw();
    return neutral;
  }), true);
  await a.focus("[data-transfer=accept]");
  await a.keyboard.press("Enter");
  if (!native) await until(() => calls.length === 2);
  await b.locator("vk-transfer").filter({ hasText: "This browser" }).waitFor();
  await b.press("vk-transfer summary", "Enter");
  assert.match(await b.innerText("vk-transfer"), /Accepted/);
  await b.click(".chat-launch");
  release(message);
  await b
    .locator(".chat-panel")
    .getByText("reply hold transfer", { exact: true })
    .waitFor();
  await synced(b);
  const receipt = await b.evaluate(() => api("agent/attempts", { task: 1 }));
  assert.equal(receipt.reply, "reply hold transfer");
  assert.equal(await a.evaluate(async (ticket) => {
    try {
      await api("agent/status", ticket);
    } catch (error) {
      return error.status;
    }
  }, ticket), 404);
  assert.deepEqual(calls, native ? [message] : [message, message]);
});

test("Attempt inspection isolates queued, resumed, cancelled and blocked work by session and task", async (t) => {
  const {
    queue,
    first,
    second,
    later,
    owner,
    key,
    other,
    calls,
    save,
    tasks,
    store,
  } = await reservation(t);
  const get = (ref) => queue.attempts(key, owner(), 1, ref);
  save({ tasks: [{ ...tasks[0], block: "Need specs" }, tasks[1]] });
  assert.throws(() => queue.submit(key, first), /restrictions/);
  save({ tasks });
  queue.submit(key, later);
  await until(() => calls.length === 1);
  const ticket = queue.submit(key, first);
  assert.equal(get().current.status, "queued");
  queue.inspect(key, { ...first, ...ticket }, true);
  assert.equal(get().current.status, "cancelled");
  calls[0].resolve({ reply: "unrelated" });
  await until(() => queue.inspect(key, later).status === "completed");
  queue.submit(key, second);
  await until(() => calls.length === 2);
  const ref = get().current.ref;
  assert.equal(get().current.status, "running");
  calls[1].resolve({ reply: "first answer" });
  await until(() => get().reply === "first answer");
  queue.submit(key, { ...second, requestId: randomUUID(), mode: "resume" });
  await until(() => calls.length === 3);
  assert.equal(get().current.mode, "resume");
  assert.equal(get().reply, undefined);
  calls[2].resolve({ reply: "new answer" });
  await until(() => get().reply === "new answer");
  assert.equal(get(ref).reply, "first answer");
  assert.equal(get("wrong").current, undefined);
  assert.deepEqual(
    queue.attempts(other, store.session(other), 1, ref).items,
    [],
  );
  assert.equal(get().items.length, 3);
  save({ chats: [] });
  assert.equal(get(ref).reply, undefined);
});

for (const width of [320, 1440])
  test(
    "Run preview and private checks stay separate at " + width,
    async (t) => {
      const { server, calls } = await fixture(t);
      const browser = await browserFor(t);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(5500);
      page.on("pageerror", (e) => console.error(e.message));
      await signup(page, server.url);
      if (width === 320) await page.evaluate(() => action("theme"));
      const press = async (selector) => {
        await page.locator(selector).first().press("Enter");
        await synced(page);
      };
      const act = (a) => press('[data-a^="' + a + '"]:visible');
      await page.keyboard.press("n");
      await page.fill(".screen [name=title]", "Publish the schedule");
      await press(".screen .primary");
      await act("taskSections");
      await act("section:Goals");
      for (const [kind, title] of [
        ["create", "Share the schedule"],
        ["add", "Confirm Friday"],
      ]) {
        await act("goal:" + kind);
        await page.fill(".task-editor [name=title]", title);
        await press(".task-editor .primary");
      }
      await act("taskSections");
      await act("section:Run");
      assert.match(
        await page.innerText("[data-preview]"),
        /No worktree access/,
      );
      for (const message of ["initial", "updated"]) {
        await act("askTask");
        await page.selectOption(".agent-choice", "My harness");
        await page.fill(".chat-panel textarea", message);
        await reviewMessage(page, message);
        assert.equal(calls.length, message === "initial" ? 0 : 1);
        await page.press(".chat-panel textarea", "Enter");
        await until(() => calls.at(-1) === message);
        await page
          .locator(".chat-panel")
          .getByText("reply " + message, { exact: true })
          .waitFor();
        await act("chatClose");
        await page
          .locator("vk-attempts")
          .getByText("Completed", { exact: true })
          .waitFor();
      }
      assert.equal(await page.evaluate(()=>task().agentNotices),undefined);
      await press("vk-attempts .project-guide summary");
      await press("vk-attempts [data-share-status]");
      await page.getByText('Agent status added to task history.',{exact:true}).waitFor();
      assert.deepEqual(await page.evaluate(()=>task().agentNotices.map(n=>n.status)),['completed']);
      assert.equal(await page.locator('vk-attempts [data-share-status]').count(),0);
      await press("vk-attempts [data-view]");
      await page.waitForSelector(".private-reply");
      assert.equal(await page.innerText(".private-reply"), "reply updated");
      const choose = async (index) => {
        await page.selectOption("[data-run]", { index });
        await page.waitForSelector(".private-reply");
      };
      await choose(1);
      assert.equal(await page.innerText(".private-reply"), "reply initial");
      await press("[data-record]");
      await page.selectOption(".screen [name=outcome]", "Passed");
      await page.fill(
        ".screen [name=note]",
        "Confirmed against the posted date.",
      );
      await press(".screen .primary");
      await page
        .locator("vk-attempts")
        .getByText(/Verified/)
        .waitFor();
      await choose(0);
      const incompleteAttempts = await page.innerText("vk-attempts");
      assert.doesNotMatch(incompleteAttempts, /Verified|reply initial/);
      assert.match(incompleteAttempts, /Incomplete/);
      for (const outcome of ["Failed", "Cancelled"]) {
        await press("[data-record]");
        await page.selectOption(".screen [name=outcome]", outcome);
        await page.fill(
          ".screen [name=note]",
          outcome + " on updated schedule",
        );
        await press(".screen .primary");
        await page
          .locator("vk-attempts .note p")
          .filter({ hasText: outcome })
          .first()
          .waitFor();
        assert.doesNotMatch(
          await page.innerText("vk-attempts"),
          /Verified|reply initial/,
        );
        await choose(1);
        const supersededAttempts = await page.innerText("vk-attempts");
        assert.match(supersededAttempts, /Superseded/);
        assert.doesNotMatch(
          supersededAttempts,
          /Cancelled|Failed|reply updated/,
        );
        await choose(0);
      }
      await choose(1);
      assert.match(await page.innerText("vk-attempts"), /Superseded/);
      await choose(0);
      await act("section:Plan");
      await act("fieldHistory");
      await page.locator(".history-list .trace-link").last().press("Enter");
      await page.waitForSelector("[data-result]:focus");
      await page.waitForSelector(".private-reply");
      assert.equal(await page.innerText(".private-reply"), "reply initial");
      assert.match(await page.innerText("vk-attempts"), /Superseded/);
      assert.equal(calls.length, 2);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (process.env.RUN_DIR) {
        await mkdir(process.env.RUN_DIR, { recursive: true });
        await page.locator("vk-attempts").scrollIntoViewIfNeeded();
        await page.screenshot({
          path: join(process.env.RUN_DIR, width + ".png"),
        });
      }
      await page.evaluate(() => go('settings', 3));
      await press('[data-a=automationEditor]');
      await page.selectOption('[data-trigger]', 'agent');
      await page.selectOption('[data-source] select', {index:1});
      const click = name => page.getByRole('button', {name, exact:true}).first().press('Enter');
      await click('Use task inputs');
      assert.equal(await page.isChecked('[data-ready]'),true);
      await click('Preview workflow');
      await click('Use example reply');
      await click('Simulate approval');
      await click('Run from VK-1');
      await click('Check open items');
      await click('Approve local step');
      await page.getByText('Local result · No open checklist items').waitFor();
      assert.doesNotMatch(await page.innerText('[data-exercise]'),/reply updated|reply initial/);
      assert.equal(calls.length,2);
    },
  );

test("Owner control holds launches, approves once, cancels running work and retains the monthly cap", async (t) => {
  const { server, calls } = await fixture(t);
  const post = await connect(server, "setup");
  const read = () => post("agent/controls", { action: "read" });
  const { code } = await post("invite", { label: "QA" });
  const account = { ...credentials, name: "QA", username: "qauser" };
  const colleague = await connect(server, "join", { ...account, code });
  const database = await boardAccounts(t, server);
  const actor = await database.auth("login", credentials);
  const id = (await database.read(actor)).accounts[1].id;
  const input = turn("hold review");
  const policy = await post("agent/controls", {
    action: "configure",
    revision: 0,
    approve: true,
    limit: 1,
    hard: true,
    profiles: { "My harness": "Use plain language" },
  });
  assert.equal(policy.used, 0);
  if (process.env.VERITAS_TEST_NATIVE) await post("agent/launch", input, 409);
  const job = await post("agent/launch", await reviewedLaunch(post, input), 201);
  assert.equal((await read()).waiting[0].preview, "hold review");
  assert.equal(calls.length, 0);
  const approve = { action: "approve", attempt: job.attemptId };
  await colleague("agent/controls", approve, 403);
  for (const role of ["reviewer", "admin", "viewer"]) {
    await database.admin(actor, "role", { id, role });
    const user = await connect(server, "login", account);
    await user("agent/controls", approve, 403);
    await user("agent/controls", { action: "pause" }, 403);
    await user("agent/launch", turn("not authorized"), 403);
  }
  assert.equal(calls.length, 0);
  assert.equal((await read()).waiting[0].approved, false);
  const otherSession = await connect(server, "login");
  await otherSession("agent/controls", approve, 409);
  await post("agent/controls", approve);
  await until(() => calls.length === 1);
  await post("agent/controls", approve, 409);
  assert.deepEqual(calls, ["hold review"]);
  const paused = await post("agent/controls", { action: "pause" });
  assert.equal(paused.history[0].status, "cancelled");
  await post("agent/launch", turn("not allowed"), 409);
  await post("agent/controls", { action: "resume", revision: paused.revision });
  await post("agent/launch", await reviewedLaunch(post, turn("over budget")), 429);
  assert.equal((await read()).used, 1);
});

test("Local owner can set a profile and review held runs from Home", async (t) => {
  const { server, calls } = await fixture(t);
  const browser = await browserFor(t);
  const page = await browser.newPage();
  await signup(page, server.url);
  await page.evaluate(() => go("settings", 3));
  const controls = page.locator("vk-oversight");
  await controls.locator("summary").first().click();
  await controls.locator("textarea").first().fill("Use plain language");
  const picker = controls.getByLabel("Copy SOP instructions").first();
  await picker.selectOption({ index: 1 });
  await controls.getByRole("button", { name: "Add instructions" }).press("Enter");
  const saved = await controls.locator("textarea").first().inputValue();
  assert.match(saved, /^Use plain language\nSOP 1 · Version 1/);
  await controls.locator("[name=approve]").check();
  await controls.locator("[name=limit]").fill("2");
  await controls.locator("button.primary").click();
  await page.waitForFunction(() =>
    document.querySelector("vk-oversight")?.innerText.includes("0 of 2"),
  );
  const readProfile = () => page.evaluate(async () =>
    (await api("agent/controls", { action: "read" })).profiles[session.engines[0]]);
  assert.equal(await readProfile(), saved);
  await page.evaluate(() => {
    saveLibraryDefaults();
    db.sops[0].steps = ["A separate local change"];
  });
  assert.equal(await readProfile(), saved);
  await page.evaluate(
    async ({ input, native }) => {
      if (native) {
        const preview = await api("agent/controls", { action: "preview", engine: input.engine });
        input.previewRevision = preview.revision;
        input.providerRevision = preview.providerRevision;
      }
      return api("agent/launch", input);
    },
    { input: turn("await my review"), native: Boolean(process.env.VERITAS_TEST_NATIVE) },
  );
  await page.evaluate(() => go("mine", 3));
  await page
    .getByText("1 awaiting approval", { exact: false })
    .first()
    .waitFor();
  await page.getByText("Manage agents", { exact: true }).click();
  await controls.getByText(/Needs approval/).click();
  assert.deepEqual(calls, []);
  await controls.getByText("Approve run", { exact: true }).click();
  await until(() => calls.length === 1);
  assert.deepEqual(calls, ["await my review"]);
});

test("Run with no configured provider remains read only for a viewer", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const owner = await browser.newPage();
  await signup(owner, server.url);
  await owner.keyboard.press("n");
  await owner.fill(".screen [name=title]", "Validate release packaging");
  await owner.click(".screen button.primary");
  await synced(owner);
  const run = async (page) => {
    await page.press("[data-a=taskSections]", "Enter");
    await page.press('[data-a="section:Run"]', "Enter");
    return page.innerText("[data-preview]");
  };
  assert.match(await run(owner), /No agent connected/);
  const code = await owner.evaluate(
    async () => (await api("invite", { label: "Observer" })).code,
  );
  const page = await browser.newPage();
  page.setDefaultTimeout(5500);
  await page.goto(server.url);
  await page.click("[data-mode=join]");
  for (const [key, value] of Object.entries({
    code,
    name: "Observer",
    username: "observer",
    password: credentials.password,
    confirm: credentials.password,
  }))
    await page.fill("[name=" + key + "]", value);
  await page.click(".primary");
  await saveKey(page);
  await page.waitForSelector("header");
  const id = await page.evaluate(() => db.accounts[me].id);
  await owner.evaluate((id) => api("role", { id, role: "viewer" }), id);
  await page.reload();
  await page.waitForFunction(
    () => typeof viewer === "function" && db?.accounts?.length && viewer(),
  );
  await page
    .getByText("Validate release packaging", { exact: true })
    .first()
    .click();
  assert.match(await run(page), /View only/);
  assert.equal(
    await page.locator("[data-preview] button, vk-attempts button").count(),
    0,
  );
});

test("Lost agent admission and replayed result saves produce one turn and one task change", async t => {
  const {server, calls} = await fixture(t);
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await signup(page, server.url);
  await page.keyboard.press("n");
  await page.fill(".screen [name=title]", "Summarize the release");
  await page.click(".screen button.primary");
  await synced(page);
  const task = await page.evaluate(() => id);
  let launches = 0;
  await page.route("**/api/agent/launch", async route => {
    launches++;
    const accepted = await route.fetch();
    assert.ok(accepted.ok());
    await route.abort();
  });
  await page.click(".chat-launch");
  await page.selectOption(".agent-choice", "My harness");
  await page.fill(".chat-panel textarea", "Summarize changes");
  await reviewMessage(page, "Summarize changes");
  await page.press(".chat-panel textarea", "Enter");
  await page.getByText("reply Summarize changes", {exact:true}).waitFor();
  await synced(page);
  assert.equal(launches, 1);
  assert.deepEqual(calls, ["Summarize changes"]);
  const result = await page.evaluate(async task => {
    const state = await api("state");
    const data = {...state.shared,...state.prefs};
    const replies = data.chats.flatMap(c => c.messages).filter(m => m.role === "assistant");
    const current = data.tasks.find(t => t.id === task);
    current.output = replies.at(-1).body;
    const request = {workspace:state.workspace, version:state.version, revision:state.revision,
      mutation:crypto.randomUUID(), name:state.accounts[state.slot].name, data};
    const before = await api("history", {task});
    const receipt = await api("save", request);
    const repeated = await api("save", request);
    current.output = "Other result";
    const conflict = await api("save", request).then(() => 200, e => e.status);
    const after = await api("history", {task});
    return {receipt,repeated,conflict,turns:replies.length,attempt:replies.at(-1).attemptId,
      revisions:after.revision-before.revision,entries:after.rows.length-before.rows.length};
  },task);
  assert.equal(result.turns, 1);
  assert.ok(result.attempt);
  assert.deepEqual(result.receipt, result.repeated);
  assert.equal(result.conflict, 409);
  assert.equal(result.revisions, 1);
  assert.equal(result.entries, 1);
});

test("Home links a running task across projects and agrees with handoff and each Dashboard", async (t) => {
  const { server, calls, release } = await fixture(t);
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await signup(page, server.url);
  await page.evaluate(() => {
    db.projects.push("Launch");
    const offset = (days) => {
      const date = new Date();
      date.setDate(date.getDate() + days);
      return homeDate(date);
    };
    const add = (id, title, p, fields) => db.tasks.push({
      id, title, p, desc: "", owner: me, reviewer: -1, type: 0,
      minutes: 0, bin: "", s: 0, checks: [], date: "", events: [],
      output: "", ...fields,
    });
    add(1, "Fix signup", 0, { block: "Waiting for logs", date: offset(-1) });
    add(2, "Check mobile layout", 1, { s: 1, date: offset(1) });
    add(3, "Review launch page", 1, { s: 2 });
    add(4, "Previous campaign", 1, { bin: "archive", date: offset(-2) });
    commit();
  });
  await synced(page);
  await page.evaluate(async () => {
    await switchProject(1);
    openTask(2);
  });
  await page.click(".chat-launch");
  await page.selectOption(".agent-choice", "My harness");
  await page.fill("[name=text]", "hold mobile");
  await reviewMessage(page, "hold mobile");
  await page.press("[name=text]", "Enter");
  await until(() => calls.includes("hold mobile"));
  await page.evaluate(() => go("mine", 3));
  const agents = page.locator("vk-home-agents");
  const link = agents.locator('[data-a="open:2"]');
  await link.waitFor();
  assert.match(await agents.innerText(), /My harness running/);
  const rows = await page.evaluate(() => [...attentionGroups(db)].flatMap(
    ([name, tasks]) => tasks.map(({ task }) => [name, task.id]),
  ));
  assert.deepEqual(rows, [["Needs attention", 1], ["Needs attention", 3], ["Upcoming", 2]]);
  const summary = await page.evaluate(async () => (await shiftSummary(0, Date.now())).text);
  assert.equal(await page.locator('section > [data-a="open:1"] time.danger').count(), 1);
  assert.equal(summary.match(/Overdue · /g)?.length, 1);
  assert.equal(summary.match(/Due · /g)?.length, 1);
  assert.match(summary, /Outstanding decisions \(2\)/);
  assert.match(summary, /Active work \(1\)/);
  assert.doesNotMatch(summary, /Previous campaign/);
  for (const title of ["Fix signup", "Check mobile layout", "Review launch page"])
    assert.equal(summary.split(title).length, 2);
  await link.press("Enter");
  await page.waitForFunction(() => page === "task" && task().id === 2 && p === 1);
  release("hold mobile");
  await page.evaluate(() => go("project", 4));
  const dashboard = page.locator(".dashboard");
  assert.equal(await dashboard.evaluate(el => {
    const summary = el.previousElementSibling;
    return summary.matches(".project-summary") &&
      el.getBoundingClientRect().top - summary.getBoundingClientRect().bottom >= 24;
  }), true);
  const launchProgress = await dashboard.innerText();
  assert.match(launchProgress, /0 of 2 done/);
  assert.match(launchProgress, /Review launch page/);
  assert.doesNotMatch(launchProgress, /Fix signup|Previous campaign/);
  await page.evaluate(() => switchProject(0));
  await page.evaluate(() => go("project", 4));
  const signupProgress = await dashboard.innerText();
  assert.match(signupProgress, /0 of 1 done/);
  assert.match(signupProgress, /Fix signup/);
  assert.doesNotMatch(signupProgress, /Review launch page/);
  await page.evaluate(() => go("mine", 3));
  await page.waitForFunction(async () => {
    const controls = await api("agent/controls", { action: "read" });
    return !controls.history.some((row) => row.status === "running");
  });
  await agents.evaluate((el) => el.load());
  await link.waitFor({ state: "detached" });
});

test("Retired task-only completions cannot change a newer attempt", async (t) => {
  const { server, calls, release } = await fixture(t);
  const post = await connect(server, "setup");
  const db = await boardAccounts(t, server);
  const owner = await db.auth("login", credentials);
  const state = await db.read(owner);
  const first = { ...turn("hold older"), task: 1 };
  const task = {
    id: 1, p: 0, title: "Verify order pagination", s: 0, minutes: 0,
    checks: [], owner: 0, reviewer: -1, date: "", type: 0, bin: "", events: [],
  };
  await db.write(owner, {
    name: state.accounts[state.slot].name, workspace: state.workspace, revision: state.revision, version: state.version,
    data: { ...state.prefs, ...state.shared, projects: ["Orders"], types: ["Task"],
      tasks: [task], messages: [], templates: [],
      chats: [{ id: first.threadId, title: "Orders", project: 0, task: 1, messages: [] }] },
  });
  const original = (await db.read(owner)).shared;
  const old = { ...first, ...await post("agent/launch", await reviewedLaunch(post, first)) };
  await until(() => calls.length === 1);
  await post("agent/cancel", old);
  const next = { ...turn("hold newer"), task: 1, threadId: first.threadId };
  const current = await post("agent/launch", await reviewedLaunch(post, next));
  const ticket = { ...next, ...current };
  await until(() => calls.length === 2);
  const running = await post("agent/status", ticket);
  assert.equal(running.status, "running");
  const path = "automation/1/complete";
  for (const status of ["complete", "complete", "failed"]) {
    const response = await post(path, { result: "late", status }, 410);
    assert.match(response.error, /Do not retry.*agent\/status/);
    assert.deepEqual(await post("agent/status", ticket), running);
  }
  release("hold newer");
  await until(async () => (await post("agent/status", ticket)).status === "completed");
  const completed = await post("agent/status", ticket);
  assert.equal(completed.reply, "reply hold newer");
  await post(path, { result: "duplicate", status: "complete" }, 410);
  assert.deepEqual(await post("agent/status", ticket), completed);
  assert.equal((await post("agent/status", old)).status, "cancelled");
  assert.deepEqual((await db.read(owner)).shared, original);
  assert.deepEqual(calls, ["hold older", "hold newer"]);
});

test("vk keeps queued ownership for all five modes through restart", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const { server, calls, release } = await fixture(t);
  const post = await connect(server, "setup");
  const env = {
    PATH: process.env.PATH,
    PORT: new URL(server.url).port,
    VERITAS_LINK_SESSION: join(server.dir, "cli-session"),
  };
  function vk(args, input) {
    const native = process.env.VERITAS_TEST_CLI;
    const result = spawnSync(native || process.execPath, native ? args : ["vk.js", ...args], {
      env, input, encoding: "utf8", timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  vk(["login", credentials.username], credentials.password);
  const api = (operation, data) =>
    JSON.parse(vk(["api", "agent/" + operation, "--stdin"], JSON.stringify(data)));
  await post("agent/launch", turn("hold the queue"));
  await until(() => calls.length === 1);
  const modes = ["start", "follow-up", "resume", "fork", "acp"];
  const tickets = modes.map((mode) => {
    const request = turn("hold " + mode, mode);
    const reply = api("launch", request);
    assert.equal(reply.status, "queued");
    assert.ok(reply.queueId && reply.attemptId && reply.retryAfterMs);
    assert.equal(reply.mode, mode);
    assert.equal(reply.threadId, request.threadId);
    assert.equal(reply.reply, undefined);
    assert.deepEqual(api("launch", request), reply);
    return { ...request, ...reply };
  });
  const cancel = turn("cancelled ACP", "acp");
  const ticket = { ...cancel, ...api("launch", cancel) };
  assert.equal(api("cancel", ticket).status, "cancelled");
  assert.deepEqual(calls, ["hold the queue"]);
  await server.restart();
  assert.equal(new Set(tickets.map((t) => t.queueId)).size, modes.length);
  assert.equal(new Set(tickets.map((t) => t.attemptId)).size, modes.length);
  for (const [index, pending] of tickets.entries()) {
    const label = "hold " + pending.mode;
    await until(() => calls.includes(label));
    const running = api("status", pending);
    assert.equal(running.status, "running");
    assert.equal(running.revision, pending.revision + 1);
    for (const field of ["queueId", "attemptId", "threadId", "agent", "mode"])
      assert.equal(running[field], pending[field]);
    assert.equal(running.reply, undefined);
    assert.equal(running.retryAfterMs, undefined);
    assert.equal(calls.length, index + 2);
    if (tickets[index + 1])
      assert.equal(api("status", tickets[index + 1]).status, "queued");
    release(label);
    // Keep the mock server's event loop free between CLI polls.
    let result;
    await until(async () => {
      result = api("status", pending);
      return result.status === "completed";
    });
    assert.equal(result.queueId, pending.queueId);
    assert.equal(result.attemptId, pending.attemptId);
    assert.equal(result.reply, "reply " + label);
  }
  assert.equal(api("status", ticket).status, "cancelled");
  assert.deepEqual(calls, ["hold the queue", ...modes.map((mode) => "hold " + mode)]);
});

test("Share one verified agent failure without disclosing private messages or granting approval", async t => {
  const dir = await mkdtemp(join(tmpdir(), "veritas-notice-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = storage(dir);
  t.after(() => db.close());
  const {key} = await db.auth("setup", credentials);
  const state = () => db.read(db.session(key));
  const submit = (version,data,mutation,queue) => {
    const user=db.session(key);
    return db.write(user,{ ...version,data,name:user.name,mutation },false,false,[],queue);
  };
  const initial=state();
  const data={ ...initial.prefs, projects:["First","Second"], types:["Content"], messages:[],templates:[],
    tasks:[{id:1,p:0,title:"Review",owner:0,reviewer:-1,s:0,type:0,minutes:0,date:"",bin:"",checks:[],events:[]}]};
  submit(initial,data,randomUUID());
  const ref=digest(randomUUID());
  const queue={ attemptStatus:(task,id)=>task===1&&ref===id?"failed":undefined };
  const notice={ref,project:0,status:"completed"};
  data.tasks[0].agentNotices=[notice];
  const changed=state(), mutation=randomUUID();
  const save=()=>submit(changed,data,mutation,queue);
  assert.throws(save,/selected agent session/);
  notice.status="failed";
  assert.throws(()=>submit(changed,data,mutation),/selected agent session/);
  data.tasks[0].p=notice.project=1;
  assert.throws(save,/selected agent session/);
  data.tasks[0].p=notice.project=0;
  const receipt=save();
  assert.deepEqual(save(),receipt);
  const latest=state();
  assert.equal(latest.shared.tasks[0].s,0);
  const history=db.history({task:1}).rows;
  assert.deepEqual(history[0].delta,{agentStatus:[null,"failed"]});
  assert.ok(!JSON.stringify(history).includes(ref));
  for(const values of [[],[notice,notice],[{...notice,status:"completed"}]]){
    data.tasks[0].agentNotices=values;
    assert.throws(()=>submit(latest,data,randomUUID(),queue),/selected agent session/);
  }
});

test("Home agent polling preserves the idle deadline while owner actions renew it", async (t) => {
  const { server } = await fixture(t);
  const post = await connect(server, "setup");
  const native = process.env.VERITAS_TEST_NATIVE;
  const table = "sessions";
  const db = new DatabaseSync(join(server.dir, native ? "veritas-rust.sqlite" : "veritas.sqlite"));
  t.after(() => db.close());
  const deadline = Date.now() + 60_000;
  db.prepare(`UPDATE ${table} SET idle=?`).run(deadline);
  const idle = () => db.prepare(`SELECT idle FROM ${table}`).get().idle;
  await post("agent/controls", { action: "read" });
  assert.equal(idle(), deadline);
  await post("agent/controls", { action: "pause" });
  assert.ok(idle() > deadline);
});
