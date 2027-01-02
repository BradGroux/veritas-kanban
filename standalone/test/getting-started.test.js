import test from "node:test";
import assert from "node:assert/strict";
import { credentials, launch, saveKey, signup, start, synced, watchPage } from "./support.js";

async function open(t, personal) {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  watchPage(t, page);
  if (personal) {
    await page.goto(host.url + "/?personal");
    await page.waitForSelector("header");
  } else await signup(page, host.url);
  await synced(page);
  const strip = page.getByRole("region", { name: "Getting started" });
  const steps = async () => {
    await page.click('aside [data-a="support"]');
    return page.locator("#help-common .steps > li").evaluateAll((all) =>
      all.map((li) => (li.hasAttribute("data-done") ? "done: " : "") + li.querySelector("b").textContent));
  };
  const board = () => page.evaluate(() => { p = 0; go("project"); });
  return { page, host, browser, strip, steps, board };
}
const add = async (page, title) => {
  await page.evaluate(() => action("new"));
  await page.fill(".screen [name=title]", title);
  await page.click(".screen button.primary");
  await synced(page);
};

test("One person's steps check themselves off, and a demo doesn't count", async (t) => {
  const { page, strip, steps, board } = await open(t, true);
  assert.equal(await page.locator(".first .steps > li").count(), 3);
  assert.deepEqual(await steps(), ["Add a task.", "Finish a task.", "Back up your board."]);
  // Demo plans name the control they use, so the header's button stays the only one.
  assert.equal(await page.getByRole("button", { name: "New task", exact: true }).count(), 1);

  // Finishing a demo task is practice. It completes nothing.
  await page.evaluate(() => loadDemo(0));
  await page.evaluate(() => { db.tasks[0].s = 3; commit(); });
  await synced(page);
  await strip.getByText("0 of 3 done", { exact: false }).waitFor();
  // A form has the whole screen. The steps return with the board.
  await page.locator("header [data-a=new]").click();
  await page.locator(".screen [name=title]").waitFor();
  assert.equal(await strip.count(), 0);
  await page.locator("header [data-a=close]").click();
  await strip.waitFor();
  assert.deepEqual(await steps(), ["Add a task.", "Finish a task.", "Back up your board."]);

  await board();
  await add(page, "Book the hall");
  await page.evaluate(() => go("project"));
  await strip.getByText("Next: Finish a task.", { exact: false }).waitFor();
  await strip.getByRole("button", { name: "Open a task" }).click();
  assert.match(await page.innerText(".detail h1"), /Book the hall/);
  await page.evaluate(() => { task().s = 3; commit(); go("project"); });
  await strip.getByText("2 of 3 done", { exact: false }).waitFor();
  await strip.getByRole("button", { name: "Open backups" }).click();
  await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download personal backup" }).click(),
  ]);
  assert.deepEqual(await steps(), ["done: Add a task.", "done: Finish a task.", "done: Back up your board."]);
  await board();
  assert.equal(await strip.count(), 0);

  // A finished step stays finished.
  await page.evaluate(() => { db.tasks = db.tasks.filter((t) => t.title !== "Book the hall"); commit(); });
  assert.equal((await steps())[0], "done: Add a task.");
});

test("The steps can be hidden and shown again from Help", async (t) => {
  const { page, strip, steps, board } = await open(t, true);
  await add(page, "Book the hall");
  await board();
  await strip.getByRole("button", { name: "Hide" }).click();
  await strip.waitFor({ state: "detached" });
  await page.reload();
  await page.waitForSelector("header");
  await board();
  assert.equal(await strip.count(), 0);
  await steps();
  await page.getByRole("button", { name: "Show these on my board" }).click();
  await strip.waitFor();
});

test("An owner is asked to invite someone, and an invited person sees their own steps", async (t) => {
  const { page, steps, browser, host, board, strip } = await open(t, false);
  assert.deepEqual(await steps(), ["Add a task.", "Finish a task.", "Invite a teammate.", "Check your backup."]);
  await board();
  await add(page, "Book the hall");
  await page.evaluate(() => { db.tasks[0].s = 3; commit(); go("project"); });
  await strip.getByRole("button", { name: "Invite" }).click();
  await page.fill(".screen [name=title]", "Eli Park");
  await page.click(".screen button.primary");
  const link = await page.inputValue("[name=link]");
  assert.equal((await steps())[2], "done: Invite a teammate.");

  const context = await browser.newContext();
  const other = await context.newPage();
  watchPage(t, other);
  await other.goto(link);
  await other.getByRole("heading", { name: "Join workspace" }).waitFor();
  for (const [name, value] of Object.entries({ name: "Eli Park", username: "elipark", password: credentials.password, confirm: credentials.password }))
    await other.fill(`[name=${name}]`, value);
  await other.click(".gate .primary");
  await saveKey(other);
  await other.waitForSelector("header");
  await other.click('aside [data-a="support"]');
  const titles = () => other.locator("#help-common .steps > li").evaluateAll((all) =>
    all.map((li) => (li.hasAttribute("data-done") ? "done: " : "") + li.querySelector("b").textContent));
  assert.deepEqual(await titles(), ["See your work.", "Finish a task assigned to you.", "Check your reviews."]);
  await other.locator("#help-common").getByRole("button", { name: "Open My work" }).click();
  await other.click('aside [data-a="support"]');
  assert.equal((await titles())[0], "done: See your work.");
});
