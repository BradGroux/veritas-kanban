import test from "node:test";
import assert from "node:assert/strict";
import { launch, signup, start, synced } from "./support.js";
import { mkdir } from "node:fs/promises";
test("Settings search, history, board-only visibility and persisted preferences", async (t) => {
  const host = await start({ VERITAS_MODEL_URL: "http://127.0.0.1:1/" });
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await signup(page, host.url);
  const click = (a) => page.click('[data-a="' + a + '"]');
  await page.keyboard.press("Control+k");
  await page.fill("[name=query]", "Use compact cards");
  await page.locator('#hits [data-a="directory:board"]').press("Enter");
  await page
    .getByRole("switch", { name: "Use compact cards" })
    .waitFor({ timeout: 4000 });
  await click("go:settings");
  await click("directory:multi-user");
  await page.press(".policy-preview summary", "Enter");
  assert.ok(await page.locator("[data-operation]").isVisible());
  await page.goBack();
  const items = page.locator(".setting-grid button");
  // No team yet, so there is nothing to choose under Notifications.
  assert.deepEqual(await items.allTextContents(), [
    "Profile & appearance", "Access",
    "General", "Board layout", "Task types", "People",
    "AI providers", "Automation", "Recurring work",
    "System", "Troubleshooting", "About",
  ]);
  if (process.env.SETTINGS_DIR) {
    await mkdir(process.env.SETTINGS_DIR, { recursive: true });
    await page.screenshot({
      path: process.env.SETTINGS_DIR + "/directory.png",
      fullPage: true,
    });
  }
  assert.deepEqual(
    await page.evaluate(() =>
      settingsMap
        .filter((item) => settingApplies(item) &&
          [item.title, item.old[1], ...item.fields].some(
            (q) => !matchingSettings(q).includes(item),
          ),
        )
        .map((x) => x.id),
    ),
    [],
  );
  const query = page.locator("#settings-search");
  for (const [label, section] of [
    ["Switch workspace", "access"],
    ["Use compact cards", "board"],
    ["Checklist progress", "board"],
    ["Activity count", "board"],
    ["Hide the project task list when opening a task", "board"],
    ["Due date", "board"],
    ["Reset defaults", "board"],
    ["Restore a saved mode", "general"],
    ["Check Tailscale", "access"],
    ["Copy position", "diagnostics"],
    ["Add member", "multi-user"],
    ["Create token", "multi-user"],
    ["Check Pi", "agents"],
    ["Import settings", "maintenance"],
    ["Add recurring work", "scheduler"],
    ["Scheduled reports", "scheduler"],
    ["Queue monitors", "scheduler"],
    ["Scheduled work", "scheduler"],
    ["Workspace administration", "task-types"],
    ["Backups", "maintenance"],
    ["Restore", "maintenance"],
    ["Troubleshooting", "diagnostics"],
    ["Connection diagnostics", "diagnostics"],
  ]) {
    await query.fill(label);
    assert.ok(
      await page.locator(`[data-a="directory:${section}"]`).isVisible(),
      label,
    );
  }
  await query.fill("restore");
  await click("directory:maintenance");
  await page.reload();
  await page.waitForSelector(".setting-index code");
  assert.ok(
    (await page.locator(".setting-index code").allTextContents()).includes(
      "node workspace.js verify ~/veritas-backup.json",
    ),
  );
  assert.equal(await query.inputValue(), "restore");
  await page.goBack();
  await items.first().waitFor();
  assert.deepEqual(await items.allTextContents(), [
    "General",
    "System",
  ]);
  assert.equal(await query.inputValue(), "restore");
  await query.fill("health");
  await click("directory:diagnostics");
  await click("probe");
  await page.waitForFunction(() =>
    document.querySelector("#probe-status")?.textContent.includes("responded"),
  );
  await click("directory");
  await query.fill("");
  const mode = async (name) => {
    await click("directory:general");
    await page.selectOption("[data-change=productMode]", name);
    await synced(page);
    await click("directory");
  };
  await mode("board-only");
  await page.reload();
  await items.first().waitFor();
  assert.equal(await items.count(), 9);
  for (const hidden of ["Default agent", "Check Pi", "Add recurring work"]) {
    await query.fill(hidden);
    assert.equal(await items.count(), 0, hidden);
  }
  await query.fill("");
  await mode("agent-ready");
  const sections = await page.evaluate(() => matchingSettings().map((x) => x.id));
  const seen = new Map();
  for (const id of sections) {
    await click("directory:" + id);
    await page.waitForSelector("#setting-results h2");
    for (const control of await page.evaluate(() => [...document.querySelectorAll("#setting-results :is([data-change],[data-a],[data-form])")]
      .map((el) => el.dataset.change || el.dataset.form || el.dataset.a)
      .filter((name) => !/^(go|directory|projects|pr|libraryWorkflows|type|position|highlight|boardTasks)\b/.test(name)))) {
      assert.ok(!seen.has(control) || seen.get(control) === id, `${control} is in ${seen.get(control)} and ${id}`);
      seen.set(control, id);
    }
    await click("directory");
  }
  // Earlier addresses open the section that holds the setting now.
  for (const [old, title] of Object.entries({
    "#preferences": "Settings",
    "#preferences/people": "People",
    "#preferences/automation": "Automation",
    "#preferences/system": "System",
    "#preferences/access": "Access",
    "#settings/security": "Access",
    "#settings/workspace-capabilities": "Access",
    "#settings/tasks": "Board layout",
    "#settings/manage": "Task types",
    "#settings/queue-monitors": "Recurring work",
    "#settings/data": "System",
  })) {
    await page.goto(host.url + "/" + old);
    await page.reload();
    await page.waitForSelector("header");
    if (title === "Settings") await items.first().waitFor();
    else assert.equal(await page.locator("#setting-results > h2").first().innerText(), title, old);
  }
  const controls = {
    "general/general-appearance": '[data-a="theme"]',
    "general/general-product-mode": '[data-change="productMode"]',
    "general/general-default-agent": '[name="engine"]',
    "maintenance/maintenance-backup": "vk-backups",
    "multi-user/multi-user-api-access": '[data-form="issueToken"] input',
    "data/data-archive": '[data-a="export"]',
    "tasks/task-markdown": '[name="expanded"]',
  };
  for (const [path, target] of Object.entries(controls)) {
    await page.goto(host.url + "/#settings/" + path);
    const focused = "#setting-results " + target + ":focus";
    await page.waitForSelector(focused);
    await page.reload();
    await page.waitForSelector(focused);
  }
  assert.deepEqual(errors, []);
});

test("A personal board lists only the sections it can use", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(host.url + "/?personal");
  await page.click('[data-a="go:settings"]');
  assert.deepEqual(await page.locator(".setting-grid button").allTextContents(), [
    "Profile & appearance", "Access",
    "General", "Board layout", "Task types",
    "Automation", "Recurring work",
    "System", "Troubleshooting", "About",
  ]);
  await page.goto(host.url + "/?personal#settings/multi-user");
  await page.getByText("This section isn’t available here.", { exact: false }).waitFor();
  await page.goto(host.url + "/?personal#preferences/help");
  await page.waitForFunction(() => location.hash === "#help");
});
