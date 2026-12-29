import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { storage } from "../store.js";
import { start, launch, synced, credentials } from "./support.js";

async function fixture(t) {
  const host = await start();
  t.after(() => host.close());
  const db = storage(host.dir);
  t.after(() => db.close());
  const sam = await db.auth("setup", credentials);
  const user = (auth) => db.session(auth.key);
  const join = async (username, name) => {
    const { code } = db.admin(user(sam), "invite", { label: name });
    return db.auth("join", { ...credentials, username, name, code });
  };
  const eli = await join("eli.park", "Eli Park");
  const reader = await join("reader", "Eli Park");
  db.admin(user(sam), "role", { id: reader.actor, role: "viewer" });
  function read(auth) {
    return db.read(user(auth));
  }
  function save(auth, edit) {
    const actor = user(auth),
      s = db.read(actor),
      data = { ...s.shared, ...s.prefs };
    edit(data, data.tasks?.[0]);
    const request = {
      revision: s.revision,
      version: s.version,
      mutation: crypto.randomUUID(),
      name: actor.name,
      data,
    };
    const result = db.write(actor, request);
    return () => assert.deepEqual(db.write(user(auth), request), result);
  }
  save(sam, (d) =>
    Object.assign(d, {
      projects: ["Launch"],
      types: ["Writing"],
      messages: [],
      templates: [],
      actions: [],
      sops: [],
      tasks: [1, 2].map((id) => ({
        id,
        p: 0,
        title: id === 1 ? "Review release notes" : "Check the schedule",
        s: 0,
        minutes: 0,
        checks: [],
        owner: 0,
        reviewer: -1,
        date: "",
        type: 0,
        bin: "",
        events: [],
      })),
    }),
  );
  return { host, db, sam, eli, reader, user, read, save };
}

test("Inbox saves tolerate unrelated board edits but reject stale accounts and other workspaces", async (t) => {
  const { db, sam, eli, user, read, save } = await fixture(t);
  const request = {
    workspace: db.workspace,
    version: read(eli).version,
    alerts: [99],
    quiet: ["updates"],
    mutedTasks: [1],
  };
  save(sam, (_, task) => (task.title = "Revised"));
  const latest = read(sam);
  assert.throws(() =>
    db.saveInbox(user(eli), { ...request, workspace: crypto.randomUUID() }),
  );
  const result = db.saveInbox(user(eli), request);
  assert.deepEqual(db.saveInbox(user(eli), request), result);
  assert.throws(() => db.saveInbox(user(eli), { ...request, quiet: [] }));
  assert.deepEqual(read(eli).prefs.alerts, []);
  assert.deepEqual(read(eli).prefs.quiet, ["updates"]);
  assert.deepEqual(read(eli).shared, latest.shared);
  assert.equal(read(eli).revision, latest.revision);
});

test("Notifications deduplicate task edits and chat retries and stay within access boundaries", async (t) => {
  const { db, sam, eli, reader, user, read, save } = await fixture(t);
  const inbox = (auth) => read(auth).prefs;
  const comment = (body) =>
    save(sam, (_, task) => task.events.push([0, body, "Today", "comment"]));
  comment("mail@eli.park and @eli.park-extra");
  assert.deepEqual(inbox(eli).alerts, []);
  const replay = comment("Please review @ELI.PARK. @eli.park @samlee");
  replay();
  assert.deepEqual(inbox(eli).alerts, [1]);
  assert.deepEqual(inbox(sam).alerts, []);
  assert.deepEqual(inbox(reader).alerts, []);
  assert.equal(inbox(eli).notices[0].reason, "mention");
  assert.doesNotMatch(JSON.stringify(inbox(eli)), /Please review/);
  save(eli, (d) => {
    d.alerts = [];
    d.quiet = ["mentions"];
  });
  comment("Hello @eli.park");
  assert.deepEqual(inbox(eli).alerts, []);
  save(sam, (_, task) => {
    task.watchers = [reader.actor];
    task.reviewer = 1;
    task.s = 2;
  });
  assert.equal(inbox(eli).notices[0].reason, "review");
  assert.deepEqual(inbox(reader).alerts, [1]);
  save(sam, (_, task) => {
    task.handoff = "Check copy";
  });
  assert.equal(inbox(eli).notices[0].reason, "handoff");
  const chat = {
    workspace: read(sam).workspace,
    project: 0,
    task: 1,
    action: "send",
    request: crypto.randomUUID(),
    body: "Private text @reader",
  };
  const send = (body) => db.discussion.action(user(sam), body);
  assert.throws(() => send({ ...chat, workspace: crypto.randomUUID() }));
  send(chat);
  assert.equal(inbox(reader).notices[0].reason, "mention");
  assert.equal(inbox(eli).notices[0].reason, "chat");
  save(reader, (d) => (d.alerts = []));
  send(chat);
  assert.deepEqual(inbox(reader).alerts, []);
  save(reader, (d) => (d.mutedTasks = [1]));
  send({ ...chat, request: crypto.randomUUID() });
  comment("@reader");
  assert.deepEqual(inbox(reader).alerts, []);
  save(sam, (d) => (d.archived = [0]));
  assert.deepEqual(inbox(eli).alerts, []);
  assert.deepEqual(inbox(eli).notices, []);
  assert.throws(() => send({ ...chat, request: crypto.randomUUID() }));
  save(sam, (d) => (d.archived = []));
  db.admin(user(sam), "remove", { id: reader.actor });
  comment("@reader");
  assert.ok(!user(reader));
  assert.deepEqual(inbox(sam).alerts, []);
});
async function capture(page, name) {
  await page.evaluate(
    await readFile("node_modules/axe-core/axe.min.js", "utf8"),
  );
  assert.deepEqual(
    await page.evaluate(async () =>
      (
        await axe.run(document, {
          runOnly: {
            type: "tag",
            values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
          },
        })
      ).violations.map((v) => [v.id, v.nodes[0].target]),
    ),
    [],
  );
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  if (process.env.NOTICE_DIR) {
    await mkdir(process.env.NOTICE_DIR, { recursive: true });
    await page.screenshot({
      path: join(process.env.NOTICE_DIR, name + ".png"),
    });
  }
}
test("Mention picker, offline recipient, source task, mute and private delivery settings", async (t) => {
  const { host, db, sam, eli, reader, user, read } = await fixture(t);
  const browser = await launch();
  t.after(() => browser.close());
  async function login(username, width) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(6500);
    await page.goto(host.url);
    await page.fill("[name=username]", username);
    await page.fill("[name=password]", credentials.password);
    await page.click(".gate .primary");
    await page.waitForSelector("header");
    await synced(page);
    return page;
  }
  const a = await login(credentials.username, 1440),
    b = await login("eli.park", 320);
  await a.evaluate(() => openTask(1));
  await b.evaluate(() => {
    action("theme");
    go("inbox");
  });
  await synced(b);
  assert.equal(await a.evaluate(() => session.revision), read(sam).revision);
  const picker = a.getByRole("combobox", { name: "Mention a teammate" });
  assert.equal(await picker.locator("option").count(), 3);
  await b.context().setOffline(true);
  await a.fill("[data-form=comment] input", "Please check");
  await picker.selectOption(eli.actor);
  assert.equal(
    await a.inputValue("[data-form=comment] input"),
    "Please check @eli.park ",
  );
  await capture(a, "desktop");
  await a.press("[data-form=comment] input", "Enter");
  await synced(a);
  assert.deepEqual(read(eli).prefs.alerts, [1]);
  await b.context().setOffline(false);
  await b.reload();
  await b.waitForSelector("header");
  await b.evaluate(() => go("inbox"));
  await b.waitForSelector(".task-alert");
  assert.match(await b.innerText(".task-alert"), /Mentioned you/);
  assert.doesNotMatch(await b.innerText(".task-alert"), /Please check/);
  await capture(b, "phone");
  await b.getByText("Snooze 1h", { exact: true }).click();
  assert.deepEqual(
    await b.evaluate(() => [unread().length, unread(true).length]),
    [0, 1],
  );
  assert.deepEqual(read(eli).prefs.alerts, [1]);
  await b.getByText("Unsnooze", { exact: true }).click();
  assert.equal(await b.evaluate(() => unread().length), 1);
  await b.press(".task-alert", "Enter");
  await b.waitForSelector("article h1");
  await synced(b);
  assert.match(await b.innerText("article h1"), /Review release notes/);
  assert.deepEqual(read(eli).prefs.alerts, []);
  await b.click("[data-a=taskSections]");
  await b.click('[data-a="section:Overview"]');
  await b.check("[data-change=muteTask]");
  await synced(b);
  await a.fill("[data-form=comment] input", "@eli.park again");
  await a.press("[data-form=comment] input", "Enter");
  await synced(a);
  assert.deepEqual(read(eli).prefs.alerts, []);
  await b.goto(host.url + "/#settings/notifications");
  await b.uncheck('[data-change="delivery:updates"]');
  await synced(b);
  assert.deepEqual(read(eli).prefs.quiet, ["updates"]);
  assert.equal(read(sam).prefs.quiet, undefined);
  db.admin(user(sam), "remove", { id: reader.actor });
  await a.reload();
  await a.waitForSelector("header");
  await a.evaluate(() => openTask(1));
  assert.equal(await picker.locator("option").count(), 2);
});

test("Header Inbox restores a task, retries lost acknowledgements and checks stale targets", async (t) => {
  const { host, eli, sam, read, save } = await fixture(t);
  const browser = await launch();
  t.after(() => browser.close());
  const b = await browser.newPage({ viewport: { width: 320, height: 850 } });
  b.setDefaultTimeout(5000);
  await b.goto(host.url);
  await b.fill("[name=username]", "eli.park");
  await b.fill("[name=password]", credentials.password);
  await b.click(".gate .primary");
  await b.press(".bell", "Enter");
  assert.match(await b.innerText(".alert-panel"), /No unread notifications\./);
  await b.keyboard.press("Escape");
  await synced(b);
  save(sam, (_, t) => t.events.push([0, "@eli.park", "Today", "comment"]));
  await b.reload();
  await b.waitForSelector(".bell .chat-unread");
  await b.evaluate(() => {
    openTask(2);
    switchSection("History");
  });
  await b.press(".bell", "Enter");
  await capture(b, "bell-phone");
  await b.route(
    "**/api/save-inbox",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await b.click('[data-a="readNotice:1"]');
  await b.click(".sync-warning .primary");
  await synced(b);
  assert.deepEqual(read(eli).prefs.alerts, []);
  await b.click('[data-a="unreadNotice:1"]');
  await synced(b);
  assert.deepEqual(read(eli).prefs.alerts, [1]);
  await b.route("**/api/state", (route) => route.abort());
  await b.press(".alert-panel .task-alert", "Enter");
  await b.waitForSelector(".alert-panel [role=status]:not(:empty)");
  await b.unrouteAll({ behavior: "wait" });
  // Keep the stale snapshot stable across the alert check and background refresh.
  const response = await b.request.get(host.url + "/api/state");
  const state = await response.json();
  state.shared.tasks = state.shared.tasks.filter((t) => t.id !== 1);
  await b.route("**/api/state", (route) => route.fulfill({ json: state }));
  await b.press(".alert-panel .task-alert", "Enter");
  await b.waitForSelector("#toast:text('no longer available')");
  assert.deepEqual(read(eli).prefs.alerts, [1]);
  assert.equal(await b.evaluate(() => id), 2);
  await b.unrouteAll({ behavior: "wait" });
  await b.click(".bell");
  await b.press(".alert-panel .task-alert", "Enter");
  await b.waitForSelector("article h1:text('Review release notes')");
  await synced(b);
  await b.click("[data-a=back]");
  assert.equal(await b.evaluate(() => taskSection), "History");
  assert.match(await b.innerText("article h1"), /Check the schedule/);
  await b.setViewportSize({ width: 1440, height: 900 });
  await b.evaluate(() => action("theme"));
  await synced(b);
  await b.reload();
  await b.click(".bell");
  await capture(b, "bell-desktop");
  await b.click('[data-a="unreadNotice:1"]');
  await synced(b);
  save(sam, (d) => (d.archived = [0]));
  await b.press(".alert-panel .task-alert", "Enter");
  await b.waitForSelector("#toast:text('no longer available')");
  assert.equal(await b.locator(".bell .chat-unread").count(), 0);
  assert.deepEqual(read(eli).prefs.alerts, []);
  assert.deepEqual(read(sam).prefs.alerts, []);
});

test("Clearing the final prerequisite alerts the owner once and blocks early advances", async (t) => {
  const { sam, eli, read, save } = await fixture(t);
  save(sam, (_, task) => {
    task.owner = 1;
    task.links = [{ v: 1, kind: "dependsOn", target: 2 }];
  });
  save(eli, (d) => {
    d.alerts = [];
  });
  assert.throws(() => save(sam, (_, task) => (task.s = 1)), /VK-2/);
  save(sam, (d) => {
    d.tasks[1].s = 3;
  });
  assert.deepEqual(read(eli).prefs.alerts, [1]);
  assert.equal(read(eli).prefs.notices[0].reason, "unblocked");
  save(eli, (d) => {
    d.alerts = [];
  });
  save(sam, (d) => {
    d.tasks[1].title = "Done";
  });
  assert.deepEqual(read(eli).prefs.alerts, []);
});

test("Watcher inbox isolates identical names, muted reconnects and removal before delivery", async (t) => {
  const { host, db, sam, eli, reader, user, read } = await fixture(t);
  const other = await fixture(t);
  assert.notEqual(read(sam).workspace, other.read(other.sam).workspace);
  const original = other.read(other.eli).prefs;
  const browser = await launch();
  t.after(() => browser.close());
  const login = async username => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(host.url);
    await page.fill("[name=username]", username);
    await page.fill("[name=password]", credentials.password);
    await page.click(".gate .primary");
    await page.waitForSelector("header");
    await synced(page);
    return page;
  };
  const a = await login(credentials.username);
  const b = await login("eli.park");
  const overview = async page => {
    await page.click("[data-a=taskSections]");
    await page.click('[data-a="section:Overview"]');
  };
  const reconnect = async () => {
    await b.context().setOffline(false);
    await b.reload();
  };
  await b.evaluate(() => go("inbox"));
  assert.match(await b.innerText("main"), /No unread notifications\./);
  assert.equal(await b.locator(".task-alert").count(), 0);
  await a.goto(host.url + "/#task/1");
  await overview(a);
  const watch = a.locator('[data-change="watcher:1"]');
  await b.context().setOffline(true);
  await watch.check();
  await synced(a);
  assert.deepEqual(read(sam).shared.tasks[0].watchers, [eli.actor]);
  assert.deepEqual(read(reader).prefs.alerts ?? [], []);
  assert.deepEqual(read(eli).prefs.alerts, [1]);
  await reconnect();
  await b.waitForSelector("header");
  await b.click(".bell");
  await b.press(".alert-panel .task-alert", "Enter");
  await b.waitForSelector("article h1:text('Review release notes')");
  await synced(b);
  assert.deepEqual(read(eli).prefs.alerts, []);
  await b.click(".bell");
  await b.click('[data-a="unreadNotice:1"]');
  await synced(b);
  await b.reload();
  await b.waitForSelector("header");
  assert.equal(await b.evaluate(() => unread().length), 1);
  await b.click(".bell");
  await b.press(".alert-panel .task-alert", "Enter");
  await synced(b);
  await overview(b);
  await b.check("[data-change=muteTask]");
  await synced(b);
  const mention = async () => {
    await a.click('[data-a="section:Plan"]');
    await a.fill("[data-form=comment] input", "@eli.park Review the launch date");
    await a.press("[data-form=comment] input", "Enter");
    await synced(a);
  };
  await b.context().setOffline(true);
  await mention();
  await reconnect();
  await b.waitForSelector("header");
  assert.deepEqual(read(eli).prefs.alerts, []);
  assert.equal(await b.evaluate(() => unread().length), 0);
  await overview(a);
  await watch.uncheck();
  await synced(a);
  assert.deepEqual(read(sam).shared.tasks[0].watchers ?? [], []);
  if (!(await b.locator("[data-change=muteTask]").isVisible())) await overview(b);
  await b.uncheck("[data-change=muteTask]");
  await synced(b);
  await b.context().setOffline(true);
  await mention();
  assert.deepEqual(read(eli).prefs.alerts, [1]);
  db.admin(user(sam), "remove", { id: eli.actor });
  await reconnect();
  await b.waitForSelector(".gate [name=username]");
  assert.doesNotMatch(await b.innerText("body"), /Review release notes|Review the launch date/);
  assert.equal(await b.locator(".task-alert,.chat-unread").count(), 0);
  assert.deepEqual(read(reader).prefs.alerts ?? [], []);
  assert.deepEqual(other.read(other.eli).prefs, original);
});

test("Demotion withdraws a live review request and allows reassignment", async t => {
  const { host, db, sam, eli, user, read, save } = await fixture(t);
  save(sam, (_, task) => { task.s = 2; task.reviewer = 1; });
  const browser = await launch();
  t.after(() => browser.close());
  const login = async username => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(host.url);
    await page.fill("[name=username]", username);
    await page.fill("[name=password]", credentials.password);
    await page.click(".gate .primary");
    await page.waitForSelector("header");
    await synced(page);
    return page;
  };
  const b = await login("eli.park");
  const a = await login(credentials.username);
  await b.getByRole("button", {name:"My work",exact:true}).click();
  await b.getByText("Review requests", {exact:true}).click();
  const row = b.getByText(/Review release notes/).first();
  await row.waitFor();
  const before = read(eli);
  assert.equal(before.prefs.notices[0].reason, "review");
  assert.deepEqual(before.prefs.alerts, [1]);
  db.admin(user(sam), "role", { id: eli.actor, role: "viewer" });
  const after = read(eli);
  assert.deepEqual(after.prefs.notices, []);
  assert.deepEqual(after.prefs.alerts, []);
  assert.ok(after.version > before.version);
  await row.waitFor({state:"hidden"});
  await a.waitForFunction(() => teamStatus(db.tasks[0]) === "Needs a reviewer");
  save(sam, (_, task) => { task.reviewer = 0; });
  await a.waitForFunction(() => teamStatus(db.tasks[0]) === "Needs your review");
  await b.waitForFunction(() => db.tasks[0].reviewer === 0);
  assert.deepEqual(read(eli).prefs.alerts, []);
});

test("Restoring a board retires viewer approvals and withdraws pending reviews", async t => {
  const { host, sam, eli, read, save } = await fixture(t);
  const { backupWorkspace, restoreWorkspace } = await import("../store.js");
  const { reviewEvidence } = await import("../public/review.js");
  const { DatabaseSync } = await import("node:sqlite");
  save(sam, data => {
    for (const task of data.tasks) {
      task.s = 2;
      task.reviewer = 1;
    }
  });
  save(eli, (_, task) => {
    task.events.push([1, "Approved", "today", "decision", reviewEvidence(task)]);
    task.s = 3;
    task.decision = "Approved";
  });
  const prior = read(eli);
  assert.deepEqual(prior.prefs.alerts, [2]);
  const file = join(host.dir, "check.json");
  const dest = join(host.dir, "restore");
  backupWorkspace(host.dir, file);
  restoreWorkspace(file, dest);
  const db = new DatabaseSync(join(dest, "veritas.sqlite"), { readOnly: true });
  t.after(() => db.close());
  const row = db.prepare("SELECT role,prefs FROM users WHERE slot=1").get();
  assert.equal(row.role, "viewer");
  assert.deepEqual(JSON.parse(row.prefs).alerts, []);
  assert.deepEqual(JSON.parse(row.prefs).notices, []);
  const [task] = JSON.parse(db.prepare("SELECT data FROM board").get().data).tasks;
  assert.equal(task.decision, "Earlier decision · review updated work");
  assert.deepEqual(task.events, prior.shared.tasks[0].events);
  assert.equal(read(eli).shared.tasks[0].decision, "Approved");
});

test("Shared reviews require an assigned account for either decision", async t => {
  const { sam, eli, read, save } = await fixture(t);
  const { reviewEvidence } = await import("../public/review.js");
  const { policyFor } = await import("../public/access.js");
  save(sam, (_, task) => { task.s = 2; });
  const before = read(eli);
  for (const actor of [sam, eli]) {
    const slot = read(actor).slot;
    const board = { ...before.shared, accounts: before.accounts };
    assert.equal(policyFor(board, slot, "approve", board.tasks[0]).decision, "Denied");
    for (const label of ["Approved", "Changes requested"]) {
      assert.throws(() => save(actor, (_, task) => {
        task.events.push([slot, label, "today", "decision", reviewEvidence(task)]);
        task.decision = label;
        task.s = label === "Approved" ? 3 : 1;
      }), /Only the assigned reviewer/);
    }
  }
  assert.equal(read(sam).revision, before.revision);
  save(sam, (_, task) => { task.reviewer = 1; });
  save(eli, (_, task) => {
    task.events.push([1, "Approved", "today", "decision", reviewEvidence(task)]);
    task.decision = "Approved";
    task.s = 3;
  });
  assert.equal(read(sam).shared.tasks[0].decision, "Approved");
});
