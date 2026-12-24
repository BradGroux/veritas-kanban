import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { backupWorkspace, restoreWorkspace, storage } from "../store.js";
import {
  legacyRoomReads,
  start,
  launch,
  synced,
  credentials,
} from "./support.js";

async function fixture(t) {
  const server = await start();
  t.after(() => server.close());
  const db = storage(server.dir);
  t.after(() => db.close());
  const owner = await db.auth("setup", credentials);
  const user = () => db.session(owner.key);
  const { code } = db.admin(user(), "invite", { label: "Reader" });
  const member = await db.auth("join", {
    ...credentials,
    username: "reader",
    name: "Eli Park",
    code,
  });
  const data = {
    projects: ["One", "Two"],
    types: ["Work"],
    messages: [],
    templates: [],
    tasks: [1, 2].map((id) => ({
      id,
      p: id - 1,
      title: "Task " + id,
      owner: -1,
      reviewer: -1,
      minutes: 0,
      s: 0,
      type: 0,
      checks: [],
      events: [],
      bin: "",
      date: "",
    })),
  };
  function save() {
    const state = db.read(user());
    db.write(user(), {
      ...state,
      name: credentials.name,
      data: { ...state.prefs, ...data },
    });
  }
  save();
  const call = async (auth, body, status = 200) => {
    const res = await fetch(server.url + "/api/room", {
      method: "POST",
      headers: {
        origin: server.url,
        "content-type": "application/json",
        "x-veritas-user": auth.actor,
        cookie: "vk7=" + auth.key,
      },
      body: JSON.stringify({ workspace: db.workspace, ...body }),
    });
    const result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result));
    return result;
  };
  return { owner, member, user, db, data, save, call, server };
}
const message = (project, body, task = null) => ({
  project,
  body,
  task,
  action: "send",
  request: crypto.randomUUID(),
});
const list = (project) => ({ action: "list", project });
const summary = { action: "summary" };
test("Room access, task links, concurrent retries, project isolation and per-account read markers", async (t) => {
  const { user, owner, member, db, call, data, save } = await fixture(t);
  const request = message(0, "Launch", 1);
  await call({ actor: "", key: "" }, list(0), 401);
  for (const action of [list(0), summary, request])
    await call(owner, { ...action, workspace: crypto.randomUUID() }, 404);
  await call(owner, message(1, "cross project", 1), 404);
  await call(owner, { ...request, actor: member.actor }, 400);
  await call(owner, message(-1, "workspace", 1), 404);
  const [first, retry] = await Promise.all([
    call(owner, request),
    call(owner, request),
  ]);
  assert.deepEqual(first, retry);
  await call(owner, { ...request, body: "changed" }, 409);
  const second = await call(owner, message(1, "Other room", 2));
  await call(member, message(-1, "Workspace"));
  assert.deepEqual((await call(member, summary)).unread, { 0: 1, 1: 1 });
  assert.deepEqual((await call(owner, summary)).unread, { "-1": 1 });
  await call(member, { action: "read", project: 0, seq: second.seq }, 404);
  await call(member, { action: "read", project: 0, seq: first.seq });
  assert.deepEqual((await call(member, summary)).unread, { 1: 1 });
  data.tasks[0].title = "Updated";
  save();
  const [row] = (await call(member, list(0))).messages;
  assert.equal(row.actor, owner.actor);
  assert.equal(row.request, undefined);
  assert.equal(row.task.title, "Updated");
  data.tasks[0].bin = "archive";
  data.archived = [1];
  save();
  assert.equal((await call(member, list(0))).messages[0].task, null);
  assert.deepEqual((await call(member, summary)).unread, {});
  await call(member, list(1), 404);
  await call(member, message(1, "no"), 404);
  data.archived = [];
  save();
  db.admin(user(), "role", { id: member.actor, role: "reviewer" });
  await call(member, message(1, "Review feedback"));
  db.admin(user(), "role", { id: member.actor, role: "viewer" });
  await call(member, list(1));
  await call(member, message(1, "no"), 403);
  db.admin(user(), "remove", { id: member.actor });
  for (const input of [summary, list(0), message(0, "no")])
    await call(member, input, 401);
});
test("Chat survives migration, paging, restart and operator recovery without replaying a send", async (t) => {
  const { owner, member, db, server, call } = await fixture(t);
  const first = message(0, "one", 1);
  const receipt = await call(owner, first);
  const current = db.session(owner.key);
  for (let i = 0; i < 52; i++)
    db.discussion.action(current, {
      ...message(0, "Message " + i),
      workspace: db.workspace,
    });
  const recent = await call(member, list(0));
  assert.equal(recent.messages.length, 50);
  assert(recent.more);
  const earlier = await call(member, {
    ...list(0),
    before: recent.messages[0].seq,
  });
  assert.equal(earlier.messages.length, 3);
  assert(!earlier.more);
  const rows = [...earlier.messages, ...recent.messages];
  assert.deepEqual(
    rows.map((m) => m.seq),
    Array.from({ length: 53 }, (_, i) => i + 1),
  );
  await call(member, { action: "read", project: 0, seq: 50 });
  await call(member, { action: "read", project: 0, seq: 20 });
  await server.restart();
  assert.deepEqual(await call(owner, first), receipt);
  assert.deepEqual((await call(member, summary)).unread, { 0: 3 });
  const file = join(server.dir, "backup.json"),
    dest = join(server.dir, "restored");
  backupWorkspace(server.dir, file);
  restoreWorkspace(file, dest);
  const sql = new DatabaseSync(join(dest, "veritas.sqlite"));
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM room_messages").get().n,
    53,
  );
  assert.equal(sql.prepare("SELECT seq FROM room_reads").get().seq, 50);
  legacyRoomReads(sql);
  sql.exec("PRAGMA user_version=6");
  sql.close();
  const migrated = storage(dest);
  migrated.close();
  const upgraded = new DatabaseSync(join(dest, "veritas.sqlite"));
  assert.equal(
    upgraded.prepare("SELECT seq FROM room_reads WHERE task=-1").get().seq,
    50,
  );
  assert((await readdir(dest)).some((file) => file.startsWith("before-v7-")));
  upgraded.close();
  const prior = new DatabaseSync(join(dest, "veritas.sqlite"));
  prior.exec(
    "DROP INDEX journal_time; ALTER TABLE journal DROP COLUMN origin; ALTER TABLE invites DROP COLUMN accepted; ALTER TABLE invites DROP COLUMN role; ALTER TABLE invites DROP COLUMN recipient; ALTER TABLE invites DROP COLUMN username; ALTER TABLE sessions DROP COLUMN client; DROP TRIGGER invalidate_agent_tokens; DROP TABLE agent_tokens; DROP TABLE room_reads;DROP TABLE room_messages;PRAGMA user_version=3",
  );
  prior.close();
  const fromV3 = storage(dest);
  fromV3.close();
  const snapshot = (await readdir(dest)).find((f) =>
    f.startsWith("before-v4-"),
  );
  assert(snapshot);
  const payload = JSON.parse(await readFile(join(dest, snapshot))).payload;
  assert.equal(payload.roomMessages, undefined);
  restoreWorkspace(join(dest, snapshot), join(server.dir, "old-backup"));
});
async function shot(page, label) {
  assert(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        document.querySelector(".chat-panel").scrollWidth <= innerWidth,
    ),
  );
  if (!process.env.ROOM_DIR) return;
  await mkdir(process.env.ROOM_DIR, { recursive: true });
  await page.screenshot({
    path: join(process.env.ROOM_DIR, label + ".png"),
    animations: "disabled",
  });
}
test("Board Chat stays in the right dock, preserves private drafts and recovers a dropped acknowledgement on mobile", async (t) => {
  const { server, member, db, user } = await fixture(t);
  const browser = await launch();
  t.after(() => browser.close());
  async function signIn(username, width, dark) {
    const page = await browser.newPage({ viewport: { width, height: 820 } });
    page.setDefaultTimeout(6000);
    await page.goto(server.url);
    await page.fill("[name=username]", username);
    await page.fill("[name=password]", credentials.password);
    await page.click(".gate .primary");
    await page.waitForSelector("header");
    await synced(page);
    if (dark) {
      await page.evaluate(() => action("theme"));
      await synced(page);
    }
    return page;
  }
  const a = await signIn(credentials.username, 1440, false);
  const b = await signIn("reader", 320, true);
  await a.click('[data-a="open:1"]');
  await a.click(".chat-launch");
  await a.fill(".chat-panel textarea", "Private draft");
  await a.click("[data-a=chatClose]");
  await a.keyboard.press("Control+k");
  await a.fill("[name=query]", "Board Chat");
  await a.locator('#hits [data-a="go:chat"]').press("Enter");
  await a.locator("[data-form=room] textarea").fill("Review the opening hours");
  await a.keyboard.press("Enter");
  await a.getByText("Review the opening hours", { exact: true }).waitFor();
  await b.locator(".chat-launch .chat-unread").waitFor();
  await b.click(".chat-launch");
  await b.click("[data-a=room]");
  await b.getByText("Review the opening hours", { exact: true }).waitFor();
  assert.equal(
    await b.locator(".chat-log .turn button").innerText(),
    "VK-1 · Task 1",
  );
  await b.locator(".room-choice .chat-unread").waitFor({ state: "detached" });
  assert(!(await b.innerText("body")).includes("Private draft"));
  // Open the linked thread before replying so the message belongs to Task 1.
  await b.locator(".chat-log .turn button").first().click();
  await b.locator('[data-a="section:Chat"]').press("Enter");
  await b.getByText("Review the opening hours", { exact: true }).waitFor();
  await b.fill("[data-form=room] textarea", "Checking the schedule");
  await a.fill("[data-form=room] textarea", "Can you confirm Saturday?");
  await a.keyboard.press("Enter");
  await b.getByText("Can you confirm Saturday?", { exact: true }).waitFor();
  assert.equal(
    await b.inputValue("[data-form=room] textarea"),
    "Checking the schedule",
  );
  await b.keyboard.press("Escape");
  await b.click("[data-a=chatResume]");
  assert.equal(
    await b.inputValue("[data-form=room] textarea"),
    "Checking the schedule",
  );
  let lost = false,
    holdRefresh = true;
  await b.route("**/api/room", async (route) => {
    if (
      lost &&
      holdRefresh &&
      route.request().postDataJSON().action === "list"
    ) {
      await route.fulfill({ json: { messages: [], more: false } });
      return;
    }
    if (!lost && route.request().postDataJSON().action === "send") {
      lost = true;
      await route.fetch();
      await route.abort("failed");
    } else await route.continue();
  });
  await b.locator("[data-form=room] textarea").press("Enter");
  await b.locator("[data-a=retryMessage]").waitFor();
  await a.getByText("Checking the schedule", { exact: true }).waitFor();
  await shot(b, "failed-dark-320");
  holdRefresh = false;
  await b.click("[data-a=retryMessage]");
  await b.waitForFunction(
    () => document.querySelector("[data-form=room] textarea")?.value === "",
  );
  assert.equal(await a.locator(".chat-log .turn").count(), 3);
  await shot(a, "linked-light-1440");
  await a.click("[data-a=privateChat]");
  assert.equal(
    await a.inputValue("[data-form=chat] textarea"),
    "Private draft",
  );
  await a.click("[data-a=room]");
  await server.restart();
  await b.waitForFunction(() => live.readyState === 1);
  await b.fill("[data-form=room] textarea", "Confirmed after reconnect");
  await b.keyboard.press("Enter");
  await a.getByText("Confirmed after reconnect", { exact: true }).waitFor();
  assert.equal(await a.locator(".chat-log .turn").count(), 4);
  await shot(b, "received-dark-320");
  lost = false;
  await b.fill("[data-form=room] textarea", "The live feed confirms this one");
  await b.keyboard.press("Enter");
  await b
    .getByText("The live feed confirms this one", { exact: true })
    .waitFor();
  await b.waitForFunction(
    () => document.querySelector("[data-form=room] textarea").value === "",
  );
  assert.equal(await b.locator("[data-a=retryMessage]").count(), 0);
  await b.locator(".chat-link button").first().click();
  assert.equal(await b.innerText("article h1"), "Task 1");
  await b.click("[data-a=chatResume]");
  await b.getByText("Checking the schedule", { exact: true }).waitFor();
  db.admin(user(), "remove", { id: member.actor });
  await b.waitForSelector(".gate [name=username]");
  assert(!(await b.innerText("body")).includes("Checking the schedule"));
});

test("Private history, linked drafts, keyboard focus and shared drafts stay in their own project", async (t) => {
  const { server } = await fixture(t);
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 860 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  await page.goto(server.url);
  await page.fill("[name=username]", credentials.username);
  await page.fill("[name=password]", credentials.password);
  await page.click(".gate .primary");
  await page.waitForSelector("header");
  await page.click("header [data-a=new]");
  await page.fill(".screen [name=title]", "Draft in progress");
  await page.click("aside [data-a=boardChat]");
  await page.waitForSelector("[data-form=room]");
  await page.click("[data-a=chatClose]");
  assert.equal(
    await page.inputValue(".screen [name=title]"),
    "Draft in progress",
  );
  await page.click("header [data-a=close]");
  await page.click('[data-a="open:1"]');
  await page.locator(".chat-launch").press("Enter");
  const privateDraft = page.locator("[data-form=chat] textarea");
  await privateDraft.fill("Summarize Task 1");
  await privateDraft.press("Enter");
  await synced(page);
  await privateDraft.fill("Keep this private");
  await page.locator("[data-a=room]").press("Enter");
  const sharedDraft = page.locator("[data-form=room] textarea");
  assert.equal(await sharedDraft.inputValue(), "");
  await sharedDraft.fill("Share only in One");
  const context = () => page.evaluate(() => [p, page, task().id, chatScope, chatTask]);
  const original = await context();
  assert.deepEqual(original, [0, "task", 1, 0, 1]);
  for (const width of [1440, 320]) {
    await page.click("[data-a=chatClose]");
    await page.setViewportSize({ width, height: 800 });
    if (width === 320) await page.click('header [data-a="menu"]');
    await page.locator("aside [data-a=boardChat]").press("Enter");
    assert.equal(await sharedDraft.inputValue(), "Share only in One");
    assert.deepEqual(await context(), original);
  }
  for (const width of [320, 390, 640, 768, 1040, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    assert(
      await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".chat-panel button,.chat-panel textarea",
          ),
        ].every((el) => {
          const rect = el.getBoundingClientRect();
          return (
            rect.left >= 0 &&
            rect.right <= innerWidth &&
            rect.bottom <= innerHeight
          );
        }),
      ),
      String(width),
    );
  }
  await sharedDraft.press("Escape");
  assert(
    await page
      .locator(".chat-launch")
      .evaluate((el) => el === document.activeElement),
  );
  await page.click("[data-a=chatResume]");
  assert.equal(await sharedDraft.inputValue(), "Share only in One");
  await page.click("[data-a=chatClose]");
  await page.click('[data-a="pr:1"]');
  await page.click('[data-a="open:2"]');
  await page.click(".chat-launch");
  assert.equal(await privateDraft.inputValue(), "");
  await page.click("[popovertarget=history]");
  assert.equal(await page.locator("#history .item").count(), 0);
  await page.keyboard.press("Escape");
  await page.click("[data-a=room]");
  assert.equal(await sharedDraft.inputValue(), "");
  await page.click("[data-a=chatClose]");
  await page.click('[data-a="pr:0"]');
  await page.click('[data-a="open:1"]');
  await page.click(".chat-launch");
  assert.equal(await privateDraft.inputValue(), "Keep this private");
  assert.match(await page.innerText(".chat-link"), /VK-1/);
  await page.click("[data-a=room]");
  assert.equal(await sharedDraft.inputValue(), "Share only in One");
  await page.click("[data-a=chatClose]");
  await page.reload();
  await page.waitForSelector(".detail");
  assert.equal(await page.evaluate(() => task().id), 1);
  await page.click(".chat-launch");
  await page
    .locator(".chat-log")
    .getByText("Summarize Task 1", { exact: true })
    .waitFor();
  assert.match(await page.innerText(".chat-link"), /VK-1/);
  assert.equal(await privateDraft.inputValue(), "Keep this private");
  await page.click("[data-a=room]");
  assert.equal(await sharedDraft.inputValue(), "Share only in One");
  assert.doesNotMatch(await page.innerText(".chat-log"), /Keep this private/);
});

test("Task reads isolate siblings across restart, backup, archive and revocation", async (t) => {
  const { owner, user, member, db, server, data, save, call } =
    await fixture(t);
  data.tasks[1].p = 0;
  save();
  const one = message(0, "First", 1);
  const a = await call(owner, one);
  const b = await call(owner, message(0, "Second", 2));
  const first = { ...list(0), task: 1 };
  assert.deepEqual(
    (await call(member, first)).messages.map((m) => m.body),
    ["First"],
  );
  assert.deepEqual((await call(member, summary)).threads, { 1: 1, 2: 1 });
  const mark = { action: "read", project: 0, task: 1, seq: a.seq };
  await call(member, { ...mark, seq: b.seq }, 404);
  await call(member, mark);
  await server.restart();
  assert.deepEqual(await call(member, summary), {
    unread: { 0: 1 },
    threads: { 2: 1 },
  });
  const file = join(server.dir, "task-backup.json"),
    dest = join(server.dir, "task-restored");
  backupWorkspace(server.dir, file);
  restoreWorkspace(file, dest);
  const sql = new DatabaseSync(join(dest, "veritas.sqlite"));
  assert.equal(sql.prepare("SELECT task FROM room_reads").get().task, 1);
  sql.close();
  data.tasks[0].bin = "archive";
  save();
  for (const input of [first, one, mark]) await call(owner, input, 404);
  db.admin(user(), "remove", { id: member.actor });
  for (const input of [{ ...first, task: 2 }, message(0, "Denied", 2)])
    await call(member, input, 401);
});

test("Task Chat follows next and previous without moving drafts, scroll or a delayed reply", async (t) => {
  const { server, data, save, db, user, member } = await fixture(t);
  data.tasks[1].p = 0;
  save();
  const post = (text, id) =>
    db.discussion.action(user(), {
      workspace: db.workspace,
      ...message(0, text, id),
    });
  for (let i = 0; i < 26; i++) post("First thread " + i, 1);
  post("Second only", 2);
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 820 },
    colorScheme: "light",
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(server.url);
  await page.fill("[name=username]", "reader");
  await page.fill("[name=password]", credentials.password);
  await page.click(".gate .primary");
  await page.waitForSelector("header");
  await synced(page);
  await page.goto(server.url + "/#task/1?tab=chat");
  const log = page.locator(".chat-log"),
    input = page.locator("[data-form=room] textarea");
  await log.getByText("First thread 25", { exact: true }).waitFor();
  assert.doesNotMatch(await log.innerText(), /Second only/);
  await input.fill("First draft");
  await log.evaluate((el) => (el.scrollTop = 72));
  await page.waitForFunction(() => chatPositions.get(roomKey())?.top === 72);
  const change = async (i) =>
    page.locator('[data-a="adjacent:' + i + '"]').press("Enter");
  const direction = (await page.locator('[data-a="adjacent:1"]').isEnabled())
    ? 1
    : 0;
  await change(direction);
  await log.getByText("Second only").waitFor();
  assert.equal(await input.inputValue(), "");
  await input.fill("Second draft");
  await change(1 - direction);
  await log.getByText("First thread 25", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "First draft");
  assert.equal(await log.evaluate((el) => el.scrollTop), 72);
  await page.locator("[data-a=chatClose]").press("Enter");
  await page.locator('[data-a="section:Chat"]').press("Enter");
  await log.getByText("First thread 25", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "First draft");
  const hold = Promise.withResolvers(),
    pending = Promise.withResolvers();
  await page.route("**/api/room", async (route) => {
    if (route.request().postDataJSON().action === "send") {
      pending.resolve();
      await hold.promise;
    }
    await route.continue();
  });
  await input.press("Enter");
  await pending.promise;
  await change(direction);
  await log.getByText("Second only").waitFor();
  hold.resolve();
  await page.waitForFunction(() => outgoing.size === 0);
  assert.equal(await input.inputValue(), "Second draft");
  assert.doesNotMatch(await log.innerText(), /First draft/);
  await shot(page, "task-desktop");
  await change(1 - direction);
  await log.getByText("First draft", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "");
  await page.setViewportSize({ width: 320, height: 820 });
  await page.evaluate(() => action("theme"));
  await synced(page);
  await log.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await shot(page, "task-phone");
  await input.fill("Private draft for the first task");
  data.tasks[0].bin = "archive";
  save();
  await page.evaluate(() => syncWorkspace());
  await input.waitFor({ state: "detached", timeout: 3000 });
  assert.equal(await page.evaluate(() => page), "project");
  await page.click('[data-a="open:2"]');
  await page.evaluate(() => openChat(true));
  await log.getByText("Second only", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "Second draft");
  db.admin(user(), "remove", { id: member.actor });
  await page.waitForSelector(".gate [name=password]", { timeout: 15000 });
  assert.equal(await page.locator(".chat-panel").count(), 0);
});

test("Board Chat retries the same linked message after a network outage", async (t) => {
  const { server, call, member } = await fixture(t);
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 820 } });
  page.setDefaultTimeout(8000);
  await page.goto(server.url);
  await page.fill("[name=username]", credentials.username);
  await page.fill("[name=password]", credentials.password);
  await page.click(".gate .primary");
  await page.waitForSelector("header");
  await synced(page);
  await page.click('[data-a="open:1"]');
  await page.click(".chat-launch");
  await page.click("[data-a=room]");
  const input = page.locator("[data-form=room] textarea");
  const note = "Rollout paused until the mobile fix lands";
  await input.fill(note);
  const sends = [];
  page.on("request", req => {
    if (req.url().endsWith("/api/room") && req.postDataJSON()?.action === "send")
      sends.push(req.postDataJSON());
  });
  const thread = async () => (await call(member, { ...list(0), task: 1 })).messages;
  await page.context().setOffline(true);
  await input.press("Enter");
  const retry = page.locator("[data-a=retryMessage]");
  await retry.waitFor();
  assert.equal(await input.inputValue(), note);
  assert.deepEqual(await thread(), []);
  await page.context().setOffline(false);
  await retry.click();
  await page.getByText(note, { exact: true }).waitFor();
  await retry.waitFor({ state: "detached" });
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[1], sends[0]);
  assert.deepEqual((await thread()).map(row => row.body), [note]);
  assert.equal(await input.inputValue(), "");
});

test("Task Chat rechecks membership for pending reads and sends", async (t) => {
  const { request } = await import("node:http");
  const { server, owner, member, call, db, user } = await fixture(t);
  const thread = { ...list(0), task: 1 };
  await call(owner, message(0, "Private rollout status", 1));
  const before = await call(owner, thread);
  assert.equal((await call(member, thread)).messages.length, 1);
  assert.equal(before.messages.length, 1);
  const pending = async body => {
    const payload = JSON.stringify({ workspace: db.workspace, ...body });
    const response = Promise.withResolvers();
    const req = request(server.url + "/api/room", {
      method: "POST",
      headers: {
        origin: server.url,
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
        "x-veritas-user": member.actor,
        cookie: "vk7=" + member.key,
      },
    }, async res => {
      let text = "";
      for await (const chunk of res) text += chunk;
      response.resolve({ status: res.statusCode, text });
    });
    t.after(() => req.destroy());
    req.on("error", response.reject);
    await new Promise((resolve, reject) => {
      req.once("error", reject);
      req.write(payload.slice(0, -1), resolve);
    });
    return () => {
      req.end(payload.slice(-1));
      return response.promise;
    };
  };
  const read = await pending(thread);
  const send = await pending(message(0, "Late update", 1));
  db.admin(user(), "remove", { id: member.actor });
  for (const result of await Promise.all([read(), send()])) {
    assert.equal(result.status, 401);
    assert.doesNotMatch(result.text, /Private rollout status|Late update/);
  }
  assert.deepEqual((await call(owner, thread)).messages, before.messages);
});

test("A task chat link restores the first unread message across pages and leaves sibling receipts alone", async (t) => {
  const { server, member, data, save, call, db, user } = await fixture(t);
  data.tasks[1].p = 0;
  save();
  const post = (body, task = 1) => db.discussion.action(user(), {
    workspace: db.workspace, ...message(0, body, task),
  });
  const last = post("Already read");
  await call(member, { action: "read", project: 0, task: 1, seq: last.seq });
  post("Sibling", 2);
  await call(member, message(0, "My update", 1));
  for (let i = 0; i < 55; i++) post("Pending " + i);
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(server.url);
  await page.fill("[name=username]", "reader");
  await page.fill("[name=password]", credentials.password);
  await page.click(".gate .primary");
  await page.waitForSelector("header");
  await synced(page);
  await page.goto(server.url + "/#task/1?tab=chat");
  const log = page.locator(".chat-log");
  await log.getByText("Pending 54", { exact: true }).waitFor();
  assert.equal(await log.locator("article").count(), 57);
  const first = log.getByText("Pending 0", { exact: true });
  assert.ok(await first.evaluate(el => {
    const box = el.closest(".chat-log").getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    return rect.top >= box.top && rect.bottom <= box.bottom;
  }));
  assert.deepEqual((await call(member, summary)).threads, { 1: 55, 2: 1 });
  const read = page.waitForResponse(res =>
    res.url().endsWith("/api/room") && res.request().postDataJSON().action === "read");
  await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert.equal((await read).status(), 200);
  assert.deepEqual((await call(member, summary)).threads, { 2: 1 });
});
