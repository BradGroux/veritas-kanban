import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { signup, start, synced } from "./support.js";
import { mkdir } from "node:fs/promises";

async function setup(t, width, colorScheme) {
  const host = await start();
  t.after(() => host.close());
  const browser = await browserFor(t);
  const page = await browser.newPage({
    viewport: { width, height: 850 },
    colorScheme,
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  const click = (a) =>
    page
      .locator('[data-a="' + a + '"]:visible')
      .first()
      .click();
  return { page, click, url: host.url };
}
for (const width of [390, 1440])
  for (const color of ["light", "dark"])
    test("Fresh personal board " + width + " " + color, async (t) => {
      const { page, click, url } = await setup(t, width, color);
      await page.goto(url + "/?personal");
      await page.waitForSelector("header");
      for (const title of [
        "Confirm volunteer shifts",
        "Fix duplicate registrations",
      ]) {
        await page.keyboard.press("n");
        const input = page.locator(".screen [name=title]");
        await input.waitFor();
        assert.equal(await page.locator(".screen [required]").count(), 1);
        await input.fill(title);
        if (title.startsWith("Fix"))
          await page.selectOption("[name=kind]", { label: "Engineering" });
        await page.click(".screen button.primary");
        assert.ok(await page.evaluate(() => task().reviewer === -1 && !task().watchers?.length));
        await click("edit");
        await page.fill("#actions [name=title]", title + " today");
        await page.click("#actions button.primary");
        await click("complete");
        await synced(page);
        if (process.env.MODES_DIR) {
          await mkdir(process.env.MODES_DIR, { recursive: true });
          await page.screenshot({
            path:
              process.env.MODES_DIR +
              "/" +
              width +
              "-" +
              color +
              "-" +
              title.split(" ")[0] +
              ".png",
          });
        }
        await click("back");
      }
      await page.reload();
      await page.waitForSelector("header");
      assert.deepEqual(
        await page.evaluate(() => db.tasks.map((t) => [t.title, t.s]).sort()),
        [
          ["Confirm volunteer shifts today", 3],
          ["Fix duplicate registrations today", 3],
        ],
      );
    });
test("Recover the nine saved modes and temporarily simplify a shared board", async (t) => {
  const { page, click, url } = await setup(t, 1440, "dark");
  await signup(page, url);
  await page.keyboard.press("n");
  await page.fill(".screen [name=title]", "Confirm launch date");
  await page.click(".screen button.primary");
  await synced(page);
  const sharedState = () => page.evaluate(async () => {
    const { shared, accounts, engines, local, slot, workspace } = await api("state");
    return { shared, accounts, engines, local, slot, workspace };
  });
  const initial = await sharedState();
  assert.equal(initial.shared.tasks[0].reviewer, -1);
  assert.ok(!initial.shared.tasks[0].watchers?.length);
  await click("back");
  await click("go:settings");
  await click("directory");
  await click("directory:general");
  const mode = page.locator("[data-change=productMode]");
  const file = page.locator("[data-change=restoreMode]");
  const board = page.locator("[data-change=boardOnly]");
  const before = await page.evaluate(() => [
    db.accounts,
    db.templates,
    db.projects,
    db.automation,
  ]);
  for (const selectedMode of [
    "board-only",
    "agent-ready",
    "solo-coding",
    "pm-orchestration",
    "qa-review",
    "research",
    "operations",
    "advanced",
    "custom",
  ]) {
    const productMode = {
      selectedMode,
      dismissedHints: ["welcome"],
      lastSelectedAt: "2026-01-01T00:00:00Z",
    };
    await file.setInputFiles({
      name: "settings.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          productMode,
          accounts: [],
          automation: true,
          projects: [],
        }),
      ),
    });
    await page.getByRole("button", { name: "Restore mode" }).press("Enter");
    await page.waitForFunction(
      (id) => db.productMode?.selectedMode === id,
      selectedMode,
    );
    await synced(page);
    await page.reload();
    assert.equal(await mode.inputValue(), selectedMode);
    assert.deepEqual(await page.evaluate(() => db.productMode), productMode);
    assert.equal(await board.isChecked(), selectedMode === "board-only");
    const sidebar = page.locator("aside");
    for (const action of ["go:mine", "go:inbox", "projects", "boardChat", "go:settings"]) {
      assert.ok(await sidebar.locator(`[data-a="${action}"]`).isVisible(), selectedMode + " " + action);
    }
    const simple = selectedMode === "board-only";
    assert.equal(await sidebar.locator("[data-a=moreTools]").isVisible(), simple);
    for (const action of ["go:library", "go:reports"]) {
      assert.equal(await sidebar.locator(`[data-a="${action}"]`).isVisible(), !simple);
    }
    if (simple) {
      await click("moreTools");
      for (const action of ["go:library", "go:reports", "directory:general"]) {
        assert.ok(await page.locator(`.screen [data-a="${action}"]`).isVisible(), action);
      }
      await click("close");
    }
    await checkProgressiveControls(page, click, simple);
    assert.deepEqual(await sharedState(), initial);
  }
  await file.setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"selectedMode":"unknown"}'),
  });
  await page.waitForFunction(() =>
    document.querySelector("#toast").textContent.includes("valid product mode"),
  );
  assert.equal(await mode.inputValue(), "custom");
  await mode.selectOption("research");
  await board.press("Space");
  await synced(page);
  await page.reload();
  assert.equal(await mode.inputValue(), "board-only");
  assert.equal(await page.locator('aside [data-a="go:reports"]').count(), 0);
  assert.deepEqual(await sharedState(), initial);
  await click("moreTools");
  await click("directory:general");
  await board.press("Space");
  await synced(page);
  assert.equal(await mode.inputValue(), "research");
  assert.deepEqual(
    await page.evaluate(() => [
      db.accounts,
      db.templates,
      db.projects,
      db.automation,
    ]),
    before,
  );
  await click("go:reports");
});
test("Personal Board only preserves hidden settings and recovers their links on a narrow screen", async (t) => {
  const { page, click, url } = await setup(t, 320, "dark");
  await page.goto(url + "/?personal#settings/general");
  const mode = page.locator("[data-change=productMode]");
  await mode.selectOption("operations");
  await synced(page);
  await click("directory:scheduler");
  const board = page.locator("[data-change=boardOnly]");
  await board.press("Space");
  await synced(page);
  await page.reload();
  await page.getByText("Section unavailable.", { exact: false }).waitFor();
  await board.press("Space");
  await page
    .getByRole("heading", { name: "Recurring work", exact: true })
    .first()
    .waitFor();
  await synced(page);
  await page.goto(url + "/?personal#settings/general");
  assert.equal(await mode.inputValue(), "operations");
  await page.locator(".setting-index summary").first().click();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  if (process.env.MODES_DIR)
    await page.screenshot({
      path: process.env.MODES_DIR + "/mode.png",
      fullPage: true,
    });
});

async function checkProgressiveControls(page, click, simple) {
  const visible = (action) =>
    page.locator(`[data-a="${action}"]:visible`).count().then(count => count > 0);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await click("go:mine");
  if (simple) await click("moreTools");
  await click("go:library");
  await button("Actions").press("Enter");
  assert.equal(await button("Automation settings").isVisible(), !simple);
  if (!simple) {
    await button("Automation settings").press("Enter");
    await page.locator("[data-change=auto]").waitFor();
  }
  await click("go:mine");
  for (const action of ["invite", "section:Run", "section:Git"])
    assert.equal(await visible(action), false, action);
  await click("pr:0");
  await click("open:" + (await page.evaluate(() => db.tasks[0].id)));
  await page.locator('[data-a="taskSections"]').waitFor();
  for (const name of ["Plan", "Chat", "Results", "History"])
    assert.ok(await visible("section:" + name), name);
  for (const name of ["Run", "Git"])
    assert.equal(await visible("section:" + name), false, name);
  await page.locator('[data-a="taskSections"]').press("Enter");
  for (const name of ["Run", "Git"])
    assert.equal(await visible("section:" + name), !simple, name);
  await page.locator('[data-a="taskSections"]').press("Enter");
  await click("back");
  await click("go:settings");
  assert.equal(await visible("invite"), false);
  assert.equal(await button("Automation").isVisible(), !simple);
  await button("People").click();
  assert.ok(await visible("invite"));
  await button("Personal").click();
  await click("directory");
  await click("directory:general");
}

for (const width of [320, 1440])
  test("Find project, Library, Activity and report tools by keyboard at " + width, async (t) => {
    const { page, url } = await setup(t, width, width === 320 ? "dark" : "light");
    await page.goto(url + "/?personal");
    await page.waitForSelector("header");
    const enter = selector => page.locator(selector).press("Enter");
    const sidebar = async action => {
      if (width === 320 && !(await page.locator("aside.open").count()))
        await enter('header [data-a="menu"]');
      await enter('aside [data-a="' + action + '"]');
    };
    const tab = async name => {
      const button = page.locator(".tabs").getByRole("button", { name, exact: true });
      await button.press("Enter");
      assert.equal(await page.innerText(".tabs .chosen"), name);
    };
    await page.keyboard.press("n");
    await page.fill(".screen [name=title]", "Review release notes");
    await enter(".screen button.primary");
    await synced(page);
    const destinations = await page.locator('aside [data-a^="go:"]').evaluateAll(
      buttons => buttons.map(b => b.dataset.a),
    );
    assert.equal(new Set(destinations).size, destinations.length);
    await sidebar("pr:0");
    await tab("Backlog");
    await tab("Archive");
    await sidebar("projects");
    await enter(".import-start");
    await page.locator("#issues-heading").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#issues-heading").waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await sidebar("go:library");
    await tab("Tasks");
    await enter('[data-a="template"]');
    await page.locator('[data-form="template"]').waitFor();
    await page.keyboard.press("Escape");
    await tab("Actions");
    await enter('main [data-a="settingsTab:3"]');
    await page.locator("[data-change=auto]").waitFor();
    await sidebar("go:inbox");
    await tab("Activity");
    await enter("vk-activity [data-a=reviewDecisions]");
    assert.equal(await page.innerText(".tabs .chosen"), "Decisions");
    await tab("Time");
    await page.getByText("Minutes recorded", { exact: true }).waitFor();

    // Policy belongs to a team workspace. Follow the visible Settings controls.
    await signup(page, url);
    await sidebar("go:settings");
    await enter("[data-a=directory]");
    await page.fill("#settings-search", "connection diagnostics");
    await enter('[data-a="directory:security"]');
    await enter(".diagnostic-panel summary");
    await page.locator("vk-diagnostics").waitFor();
    await enter("[data-a=directory]");
    await page.fill("#settings-search", "effective policy");
    await enter('[data-a="directory:multi-user"]');
    await enter(".policy-preview summary");
    await page.locator("vk-policy").waitFor();
  });
