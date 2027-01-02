import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { start, signup, synced } from "./support.js";

test("system appearance keeps drafts, keyboard focus and independent board preferences", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage({ colorScheme: "light" });
  await signup(page, server.url);
  const settings = async () => {
    await page.click('[data-a="go:settings"]');
    await page.click('[data-a="directory:profile"]');
  };
  const follow = page.getByRole("switch", { name: "Use system appearance" });
  const dark = () =>
    page.evaluate(() => document.body.classList.contains("dark"));
  await settings();
  await follow.press("Space");
  await synced(page);
  const field = page.locator('[placeholder="Your name"]');
  await field.fill("Not saved");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForSelector("body.dark");
  assert.equal(await field.inputValue(), "Not saved");
  assert.ok(await field.evaluate((el) => document.activeElement === el));
  await page.reload();
  await settings();
  assert.ok(await follow.isChecked());
  await page.getByRole("button", { name: "Use light appearance" }).click();
  await synced(page);
  assert.equal(await follow.isChecked(), false);
  // A poll from the outgoing document can arrive while reload is pending.
  // Observe only the first state request after the new document commits.
  let armed = false;
  let initialDark;
  const observe = async (route) => {
    if (armed) {
      armed = false;
      initialDark = await dark();
    }
    await route.continue();
  };
  await page.route("**/api/state", observe);
  page.once("framenavigated", () => {
    armed = true;
  });
  await page.reload();
  await settings();
  await page.unroute("**/api/state", observe);
  assert.equal(initialDark, false);
  assert.equal(await dark(), false);
  await page.goto(server.url + "/?personal");
  await settings();
  assert.equal(await dark(), true);
  await follow.click();
  await synced(page);
  await page.reload();
  await settings();
  assert.ok(await follow.isChecked());
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForSelector("body:not(.dark)");
  await page.goto(server.url);
  await settings();
  assert.equal(await follow.isChecked(), false);
});

test("navigation keeps keyboard labels and drafts across rail and drawer sizes", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await signup(page, server.url);
  await page.click('[data-a="go:settings"]');
  await page.click('[data-a="directory:profile"]');
  const field = page.locator('[placeholder="Your name"]');
  await field.fill("Unfinished");
  const brand = page.locator(".brand-toggle");
  await brand.press("Enter");
  await page.keyboard.press("Tab");
  await page.waitForSelector(".rail-label");
  assert.match(await page.innerText(".rail-label"), /Search/);
  const label = page.locator(".rail-label");
  const settings = page.locator('aside [data-a="go:settings"]');
  await settings.hover();
  assert.deepEqual(await label.allTextContents(), ["Settings"]);
  assert.equal(await settings.getAttribute("title"), null);
  await page.keyboard.press("Escape");
  assert.equal(await label.count(), 0);
  assert.equal(await settings.getAttribute("title"), "Settings");
  await brand.hover();
  assert.deepEqual(await label.allTextContents(), ["Expand sidebar"]);
  await page.mouse.move(500, 300);
  assert.equal(await label.count(), 0);
  for (const width of [1440, 1040, 768, 640, 390, 320]) {
    await page.setViewportSize({ width, height: 640 });
    if (width > 1000) {
      await page.waitForSelector("aside.collapsed");
    } else {
      const open = page.locator('header [data-a="menu"]').first();
      await open.press("Enter");
      await page.waitForSelector("aside.open");
      assert.ok(await brand.evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Escape");
      assert.ok(await open.evaluate((el) => el === document.activeElement));
    }
    assert.equal(await field.inputValue(), "Unfinished");
  }
  await page.setViewportSize({ width: 1440, height: 800 });
  await brand.press("Enter");
  await page.waitForSelector("aside:not(.collapsed)");
  assert.equal(await field.inputValue(), "Unfinished");
});

test("First rendered workspace frames and stage labels follow the saved appearance", async t => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  for (const personal of [false, true]) {
    const page = await browser.newPage({ colorScheme: "light" });
    page.setDefaultTimeout(5000);
    await page.addInitScript(() => {
      window.paints = [];
      function inspect() {
        if (document.querySelector("#app")?.innerText)
          window.paints.push(getComputedStyle(document.body).backgroundColor);
        requestAnimationFrame(inspect);
      }
      requestAnimationFrame(inspect);
    });
    if (personal) await page.goto(server.url + "/?personal");
    else await signup(page, server.url);
    await page.waitForSelector("header");
    await page.evaluate(() => {
      db.tasks = stages.map((title, s) => ({
        id: s + 1, title: "Launch item " + s, p: 0, s, type: 0, owner: -1, reviewer: -1,
        block: s === 1 ? "Waiting for review" : "", minutes: 0, bin: "", date: "", checks: [], events: [],
      }));
      commit();
    });
    await synced(page);
    const system = page.getByRole("switch", { name: "Use system appearance" });
    for (const [mode, os] of [["dark", "light"], ["light", "dark"], ["system", "dark"], ["system", "light"]]) {
      await page.emulateMedia({ colorScheme: os });
      await page.click('aside [data-a="go:settings"]');
      await page.click('[data-a="directory:profile"]');
      if ((await system.isChecked()) !== (mode === "system")) await system.click();
      if (mode !== "system" && (await page.locator("body.dark").count() > 0) !== (mode === "dark"))
        await page.click('main [data-a="theme"]');
      await synced(page);
      await page.evaluate(() => go("project", 0));
      await page.reload();
      await page.waitForSelector(".column");
      await page.waitForFunction(() => window.paints.length >= 3);
      const dark = mode === "dark" || (mode === "system" && os === "dark");
      assert.deepEqual(await page.evaluate(() => [...new Set(window.paints)]),
        [dark ? "rgb(27, 29, 34)" : "rgb(255, 255, 255)"], [personal, mode, os].join(" "));
      assert.ok(await page.locator(".column").getByText("Blocked", { exact: true }).isVisible());
      assert.deepEqual(await page.locator(".colhead b:visible").allTextContents(),
        ["To do", "In progress", "In review", "Done"]);
    }
    await page.close();
  }
});
