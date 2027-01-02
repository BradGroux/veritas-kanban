import test from "node:test";
import assert from "node:assert/strict";
import { launch, openBoard, start, synced, watchPage } from "./support.js";

const open = async (t, { persist = "true" } = {}) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  watchPage(t, page);
  await page.addInitScript((persist) => {
    window.asked = 0;
    let kept = false;
    StorageManager.prototype.persisted = async () => kept;
    StorageManager.prototype.persist = async () => {
      window.asked++;
      if (persist === "throws") throw Error("unavailable");
      return (kept = persist === "true");
    };
  }, persist);
  await openBoard(page, host.url, true);
  return page;
};
const add = async (page, count) => {
  await page.evaluate((count) => {
    for (let i = 0; i < count; i++) {
      const id = Math.max(0, ...db.tasks.map((t) => t.id)) + 1;
      db.tasks.push({ id, title: "Job " + id, p: 0, type: 0, priority: 2, owner: 0, reviewer: -1, s: 0, minutes: 0,
        bin: "", date: "", desc: "", checks: [], events: [], output: "" });
    }
    commit();
  }, count);
  await synced(page);
};
const later = (page, days) => page.evaluate((days) => {
  const key = "vk.boardSafety." + session.workspace;
  const values = JSON.parse(localStorage.getItem(key));
  for (const name of ["saved", "dismissed"]) if (values[name]) values[name] -= days * 86400000;
  localStorage.setItem(key, JSON.stringify(values));
  render();
}, days);

test("A personal board asks for protection and suggests a backup", async (t) => {
  const page = await open(t);
  const notice = page.getByRole("region", { name: "Board backup" });
  assert.equal(await page.evaluate(() => window.asked), 0, "An empty board asks for nothing.");
  await add(page, 2);
  await page.waitForFunction(() => window.asked === 1);
  assert.equal(await notice.count(), 0);
  await add(page, 1);
  await notice.getByText(/saved only in this browser/).waitFor();
  if (process.env.SAFE_SHOT) await page.screenshot({ path: process.env.SAFE_SHOT + "-notice.png" });
  await notice.getByRole("button", { name: "Not now" }).click();
  assert.equal(await notice.count(), 0);
  await page.reload();
  await page.waitForSelector("header");
  assert.equal(await notice.count(), 0);
  assert.equal(await page.evaluate(() => window.asked), 0, "It asks the browser once.");
  await later(page, 31);
  await notice.waitFor();
  const [download] = await Promise.all([page.waitForEvent("download"), notice.getByRole("button", { name: "Download backup" }).click()]);
  assert.match(download.suggestedFilename(), /^VERITAS-personal-/);
  await page.getByText(/Last backup downloaded \d/).waitFor();
  if (process.env.SAFE_SHOT) await page.screenshot({ path: process.env.SAFE_SHOT + "-settings.png", fullPage: true });
  await page.evaluate(() => go("project"));
  assert.equal(await notice.count(), 0);
  // An old backup matters only if the board has changed since.
  await later(page, 31);
  assert.equal(await notice.count(), 0);
  await add(page, 1);
  await page.evaluate(() => render());
  await notice.getByText(/Your last backup was/).waitFor();
});

for (const persist of ["false", "throws"])
  test(`Work continues when the browser won't protect storage (${persist})`, async (t) => {
    const page = await open(t, { persist });
    await add(page, 1);
    await page.waitForFunction(() => window.asked === 1);
    await page.evaluate(() => go("settings", 4));
    await page.getByText(/Storage not protected/).waitFor();
    await page.getByRole("button", { name: "Ask browser to protect it" }).click();
    await page.getByText(/Your browser declined/).waitFor();
    await add(page, 1);
    assert.equal(await page.evaluate(() => db.tasks.length), 2);
  });

test("The Mac app describes its own storage", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const mac = "https://personal.veritas.invalid";
  // The Mac app serves the same page from its own address.
  await page.route(mac + "/**", async (route) => {
    const url = route.request().url().replace(mac, host.url);
    await route.fulfill({ response: await route.fetch({ url, headers: {} }) });
  });
  await page.addInitScript(() => { StorageManager.prototype.persist = async () => { window.asked = true; return true; }; });
  await page.goto(mac + "/?personal");
  await page.waitForSelector("header");
  await add(page, 3);
  await page.getByRole("region", { name: "Board backup" }).getByText("This board is saved in the VERITAS app on this Mac.").waitFor();
  await page.evaluate(() => go("settings", 4));
  await page.locator("vk-storage-status").getByText(/VERITAS app on this Mac/).waitFor();
  for (const [screen, tab] of [["settings", 4], ["settings", 7], ["settings", 2]]) {
    await page.evaluate(([screen, tab]) => go(screen, tab), [screen, tab]);
    assert.doesNotMatch(await page.innerText("main"), /this browser on this computer|Storage not protected/);
  }
  assert.equal(await page.evaluate(() => window.asked), undefined);
});
