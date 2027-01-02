import test from "node:test";
import assert from "node:assert/strict";
import { launch, openBoard, start, synced, watchPage } from "./support.js";

const setup = async (t, width) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 820 } });
  page.setDefaultTimeout(5000);
  watchPage(t, page);
  await openBoard(page, host.url, false);
  await page.evaluate(() => {
    db.projects.splice(0, db.projects.length, "Bakery", "Website");
    db.tasks.splice(0, db.tasks.length, ...["Order flour", "Mix dough", "Heat oven"].map((title, i) => ({ id: i + 1, title, p: 0, type: 0, priority: 2,
      owner: 0, reviewer: -1, s: i % 2, minutes: 0, bin: "", date: "", desc: "", checks: [], events: [], output: "" })));
    commit();
    p = 0; go("project", 0);
  });
  await synced(page);
  return page;
};
const tops = (page) => page.evaluate(() => new Set([...document.querySelectorAll(".column")].map((c) => Math.round(c.getBoundingClientRect().top))).size);
const inView = (page, stage) => page.evaluate((stage) => {
  const board = document.querySelector(".board").getBoundingClientRect(), c = document.querySelector(`.column[data-stage="${stage}"]`).getBoundingClientRect();
  return c.left >= board.left - 8 && c.right <= board.right + 8;
}, stage);
const more = (page) => page.getByRole("navigation", { name: "More columns" });

test("Columns stay in one row, and the board names the ones that don't fit", async (t) => {
  const page = await setup(t, 1440);
  for (const [width, chat] of [[1440, false], [1280, false], [1200, false], [1024, false], [768, false], [1440, true], [1280, true]]) {
    await page.setViewportSize({ width, height: 820 });
    await page.evaluate((open) => (open ? openChat() : chatOpen && closeChat()), chat);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await tops(page), 1, `${width} ${chat}`);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Only the board scrolls.");
    const hidden = !await inView(page, 3);
    assert.equal(await more(page).isVisible(), hidden, `${width} ${chat}`);
    if (width >= 1280 && !chat) assert(!hidden, "A laptop shows all four.");
    if (process.env.COL_SHOT && hidden) await page.screenshot({ path: `${process.env.COL_SHOT}-${width}.png` });
  }
  await page.evaluate(() => closeChat());
  await page.setViewportSize({ width: 768, height: 820 });
  const next = more(page).getByRole("button", { name: /Done$/ });
  await next.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".board").scrollLeft > 100);
  await more(page).getByRole("button", { name: /^Show To do/ }).waitFor();
  // The place is kept for each project while the board is drawn again.
  await page.waitForTimeout(600);
  const left = await page.evaluate(() => { render(); return document.querySelector(".board").scrollLeft; });
  assert(left > 100);
  assert.equal(await page.evaluate(() => { p = 1; go("project", 0); return document.querySelector(".board").scrollLeft; }), 0);
  assert.equal(await page.evaluate(() => { p = 0; go("project", 0); return document.querySelector(".board").scrollLeft; }), left);
});

test("A card moved by keyboard stays in view", async (t) => {
  const page = await setup(t, 768);
  const card = page.locator('.card[data-a="open:1"]');
  await card.focus();
  for (const stage of [1, 2]) {
    await page.keyboard.press("]");
    await synced(page);
    assert(await inView(page, stage), `stage ${stage}`);
    assert(await card.evaluate((el) => el === document.activeElement));
  }
  for (const stage of [1, 0]) {
    await page.keyboard.press("[");
    await synced(page);
    assert(await inView(page, stage), `stage ${stage}`);
  }
});

test("Dragging a card near the edge scrolls to a hidden column", async (t) => {
  const page = await setup(t, 768);
  const card = await page.locator('.card[data-a="open:1"]').boundingBox();
  const board = await page.locator(".board").boundingBox();
  await page.mouse.move(card.x + 40, card.y + 20);
  await page.mouse.down();
  await page.mouse.move(card.x + 80, card.y + 30, { steps: 4 });
  const edge = board.x + board.width - 20;
  for (let i = 0; i < 60 && !await inView(page, 3); i++) {
    await page.mouse.move(edge, card.y + 30 + (i % 2), { steps: 3 });
    await page.waitForTimeout(20);
  }
  assert(await inView(page, 3), await page.evaluate(() => JSON.stringify([document.querySelector(".board").className, document.querySelector(".board").scrollLeft])));
  await page.mouse.up();
  await synced(page);
  assert.equal(await page.evaluate(() => db.tasks.find((t) => t.id === 1).s), 3);
});

test("A phone still shows one column at a time", async (t) => {
  const page = await setup(t, 390);
  assert(await page.getByRole("navigation", { name: "Show stage" }).isVisible());
  assert(!await more(page).isVisible());
  await page.getByRole("button", { name: /^In progress/ }).first().click();
  assert.equal(await page.locator(".column:visible").count(), 1);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".board")).overflowX), "visible");
});
