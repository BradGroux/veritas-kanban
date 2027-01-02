import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { boardAccounts, submitLogin, start, synced, credentials } from "./support.js";

async function fixture(t) {
  const host = await start();
  t.after(() => host.close());
  const db = await boardAccounts(t, host);
  const sam = await db.auth("setup", credentials);
  const join = async (username, name) => {
    const { code } = await db.admin(sam, "invite", { label: name });
    return db.auth("join", { ...credentials, username, name, code });
  };
  const eli = await join("eli.park", "Eli Park");
  const reader = await join("reader", "Eli Park");
  await db.admin(sam, "role", { id: reader.actor, role: "viewer" });
  function read(auth) {
    return db.read(auth);
  }
  async function save(auth, edit) {
    const s = await db.read(auth),
      data = { ...s.shared, ...s.prefs };
    edit(data, data.tasks?.[0]);
    const request = {
      revision: s.revision,
      version: s.version,
      mutation: crypto.randomUUID(),
      name: s.accounts[s.slot].name,
      workspace: s.workspace,
      data,
    };
    const result = await db.write(auth, request);
    return async () => assert.deepEqual(await db.write(auth, request), result);
  }
  await save(sam, (d) =>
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
  return { host, db, sam, eli, reader, read, save };
}

test("Inbox saves tolerate unrelated board edits but reject stale accounts and other workspaces", async (t) => {
  const { db, sam, eli, read, save } = await fixture(t);
  const request = {
    workspace: db.workspace,
    version: (await read(eli)).version,
    alerts: [99],
    quiet: ["updates"],
    mutedTasks: [1],
  };
  await save(sam, (_, task) => (task.title = "Revised"));
  const latest = await read(sam);
  await assert.rejects(async () =>
    await db.saveInbox(eli, { ...request, workspace: crypto.randomUUID() }),
  );
  const result = await db.saveInbox(eli, request);
  assert.deepEqual(await db.saveInbox(eli, request), result);
  await assert.rejects(async () => db.saveInbox(eli, { ...request, quiet: [] }));
  assert.deepEqual((await read(eli)).prefs.alerts, []);
  assert.deepEqual((await read(eli)).prefs.quiet, ["updates"]);
  assert.deepEqual((await read(eli)).shared, latest.shared);
  assert.equal((await read(eli)).revision, latest.revision);
});

test("Notifications deduplicate task edits and chat retries and stay within access boundaries", async (t) => {
  const { db, sam, eli, reader, read, save } = await fixture(t);
  const inbox = async (auth) => (await read(auth)).prefs;
  const comment = (body) =>
    save(sam, (_, task) => task.events.push([0, body, "Today", "comment"]));
  await comment("mail@eli.park and @eli.park-extra");
  assert.deepEqual((await inbox(eli)).alerts, []);
  const replay = await comment("Please review @ELI.PARK. @eli.park @samlee");
  await replay();
  assert.deepEqual((await inbox(eli)).alerts, [1]);
  assert.deepEqual((await inbox(sam)).alerts, []);
  assert.deepEqual((await inbox(reader)).alerts, []);
  assert.equal((await inbox(eli)).notices[0].reason, "mention");
  assert.doesNotMatch(JSON.stringify(await inbox(eli)), /Please review/);
  await save(eli, (d) => {
    d.alerts = [];
    d.quiet = ["mentions"];
  });
  await comment("Hello @eli.park");
  assert.deepEqual((await inbox(eli)).alerts, []);
  await save(sam, (_, task) => {
    task.watchers = [reader.actor];
    task.reviewer = 1;
    task.s = 2;
  });
  assert.equal((await inbox(eli)).notices[0].reason, "review");
  assert.deepEqual((await inbox(reader)).alerts, [1]);
  await save(sam, (_, task) => {
    task.handoff = "Check copy";
  });
  assert.equal((await inbox(eli)).notices[0].reason, "handoff");
  const chat = {
    workspace: (await read(sam)).workspace,
    project: 0,
    task: 1,
    action: "send",
    request: crypto.randomUUID(),
    body: "Private text @reader",
  };
  const send = (body) => db.room(sam, body);
  await assert.rejects(async () => send({ ...chat, workspace: crypto.randomUUID() }));
  await send(chat);
  assert.equal((await inbox(reader)).notices[0].reason, "mention");
  assert.equal((await inbox(eli)).notices[0].reason, "chat");
  await save(reader, (d) => (d.alerts = []));
  await send(chat);
  assert.deepEqual((await inbox(reader)).alerts, []);
  await save(reader, (d) => (d.mutedTasks = [1]));
  await send({ ...chat, request: crypto.randomUUID() });
  await comment("@reader");
  assert.deepEqual((await inbox(reader)).alerts, []);
  await save(sam, (d) => (d.archived = [0]));
  assert.deepEqual((await inbox(eli)).alerts, []);
  assert.deepEqual((await inbox(eli)).notices, []);
  await assert.rejects(async () => send({ ...chat, request: crypto.randomUUID() }));
  await save(sam, (d) => (d.archived = []));
  await db.admin(sam, "remove", { id: reader.actor });
  await comment("@reader");
  assert.ok(!(await db.active(reader)));
  assert.deepEqual((await inbox(sam)).alerts, []);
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
  const { host, db, sam, eli, reader, read } = await fixture(t);
  const browser = await browserFor(t);
  async function login(username, width) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(6500);
    await page.goto(host.url);
    await submitLogin(page, username);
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
  assert.equal(await a.evaluate(() => session.revision), (await read(sam)).revision);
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
  assert.deepEqual((await read(eli)).prefs.alerts, [1]);
  await b.context().setOffline(false);
  await b.reload();
  await b.waitForSelector("header");
  await b.evaluate(() => go("inbox"));
  await b.waitForSelector(".task-alert");
  const alertText = await b.innerText(".task-alert");
  assert.match(alertText, /Mentioned you/);
  assert.doesNotMatch(alertText, /Please check/);
  await capture(b, "phone");
  await b.getByText("Snooze 1h", { exact: true }).click();
  assert.deepEqual(
    await b.evaluate(() => [unread().length, unread(true).length]),
    [0, 1],
  );
  assert.deepEqual((await read(eli)).prefs.alerts, [1]);
  await b.getByText("Unsnooze", { exact: true }).click();
  assert.equal(await b.evaluate(() => unread().length), 1);
  await b.press(".task-alert", "Enter");
  await b.waitForSelector("article h1");
  await synced(b);
  assert.match(await b.innerText("article h1"), /Review release notes/);
  assert.deepEqual((await read(eli)).prefs.alerts, []);
  await b.click("[data-a=taskSections]");
  await b.click('[data-a="section:Overview"]');
  await b.check("[data-change=muteTask]");
  await synced(b);
  await a.fill("[data-form=comment] input", "@eli.park again");
  await a.press("[data-form=comment] input", "Enter");
  await synced(a);
  assert.deepEqual((await read(eli)).prefs.alerts, []);
  await b.goto(host.url + "/#settings/notifications");
  await b.uncheck('[data-change="delivery:updates"]');
  await synced(b);
  assert.deepEqual((await read(eli)).prefs.quiet, ["updates"]);
  assert.equal((await read(sam)).prefs.quiet, undefined);
  await db.admin(sam, "remove", { id: reader.actor });
  await a.reload();
  await a.waitForSelector("header");
  await a.evaluate(() => openTask(1));
  assert.equal(await picker.locator("option").count(), 2);
});

test("Header Inbox restores a task, retries lost acknowledgements and checks stale targets", async (t) => {
  const { host, eli, sam, read, save } = await fixture(t);
  const browser = await browserFor(t);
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
  await save(sam, (_, t) => t.events.push([0, "@eli.park", "Today", "comment"]));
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
  assert.deepEqual((await read(eli)).prefs.alerts, []);
  await b.click('[data-a="unreadNotice:1"]');
  await synced(b);
  assert.deepEqual((await read(eli)).prefs.alerts, [1]);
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
  assert.deepEqual((await read(eli)).prefs.alerts, [1]);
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
  assert.equal(await b.locator(".bell").isVisible(), false);
  await b.click('aside [data-a="go:inbox"]');
  await capture(b, "inbox-desktop");
  await b.click('[data-a="unreadNotice:1"]');
  await synced(b);
  assert.equal(await b.locator('aside [data-a="go:inbox"] .count').innerText(), "1");
  await save(sam, (d) => (d.archived = [0]));
  await b.press(".content .task-alert", "Enter");
  await b.waitForSelector("#toast:text('no longer available')");
  assert.equal(await b.locator('aside [data-a="go:inbox"] .count').count(), 0);
  assert.equal(await b.locator(".bell .chat-unread").count(), 0);
  assert.deepEqual((await read(eli)).prefs.alerts, []);
  assert.deepEqual((await read(sam)).prefs.alerts, []);
});

test("Clearing the final prerequisite alerts the owner once and blocks early advances", async (t) => {
  const { sam, eli, read, save } = await fixture(t);
  await save(sam, (_, task) => {
    task.owner = 1;
    task.links = [{ v: 1, kind: "dependsOn", target: 2 }];
  });
  await save(eli, (d) => {
    d.alerts = [];
  });
  await assert.rejects(async () => save(sam, (_, task) => (task.s = 1)), /VK-2/);
  await save(sam, (d) => {
    d.tasks[1].s = 3;
  });
  assert.deepEqual((await read(eli)).prefs.alerts, [1]);
  assert.equal((await read(eli)).prefs.notices[0].reason, "unblocked");
  await save(eli, (d) => {
    d.alerts = [];
  });
  await save(sam, (d) => {
    d.tasks[1].title = "Done";
  });
  assert.deepEqual((await read(eli)).prefs.alerts, []);
});

async function inboxPage(browser, url, username) {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(url);
  await submitLogin(page, username);
  await synced(page);
  return page;
}

test("Watcher inbox isolates identical names, muted reconnects and removal before delivery", async (t) => {
  const { host, db, sam, eli, reader, read } = await fixture(t);
  const other = await fixture(t);
  assert.notEqual((await read(sam)).workspace, (await other.read(other.sam)).workspace);
  const original = (await other.read(other.eli)).prefs;
  const browser = await browserFor(t);
  const a = await inboxPage(browser, host.url, credentials.username);
  const b = await inboxPage(browser, host.url, "eli.park");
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
  assert.deepEqual((await read(sam)).shared.tasks[0].watchers, [eli.actor]);
  assert.deepEqual((await read(reader)).prefs.alerts ?? [], []);
  assert.deepEqual((await read(eli)).prefs.alerts, [1]);
  await reconnect();
  await b.waitForSelector("header");
  assert.equal(await b.locator(".bell").isVisible(), false);
  await b.click('aside [data-a="go:inbox"]');
  await b.press(".content .task-alert", "Enter");
  await b.waitForSelector("article h1:text('Review release notes')");
  await synced(b);
  assert.deepEqual((await read(eli)).prefs.alerts, []);
  await b.click('aside [data-a="go:inbox"]');
  await b.click('[data-a="unreadNotice:1"]');
  await synced(b);
  await b.reload();
  await b.waitForSelector("header");
  assert.equal(await b.evaluate(() => unread().length), 1);
  await b.click('aside [data-a="go:inbox"]');
  await b.press(".content .task-alert", "Enter");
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
  assert.deepEqual((await read(eli)).prefs.alerts, []);
  assert.equal(await b.evaluate(() => unread().length), 0);
  await overview(a);
  await watch.uncheck();
  await synced(a);
  assert.deepEqual((await read(sam)).shared.tasks[0].watchers ?? [], []);
  if (!(await b.locator("[data-change=muteTask]").isVisible())) await overview(b);
  await b.uncheck("[data-change=muteTask]");
  await synced(b);
  await b.context().setOffline(true);
  await mention();
  assert.deepEqual((await read(eli)).prefs.alerts, [1]);
  await db.admin(sam, "remove", { id: eli.actor });
  // A revoked session reloads itself. A second navigation can cancel that
  // reload and hide whether returning online cleared the private view.
  await b.context().setOffline(false);
  await b.waitForSelector(".gate [name=username]");
  assert.doesNotMatch(await b.innerText("body"), /Review release notes|Review the launch date/);
  assert.equal(await b.locator(".task-alert,.chat-unread").count(), 0);
  assert.deepEqual((await read(reader)).prefs.alerts ?? [], []);
  assert.deepEqual((await other.read(other.eli)).prefs, original);
});

test("Demotion withdraws a live review request and allows reassignment", async t => {
  const { host, db, sam, eli, read, save } = await fixture(t);
  await save(sam, (_, task) => { task.s = 2; task.reviewer = 1; });
  const browser = await browserFor(t);
  const b = await inboxPage(browser, host.url, "eli.park");
  const a = await inboxPage(browser, host.url, credentials.username);
  await b.getByRole("button", {name:"My work",exact:true}).click();
  await b.getByRole("button", {name:/^Review requests/}).click();
  const row = b.getByText(/Review release notes/).first();
  await row.waitFor();
  const before = await read(eli);
  assert.equal(before.prefs.notices[0].reason, "review");
  assert.deepEqual(before.prefs.alerts, [1]);
  await db.admin(sam, "role", { id: eli.actor, role: "viewer" });
  const after = await read(eli);
  assert.deepEqual(after.prefs.notices, []);
  assert.deepEqual(after.prefs.alerts, []);
  assert.ok(after.version > before.version);
  await row.waitFor({state:"hidden"});
  await a.waitForFunction(() => teamStatus(db.tasks[0]) === "Needs a reviewer");
  await save(sam, (_, task) => { task.reviewer = 0; });
  await a.waitForFunction(() => teamStatus(db.tasks[0]) === "Needs your review");
  await b.waitForFunction(() => db.tasks[0].reviewer === 0);
  assert.deepEqual((await read(eli)).prefs.alerts, []);
});

test("Restoring a board retires viewer approvals and withdraws pending reviews", async t => {
  const { host, sam, eli, read, save } = await fixture(t);
  const { backupWorkspace, restoreWorkspace } = await import("../store.js");
  const { reviewEvidence } = await import("../public/review.js");
  const { DatabaseSync } = await import("node:sqlite");
  await save(sam, data => {
    for (const task of data.tasks) {
      task.s = 2;
      task.reviewer = 1;
    }
  });
  await save(eli, (_, task) => {
    task.events.push([1, "Approved", "today", "decision", reviewEvidence(task)]);
    task.s = 3;
    task.decision = "Approved";
  });
  const prior = await read(eli);
  assert.deepEqual(prior.prefs.alerts, [2]);
  const file = join(host.dir, "check.json");
  const dest = join(host.dir, "restore");
  const native = process.env.VERITAS_TEST_NATIVE && (process.env.VERITAS_TEST_CLI || process.env.VERITAS_TEST_NATIVE);
  if (native) {
    const { execFileSync } = await import("node:child_process");
    const options = { env: { PATH: "", HOME: host.dir, VERITAS_DATA: host.dir }, timeout: 10_000 };
    execFileSync(native, ["backup", file], options);
    execFileSync(native, ["restore", file, dest], options);
  } else {
    backupWorkspace(host.dir, file);
    restoreWorkspace(file, dest);
  }
  const db = new DatabaseSync(join(dest, native ? "veritas-rust.sqlite" : "veritas.sqlite"), { readOnly: true });
  t.after(() => db.close());
  const accounts = native ? "accounts" : "users";
  const row = db.prepare(`SELECT role,prefs FROM ${accounts} WHERE slot=1`).get();
  assert.equal(row.role, "viewer");
  assert.deepEqual(JSON.parse(row.prefs).alerts, []);
  assert.deepEqual(JSON.parse(row.prefs).notices, []);
  const task = native
    ? JSON.parse(db.prepare("SELECT value FROM record_items WHERE field='tasks' ORDER BY position LIMIT 1").get().value)
    : JSON.parse(db.prepare("SELECT data FROM board").get().data).tasks[0];
  assert.equal(task.decision, "Earlier decision · review updated work");
  assert.deepEqual(task.events, prior.shared.tasks[0].events);
  assert.equal((await read(eli)).shared.tasks[0].decision, "Approved");
});

test("Shared reviews require an assigned account for either decision", async t => {
  const { sam, eli, read, save } = await fixture(t);
  const { reviewEvidence } = await import("../public/review.js");
  const { policyFor } = await import("../public/access.js");
  await save(sam, (_, task) => { task.s = 2; });
  const before = await read(eli);
  for (const actor of [sam, eli]) {
    const slot = (await read(actor)).slot;
    const board = { ...before.shared, accounts: before.accounts };
    assert.equal(policyFor(board, slot, "approve", board.tasks[0]).decision, "Denied");
    for (const label of ["Approved", "Changes requested"]) {
      await assert.rejects(async () => save(actor, (_, task) => {
        task.events.push([slot, label, "today", "decision", reviewEvidence(task)]);
        task.decision = label;
        task.s = label === "Approved" ? 3 : 1;
      }), /Only the assigned reviewer/);
    }
  }
  assert.equal((await read(sam)).revision, before.revision);
  await save(sam, (_, task) => { task.reviewer = 1; });
  await save(eli, (_, task) => {
    task.events.push([1, "Approved", "today", "decision", reviewEvidence(task)]);
    task.decision = "Approved";
    task.s = 3;
  });
  assert.equal((await read(sam)).shared.tasks[0].decision, "Approved");
});
