import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { saveKey, credentials, signup, start, synced, watchPage } from "./support.js";

async function setup(t, personal) {
  const host = await start();
  t.after(() => host.close());
  const browser = await browserFor(t);
  const context = await browser.newContext({
    viewport: { width: personal ? 390 : 1280, height: 844 },
    colorScheme: personal ? "dark" : "light",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  watchPage(t, page);
  if (personal) {
    await page.goto(host.url + "/?personal");
    await page.waitForSelector("header");
  } else await signup(page, host.url);
  await page.evaluate(() => {
    db.tasks.push({
      id: 1,
      title: "Publish bulletin",
      desc: "Autumn issue",
      type: 0,
      p: 0,
      s: 0,
      owner: -1,
      reviewer: -1,
      bin: "",
      date: "",
      minutes: 0,
      block: "Awaiting photos",
      checks: [["Verify layout", false]],
      events: [],
      output: "",
      labels: ["Seasonal"],
      module: "Editorial",
      modules: ["Subscriptions", "Checkout"],
      notes: "Refund window",
      legacyId: "task_billing_2025",
    });
    commit();
  });
  await synced(page);
  return page;
}
for (const personal of [true, false])
  test(
    "Search current work, commands and previous settings labels on " +
      (personal ? "personal" : "team") +
      " board",
    async (t) => {
      const page = await setup(t, personal);
      const query = page.locator("[name=query]");
      const find = async (text) => {
        await page.keyboard.press("Control+k");
        await query.fill(text);
      };
      await find("photos vk-1 project issue autumn bulletin content");
      const task = page.locator('#hits [data-a="open:1"]');
      assert.match(await task.innerText(), /Blocked · Awaiting photos/);
      for (const phrase of [
        "subscriptions refund checkout seasonal",
        "window editorial bulletin #1 autumn project",
        "task_billing_2025 layout",
      ]) {
        await query.fill(phrase);
        assert.equal(await task.count(), 1, phrase);
      }
      await query.fill("seasonal editorial");
      await task.waitFor();
      await query.fill("verify layout");
      assert.equal(await task.count(), 1);
      assert.match(await task.innerText(), /Blocked · Awaiting photos/);
      await query.fill("a");
      const groups = await page.locator("#hits h2").allTextContents();
      assert.ok(groups.length > 1);
      assert.deepEqual(groups, [...new Set(groups)]);
      await query.fill("project");
      if (process.env.SEARCH_DIR) {
        await mkdir(process.env.SEARCH_DIR, { recursive: true });
        await page.screenshot({
          path:
            process.env.SEARCH_DIR + (personal ? "/phone.png" : "/desktop.png"),
          fullPage: true,
        });
      }
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await query.press("ArrowDown");
      assert(await task.evaluate((el) => el === document.activeElement));
      await page.keyboard.press("ArrowUp");
      assert(await query.evaluate((el) => el === document.activeElement));
      await query.fill("core appearance");
      await page.waitForSelector('#hits [data-a="directory:profile"]');
      await query.press("Escape");
      if (!personal) {
        await page.click('[data-a="search"]');
        await query.press("Escape");
        assert.equal(
          await page.evaluate(() => document.activeElement.dataset.a),
          "search",
        );
      }
      const before = await page.evaluate(() => isDark(db));
      await find("theme change");
      await query.evaluate((el) => {
        for (let i = 0; i < 2; i++)
          el.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              bubbles: true,
              cancelable: true,
            }),
          );
      });
      await page.waitForFunction(
        (expected) => isDark(db) === expected,
        !before,
      );
      await synced(page);
      assert.equal(await page.evaluate(() => isDark(db)), !before);
      for (const [label, command, destination] of [
        ["Home", "go:mine", "mine"],
        ["Playbooks", "homePlaybooks", "library"],
        ["Activity", "allActivity", "inbox"],
      ]) {
        await find(label);
        await page.locator('#hits [data-a="' + command + '"]').press("Enter");
        await page.waitForFunction(target => page === target, destination);
        if (destination === "library")
          assert.equal(await page.evaluate(() => view), 1);
        if (destination === "inbox")
          assert.equal(await page.evaluate(() => view), 2);
      }
      await find("Team workspaces");
      await page.locator('#hits [data-a="workspaces"]').press("Enter");
      await page.getByRole("dialog", { name: "Switch workspace" }).waitFor();
      await page.keyboard.press("Escape");
      await find("ranking");
      for (const [command, aliases] of [
        ["go:chat", [personal ? "Ask AI" : "Team chat", "Board Chat", "Go to Board Chat"]],
        ...(personal ? [] : [["askAI", ["Ask AI", "private chat"]]]),
        ["go:squad", ["Squad Chat", "Go to Squad Chat"]],
        ["go:mine", ["Go to Home"]],
        ["go:project", ["Go to Projects"]],
        ["workspaces", ["Go to Team workspaces"]],
        ["allActivity", ["Go to Activity", "feed", "log", "history"]],
        ["projectTab:0", ["kanban", "home", "main"]],
        ["projectTab:2", ["someday", "maybe", "later"]],
        ["projectTab:3", ["done", "completed", "old"]],
        ["reportTab:1", ["audit", "reasoning", "assumptions"]],
        ["reportTab:2", ["time", "breakdown", "export", "billing", "report"]],
        ["guide", ["Go to Getting started"]],
        ["help", ["Go to Keyboard shortcuts"]],
        ["new", ["New Task", "create task", "task new"]],
        ["theme", ["Switch to Dark Mode", "Switch to Light Mode", "appearance"]],
        ["showList", ["table", "board list", "rank tasks", "show list view"]],
        ["homePlaybooks", ["runs", "automation", "run workflow", "workflow start", "workflows", "start workflow", "Go to Playbooks", "Go to Workflows"]],
        ["go:library", ["repeatable", "task", "apply template", "task template", "templates", "Go to Templates"]],
        ["go:reports", ["reports overview", "Go to Reports overview"]],
        ["go:settings", ["open settings", "preferences", "config", "Go to Settings"]],
        ["directory:diagnostics", ["logs", "diagnostics", "health check", "Open Logs and Diagnostics"]],
      ]) {
        for (const alias of aliases) {
          await query.fill(alias);
          assert.equal(await page.locator('#hits [data-a="' + command + '"]').count(), 1, alias);
        }
      }
      await query.fill("ranking");
      await page.waitForSelector('#hits [data-a="showList"]');
      await query.fill("list view");
      await query.press("Enter");
      await page.waitForSelector('.tabs .chosen:text-is("List")');
      await synced(page);
      for (const [phrase, sort] of [["blocked first", 5], ["soon due", 6]]) {
        await find(phrase);
        await page.locator('#hits [data-a="showList:' + sort + '"]').press("Enter");
        await page.waitForSelector('[data-a="sortTasks:' + sort + '"][aria-pressed="true"]');
        await synced(page);
      }
      await find("task create");
      await query.press("Enter");
      await page.waitForSelector('form[data-form^="create:"]');
      assert.equal(await page.locator('form[data-form^="create:"]').count(), 1);
    },
  );
test("Selecting a stale blocker or archived task rechecks current work", async (t) => {
  const page = await setup(t, false);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.waitForSelector("header");
  const query = page.locator("[name=query]");
  await page.keyboard.press("Meta+k");
  await query.fill("awaiting photos");
  const hit = page.locator('#hits [data-a="open:1"]');
  await hit.waitFor();
  await other.evaluate(() => {
    delete db.tasks[0].block;
    commit();
  });
  await synced(other);
  await hit.click();
  await page.waitForSelector("#hits .empty");
  assert.equal(await page.evaluate(() => document.activeElement.name), "query");
  await query.fill("verify layout");
  await hit.waitFor();
  await other.evaluate(() => {
    archiveTask(db.tasks[0]);
    commit();
  });
  await synced(other);
  await hit.click();
  await page.waitForSelector("#hits .empty");
  assert.equal(await page.evaluate(() => document.activeElement.name), "query");
  await query.fill("bulletin");
  assert.equal(await hit.count(), 0);
  await query.fill("");
  assert.equal(await hit.count(), 0);
});
test("A role change while selecting New task invalidates the pending command", async (t) => {
  const owner = await setup(t, false);
  const user = await (await browserFor(t)).newPage();
  user.setDefaultTimeout(9000);
  const code = await owner.evaluate(
    async () => (await api("invite", { label: "Teammate" })).code,
  );
  await user.goto(owner.url());
  await user.click("[data-mode=join]");
  for (const [key, value] of Object.entries({
    ...credentials,
    name: "Eli Park",
    username: "eli",
    confirm: credentials.password,
    code,
  }))
    await user.fill("[name=" + key + "]", value);
  await user.click(".gate .primary");
  await saveKey(user);
  await user.waitForSelector("header");
  await synced(user);
  const id = await user.evaluate(() => session.accounts[me].id);
  await user.keyboard.press("Control+k");
  await user.fill("[name=query]", "create task");
  const button = user.locator('#hits [data-a="new"]');
  await button.waitFor();
  let release;
  const delayed = new Promise((r) => (release = r));
  await user.route("**/api/state", async (route) => {
    await delayed;
    await route.continue();
  });
  await button.click();
  await user.waitForSelector("#hits[aria-busy]");
  try {
    await owner.evaluate((id) => api("role", { id, role: "viewer" }), id);
  } finally {
    release();
  }
  await user.waitForFunction(
    () => typeof db !== "undefined" && db.accounts[me].role === "viewer",
  );
  assert.equal(await user.locator('form[data-form^="create:"]').count(), 0);
  await user.keyboard.press("Control+k");
  await user.fill("[name=query]", "create task");
  assert.equal(await button.count(), 0);
  await user.fill("[name=query]", "bulletin");
  await user.click('#hits [data-a="open:1"]');
  await user.waitForSelector("article h1");
});

for (const personal of [true, false]) {
  test("Search project commands with no active tasks on " + (personal ? "personal" : "shared"), async (t) => {
    const page = await setup(t, personal);
    await page.evaluate(() => {
      db.tasks[0].bin = "archive";
      commit();
    });
    await synced(page);
    const pick = async (alias, command, tab, destination = "project") => {
      await page.keyboard.press("Control+k");
      await page.fill("[name=query]", alias);
      await page.locator('#hits [data-a="' + command + '"]').press("Enter");
      await page.waitForSelector("#hits", { state: "detached" });
      await synced(page);
      assert.deepEqual(await page.evaluate(() => [page, view]), [destination, tab]);
    };
    for (const [phrase, sort] of [["blocked first", 5], ["due soon", 6]]) {
      await pick(phrase, "showList:" + sort, 1);
      assert.equal(await page.evaluate(() => projectPrefs().sortBy), sort);
      assert.equal(await page.evaluate(() => document.activeElement.matches(".tabs .chosen")), true);
    }
    await pick("go to archive", "projectTab:3", 3);
    await pick("go to backlog", "projectTab:2", 2);
    await pick("go to board", "projectTab:0", 0);
    await pick("kanban", "projectTab:0", 0);
    await pick("billing", "reportTab:2", 2, "reports");
    await pick("reasoning", "reportTab:1", 1, "reports");
    await pick("go to time", "reportTab:2", 2, "reports");
    await pick("go to decisions", "reportTab:1", 1, "reports");
    await page.keyboard.press("Control+k");
    for (const [phrases, message] of [
      [["Move Task to To Do", "Move Task to In Progress", "Move Task to Blocked", "Move Task to Done"], "change its status"],
      [["Select Previous Task", "Select Next Task", "Open Selected Task", "open work view", "task work"], "arrow keys"],
      [["Apply Template to Selected Task"], "new task"],
      [["Copy Completion Packet", "completion packet", "copy packet"], "Handoff"],
      [["Restart Local Server", "restart server"], "server owner"],
      [["Check for Updates", "check updates", "updates"], "App Store"],
      [["Operations", "Evidence", "Drift Monitor", "Scoring", "Policies"], "original workspace"],
      [["Advanced search", "Universal Search", "command search", "find", "search", "jump to"], "task title"],
    ]) {
      for (const phrase of phrases) {
        await page.fill("[name=query]", phrase);
        assert.ok((await page.innerText("#hits")).includes(message), phrase);
      }
    }
  });
}
