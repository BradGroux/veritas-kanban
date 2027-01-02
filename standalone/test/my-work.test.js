import test from "node:test";
import assert from "node:assert/strict";
import { launch, openBoard, start, synced, watchPage } from "./support.js";

const setup = async (t, personal) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  watchPage(t, page);
  await openBoard(page, host.url, personal);
  await page.evaluate(() => {
    db.tasks.splice(0);
    db.projects.splice(0, db.projects.length, "Bakery", "Website");
    commit();
  });
  await synced(page);
  return page;
};
const mine = (page) => page.getByRole("button", { name: "My work", exact: true }).first().click();
const create = async (page, title) => {
  await page.getByLabel("Task title").fill(title);
  await page.getByRole("button", { name: /^Create task/ }).click();
  await synced(page);
};
const owners = (page) => page.evaluate(() => Object.fromEntries(db.tasks.map((t) => [t.title, t.owner])));

test("A personal board gives new tasks to its owner", async (t) => {
  const page = await setup(t, true);
  // A task from before this change keeps its owner.
  await page.evaluate(() => {
    db.tasks.push({ id: 1, title: "Earlier task", p: 1, type: 0, priority: 2, owner: -1, reviewer: -1, s: 0, minutes: 0,
      bin: "", date: "", desc: "", checks: [], events: [], output: "" });
    commit();
  });
  await synced(page);
  await mine(page);
  const empty = page.locator("main .empty");
  await empty.getByText("No open tasks are assigned to you.").waitFor();
  if (process.env.MINE_SHOT) await page.screenshot({ path: process.env.MINE_SHOT + "-empty.png" });
  await empty.getByRole("button", { name: "New task" }).click();
  assert.equal(await page.getByRole("button", { name: "Assign to me" }).count(), 0);
  await create(page, "Order flour");
  assert.deepEqual(await owners(page), { "Order flour": 0, "Earlier task": -1 });
  await mine(page);
  await page.locator("main").getByText("Order flour").waitFor();

  // So does scheduled work, which the page runs for a personal board.
  const scheduled = await page.evaluate(async () => {
    const { runDue } = await import("/recurrence.js");
    const board = structuredClone(db);
    board.recurring = [{ id: crypto.randomUUID(), actor: 0, title: "Weekly count", project: 0, kind: "task", next: 1, frequency: "weekly", revision: 0 }];
    runDue(board, db.accounts, Date.now(), undefined, 0);
    return board.tasks[0].owner;
  });
  assert.equal(scheduled, 0);
});

test("A team member can assign a new task to themselves", async (t) => {
  const page = await setup(t, false);
  await mine(page);
  await page.locator("main .empty").getByText("There are no open tasks yet.").waitFor();
  await page.evaluate(() => { p = 0; go("project", 0); });
  const add = async () => page.evaluate(() => action("new"));
  await add();
  assert.equal(await page.getByLabel("Owner", { exact: true }).inputValue(), "-1");
  await create(page, "For anyone");
  await page.evaluate(() => { p = 0; go("project", 0); });
  await add();
  if (process.env.MINE_SHOT) await page.screenshot({ path: process.env.MINE_SHOT + "-form.png" });
  await page.getByRole("button", { name: "Assign to me" }).click();
  assert.equal(await page.getByLabel("Owner", { exact: true }).inputValue(), "0");
  await create(page, "For me");
  // Adding from My work starts with that person.
  await mine(page);
  await add();
  assert.equal(await page.getByLabel("Owner", { exact: true }).inputValue(), "0");
  await create(page, "Also for me");
  assert.deepEqual(await owners(page), { "For anyone": -1, "For me": 0, "Also for me": 0 });

  // With nothing assigned, My work leads to the unassigned tasks.
  await page.evaluate(() => { for (const task of db.tasks) task.owner = -1; commit(); });
  await synced(page);
  await mine(page);
  await page.getByRole("button", { name: "3 unassigned in Bakery" }).click();
  await page.getByRole("button", { name: "Clear task filter" }).waitFor();
  await page.locator("main").getByText("For anyone").first().waitFor();
});

test("My work groups everything waiting for one person", async (t) => {
  const page = await setup(t, false);
  await page.evaluate(() => {
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return homeDate(d); };
    db.accounts.push({ ...structuredClone(db.accounts[0]), id: "eli", username: "eli", name: "Eli", role: "member" });
    db.people.push("Eli");
    const add = (title, over) => db.tasks.push({ id: db.tasks.length + 1, title, p: 0, type: 0, priority: 2, owner: 0, reviewer: -1, s: 0, minutes: 0,
      bin: "", date: "", desc: "", checks: [], events: [], output: "", ...over });
    add("Later", { date: day(9) });
    add("Urgent", { priority: 0 });
    add("Someday", {});
    add("Started", { s: 1, p: 1 });
    add("Late", { date: day(-1), s: 1 });
    add("Today", { date: day(0) });
    add("Late review", { owner: 1, reviewer: 0, s: 2, date: day(-3) });
    add("With Eli", { reviewer: 1, s: 2 });
    add("Not mine", { owner: 1 });
    add("Finished", { s: 3 });
    add("Parked", { bin: "backlog" });
    render();
  });
  await mine(page);
  const groups = () => page.evaluate(() => [...document.querySelectorAll(".content section")].map((s) =>
    [s.querySelector("h2").innerText, [...s.querySelectorAll(".item > .grow")].map((x) => x.firstChild.textContent.trim())]));
  assert.deepEqual(await groups(), [
    ["Needs your review 1", ["Late review"]],
    ["Due or overdue 2", ["Late", "Today"]],
    ["In progress 1", ["Started"]],
    ["Up next 3", ["Later", "Urgent", "Someday"]],
    ["Waiting for review 1", ["With Eli"]],
  ]);
  const tabs = page.locator(".tabs");
  assert.deepEqual((await tabs.getByRole("button").allInnerTexts()).map((x) => x.replace(/\s+/g, " ")),
    ["For me 8", "Review requests 1", "Completed", "Overview", "Drafts", "My trends"]);
  if (process.env.MINE_SHOT)
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: `${process.env.MINE_SHOT}-groups-${width}.png` });
    }
  await tabs.getByRole("button", { name: /^Review requests/ }).click();
  await page.locator("main").getByText("Late review").waitFor();
  assert.equal(await page.locator("main").getByText("Started").count(), 0);
});

test("The saved first page still opens, and My work can be one", async (t) => {
  const page = await setup(t, true);
  const reopen = async () => {
    await page.goto(page.url().split("#")[0]);
    await page.waitForSelector("header");
    return page.evaluate(() => [window.eval("page"), window.eval("view")]);
  };
  await mine(page);
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  const choice = page.getByLabel("Open on this device");
  for (const [value, expected] of [["home", ["mine", 3]], ["mine", ["mine", 0]], ["first", ["project", 0]]]) {
    await page.evaluate(() => go("mine", 3));
    await choice.selectOption(value);
    assert.deepEqual(await reopen(), expected, value);
  }
});
