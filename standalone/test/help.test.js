import test from "node:test";
import assert from "node:assert/strict";
import { browserFor } from "./browser-fixture.js";
import { start, synced } from "./support.js";

async function openPersonal(t) {
  const host = await start();
  t.after(() => host.close());
  const browser = await browserFor(t);
  const context = await browser.newContext();
  const page = await context.newPage();
  context.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return { host, context, page, errors };
}

test("Help opens as its own page, highlights in the sidebar, starts with common tasks, and supports live search", async (t) => {
  const { host, page, errors } = await openPersonal(t);
  await page.goto(host.url + "/?personal");
  await page.waitForSelector("header");
  await synced(page);

  await page.click('aside [data-a="support"]');
  assert.equal(await page.textContent("header h1"), "Help");
  assert.ok(await page.locator('aside [data-a="support"].active').count());
  assert.equal(await page.locator('aside [data-a="go:settings"].active').count(), 0);

  await page.click('aside [data-a="go:settings"]');
  assert.equal(await page.locator('.tabs button:has-text("Help")').count(), 0);

  await page.click('aside [data-a="support"]');
  assert.equal(await page.locator(".help-page section h2").first().textContent(), "Common tasks");
  await page.locator("#help-search").waitFor();

  const troubleshooting = page.locator("#help-troubleshooting");
  assert.equal(await troubleshooting.locator("h2").textContent(), "Troubleshooting");
  for (const code of ["SETUP-01", "GIT-01", "SPACE-01", "SPACE-02", "SYNC-01", "RESTORE-01", "RUN-01"]) {
    assert.equal(await troubleshooting.locator(`details[data-help-code="${code}"]`).count(), 1);
  }

  await page.fill("#help-search", "SETUP-01");
  assert.equal(await page.locator("#help-common").isHidden(), true);
  assert.equal(await page.locator("#help-troubleshooting").isHidden(), false);
  assert.equal(await page.locator('details[data-help-code="SETUP-01"]').getAttribute("open"), "");
  assert.equal(await page.locator('details[data-help-code="SYNC-01"]').isHidden(), true);

  await page.fill("#help-search", "zzzz-no-such-help-topic");
  assert.equal(await page.locator("#help-empty").isHidden(), false);
  await page.click('[data-a="clearHelpSearch"]');
  assert.equal(await page.inputValue("#help-search"), "");
  assert.equal(await page.locator("#help-common").isHidden(), false);
  assert.deepEqual(errors, []);
});

test("Error support codes link straight to their Troubleshooting entry in Help", async (t) => {
  const { host, page, errors } = await openPersonal(t);
  await page.addInitScript(() => {
    window.webkit = {
      messageHandlers: {
        codingTask: {
          postMessage: async (payload) => ({
            protocol: "setup-v1",
            profile: payload.profile,
            test: payload.test,
            agent: "missing",
            verification: "available",
            scratch: "ok",
            revision: "a".repeat(40),
          }),
        },
      },
    };
  });
  await page.goto(host.url + "/?personal");
  await page.waitForSelector("header");
  await synced(page);

  await page.getByRole("button", { name: "New task", exact: true }).first().click();
  await page.fill(".screen [name=title]", "Verify help code link");
  await page.click(".screen .primary");
  await synced(page);
  if (!(await page.getByRole("button", { name: "Run options" }).count()))
    await page.getByRole("button", { name: /Verify help code link/ }).first().click();
  await page.evaluate(() => { db.automation = true; render(); });
  await page.getByRole("button", { name: "Run options", exact: true }).click();
  await page.getByRole("button", { name: "Check setup", exact: true }).click();
  await page.waitForFunction(() => !codingJob);

  const fixDetails = page.locator("[data-fix-code]");
  await fixDetails.locator("summary").click();
  await fixDetails.locator('[data-help-link="SETUP-01"]').click();

  assert.equal(await page.textContent("header h1"), "Help");
  assert.ok(await page.locator('aside [data-a="support"].active').count());
  const setupEntry = page.locator('details[data-help-code="SETUP-01"]');
  assert.equal(await setupEntry.getAttribute("open"), "");
  assert.ok(await setupEntry.evaluate((el) => el.classList.contains("help-target")));

  await page.click('aside [data-a="go:settings"]');
  await page.click("[data-a=directory]");
  await page.fill("#settings-search", "connection diagnostics");
  await page.click('[data-a="directory:security"]');
  await page.locator(".diagnostic-panel summary").click();
  await page.selectOption("[data-symptom]", "SYNC-01");
  await page.click('[data-fix-link] [data-help-link="SYNC-01"]');
  assert.equal(await page.textContent("header h1"), "Help");
  assert.equal(await page.locator('details[data-help-code="SYNC-01"]').getAttribute("open"), "");
  assert.deepEqual(errors, []);
});

test("Help works offline on a personal board", async (t) => {
  const { host, context, page, errors } = await openPersonal(t);
  const url = host.url + "/?personal";
  await page.goto(url);
  await page.waitForSelector("header");
  await synced(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const saved = page.url().split("#")[0];

  const offline = await context.newPage();
  offline.on("pageerror", (e) => errors.push(e.message));
  await page.close();
  await host.stop();
  await context.setOffline(true);

  // The Rust server keeps personal boards at /personal/, so reopen where we landed.
  await offline.goto(saved);
  await offline.waitForSelector("header");
  await offline.click('aside [data-a="support"]');
  assert.equal(await offline.textContent("header h1"), "Help");
  assert.ok(await offline.locator('aside [data-a="support"].active').count());
  await offline.fill("#help-search", "RESTORE-01");
  assert.equal(await offline.locator('details[data-help-code="RESTORE-01"]').getAttribute("open"), "");
  assert.match(await offline.locator('details[data-help-code="RESTORE-01"]').innerText(), /Backup verification/);
  assert.deepEqual(errors, []);
});
