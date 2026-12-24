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
  await page.getByRole("button", { name: "People", exact: true }).click();
  assert.equal(await page.locator("vk-policy").count(), 0);
  await page.getByRole("button", { name: "Personal", exact: true }).click();
  await click("directory");
  await click("directory:multi-user");
  await page.press(".policy-preview summary", "Enter");
  assert.ok(await page.locator("[data-operation]").isVisible());
  await page.goBack();
  const items = page.locator(".setting-grid button");
  assert.equal(await items.count(), 20);
  assert.equal(await page.locator(".setting-grid section").count(), 5);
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
        .filter((item) =>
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
    ["Switch workspace", "workspace-capabilities"],
    ["Use compact cards", "board"],
    ["Checklist progress", "board"],
    ["Activity count", "board"],
    ["Hide the project task list when opening a task", "board"],
    ["Due date", "board"],
    ["Reset defaults", "board"],
    ["Restore a saved mode", "general"],
    ["Check Tailscale", "security"],
    ["Copy position", "security"],
    ["Add member", "multi-user"],
    ["Create token", "multi-user"],
    ["Check Pi", "agents"],
    ["Import settings", "maintenance"],
    ["Add recurring work", "scheduler"],
    ["Scheduled reports", "scheduler"],
    ["Queue monitors", "scheduler"],
    ["Scheduled work", "scheduler"],
    ["Workspace administration", "manage"],
    ["Backups", "maintenance"],
    ["Restore", "maintenance"],
    ["Troubleshooting", "security"],
    ["Connection diagnostics", "security"],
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
    "Backups & maintenance",
  ]);
  assert.equal(await query.inputValue(), "restore");
  await query.fill("health");
  await click("directory:security");
  await click("probe");
  await page.waitForFunction(() =>
    document.querySelector("#probe-status")?.textContent.includes("responded"),
  );
  await click("directory");
  await query.fill("");
  const toggle = page.getByRole("switch", { name: "Board only" });
  await toggle.click();
  await synced(page);
  await page.reload();
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), true);
  assert.equal(await items.count(), 13);
  for (const hidden of ["Default agent", "Check Pi", "Add recurring work"]) {
    await query.fill(hidden);
    assert.equal(await items.count(), 0, hidden);
  }
  await query.fill("");
  assert.deepEqual(
    await page.evaluate(() =>
      settingsMap
        .filter((x) => !matchingSettings().some((result) => result.id === x.id))
        .map((x) => x.id),
    ),
    [
      "agents",
      "delegation",
      "scheduler",
      "queue-monitors",
      "reflections",
      "tool-policies",
      "enforcement",
    ],
  );
  await toggle.click();
  await synced(page);
  for (const id of await page.evaluate(() => settingsMap.map((x) => x.id))) {
    await click("directory:" + id);
    await page.waitForSelector("#setting-results h2");
    await click("directory");
  }
  await click("directory:manage");
  await click("settingsTab:1");
  await page.waitForSelector(".tabs .chosen");
  assert.equal(await page.evaluate(() => view), 1);
  const controls = {
    "general/general-appearance": '[data-a="settingsTab:0"]',
    "general/general-product-mode": '[data-change="productMode"]',
    "general/general-default-agent": '[name="engine"]',
    "maintenance/maintenance-backup": "vk-backups",
    "multi-user/multi-user-api-access": '[data-form="issueToken"] input',
    "data/data-archive": '[data-a="settingsTab:4"]',
    "tasks/task-markdown": '[data-a="directory:board"]',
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
