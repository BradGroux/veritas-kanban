import test from "node:test";
import assert from "node:assert/strict";
import { launch, start, signup, synced } from "./support.js";
for (const width of [390, 1710])
  test("Workspace and project journeys at " + width, async (t) => {
    const server = await start();
    t.after(() => server.close());
    const browser = await launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 940 } }),
      errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    const click = (a) =>
      page
        .locator('[data-a="' + a + '"]:visible')
        .first()
        .click();
    const input = (n) => page.locator("[name=" + n + "]:visible").first();
    const save = async () => {
      await page.click(".screen button.primary");
      await synced(page);
    };
    const go = (k, i = 0) => page.evaluate(([key, v]) => go(key, v), [k, i]);
    await signup(page, server.url);
    await click("demos");
    await click("demo:1");
    await synced(page);
    await go("library");
    await click("template");
    for (const name of ["assignee", "reviewBy", "projectId"])
      assert.equal(await input(name).inputValue(), "-1");
    await input("title").fill("Site check");
    await input("kind").selectOption("add");
    await page.getByLabel("New type", { exact: true }).fill("Inspection");
    await page.keyboard.press("Enter");
    await save();
    // Exercise an explicit preference and the new last-project default.
    if (width === 390) {
      await go("mine", 3);
      await page.selectOption('[data-change="landing"]', "first");
    }
    await page.reload();
    await page.waitForSelector("header");
    assert.equal(await page.evaluate(() => p), 1);
    const expectedProject = width === 390 ? 0 : 1;
    await page.goto(server.url);
    await page.waitForSelector("header");
    assert.equal(await page.evaluate(() => p), expectedProject);
    await go("library");
    await click("use:4");
    await save();
    assert.deepEqual(
      await page.evaluate(() => [
        task().owner,
        task().reviewer,
        db.types[task().type],
        task().p,
      ]),
      [-1, -1, "Inspection", expectedProject],
    );
    await input("title").fill("First comment");
    await page.click("[data-form=comment] button");
    await synced(page);
    if (width === 390) await click("props");
    await click("timer");
    await click("timer");
    await synced(page);
    await page.evaluate(() => action("pr:1"));
    await click("go:chat");
    await input("text").fill("Create an SOP for exporting the member list");
    await input("text").press("Enter");
    await synced(page);
    await click("chatSop:1");
    assert.match(await input("scope").inputValue(), /CSV export/);
    await save();
    await click("chatResume");
    await click("toggleChat");
    await synced(page);
    await server.restart();
    await page.reload();
    await page.waitForSelector("header");
    await page.evaluate(() => action("pr:1"));
    await click("go:chat");
    assert.doesNotMatch(
      await page.innerText("body"),
      /exporting the member list/,
    );
    await page.click("[popovertarget=history]");
    await click("chatArchive");
    await page.click("#history .item");
    await click("toggleChat");
    await synced(page);
    await click("newChat");
    assert.equal(await input("text").inputValue(), "");
    await input("text").fill("A draft");
    await click("chatMini");
    await click("chatResume");
    assert.equal(await input("text").inputValue(), "A draft");
    await click("chatClose");
    await go("library", 1);
    await click("readSop:2");
    assert.equal(await page.locator(".sop-doc section").count(), 7);
    await page.keyboard.press("Escape");
    await click("sop:2");
    await input("schema").fill("bad");
    await page.click(".screen button.primary");
    await page.click("dialog.sop-save [value=publish]");
    assert.ok(await page.locator("[name=schema]:invalid").count());
    await input("schema").fill('{"type":"object","properties":{}}');
    await page.click(".screen button.primary");
    await page.click("dialog.sop-save [value=publish]");
    await synced(page);
    await go("settings", 0);
    await click("theme");
    await synced(page);
    await page.evaluate(() => action("project"));
    await input("title").fill("Release");
    await input("manager").selectOption("0");
    await input("landing").selectOption({ label: "Dashboard" });
    assert.equal(await page.locator("[name=hex]").count(), 0);
    await page.click(".project-trigger");
    await page.click('[data-symbol-choice="GitBranch"]');
    await page.click('.project-tones [aria-label="Teal"]');
    await save();
    assert.match(await page.innerText(".project-summary"), /Sam Lee/);
    await click("options");
    await click("archiveProject");
    await synced(page);
    await click("restoreProject:2");
    await synced(page);
    await go("inbox", 1);
    await input("title").fill("Team message");
    await page.click("[data-form=message] button");
    await synced(page);
    await page.reload();
    await page.waitForSelector("header");
    assert.deepEqual(
      await page.evaluate(() => [
        db.tasks.length,
        db.messages.length,
        db.chats.length,
        db.sops.length,
        db.sops[2].version,
        db.projectInfo[2].manager,
        db.projectInfo[2].color,
        db.projectInfo[2].icon,
      ]),
      [4, 1, 1, 4, 2, 0, "Teal", "GitBranch"],
    );
    assert.deepEqual(errors, []);
  });
test("Review, blocker, approval and stale edit across tabs", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const context = await browser.newContext(),
    page = await context.newPage();
  await signup(page, server.url);
  const click = (a) =>
    page
      .locator('[data-a="' + a + '"]:visible')
      .first()
      .click();
  await page.click("header [data-a=new]");
  await page.fill("[name=title]", "Launch review");
  await page.click(".screen .primary");
  await synced(page);
  await page.evaluate(() => action("block"));
  await page.fill(".screen [name=title]", "Waiting on delivery");
  await page.click(".screen .primary");
  await synced(page);
  await page.evaluate(() => action("complete"));
  assert.notEqual(await page.evaluate(() => task().s), 3);
  await page.evaluate(() => action("unblock"));
  await synced(page);
  await page.evaluate(() => action("review"));
  await synced(page);
  await click("approve");
  await page.fill(".screen textarea", "Verified delivery");
  await page.click(".screen .primary");
  await synced(page);
  assert.equal(await page.evaluate(() => task().s), 3);
  const other = await page.context().newPage();
  other.setDefaultTimeout(4000);
  await other.goto(server.url);
  await other.waitForSelector("header");
  await other.evaluate(() => {
    action("open:1");
    action("block");
  });
  await other.fill("[name=title]", "Pending edit");
  await page.evaluate(() => action("reopen"));
  await synced(page);
  await other.click(".screen .primary");
  await other.waitForSelector("dialog[open]");
  assert.match(await other.innerText("dialog"), /newer version/);
  assert.equal(await other.isDisabled("dialog .primary"), true);
  await other.getByRole("button", {name:"Use latest"}).click();
  await other.waitForSelector("header");
  assert.deepEqual(await other.evaluate(() => db.tasks.map((t) => t.s)), [1]);
});
test("Inline type editing, ordering, highlight, switches and offline recovery", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage(),
    key = await signup(page, server.url);
  await page.click('[data-a="go:settings"]');
  await page.click('[data-a="highlight:5"]');
  await synced(page);
  await page.click("[data-change=notify]");
  await synced(page);
  await page.evaluate(() => go("settings", 1));
  await page.click('[data-a="type:0"]');
  await page.fill("#edit-type [name=title]", "Copywriting");
  await page.fill("#edit-type [name=hex]", "#2e483d");
  await page.selectOption("#edit-type [name=position]", { value: "2" });
  await page.click("#edit-type .primary");
  await synced(page);
  await page.evaluate(() => go("settings", 4));
  const download = page.waitForEvent("download");
  await page.click("[data-a=export]");
  const { readFile } = await import("node:fs/promises");
  const copy = JSON.parse(
    await readFile(await (await download).path(), "utf8"),
  );
  assert.equal(copy.manifest.complete, false);
  assert.equal(copy.manifest.restorable, false);
  assert.equal(copy.content.types[0], "Copywriting");
  assert.equal(copy.content.invites, undefined);
  await page.evaluate(() => go("settings", 7));
  await page.click("[data-a=logout]");
  await page.click("dialog [data-confirm-exit]");
  await page.click("[data-mode=recover]");
  for (const [field, value] of Object.entries({
    code: key,
    username: "samlee",
    password: "a different test phrase",
    confirm: "a different test phrase",
  }))
    await page.fill("[name=" + field + "]", value);
  await page.click(".gate .primary");
  await page.waitForSelector(".gate code");
  assert.notEqual(await page.innerText(".gate code"), key);
  await page.click(".gate .primary");
  await page.waitForSelector("header");
  assert.deepEqual(
    await page.evaluate(() => [
      db.highlight,
      db.notify,
      db.types[0],
      typeColor(0),
      typeOrder()[2],
    ]),
    [5, false, "Copywriting", "#2e483d", 0],
  );
});
