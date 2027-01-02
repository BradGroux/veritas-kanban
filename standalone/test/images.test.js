import test from "node:test";
import assert from "node:assert/strict";
import { launch, openBoard, start, synced, watchPage } from "./support.js";

// Every image on the page, and the tab icon, must load.
const images = (page) => page.evaluate(async () => {
  const list = [...document.images].filter((img) => img.checkVisibility());
  await Promise.all(list.map((img) => img.complete || new Promise((done) => (img.onload = img.onerror = done))));
  const icon = new Image();
  icon.src = document.querySelector("link[rel=icon]").href;
  await icon.decode().catch(() => {});
  return {
    count: list.length,
    broken: [...list, icon].filter((img) => !img.naturalWidth).map((img) => img.src),
  };
});

for (const personal of [false, true])
  test(`Images load on every main screen of a ${personal ? "personal" : "team"} board`, async (t) => {
    const host = await start();
    t.after(() => host.close());
    const browser = await launch();
    t.after(() => browser.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    watchPage(t, page);
    await openBoard(page, host.url, personal);
    const check = async (screen) => {
      const { count, broken } = await images(page);
      assert.deepEqual(broken, [], screen);
      assert(count > 0, `${screen} shows the logo.`);
    };
    if (personal && process.env.VERITAS_TEST_NATIVE)
      assert.equal(new URL(page.url()).pathname, "/personal/");
    await check("Board");
    for (const name of ["My work", "Library", "Settings"]) {
      await page.getByRole("button", { name, exact: true }).first().click();
      await check(name);
    }
    await page.goto(page.url().split("#")[0] + "#reports");
    await page.waitForSelector("header");
    await check("Reports");
    await page.locator("[data-about]").first().click();
    await check("About");
    if (!personal) return;
    // Offline, the saved copy of the page still has its logo and icon.
    await page.getByRole("button", { name: "Close About" }).click();
    await synced(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForSelector("header");
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector("header");
    await check("Offline");
  });
