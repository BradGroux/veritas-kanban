import { browserFor } from "./browser-fixture.js";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { boardAccounts, start, launch, credentials, synced, watchPage } from "./support.js";

async function fixture(t) {
  const server = await start();
  t.after(() => server.close());
  const db = await boardAccounts(t, server);
  const owner = await db.auth("setup", credentials);
  const { code } = await db.admin(owner, "invite", {
    label: "Member",
  });
  const member = await db.auth("join", {
    ...credentials,
    code,
    name: "Alex",
    username: "alex",
  });
  const read = (actor) => db.read(actor);
  async function write(actor, patch) {
    const state = await read(actor);
    await db.write(actor, {
      ...state,
      name: state.accounts[state.slot].name,
      data: { ...state.shared, ...state.prefs, ...patch },
    });
  }
  await write(owner, {
    projects: ["Research", "Design"],
    types: ["Planning"],
    messages: [],
    templates: [],
    tasks: Array.from({ length: 32 }, (_, i) => ({
      id: i + 1,
      p: i === 31 ? 1 : 0,
      title: "Review " + (i + 1),
      owner: 0,
      reviewer: -1,
      type: 0,
      date: "",
      s: 0,
      minutes: 0,
      bin: "",
      checks: [],
      events: [],
    })),
  });
  return { server, db, owner, member, read, write };
}
async function freshBrowser(t) {
  const browser = await launch();
  t.after(() => browser.close());
  return browser;
}

async function open(t, server, auth, width = 1440, acquire = browserFor) {
  const browser = await acquire(t);
  const page = await browser.newPage({
    viewport: { width, height: 740 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  watchPage(t, page);
  if (auth)
    await page
      .context()
      .addCookies([{ name: auth.cookieName, value: auth.key, url: server.url }]);
  await page.goto(server.url + (auth ? "" : "/?personal"));
  await page.waitForSelector("header");
  await synced(page);
  return page;
}
async function shot(page, name) {
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll("dialog[open]")].every(
          (d) => d.scrollWidth <= d.clientWidth,
        ),
    ),
  );
  if (!process.env.PROJECT_DIR) return;
  await mkdir(process.env.PROJECT_DIR, { recursive: true });
  await page.screenshot({ path: join(process.env.PROJECT_DIR, name + ".png") });
}
test("Private project pins follow visibility and are pruned on move, archive and removal", async (t) => {
  const { server, owner, member, db, read, write } = await fixture(t);
  const pin = { id: 1, p: 0 };
  await write(member, { pins: [pin, pin, { id: 32, p: 0 }, { id: 1000, p: 1 }] });
  assert.deepEqual((await read(member)).prefs.pins, [pin]);
  assert.equal((await read(owner)).prefs.pins, undefined);
  assert.equal((await read(owner)).shared.pins, undefined);
  const tasks = (await read(owner)).shared.tasks;
  tasks[0].p = 1;
  await write(owner, { tasks });
  assert.deepEqual((await read(member)).prefs.pins, []);
  await write(member, { pins: [{ id: 1, p: 1 }] });
  tasks[0].bin = "archive";
  await write(owner, { tasks });
  assert.deepEqual((await read(member)).prefs.pins, []);
  await write(member, { pins: [{ id: 2, p: 0 }] });
  await write(owner, { archived: [0] });
  await write(owner, { archived: [] });
  assert.deepEqual((await read(member)).prefs.pins, []);
  await write(member, { pins: [{ id: 2, p: 0 }] });
  await db.admin(owner, "remove", { id: member.actor });
  assert.ok(!(await db.active(member)));
  const native = process.env.VERITAS_TEST_NATIVE;
  const sql = new DatabaseSync(join(server.dir, native ? "veritas-rust.sqlite" : "veritas.sqlite"), {
    readOnly: true,
  });
  try {
    assert.equal(
      JSON.parse(
        sql.prepare(native ? "SELECT prefs FROM accounts WHERE id=?" : "SELECT prefs FROM users WHERE id=?").get(member.actor)
          .prefs,
      ).pins,
      undefined,
    );
  } finally {
    sql.close();
  }
});
test("Header and keyboard restore individual filters, layout, rail, pins and scroll after switching and reload", async (t) => {
  const { server, owner, member, read, db } = await fixture(t);
  const page = await open(t, server, owner);
  const click = (key) => page.click(`[data-a="${key}"]`);
  await click("open:1");
  await click("more");
  await click("pinTask");
  await synced(page);
  await click("back");
  await page.waitForSelector(".pinned-tasks");
  await click("tab:1");
  await page.selectOption("[data-change=filter]", "1");
  await click("sidebar");
  await synced(page);
  await page.evaluate(() => scrollTo(0, 580));
  assert.equal(await page.evaluate(() => scrollY), 580);
  await page.keyboard.press("Alt+p");
  await page.waitForSelector(".project-picker input:focus");
  async function checkProjectIcon(entry, color) {
    const symbol = entry.locator(".project-symbol");
    assert.ok(await symbol.locator("svg").isVisible());
    const actual = await symbol.evaluate(el => {
      const style = getComputedStyle(el);
      const tile = el.getBoundingClientRect();
      const icon = el.querySelector("svg").getBoundingClientRect();
      return {
        color: el.style.getPropertyValue("--c"),
        shadow: style.boxShadow,
        image: style.backgroundImage,
        borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
        centered: Math.abs(icon.top + icon.bottom - tile.top - tile.bottom) < 2,
      };
    });
    assert.deepEqual(actual, {
      color, shadow: "none", image: "none",
      borders: ["0px", "0px", "0px", "0px"], centered: true,
    });
  }
  const colors = [];
  for (const [i, name] of ["Research", "Design"].entries()) {
    const color = await page.evaluate(i => projectColor(i), i);
    colors.push(color);
    for (const selector of [`[data-project="${i}"]:not([data-task])`, `aside [data-a="pr:${i}"]`]) {
      const entry = page.locator(selector).first();
      assert.equal((await entry.textContent()).trim(), name);
      await checkProjectIcon(entry, color);
    }
  }
  assert.notEqual(colors[0], colors[1]);
  await page.keyboard.type("des");
  await page.keyboard.press("Enter");
  await page.waitForSelector('.project-title:has-text("Design")');
  await checkProjectIcon(page.locator(".project-title"), colors[1]);
  assert.equal(await page.inputValue("[data-change=filter]"), "0");
  assert.equal(await page.locator("aside.collapsed").count(), 0);
  assert.equal(await page.evaluate(() => scrollY), 0);
  await click("tab:4");
  await synced(page);
  await page.locator(".project-title").press("Enter");
  await shot(page, "projects-desktop");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForSelector('.project-title:has-text("Research")');
  assert.equal(await page.evaluate(() => scrollY), 580);
  await page.waitForSelector("aside.collapsed");
  await page.reload();
  await page.waitForSelector("aside.collapsed");
  assert.equal(await page.inputValue("[data-change=filter]"), "1");
  assert.equal(await page.innerText(".tabs .chosen"), "List");
  await page.locator(".pinned-tasks button").waitFor();
  await click("pr:1");
  await page.waitForSelector('.project-title:has-text("Design")');
  assert.equal(await page.innerText(".tabs .chosen"), "Dashboard");
  await page.locator(".project-title").click();
  await page.click('[data-task="1"]');
  await page.waitForSelector(".back");
  await click("more");
  await click("pinTask");
  await synced(page);
  assert.deepEqual((await read(owner)).prefs.pins, []);
  assert.equal((await read(member)).prefs.projectViews, undefined);
  await db.admin(owner, "role", { id: member.actor, role: "viewer" });
  const other = await open(t, server, member, 320);
  await other.click('[data-a="open:1"]');
  await other.click('[data-a="more"]');
  await other.click('[data-a="pinTask"]');
  await synced(other);
  assert.deepEqual((await read(member)).prefs.pins, [{ p: 0, id: 1 }]);
  assert.deepEqual((await read(owner)).prefs.pins, []);
});
test("Project switching preserves a rename started before or during the request", async (t) => {
  const { server, owner } = await fixture(t);
  const page = await open(t, server, owner);
  const card = page.locator('.card[data-a="open:1"]');
  const input = page.locator(".rename-task input");
  const design = page.locator('[data-a="pr:1"]');
  await card.press("F2");
  await input.fill("Pending title");
  await design.click();
  const notice = page.locator("#toast").filter({ hasText: /current edit/ });
  await notice.waitFor({ timeout: 2000 });
  assert.equal(await input.inputValue(), "Pending title");
  await input.press("Escape");

  // Pause only the explicit switch so a background poll cannot consume the delay.
  await page.evaluate(() => {
    const original = api;
    const hold = new Promise((resolve) => (window.releaseSwitch = resolve));
    api = async (...args) => {
      if (args[0] !== "state" || args[2]) return original(...args);
      api = original;
      const state = await original(...args);
      window.waitingForSwitch = true;
      await hold;
      return state;
    };
  });
  await design.click();
  await page.waitForFunction(() => window.waitingForSwitch);
  await card.press("F2");
  await input.fill("Late title");
  await page.evaluate(() => window.releaseSwitch());
  await notice.waitFor({ timeout: 2000 });
  assert.equal(await input.inputValue(), "Late title");
  assert.equal(await page.innerText(".project-title"), "Research");
  await input.press("Enter");
  await synced(page);
  await design.click();
  await page.waitForSelector('.project-title:has-text("Design")');
  await page.click('[data-a="pr:0"]');
  await card.getByText("Late title").waitFor();
});

test("Failed and stale switches leave the current board in place", async (t) => {
  const { server, owner, write } = await fixture(t);
  const page = await open(t, server, owner);
  await page.click(".project-label");
  await page.context().setOffline(true);
  await page.click('[data-project="1"]');
  await page.waitForSelector("dialog [role=alert]:not(:empty)");
  assert.match(await page.innerText("dialog [role=alert]"), /connection/);
  assert.equal(await page.innerText(".project-title"), "Research");
  await page.context().setOffline(false);
  await write(owner, { archived: [1] });
  await page.click('[data-project="1"]');
  await page
    .locator("dialog [role=alert]")
    .filter({ hasText: "no longer available" })
    .waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.innerText(".project-title"), "Research");
});
test("Personal project guide and pins work offline at phone width", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const page = await open(t, server, null, 320);
  const click = (key) =>
    page.locator(`[data-a="${key}"]:visible`).first().click();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await page.context().setOffline(true);
  await click("menu");
  await click("theme");
  await click("menu");
  await click("project");
  const form = page.locator("[data-form=project]");
  await page.evaluate(await readFile("node_modules/axe-core/axe.min.js", "utf8"));
  await form.locator("[name=title]").fill("Workshop");
  await form.locator("summary").click();
  assert.equal(await form.locator("[name=projectOwner]").inputValue(), "-1");
  await form.locator("[name=repository]").fill("studio/workshop");
  await form.locator("[name=environment]").fill("Local");
  await form
    .locator("[name=guide]")
    .fill("Check the schedule <before> opening.");
  await form.locator(".primary").click();
  await synced(page);
  await click("new");
  await page.fill(".screen [name=title]", "Publish hours");
  await page.click(".screen .primary");
  await synced(page);
  await click("more");
  await click("pinTask");
  await synced(page);
  await click("back");
  await page.reload();
  await page.waitForSelector("header");
  assert.ok(await page.locator(".project-title .project-symbol svg").isVisible());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.locator(".project-title").click();
  await page.click("dialog summary");
  assert.match(await page.innerText("dialog"), /schedule <before>/);
  await shot(page, "projects-phone-dark");
  await page.click("dialog [data-task]");
  await page.waitForSelector(".back");
  assert.equal(await page.evaluate(() => task().title), "Publish hours");
});

test("Board defaults survive a browser restart, preserve overrides and stay private on shared devices", async (t) => {
  const { server, owner, member, read, db } = await fixture(t);
  const page = await open(t, server, owner, 1440, freshBrowser);
  const press = (key) =>
    page
      .locator('[data-a="' + key + '"]:visible')
      .first()
      .press("Enter");
  await press("tab:1");
  await press("sortTasks:1");
  await press("sortTasks:1");
  await press("options");
  await page.selectOption("[data-change=taskFilter]", "2");
  await synced(page);
  await page
    .getByText("No tasks match these filters.", { exact: false })
    .first()
    .waitFor();
  await press("go:settings");
  await press("directory");
  await press("directory:board");
  const form = page.locator("form[data-form=boardDefaults]");
  assert.match(await form.innerText(), /Only you see these settings.*changes it for the team/);
  await form.locator("[name=layout]").selectOption("list");
  await form.locator("[type=reset]").press("Enter");
  assert.equal(await form.locator("[name=layout]").inputValue(), "project");
  await form.locator("[name=compact]").press("Space");
  await form.locator("[name=owner]").press("Space");
  await form.locator("[name=expanded]").press("Space");
  await page.route(
    "**/api/save",
    (r) => r.fulfill({ status: 503, json: { error: "Retry later" } }),
    { times: 1 },
  );
  await form.locator(".primary").press("Enter");
  await page.waitForSelector("dialog.sync-warning");
  assert.equal((await read(owner)).prefs.boardDefaults, undefined);
  await page.getByRole("button", { name: "Retry", exact: true }).press("Enter");
  await synced(page);
  await shot(page, "preferences-desktop");
  await page.evaluate(() => action("theme"));
  await synced(page);
  assert.equal((await read(owner)).prefs.boardDefaults.expanded, true);
  await page.evaluate(() => visitSettings("notifications", ""));
  const groups = ["mentions", "assignments", "updates"];
  for (const group of groups) {
    await page.uncheck('[data-change="delivery:' + group + '"]');
    await synced(page);
  }
  assert.deepEqual((await read(owner)).prefs.quiet.slice().sort(), groups.slice().sort());
  assert.equal((await read(owner)).shared.quiet, undefined);
  assert.equal((await read(member)).prefs.quiet?.length ?? 0, 0);
  assert.equal((await read(owner)).prefs.boardDefaults.owner, false);
  assert.equal((await read(owner)).shared.boardDefaults, undefined);
  assert.equal((await read(member)).prefs.boardDefaults, undefined);
  await press("pr:1");
  await page.waitForSelector(".board.compact");
  assert.equal(await page.locator(".card .avatar").count(), 0);
  await press("open:32");
  await page.waitForSelector(".back");
  assert.equal(await page.locator(".task-context").count(), 0);
  await press("back");
  await synced(page);
  const state = await page.context().storageState();
  await page.context().browser().close();
  const browser = await freshBrowser(t);
  const next = await browser.newPage({
    storageState: state,
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
  });
  next.setDefaultTimeout(5000);
  await next.goto(server.url);
  await next.waitForSelector(".board.compact");
  assert.deepEqual(await next.evaluate(() => db.quiet.slice().sort()), groups.slice().sort());
  assert.equal(await next.evaluate(() => db.boardDefaults.expanded), true);
  assert.equal(await next.evaluate(() => p), 1);
  await next.evaluate(() => switchProject(0));
  await next.waitForSelector("[data-a=clearTasks]");
  assert.equal(await next.innerText(".tabs .chosen"), "List");
  assert.equal(await next.evaluate(() => projectPrefs().descending), true);
  await next.locator("[data-a=clearTasks]").press("Enter");
  await synced(next);
  await next.click("[data-a=options]");
  await next.click("[data-a=resetProjectView]");
  await synced(next);
  assert.equal((await read(owner)).prefs.projectViews[0], undefined);
  await next.evaluate(() => visitSettings("board", ""));
  await shot(next, "preferences-phone");
  await next
    .locator("form[data-form=boardDefaults] [value=reset]")
    .press("Enter");
  await synced(next);
  assert.equal((await read(owner)).prefs.boardDefaults, undefined);
  await next
    .context()
    .addCookies([{ name: member.cookieName, value: member.key, url: server.url }]);
  await next.goto(server.url);
  await next.waitForSelector(".board");
  assert.equal(await next.evaluate(() => p), 0);
  assert.equal(await next.locator(".compact").count(), 0);
  await db.admin(owner, "remove", { id: member.actor });
  await next.reload();
  await next.waitForSelector(".gate input");
  assert.equal(await next.locator(".card").count(), 0);
});

test("Invalid saved views and blocked device storage fall back to accessible defaults", async (t) => {
  const { server, owner, write } = await fixture(t);
  const page = await open(t, server, owner);
  await page.evaluate(() => homePreference("project", 1));
  await write(owner, { archived: [1] });
  await page.reload();
  await page.waitForSelector(".card");
  assert.equal(await page.evaluate(() => p), 0);
  await write(owner, { archived: [] });
  const result = await page.evaluate(() =>
    cleanBoardPreferences({
      projects: ["A"],
      accounts: [{ role: "removed" }],
      projectViews: {
        0: {
          filter: 1,
          tasks: 66,
          layout: 8,
          sortBy: 77,
          compact: true,
          search: "private",
        },
        7: { layout: 1 },
      },
      boardDefaults: { layout: "secret", draft: "private", checks: false },
    }),
  );
  assert.deepEqual(result.projectViews, { 0: { compact: true } });
  assert.deepEqual(result.boardDefaults, { checks: false });
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new Error("blocked");
      },
    }),
  );
  await page.reload();
  await page.waitForSelector(".card");
  await page.goto(server.url + "/?task=32");
  await page.waitForSelector(".back");
  assert.equal(await page.evaluate(() => task().id), 32);
});
test("Two browser profiles retain distinct layouts through a shared blocker, reconnect and archived destination", async (t) => {
  const { server, owner, member, read } = await fixture(t);
  const a = await open(t, server, owner),
    b = await open(t, server, member);
  const click = async (page, key) => {
    await page
      .locator('[data-a="' + key + '"]:visible')
      .first()
      .click();
    await synced(page);
  };
  const initial = await read(owner);
  await click(a, "go:library");
  await click(a, "tab:1");
  await a.getByText("Review launch pricing", { exact: true }).first().waitFor();
  await click(a, "pr:0");
  await click(a, "tab:1");
  await a.selectOption("[data-change=filter]", "1");
  await synced(a);
  await click(a, "sortTasks:5");
  await click(b, "tab:1");
  await click(b, "sortTasks:6");
  await click(b, "tab:0");
  assert.deepEqual((await read(owner)).shared, initial.shared);
  assert.equal((await read(owner)).revision, initial.revision);
  await click(b, "options");
  await click(b, "density");
  await b.keyboard.press("Escape");
  await Promise.all([a.reload(), b.reload()]);
  const layouts = async () => {
    await a.waitForSelector(".project-title");
    await b.waitForSelector(".project-title");
    assert.equal(await a.innerText(".tabs .chosen"), "List");
    assert.equal(await a.getAttribute('[data-a="sortTasks:5"]', "aria-pressed"), "true");
    assert.equal(await b.innerText(".tabs .chosen"), "Board");
    assert.equal(await a.inputValue("[data-change=filter]"), "1");
    assert.equal(await b.inputValue("[data-change=filter]"), "0");
  };
  await layouts();
  await b.waitForSelector(".compact .card");
  assert.equal((await read(member)).revision, initial.revision);
  await click(a, "open:1");
  await click(a, "more");
  await click(a, "block");
  await a.fill(".inline-editor [name=title]", "Awaiting venue");
  await a.click(".inline-editor .primary");
  await synced(a);
  const card = b.locator('.card[data-a="open:1"]');
  await card.getByText(/Awaiting venue/).waitFor();
  await shot(b, "member-blocked");
  await click(a, "back");
  await b.context().setOffline(true);
  await click(a, "open:1");
  await click(a, "unblock");
  await click(a, "back");
  await b.context().setOffline(false);
  await b.reload();
  await card.waitFor();
  assert.doesNotMatch(await card.innerText(), /Awaiting venue/);
  await shot(b, "member-reconnected");
  await layouts();
  await click(b, "pr:1");
  await b.waitForSelector('.project-title:has-text("Design")');
  await click(a, "pr:1");
  await click(a, "options");
  await click(a, "archiveProject");
  await b.reload();
  await b.waitForSelector('.project-title:has-text("Research")');
  assert.equal(await b.locator('[data-a="pr:1"]').count(), 0);
  await click(a, "pr:0");
  await layouts();
  await click(b, "tab:1");
  assert.equal(await b.getAttribute('[data-a="sortTasks:6"]', "aria-pressed"), "true");
});
for (const operation of ["edit", "start"])
  test(
    operation + " a starter on an existing board without a saved library",
    async (t) => {
      const { server, owner, read } = await fixture(t);
      const page = await open(t, server, owner);
      const click = (key) =>
        page
          .locator('[data-a="' + key + '"]:visible')
          .first()
          .click();
      await click("go:library");
      await click("tab:1");
      await click(operation === "edit" ? "sop:1" : "startSop:1");
      await page.fill(".screen [name=title]", "December pricing");
      await page.click(".screen .primary");
      if (operation === "edit")
        await page.click("dialog.sop-save [value=publish]");
      await synced(page);
      const result = (await read(owner)).shared;
      assert.equal(result.sops.length, 3);
      assert.equal(result.actions.length, 3);
      if (operation === "edit") {
        assert.equal(result.sops[1].history[0].name, "Review launch pricing");
        assert.equal(result.sops[1].version, 2);
      } else
        assert.equal(result.tasks[0].procedure.name, "Review launch pricing");
    },
  );

test("Removing an owner while a task is open clears the project and saved view filters", async (t) => {
  const { server, db, owner, member, read, write } = await fixture(t);
  const { code } = await db.admin(owner, "invite", {
    label: "Taylor",
  });
  await db.auth("join", {
    ...credentials,
    code,
    name: "Taylor",
    username: "taylor",
  });
  const tasks = (await read(owner)).shared.tasks;
  tasks[0].owner = 1;
  tasks[1].owner = 2;
  await write(owner, {
    tasks,
    views: [{ title: "Alex's list", p: 0, view: 1, filter: 2 }],
  });
  const page = await open(t, server, owner);
  const select = page.locator("[data-change=filter]");
  await page.click('[data-a="apply:0"]');
  await synced(page);
  assert.equal(await select.inputValue(), "2");
  await page.click('[data-a="open:1"]');
  await page.waitForSelector(".detail");
  await db.admin(owner, "remove", { id: member.actor });
  await page.evaluate(() => syncWorkspace());
  await page.waitForFunction(() => db.accounts[1].role === "removed");
  await page.click('[data-a="back"]');
  const check = async () => {
    assert.equal(await select.inputValue(), "0");
    assert.equal(await select.locator('option[value="2"]').count(), 0);
    assert.equal(await page.innerText(".tabs .chosen"), "List");
    await page.waitForSelector('[data-a="open:2"]');
  };
  await check();
  await page.click('[data-a="apply:0"]');
  await synced(page);
  await check();
  await page.reload();
  await check();
  await select.selectOption("3");
  await synced(page);
  await page.reload();
  assert.equal(await select.inputValue(), "3");
  assert.equal(await select.locator("option:checked").innerText(), "Taylor");
  await page.waitForSelector('[data-a="open:2"]');
  assert.equal(await page.locator('[data-a="open:1"]').count(), 0);
});

test("An empty restored List resets without leaking filters or private fields to another account", async (t) => {
  const { server, owner, member, read } = await fixture(t);
  const page = await open(t, server, owner, 390);
  await page.click('[data-a="tab:1"]');
  await page.click("[data-a=options]");
  await page.selectOption("[data-change=taskFilter]", "2");
  await synced(page);
  const saved = (await read(owner)).prefs.projectViews[0];
  assert.equal(saved.layout, 1);
  assert.equal(saved.tasks, 2);
  assert.deepEqual(Object.keys(saved).sort(), ["filter", "layout", "tasks"]);
  assert.equal((await read(owner)).shared.projectViews, undefined);
  assert.equal((await read(member)).prefs.projectViews, undefined);
  const alternate = await fixture(t);
  assert.notEqual(alternate.db.workspace, (await read(owner)).workspace);
  // Loopback cookies apply to every port, so switch session and origin together.
  await page.goto("about:blank");
  await page.context().addCookies([{name: alternate.owner.cookieName, value: alternate.owner.key,url:alternate.server.url}]);
  await page.goto(alternate.server.url);
  await page.waitForSelector(".card");
  assert.equal(await page.evaluate(() => session.workspace), alternate.db.workspace);
  assert.equal(await page.evaluate(() => Object.keys(projectPrefs()).length), 0);
  await page.click('[data-a="tab:1"]');
  await synced(page);
  const second = (await alternate.read(alternate.owner)).prefs.projectViews[0];
  assert.equal(second.layout, 1);
  assert.notEqual(second.tasks, 2);
  assert.deepEqual((await read(owner)).prefs.projectViews[0], saved);
  await page.goto("about:blank");
  await page.context().addCookies([{ name: owner.cookieName, value: owner.key, url: server.url }]);
  await page.goto(server.url);
  await page.getByText("No tasks match these filters.", { exact: false }).first().waitFor();
  assert.deepEqual((await alternate.read(alternate.owner)).prefs.projectViews[0], second);
  // Switch while the empty filter is active, before the owner clears it.
  await page.context().addCookies([{ name: member.cookieName, value: member.key, url: server.url }]);
  await page.reload();
  // The address still names the List, without the other account's filter.
  await page.locator('main [data-a="open:1"]').first().waitFor();
  assert.equal(await page.evaluate(() => Object.keys(projectPrefs()).length), 0);
  assert.deepEqual((await read(owner)).prefs.projectViews[0], saved);
  await page.context().addCookies([{ name: owner.cookieName, value: owner.key, url: server.url }]);
  await page.reload();
  await page.getByText("No tasks match these filters.", { exact: false }).first().waitFor();
  await page.locator("[data-a=options]").press("Enter");
  await page.locator("[data-a=resetProjectView]").press("Enter");
  await synced(page);
  await page.waitForSelector(".card");
  assert.equal((await read(owner)).prefs.projectViews[0], undefined);
  await page.reload();
  await page.waitForSelector(".card");
  assert.equal(await page.locator("[data-a=clearTasks]").count(), 0);
  await page.context().addCookies([{ name: member.cookieName, value: member.key, url: server.url }]);
  await page.goto(server.url);
  await page.waitForSelector(".card");
  assert.equal(await page.evaluate(() => Object.keys(projectPrefs()).length), 0);
});

test("A stale project guide closes after archiving and access loss", async t => {
  const {server, owner, member, db, write} = await fixture(t);
  await write(owner, {projectInfo: [
    {manager: -1, landing: 0},
    {manager: -1, landing: 0, guide: "Use approved launch assets", runbooks: "Asset register"},
  ]});
  const page = await open(t, server, member);
  // Native close events are queued. Reopen in the same turn to exercise the race.
  assert.equal(await page.evaluate(() => {
    showProjects();
    document.querySelector(".project-picker").close();
    showProjects();
    const count = document.querySelectorAll(".project-picker").length;
    document.querySelector(".project-picker[open]").close();
    return count;
  }), 1);
  const picker = page.locator(".project-picker");
  await page.keyboard.press("Alt+p");
  await picker.locator("input").fill("Rese");
  assert.equal(await picker.locator("summary").count(), 0);
  await picker.locator("input").fill("Des");
  await picker.locator("summary").click();
  const pickerText = await picker.innerText();
  assert.match(pickerText, /Use approved launch assets/);
  assert.doesNotMatch(pickerText, /Repository/);
  // Change access inside the switch read. A periodic refresh before the
  // click can otherwise reload the workspace while the picker is open.
  async function changeOnSwitch(button, action) {
    const changed = Promise.withResolvers();
    await page.exposeFunction(action, async () => {
      const id = member.actor;
      if (action === "demoteMember")
        await db.admin(owner, "role", { id, role: "viewer" });
      else await db.admin(owner, "remove", { id });
      changed.resolve();
    });
    await button.evaluate((el, name) => {
      el.addEventListener("click", () => {
        const original = api;
        api = async (...args) => {
          if (args[0] === "state") {
            api = original;
            await window[name]();
          }
          return original(...args);
        };
      }, { once: true });
    }, action);
    await button.click();
    // A click can return before the host finishes saving the access change.
    const timer = setTimeout(() => changed.reject(Error(action + " did not finish")), 6000);
    try { await changed.promise; } finally { clearTimeout(timer); }
  }
  await changeOnSwitch(picker.locator('[data-project="1"]'), "demoteMember");
  await page.waitForFunction(() => db.accounts[me].role === "viewer");
  await page.waitForSelector('.project-title:has-text("Design")');
  await page.keyboard.press("Alt+p");
  await picker.locator("input").fill("Research");
  await picker.locator('[data-project="0"]').click();
  await page.waitForSelector('.project-title:has-text("Research")');
  await page.keyboard.press("Alt+p");
  await picker.locator("summary").click();
  await write(owner, { archived: [1] });
  await picker.locator('[data-project="1"]').click();
  await picker.getByText(/no longer available/).waitFor();
  assert.doesNotMatch(await picker.innerText(), /Use approved launch assets|Asset register/);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Alt+p");
  await changeOnSwitch(picker.locator('[data-project="0"]'), "removeMember");
  await page.waitForSelector(".gate input");
  assert.equal(await picker.count(), 0);
  assert.doesNotMatch(await page.innerText("body"), /Research|Design|Use approved launch assets/);
});

test("Demotion during background refresh closes the picker before selection", async t => {
  const { server, owner, member, db } = await fixture(t);
  const page = await open(t, server, member);
  await page.keyboard.press("Alt+p");
  const picker = page.locator(".project-picker");
  await picker.locator('[data-project="1"]').waitFor();
  const reload = page.waitForEvent("load");
  await db.admin(owner, "role", { id: member.actor, role: "viewer" });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await reload;
  await page.waitForSelector("header");
  await page.waitForFunction(() => db.accounts[me].role === "viewer");
  assert.equal(await picker.count(), 0);
  await page.keyboard.press("Alt+p");
  assert.equal(await picker.locator(".import-start").count(), 0);
  await picker.locator('[data-project="1"]').click();
  await page.waitForSelector('.project-title:has-text("Design")');
});

test("Project appearance is shared, editable, reversible and uses preset colors", async (t) => {
  const { server, owner, member, read } = await fixture(t);
  const page = await open(t, server, owner);
  const other = await open(t, server, member);
  const sidebar = 'aside [data-a="pr:0"] .project-symbol';
  await other.waitForSelector(sidebar + '[data-symbol="FolderKanban"]');
  const edit = async () => {
    await page.evaluate(() => action("rename"));
    await page.click(".project-trigger");
  };
  await edit();
  await page.click('[data-symbol-choice="GitBranch"]');
  await page.click('.project-tones [aria-label="Teal"]');
  await shot(page, "appearance-edit");
  await page.setViewportSize({width:320,height:900});
  await shot(page, "appearance-edit-phone");
  await page.setViewportSize({width:1440,height:900});
  await page.click('[data-form=rename] .primary');
  await synced(page);
  await other.waitForSelector(sidebar + '[data-symbol="GitBranch"]');
  assert.equal((await read(member)).shared.projectInfo[0].color, "Teal");
  await page.reload();
  await page.waitForSelector(".project-title [data-symbol=GitBranch]");
  await page.keyboard.press("Alt+p");
  await page.waitForSelector('.project-picker [data-project="0"] [data-symbol=GitBranch]');
  await page.keyboard.press("Escape");
  await edit();
  await page.click(".reset-symbol");
  await page.waitForSelector(".project-trigger [data-symbol=FolderKanban]");
  await page.click('[data-form=rename] [data-a=closeActions]');
  assert.equal((await read(owner)).shared.projectInfo[0].icon, "GitBranch");
  await edit();
  await page.click(".reset-symbol");
  await page.click('[data-form=rename] .primary');
  await synced(page);
  assert.equal((await read(member)).shared.projectInfo[0].icon, "FolderKanban");
  assert.equal((await read(member)).shared.projectInfo[0].color, "Teal");
});

test("Project appearance works offline with keyboard, preset colors and both themes", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const page = await open(t, server);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await page.context().setOffline(true);
  await page.evaluate(() => action("project"));
  const form = page.locator("[data-form=project]");
  await page.evaluate(await readFile("node_modules/axe-core/axe.min.js", "utf8"));
  await form.locator("[name=title]").fill("Product launch");
  const trigger = form.locator(".project-trigger");
  await trigger.press("Enter");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await form.locator(".project-trigger [data-symbol=Folder]").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
  await trigger.click();
  for (const dark of [false, true]) {
    await page.evaluate(dark => { db.systemTheme = false; db.dark = dark; refreshAppearance(); }, dark);
    for (const width of [320, 390, 720, 1024, 1440]) {
      await page.setViewportSize({width, height:900});
      await form.locator('[data-symbol-choice="Flag"]').click();
      await form.locator('.project-tones [aria-label="Purple"]').click();
      await page.mouse.move(1, 1);
      await page.evaluate(() => scrollTo(0,0));
      await shot(page, "appearance-" + width + (dark ? "-dark" : "-light"));
      const issues = await form.evaluate(async f => {
        const { violations } = await axe.run(f, {runOnly: {type:"tag", values:["wcag2a","wcag2aa","wcag21aa","wcag22aa"]}});
        return violations.map(v => [v.id, v.nodes.map(n => n.target)]);
      });
      assert.deepEqual(issues, []);
      const result = await form.evaluate(f => {
        const panel = f.querySelector(".project-appearance");
        const icon = f.querySelector(".project-trigger .project-symbol");
        const symbols = panel.querySelectorAll(".symbol-choices button");
        const colors = panel.querySelectorAll(".project-tones button");
        const failures = [];
        const ctx = document.createElement("canvas").getContext("2d", {willReadFrequently:true});
        function luminance(color) {
          ctx.fillStyle = color;
          ctx.fillRect(0,0,1,1);
          const [r,g,b] = Array.from(ctx.getImageData(0,0,1,1).data, n => {
            const v = n / 255;
            return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
          });
          return .2126*r + .7152*g + .0722*b;
        }
        function contrast(a,b) {
          const x = luminance(a), y = luminance(b);
          return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
        }
        for (const button of symbols) {
          button.click();
          const preview = f.querySelector(".project-trigger .project-symbol");
          if (!button.querySelector("svg") || preview.dataset.symbol !== button.dataset.symbolChoice ||
              !preview.querySelector("svg") || button.ariaPressed !== "true") failures.push(button.title);
        }
        for (const button of colors) {
          button.click();
          const swatch = getComputedStyle(button.querySelector("span"));
          const badge = getComputedStyle(f.querySelector(".project-trigger .project-symbol"));
          if (f.elements.projectTone.value !== button.title ||
              projectPalette[button.title] !== button.style.getPropertyValue("--tone").trim() ||
              contrast(swatch.backgroundColor, getComputedStyle(panel.firstElementChild).backgroundColor) < 3 ||
              contrast(swatch.backgroundColor, swatch.color) < 3 ||
              contrast(badge.backgroundColor, badge.color) < 3 ||
              button.ariaPressed !== "true") failures.push(button.title);
        }
        return [symbols.length, colors.length, failures, panel.scrollWidth <= panel.clientWidth + 1,
          document.documentElement.scrollWidth <= innerWidth, !!icon];
      });
      assert.deepEqual(result, [36,12,[],true,true,true], String(width));
    }
  }
  await form.locator('[data-symbol-choice="Flag"]').click();
  assert.equal(await form.locator('[type=color],[name=hex],[name=custom]').count(), 0);
  await form.locator('.project-tones [aria-label="Green"]').click();
  await form.locator(".primary").click();
  await synced(page);
  await page.reload();
  await page.waitForSelector(".project-title [data-symbol=Flag]");
  assert.equal(await page.evaluate(() => projectInfo(p).color), "Green");
  for (const dark of [false, true]) {
    await page.evaluate(dark => { db.systemTheme = false; db.dark = dark; refreshAppearance(); }, dark);
    await shot(page, dark ? "project-dark" : "project-light");
    await page.keyboard.press("Alt+p");
    await page.waitForSelector(".project-picker [data-symbol=Flag]");
    await shot(page, dark ? "switcher-dark" : "switcher-light");
    await page.keyboard.press("Escape");
  }
});
