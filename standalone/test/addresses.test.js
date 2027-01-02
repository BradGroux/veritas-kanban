import test from "node:test";
import assert from "node:assert/strict";
import { credentials, launch, openBoard, start, synced, watchPage } from "./support.js";

const setup = async (t, personal) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1200, height: 600 } });
  const page = await context.newPage();
  watchPage(t, page);
  await openBoard(page, host.url, personal);
  await page.evaluate(() => {
    db.projects.splice(0, db.projects.length, "Bakery", "Website");
    db.tasks.splice(0);
    for (let n = 1; n <= 40; n++)
      db.tasks.push({ id: n, title: "Job " + n, p: 0, type: 0, priority: 2, owner: 0, reviewer: -1, s: 0, minutes: 0,
        bin: "", date: "", desc: "", checks: [], events: [], output: "" });
    db.tasks[39].p = 1;
    commit();
  });
  await synced(page);
  return { page, context };
};
const hash = (page) => page.evaluate(() => location.hash);
const at = (page, wanted) => page.waitForFunction((wanted) => location.hash === wanted, wanted, { timeout: 5000 });
const where = (page) => page.evaluate(() => [page, view, p, page === "task" ? id + " " + taskSection : ""].join(" ").trim());
const act = (page, name) => page.evaluate((name) => action(name), name);

for (const personal of [false, true]) {
  const kind = personal ? "personal" : "team";

  test(`Back and Forward move between screens on a ${kind} board`, async (t) => {
    const { page } = await setup(t, personal);
    const visited = [];
    const go = async (command, address) => {
      await act(page, command);
      await at(page, address);
      visited.push([address, await where(page)]);
    };
    await go("pr:0", "#project/1");
    await go("showList", "#project/1/list");
    await go("projectTab:2", "#project/1/backlog");
    await go("pr:1", "#project/2");
    await go("go:mine", "#my-work");
    await go("open:7", "#task/VK-7");
    // Sections of one task share its entry, so Back leaves the task.
    await act(page, "section:History");
    await at(page, "#task/VK-7?tab=history");
    visited.at(-1)[0] = "#task/VK-7?tab=history";
    visited.at(-1)[1] = await where(page);
    await go("go:library", "#library");
    await go("go:reports", "#reports/overview");
    await go("go:settings", "#settings");
    await go("directory:access", "#settings/access");
    await go("support", "#help");
    await go("go:inbox", "#inbox");
    for (const [address, screen] of visited.slice(0, -1).reverse()) {
      await page.goBack();
      await at(page, address);
      assert.equal(await where(page), screen, "Back to " + address);
    }
    for (const [address, screen] of visited.slice(1)) {
      await page.goForward();
      await at(page, address);
      assert.equal(await where(page), screen, "Forward to " + address);
    }
  });

  test(`Back restores the scroll position on a ${kind} board`, async (t) => {
    const { page } = await setup(t, personal);
    await act(page, "go:mine");
    await page.evaluate(() => scrollTo(0, 700));
    await page.waitForFunction(() => scrollY === 700);
    await page.waitForTimeout(100);
    await page.locator('main [data-a^="open:"]').nth(20).evaluate((el) => el.click());
    await page.waitForSelector(".detail h1");
    await page.goBack();
    await at(page, "#my-work");
    await page.waitForFunction(() => scrollY === 700);
    // The task's own Back button does the same, and still works after Forward.
    await page.goForward();
    await page.waitForSelector(".detail h1");
    await page.click(".back");
    await at(page, "#my-work");
  });

  test(`Back keeps an unsaved task on a ${kind} board`, async (t) => {
    const { page } = await setup(t, personal);
    await act(page, "go:mine");
    await act(page, "pr:0");
    await act(page, "new");
    await page.getByLabel("Task title").fill("Half written");
    await page.waitForTimeout(600);
    await page.goBack();
    await page.waitForFunction(() => !screens.length);
    assert.equal(await hash(page), "#project/1");
    await page.evaluate(() => go("mine", 4));
    await page.locator("main").getByText("Half written").first().waitFor();
    await page.goBack();
    await at(page, "#project/1");
  });

  test(`Reload and a pasted address open the same screen on a ${kind} board`, async (t) => {
    const { page, context } = await setup(t, personal);
    const base = page.url().split("#")[0];
    for (const [address, screen] of [
      ["#project/2/list", "project 1 1"],
      ["#project/1/archive", "project 3 0"],
      ["#my-work/completed", "mine 2"],
      ["#inbox/activity", "inbox 2"],
      ["#library/sops", "library 1"],
      ["#reports/time", "reports 2"],
      ["#help", "help 0"],
      ["#help/SYNC-01", "help 0"],
      ["#settings/general", "settings 8"],
      ["#settings", "settings 8"],
      ["#task/VK-9?tab=history", "task"],
    ]) {
      const other = await context.newPage();
      watchPage(t, other);
      await other.goto(base + address);
      await other.waitForSelector("header");
      const opened = await where(other);
      assert(opened.startsWith(screen), address + " opened " + opened);
      if (address.startsWith("#task")) assert.match(opened, /9 History$/);
      assert.equal(await hash(other), address);
      await other.reload();
      await other.waitForSelector("header");
      assert.equal(await where(other), opened, "Reload " + address);
      assert.equal(await hash(other), address);
      await other.close();
    }
  });

  test(`An address that can't open says why on a ${kind} board`, async (t) => {
    const { page } = await setup(t, personal);
    for (const [address, text] of [
      ["#project/99", /This project isn’t available/],
      ["#task/VK-999", /This task is unavailable/],
      ["#library/nowhere", /This page isn’t available/],
    ]) {
      await page.evaluate((address) => (location.hash = address), address);
      await page.getByRole("heading", { name: "Page unavailable" }).waitFor();
      assert.match(await page.innerText(".screen"), text);
      await page.getByRole("button", { name: "Return to workspace" }).click();
      await page.waitForFunction(() => !screens.length);
    }
  });
}

test("Staying on a screen writes no history, and a browser limit never breaks navigation", async (t) => {
  const { page } = await setup(t, false);
  await act(page, "pr:0");
  await at(page, "#project/1");
  const writes = await page.evaluate(async () => {
    let count = 0;
    for (const name of ["pushState", "replaceState"]) {
      const original = history[name].bind(history);
      history[name] = (...args) => { count++; original(...args); };
    }
    for (let i = 0; i < 20; i++) { render(); await null; }
    return count;
  });
  assert.equal(writes, 0);
  await page.evaluate(() => {
    window.pushed = history.pushState;
    history.pushState = () => { throw new DOMException("Too many calls", "SecurityError"); };
    go("library");
  });
  assert.equal(await where(page), "library 0 0");
  await page.evaluate(() => { history.pushState = window.pushed; go("reports"); });
  await at(page, "#reports/overview");
});

test("A pasted address opens after signing in", async (t) => {
  const { page } = await setup(t, false);
  const signedOut = await page.context().browser().newPage();
  await signedOut.goto(page.url().split("#")[0] + "#project/2/list");
  await signedOut.fill("[name=username]", credentials.username);
  await signedOut.fill("[name=password]", credentials.password);
  await signedOut.click(".gate button.primary");
  await signedOut.waitForSelector("header");
  assert.equal(await where(signedOut), "project 1 1");
  assert.equal(await hash(signedOut), "#project/2/list");
});
