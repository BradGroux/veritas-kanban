import test from "node:test";
import assert from "node:assert/strict";
import { launch, openBoard, start, synced, watchPage } from "./support.js";

const setup = async (t, personal) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  watchPage(t, page);
  await openBoard(page, host.url, personal);
  await page.evaluate(() => {
    db.projects.splice(0, db.projects.length, "Bakery", "Website");
    db.tasks.splice(0, db.tasks.length, ...["Order flour", "Mix dough"].map((title, i) => ({ id: i + 1, title, p: 0, type: 0, priority: 2,
      owner: 0, reviewer: -1, s: 0, minutes: 0, bin: "", date: "", desc: "", checks: [], events: [], output: "" })));
    commit();
    p = 0; go("project", 0);
  });
  await synced(page);
  return page;
};
const open = (page, name) => page.getByRole("button", { name, exact: true }).click();
const groups = (page) => page.evaluate(() => [...document.querySelectorAll("#actions .menu-group")].map((g) =>
  [g.ariaLabel || "", ...[...g.querySelectorAll("button, select")].map((b) => b.ariaLabel || b.innerText.trim())]));
const shot = async (page, name) => {
  if (!process.env.MENU_SHOT) return;
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.screenshot({ path: `${process.env.MENU_SHOT}-${name}-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
};
const searchFor = async (page, query, label) => {
  await page.evaluate(() => action("search"));
  await page.locator("[name=query]").fill(query);
  const hit = page.locator("#hits").getByRole("button", { name: label });
  await hit.first().press("Enter");
  await page.waitForFunction(() => !document.querySelector("#hits"));
};

test("Menus put common actions first and Archive last, with Undo", async (t) => {
  const page = await setup(t, true);
  await open(page, "Project options");
  const project = await groups(page);
  assert.deepEqual(project.map(([name]) => name), ["", "Views", "Tools", "Archive"]);
  assert.deepEqual(project[0].slice(1), ["Edit project", "Select tasks", "Use Compact", "Save current view", "Filter tasks"]);
  assert.deepEqual(project.at(-1).slice(1), ["Archive project"]);
  await shot(page, "project");
  await page.keyboard.press("Escape");
  await page.evaluate(() => openTask(1));
  await open(page, "Task actions");
  const task = await groups(page);
  assert.deepEqual(task.map(([name]) => name), ["", "Tools", "Move"]);
  assert.deepEqual(task[0].slice(1), ["Edit task", "Mark as blocked", "Link task", "Duplicate", "Pin task"]);
  assert.deepEqual(task.at(-1).slice(1), ["Move to backlog", "Archive"]);
  for (const name of ["Document this project", "Project gallery", "Check documentation"])
    assert(!task.flat().includes(name) && project.flat().includes(name), name);
  await shot(page, "task");
  // Every action is a Tab stop, in the order shown.
  const names = task.flatMap(([, ...rest]) => rest);
  for (const name of names.slice(1)) {
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.innerText.trim()), name);
  }
  await page.keyboard.press("Enter");
  await synced(page);
  assert.equal(await page.evaluate(() => db.tasks.find((t) => t.id === 1).bin), "archive");
  await page.getByRole("button", { name: "Undo" }).first().click();
  await synced(page);
  assert.equal(await page.evaluate(() => db.tasks.find((t) => t.id === 1).bin), "");
});

test("Search runs every menu action", async (t) => {
  const page = await setup(t, true);
  await page.evaluate(() => openTask(1));
  // Each menu action is found by its own name.
  const missing = await page.evaluate(() => {
    const out = [];
    for (const [key, menu] of [["more", taskMenu(task())], ["options", projectMenu(0)]])
      for (const [name, label] of menu.flatMap(([, items]) => items.filter(Boolean)))
        if (name && !commandResults(label).some((row) => row.action === `menu:${key}:${name}`)) out.push(label);
    return out;
  });
  assert.deepEqual(missing, []);
  await searchFor(page, "pin task", /^Pin task/);
  await synced(page);
  assert.equal(await page.evaluate(() => db.pins.length), 1);
  // One that asks for details opens its form in place.
  await searchFor(page, "mark as blocked", /^Mark as blocked/);
  await page.locator("#actions input").fill("No oven");
  await page.locator("#actions .primary").click();
  await synced(page);
  assert.equal(await page.evaluate(() => db.tasks.find((t) => t.id === 1).block), "No oven");
  // Project actions work from any page.
  await page.evaluate(() => go("library"));
  await searchFor(page, "use compact", /^Use Compact/);
  await synced(page);
  assert(await page.evaluate(() => page === "project" && compactCards()));
  await page.evaluate(() => go("library"));
  await searchFor(page, "archive project", /^Archive project/);
  await synced(page);
  assert.deepEqual(await page.evaluate(() => db.archived), [0]);
});

test("A viewer finds only what a viewer can do", async (t) => {
  const page = await setup(t, false);
  const found = await page.evaluate(() => {
    db.accounts[me].role = "viewer";
    openTask(1);
    return ["archive", "duplicate", "edit", "document"].map((q) => commandResults(q).filter((row) => row.action.startsWith("menu:")).map((row) => row.label));
  });
  assert.deepEqual(found.slice(0, 2), [[], []]);
  assert(!found[2].includes("Edit task") && !found[2].includes("Edit project"));
});
