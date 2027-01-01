import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { start, synced } from "./support.js";

const links = [
  "https://digitalmeld.io/",
  "https://x.com/BradGroux",
  "https://github.com/BradGroux",
  "https://www.youtube.com/@BradGroux",
  "https://www.linkedin.com/in/bradgroux",
  "https://buymeacoffee.com/bradgroux",
];
async function fixture(t) {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const context = await browser.newContext();
  const page = await context.newPage();
  context.setDefaultTimeout(6000);
  const errors = [];
  context.on("page", (tab) =>
    tab.on("pageerror", (e) => errors.push(e.message)),
  );
  page.on("pageerror", (e) => errors.push(e.message));
  context.on("request", (r) => {
    if (!r.url().startsWith(server.url + "/")) errors.push(r.url());
  });
  return { page, server, context, errors };
}
async function aligned(parent) {
  const mark = parent.locator(".wordmark");
  await mark.waitFor();
  const [left, right] = await mark.evaluate((el) => {
    const edges = (s) => el.querySelector(s).getBoundingClientRect();
    return [
      edges("b span:first-child").left - edges("small span:first-child").left,
      edges("b span:last-child").right - edges("small span:last-child").right,
    ];
  });
  assert.ok(
    Math.abs(left) < 1 && Math.abs(right) < 1,
    JSON.stringify([left, right]),
  );
}
async function capture(page, label) {
  if (!process.env.START_DIR) return;
  await mkdir(process.env.START_DIR, { recursive: true });
  await page.screenshot({ path: join(process.env.START_DIR, label + ".png") });
}
test("Getting started opens with the steps and About remains accessible from setup and navigation", async (t) => {
  const { page, server, errors } = await fixture(t);
  await page.goto(server.url);
  const dialog = page.getByRole("dialog", { name: "About VERITAS" });
  await page.fill(".gate [name=name]", "Unsubmitted");
  await page.locator(".gate [data-about]").press("Enter");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.inputValue(".gate [name=name]"), "Unsubmitted");
  await page.click(".personal-choice");
  await page.waitForSelector("header");
  for (const width of [1440, 768, 430, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const dark of [false, true]) {
      if ((await page.evaluate(() => db.dark)) !== dark) {
        if (width <= 1000) await page.click("header [data-a=menu]");
        await page.click("aside [data-a=theme]");
        await synced(page);
      }
      const first = page.locator(".first");
      await first.getByText("Explore demo projects").waitFor();
      await first.getByText("Browse templates").waitFor();
      assert.equal(await first.locator("h2 + ol.steps > li").count(), 3);
      assert.equal(await first.getByText("Created by Brad Groux").count(), 0);
      const visible = page.locator(".wordmark:visible");
      assert.equal(await visible.count(), 1);
      await aligned(visible.locator(".."));
      await visible.locator("xpath=ancestor::button").press("Enter");
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      if (width === 1440 && !dark) await capture(page, "welcome-desktop-light");
      if (width <= 1000) await page.click("header [data-a=menu]");
      await aligned(page.locator("aside"));
      const opener = page.locator("aside [data-about]");
      await opener.press("Enter");
      await aligned(dialog);
      const dialogText = await dialog.innerText();
      assert.match(
        dialogText,
        /Verifiable Execution, Reasoning, Intelligence, Task Automation & Strategy/,
      );
      assert.match(dialogText, /Veritas in actis. Truth in action./);
      assert.match(dialogText, /Created by Brad Groux/);
      assert.deepEqual(
        await dialog
          .locator("a")
          .evaluateAll((els) => els.map((el) => el.href)),
        links,
      );
      const coffee = await dialog.locator(".about > a").evaluate(link => {
        const style = getComputedStyle(link);
        const paper = getComputedStyle(document.body);
        return {
          full: link.clientWidth === link.parentElement.clientWidth,
          centered: style.justifyContent === "center",
          inverse: style.color === paper.backgroundColor && style.backgroundColor === paper.color,
          icon: getComputedStyle(link.querySelector("svg")).color === style.color,
        };
      });
      assert.deepEqual(coffee, {full: true, centered: true, inverse: true, icon: true});
      for (const href of links) {
        await page.keyboard.press("Tab");
        assert.equal(
          await page.evaluate(() => document.activeElement.href),
          href,
        );
      }
      if (width === 320 && dark) await capture(page, "about-phone-dark");
      await page.keyboard.press("Escape");
      assert.ok(await opener.evaluate((el) => el === document.activeElement));
      if (width <= 1000) await page.keyboard.press("Escape");
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
    }
  }
  await page.click("header [data-a=menu]");
  await page.click('aside [data-a="go:settings"]');
  await page.click('[data-a="tab:5"]');
  const guide = page.locator(".help-page section").first();
  await guide.locator("h2 + ol.steps").waitFor();
  assert.equal(await guide.getByText("Created by Brad Groux").count(), 0);
  await aligned(guide);
  await guide.locator("[data-about]").press("Enter");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});
test("An empty personal board reopens offline and retains edits across closed tabs without caching account data", async (t) => {
  const { page, context, server, errors } = await fixture(t);
  const native = Boolean(process.env.VERITAS_TEST_NATIVE);
  const url = server.url + (native ? "/personal/" : "/?personal");
  // A lookup across all caches would return this unrelated page first.
  await page.goto(server.url);
  await page.evaluate(async (address) => {
    const other = await caches.open("other-app");
    await other.put(address, new Response("Wrong board"));
  }, url);
  await page.goto(url);
  await page.waitForSelector("header");
  await synced(page);
  await page.click('[data-a="go:settings"]');
  await page.click('[data-a="tab:7"]');
  await page
    .locator("#offline-status")
    .filter({ hasText: "Ready to reopen" })
    .waitFor();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  assert.equal(
    await page.evaluate(
      async () => (await navigator.serviceWorker.ready).scope,
    ),
    url,
  );
  const paths = await page.evaluate(async prefix => {
    const names = await caches.keys();
    const shell = names.find((name) => name.startsWith(prefix));
    const cache = await caches.open(shell);
    return (await cache.keys()).map((request) => request.url);
  }, native ? "veritas-personal-path-shell-" : "veritas-personal-shell-");
  assert.equal(
    await page.evaluate(async () => (await caches.match(location.href)).text()),
    "Wrong board",
  );
  assert.ok(paths.includes(url));
  assert.ok(
    paths.every(
      (path) =>
        path === url ||
        (native && path === server.url + "/personal-core.wasm") ||
        (new URL(path).origin === server.url && /^\/[a-z0-9-]+\.(css|js|png)$/.test(new URL(path).pathname)),
    ),
  );
  const offline = await context.newPage();
  await page.close();
  await server.stop();
  await context.setOffline(true);
  await offline.goto(url);
  await offline.waitForSelector("header");
  assert.equal(await offline.evaluate(() => db.tasks.length), 0);
  await offline.click(".first [data-a=new]");
  await offline.fill(".screen [name=title]", "Written with no server");
  await offline.click(".screen .primary");
  await synced(offline);
  await offline.reload();
  await offline.waitForSelector("header");
  assert.equal(
    await offline.evaluate(() => db.tasks[0].title),
    "Written with no server",
  );
  assert.ok(
    await offline.evaluate(() =>
      document.documentElement.hasAttribute("data-personal-offline"),
    ),
  );
  await offline.click('[data-a="go:settings"]');
  await offline.click('[data-a="tab:7"]');
  assert.match(await offline.innerText("#offline-status"), /offline copy/);
  await capture(offline, "offline-access");
  await context.setOffline(false);
  await offline.reload();
  await offline.waitForSelector("header");
  assert.equal(
    await offline.evaluate(() => db.tasks[0].title),
    "Written with no server",
  );
  await server.restart();
  await offline.goto(server.url);
  await offline.waitForSelector(".gate");
  assert.equal(
    await offline.evaluate(() => navigator.serviceWorker.controller),
    null,
  );
  await offline.click(".personal-choice");
  await offline.waitForSelector("header");
  assert.equal(
    await offline.evaluate(() => db.tasks[0].title),
    "Written with no server",
  );
  assert.equal(
    (await (await fetch(server.url + "/api/state")).json()).setup,
    true,
  );
  assert.deepEqual(errors, []);
});
test("Offline caching is optional and does not prevent first use", async (t) => {
  const { page, server, errors } = await fixture(t);
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "serviceWorker", { value: undefined }),
  );
  await page.goto(server.url + "/?personal");
  await page.click('[data-a="go:settings"]');
  await page.click('[data-a="tab:7"]');
  assert.match(await page.innerText("#offline-status"), /Leave this tab open/);
  assert.equal(await page.evaluate(() => db.tasks.length), 0);
  assert.deepEqual(errors, []);
});

test("Offline readiness waits for the replacement shell even with an active older worker", async (t) => {
  const { page, server } = await fixture(t);
  await page.addInitScript(() => {
    const replacement = new EventTarget();
    replacement.state = "installing";
    const scriptURL = location.origin + "/personal/worker.js";
    replacement.scriptURL = scriptURL;
    const registration = Object.assign(new EventTarget(), {
      scope: location.origin + "/personal/",
      active: Object.assign(new EventTarget(), { state: "activated", scriptURL }),
      async update() {
        this.installing = replacement;
      },
    });
    Object.defineProperty(navigator, "serviceWorker", {
      value: { register: async () => registration, getRegistration: async () => registration },
    });
    window.finishShell = (state) => {
      replacement.state = state;
      replacement.dispatchEvent(new Event("statechange"));
    };
  });
  for (const state of ["activated", "redundant"]) {
    await page.goto(server.url + "/?personal");
    await page.click('[data-a="go:settings"]');
    await page.click('[data-a="tab:7"]');
    assert.match(await page.innerText("#offline-status"), /Preparing/);
    await page.evaluate((state) => window.finishShell(state), state);
    assert.match(
      await page.innerText("#offline-status"),
      state === "activated" ? /Ready to reopen/ :
        process.env.VERITAS_TEST_NATIVE ? /Keep this tab open and retry/ : /Leave this tab open/,
    );
  }
});
