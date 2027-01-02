import test from "node:test";
import assert from "node:assert/strict";
import { launch, openBoard, start, synced, watchPage } from "./support.js";

test("A task stays readable beside Chat, and its panels come back", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  watchPage(t, page);
  await openBoard(page, host.url, false);
  await page.evaluate(() => {
    db.tasks.splice(0, db.tasks.length, ...["Price page", "Renewal date", "Receipt"].map((title, i) => ({ id: i + 1, title, p: 0, type: 0, priority: 2,
      owner: 0, reviewer: -1, s: i, minutes: 0, bin: "", date: "", desc: "Explain the annual plan and its renewal date. ".repeat(12),
      checks: Array.from({ length: 30 }, (_, n) => [`Check number ${n + 1} compares the order page with the receipt and the plan`, false]), events: [], output: "" })));
    commit();
    go("project", 0);
  });
  await synced(page);
  const list = page.getByRole("navigation", { name: "Tasks in view" });
  const fields = page.getByLabel("Due date");
  const chat = page.locator("header .chat-launch");
  const width = () => page.evaluate(() => Math.round(document.querySelector(".detail article").getBoundingClientRect().width));
  for (const size of [1280, 1440]) {
    await page.setViewportSize({ width: size, height: 820 });
    await page.evaluate(() => openTask(1));
    assert(await list.isVisible() && await fields.isVisible());
    await chat.click();
    await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
    assert((await width()) >= 480, `${size}: ${await width()}`);
    assert(!await list.isVisible() && !await fields.isVisible());
    // One click each.
    await page.getByRole("button", { name: "Show task list" }).click();
    assert(await list.isVisible());
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-current")), "page");
    assert((await width()) >= 480, "The list covers the task instead of squeezing it.");
    if (process.env.CHAT_SHOT) await page.screenshot({ path: `${process.env.CHAT_SHOT}-${size}.png` });
    await page.getByRole("button", { name: "Hide task list" }).click();
    assert(!await list.isVisible());
    await page.getByRole("button", { name: "Properties", exact: true }).click();
    assert(await fields.isVisible());
    await page.getByRole("button", { name: "Properties", exact: true }).click();
    await page.evaluate(() => closeChat());
    assert(await list.isVisible() && await fields.isVisible());
    assert(await page.getByRole("button", { name: "Expand task" }).isVisible());
  }
  // A list the person had already closed stays closed.
  await page.getByRole("button", { name: "Expand task" }).click();
  await chat.click();
  await page.evaluate(() => closeChat());
  assert(!await list.isVisible());
  await page.getByRole("button", { name: "Show task list" }).click();
  assert(await list.isVisible());
});

test("Opening and closing Chat keeps a draft, the place and the focus", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  page.setDefaultTimeout(5000);
  watchPage(t, page);
  await openBoard(page, host.url, false);
  await page.evaluate(() => {
    db.tasks.splice(0, db.tasks.length, { id: 1, title: "Price page", p: 0, type: 0, priority: 2, owner: 0, reviewer: -1, s: 1, minutes: 0, bin: "", date: "",
      desc: "Explain the annual plan and its renewal date. ".repeat(40),
      checks: Array.from({ length: 30 }, (_, n) => [`Check number ${n + 1} compares the order page with the receipt and the plan, line by line, in both currencies`, false]), events: [], output: "" });
    commit();
    openTask(1);
  });
  await synced(page);
  const comment = page.getByPlaceholder("Add a comment…");
  await comment.fill("Half a thought");
  const row = page.getByText(/^Check number 20 /);
  const top = async () => Math.round((await row.boundingBox()).y);
  await row.evaluate((el) => scrollTo(0, scrollY + el.getBoundingClientRect().top - 90));
  const before = await top();
  await page.locator("header .chat-launch").evaluate((el) => el.focus({ preventScroll: true }));
  await page.keyboard.press("Enter");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.waitFor();
  assert(Math.abs((await top()) - before) <= 2, `${before} → ${await top()}`);
  assert.equal(await comment.inputValue(), "Half a thought");
  await message.fill("A chat draft");
  await page.getByRole("button", { name: "Show task list" }).evaluate((el) => el.click());
  assert.equal(await message.inputValue(), "A chat draft");
  await page.getByRole("button", { name: "Hide task list" }).evaluate((el) => el.click());
  assert.equal(await comment.inputValue(), "Half a thought");
  const open = await top();
  await page.evaluate(() => closeChat());
  assert(Math.abs((await top()) - open) <= 2, `${open} → ${await top()}`);
  assert(await page.evaluate(() => document.activeElement.matches(".chat-launch")));
  assert.equal(await comment.inputValue(), "Half a thought");
  await page.locator("header .chat-launch").evaluate((el) => el.click());
  assert.equal(await message.inputValue(), "A chat draft");
});
