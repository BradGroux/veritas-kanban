import test from "node:test";
import assert from "node:assert/strict";
import { launch, start, signup, synced } from "./support.js";

test("system appearance keeps drafts, keyboard focus and independent board preferences", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ colorScheme: "light" });
  await signup(page, server.url);
  const settings = () => page.click('[data-a="go:settings"]');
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
  await page.route(
    "**/api/state",
    async (route) => {
      assert.equal(await dark(), false);
      await route.continue();
    },
    { times: 1 },
  );
  await page.reload();
  await settings();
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
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await signup(page, server.url);
  await page.click('[data-a="go:settings"]');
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
