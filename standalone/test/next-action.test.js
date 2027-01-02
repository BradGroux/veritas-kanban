import test from "node:test";
import assert from "node:assert/strict";
import { joinAsEli, launch, openBoard, signup, start, synced, watchPage } from "./support.js";

const task = (over) => ({ id: 1, title: "Price page", p: 0, type: 0, priority: 2, owner: 0, reviewer: -1, s: 0, minutes: 0,
  bin: "", date: "", desc: "A description", checks: [["Draft", true], ["Proofread", false]], events: [], output: "", ...over });
const load = async (page, over) => {
  await page.evaluate((t) => { db.tasks.splice(0, db.tasks.length, t); commit(); openTask(t.id); }, task(over));
  await synced(page);
};
const bar = (page) => page.getByRole("group", { name: "Next step" });
const buttons = (page) => bar(page).getByRole("button").allInnerTexts();
const primary = (page) => bar(page).locator("button.primary").allInnerTexts();

for (const width of [1280, 390])
  test(`The next action is under the title at ${width} pixels`, async (t) => {
    const host = await start();
    t.after(() => host.close());
    const browser = await launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(5000);
    watchPage(t, page);
    await openBoard(page, host.url, true);
    for (const [over, main, all] of [
      [{}, ["Start"], ["Start", "Complete", "Send to review"]],
      [{ s: 1 }, ["Complete"], ["Complete", "Send to review"]],
      [{ s: 1, reviewer: 0 }, ["Send to review"], ["Send to review"]],
      [{ s: 2, reviewer: 0 }, ["Approve and complete"], ["Approve and complete", "Request changes", "See work product"]],
      [{ s: 3, checks: [] }, [], ["Reopen task"]],
    ]) {
      await load(page, over);
      assert.deepEqual(await primary(page), main, JSON.stringify(over));
      assert.deepEqual(await buttons(page), all, JSON.stringify(over));
      const first = await bar(page).getByRole("button").first().boundingBox();
      assert(first.y + first.height <= 800, "It needs no scrolling.");
      // Each action appears once.
      for (const name of all) assert.equal(await page.locator("article").getByRole("button", { name, exact: true }).count(), 1);
    }
    await load(page, { s: 2, reviewer: 0 });
    if (process.env.NEXT_SHOT) await page.screenshot({ path: `${process.env.NEXT_SHOT}-${width}.png` });
    await bar(page).getByText("Finish 1 check before this task can be completed.").waitFor();
    await bar(page).getByRole("button", { name: "Approve and complete" }).click();
    await page.locator("#toast").getByText("Finish the remaining checks first.").waitFor();
    await bar(page).getByRole("button", { name: "See work product" }).click();
    await page.getByRole("heading", { name: "Work product" }).waitFor();
    // A blocked task asks for that first.
    await load(page, { s: 1, block: "No printer" });
    assert.deepEqual(await buttons(page), ["Send to review"]);
    assert.deepEqual(await page.locator("article button.primary").allInnerTexts(), ["Resolve"]);
    await load(page, { s: 2, reviewer: 0, block: "No printer" });
    assert.deepEqual(await buttons(page), ["Request changes", "See work product"]);
    // The keyboard stays with the next step.
    await load(page, { checks: [] });
    await bar(page).getByRole("button", { name: "Start" }).press("Enter");
    await bar(page).getByRole("button", { name: "Complete" }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Complete");
    // Planning tools follow the basics, unless the task already has a brief.
    const order = () => page.evaluate(() => [...document.querySelectorAll("article section")].map((s) => s.ariaLabel || s.querySelector("h2")?.innerText.split("\n")[0]).filter((x) => /Planning|Brief|Checklist|Work product/.test(x)).map((x) => x.replace(/ .*(of).*/, "")));
    assert.deepEqual(await order(), ["Checklist", "Work product", "Planning"]);
  });

test("Each person on a team sees their own next step", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await (await browser.newContext()).newPage();
  watchPage(t, owner);
  await signup(owner, host.url);
  await owner.evaluate(() => go("settings", 2));
  await owner.click("[data-a=invite]");
  await owner.fill("[name=title]", "Eli Park");
  await owner.click(".screen .primary");
  const code = await owner.innerText(".screen code");
  await owner.evaluate(() => action("close"));
  const eli = await (await browser.newContext()).newPage();
  await joinAsEli(eli, host.url, code);
  await owner.evaluate(() => syncWorkspace());
  await load(owner, { s: 2, reviewer: 1, checks: [] });
  assert.equal(await bar(owner).count(), 0);
  await owner.locator("article").getByText("Waiting for Eli Park to review").waitFor();
  await eli.evaluate(() => syncWorkspace());
  await eli.evaluate(() => openTask(1));
  assert.deepEqual(await primary(eli), ["Approve and complete"]);
});
