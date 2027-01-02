import test from "node:test";
import assert from "node:assert/strict";
import { launch, openBoard, start, synced, watchPage } from "./support.js";

const setup = async (t, personal, viewport = { width: 1280, height: 800 }) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(5000);
  watchPage(t, page);
  await openBoard(page, host.url, personal);
  await page.evaluate(() => {
    db.projects.splice(0, db.projects.length, "Bakery", "Website");
    db.tasks.splice(0);
    commit();
    go("project");
  });
  await synced(page);
  return page;
};
const tasks = (page) => page.evaluate(() => db.tasks.map((t) => [t.title, t.s, t.owner]));

for (const personal of [false, true])
  test(`Several tasks go into one column without leaving a ${personal ? "personal" : "team"} board`, async (t) => {
    const page = await setup(t, personal);
    const plus = page.getByRole("button", { name: "Add to In progress" });
    await plus.focus();
    await page.keyboard.press("Enter");
    const field = page.getByRole("textbox", { name: "New task in In progress" });
    assert(await field.evaluate((el) => el === document.activeElement && !!el.closest('[data-stage="1"]')));
    for (const title of ["Mix dough", "Heat oven"]) {
      await page.keyboard.type(title);
      await page.keyboard.press("Enter");
      await page.locator("#toast").getByText(/^Added VK-\d+\. Type another/).waitFor();
      assert(await field.evaluate((el) => el === document.activeElement && el.value === ""));
    }
    await page.keyboard.press("Enter");
    await synced(page);
    const owner = personal ? 0 : -1;
    assert.deepEqual(await tasks(page), [["Heat oven", 1, owner], ["Mix dough", 1, owner]]);
    if (process.env.QUICK_SHOT && !personal) {
      await page.keyboard.type("Slice loaves");
      await page.screenshot({ path: process.env.QUICK_SHOT + ".png" });
      await field.fill("");
    }
    await page.keyboard.press("Escape");
    assert.equal(await field.count(), 0);
    assert(await plus.evaluate((el) => el === document.activeElement));
    assert.equal(await page.evaluate(() => page), "project");
  });

test("A typed title survives other pages, a reload and the full form", async (t) => {
  const page = await setup(t, true);
  const field = page.locator(".quick-add input");
  await page.getByRole("button", { name: "Add to In review" }).click();
  await field.fill("Order <flour>");
  await page.evaluate(() => render());
  assert.equal(await field.inputValue(), "Order <flour>");
  await page.evaluate(() => { go("library"); go("project"); });
  assert.equal(await field.inputValue(), "Order <flour>");
  await page.evaluate(() => { p = 1; go("project"); });
  assert.equal(await field.count(), 0, "It belongs to one project.");
  await page.evaluate(() => { p = 0; go("project"); });
  await page.reload();
  await page.waitForSelector("header");
  assert.equal(await field.inputValue(), "Order <flour>");
  await page.getByRole("button", { name: "More details" }).click();
  assert.equal(await page.getByLabel("Task title").inputValue(), "Order <flour>");
  await page.getByRole("button", { name: /^Create task/ }).click();
  await synced(page);
  assert.deepEqual(await tasks(page), [["Order <flour>", 2, 0]]);

  // An earlier unfinished task keeps its own draft.
  await page.evaluate(() => { go("project"); action("new:0"); });
  await page.getByLabel("Task title").fill("Unfinished");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Add to To do" }).click();
  await field.fill("Second");
  await page.getByRole("button", { name: "More details" }).click();
  assert.equal(await page.getByLabel("Task title").inputValue(), "Second");
  await page.getByRole("button", { name: /^Create task/ }).click();
  await synced(page);
  assert.equal(await page.evaluate(() => db.draft), "Unfinished");
  assert.deepEqual((await tasks(page))[0], ["Second", 0, 0]);
});

test("Create task stays visible on a phone", async (t) => {
  const page = await setup(t, true, { width: 390, height: 700 });
  await page.evaluate(() => action("new"));
  const create = page.getByRole("button", { name: /^Create task/ });
  for (const y of [0, 300, 99999]) {
    await page.evaluate((y) => scrollTo(0, y), y);
    await page.waitForTimeout(50);
    const box = await create.boundingBox();
    assert(box.y >= 0 && box.y + box.height <= 700, `${y}: ${JSON.stringify(box)}`);
  }
  if (process.env.QUICK_SHOT) {
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: process.env.QUICK_SHOT + "-phone.png" });
  }
  // The last field is not hidden behind the buttons.
  await page.evaluate(() => scrollTo(0, 99999));
  assert(await page.evaluate(() => document.querySelector(".task-compose").getBoundingClientRect().bottom <= document.querySelector(".task-actions").getBoundingClientRect().top + 1));
});
