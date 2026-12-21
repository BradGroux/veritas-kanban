import { test } from "node:test";
import assert from "node:assert/strict";
import { start, launch, signup, synced } from "./support.js";

test("Personal work stays in this browser through reload, offline edits and workspace changes", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [],
    sent = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (req) => {
    if (req.method() === "POST") sent.push(req.postData());
  });
  await page.setViewportSize({ width: 320, height: 812 });
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await page.goto(server.url);
    const primary = page.locator(".gate .primary");
    await primary.waitFor();
    assert(
      await primary.evaluate(
        (el) =>
          getComputedStyle(el).backgroundColor === "rgb(52, 90, 224)" &&
          el.getBoundingClientRect().bottom <= innerHeight,
      ),
    );
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.click(".personal-choice");
  await page.waitForSelector("header");
  await synced(page);
  await page.context().setOffline(true);
  await page.click("header [data-a=new]");
  await page.fill(".screen [name=title]", "Private sketch");
  await page.click(".screen .primary");
  await synced(page);
  await page.click("[data-a=theme]");
  await page.click(".chat-launch");
  await page.fill("[data-form=chat] textarea", "Personal question");
  await page.click(
    "[data-form=chat] button[type=submit], [data-form=chat] button[aria-label=Send]",
  );
  await synced(page);
  await page.context().setOffline(false);
  await page.reload();
  await page.waitForSelector("header");
  assert.equal(await page.evaluate(() => db.tasks[0].title), "Private sketch");
  assert(
    await page.evaluate(() => JSON.stringify(db).includes("Personal question")),
  );
  assert(await page.evaluate(() => db.dark));
  assert.deepEqual(sent, []);
  assert((await (await fetch(server.url + "/api/state")).json()).setup);
  await page.focus(".switch-workspace");
  await page.keyboard.press("Enter");
  await page.fill("dialog [name=host]", "https://wrong.invalid/");
  await page.click("dialog .primary");
  await page.waitForSelector("dialog [role=alert]:not(:empty)");
  await page.click("dialog a");
  await page.waitForSelector(".gate");
  await signup(page, server.url);
  assert.equal(await page.evaluate(() => db.tasks.length), 0);
  assert(
    !(await page.evaluate(() =>
      JSON.stringify(db).includes("Personal question"),
    )),
  );
  assert(
    !sent.some(
      (body) =>
        body?.includes("Private sketch") || body?.includes("Personal question"),
    ),
  );
  await page.click(".switch-workspace");
  await page.click("dialog a");
  await page.waitForSelector("header");
  assert.equal(await page.evaluate(() => db.tasks[0].title), "Private sketch");
  const second = await browser.newPage();
  await second.goto(server.url + "/?personal");
  await second.waitForSelector("header", { timeout: 5000 });
  assert.equal(await second.evaluate(() => db.tasks.length), 0);
  assert.deepEqual(errors, []);
});

test("Personal tabs keep stale changes out of the saved board and protect unsent chat", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  context.setDefaultTimeout(5000);
  const first = await context.newPage(),
    second = await context.newPage();
  for (const page of [first, second]) {
    await page.goto(server.url + "/?personal");
    await page.waitForSelector("header");
    await synced(page);
    await page.click("header [data-a=new]");
  }
  await first.fill(".screen [name=title]", "First version");
  await first.click(".screen .primary");
  await synced(first);
  await second.fill(".screen [name=title]", "Stale version");
  await second.waitForSelector(".sync-warning");
  assert.match(await second.innerText(".sync-warning"), /another tab/);
  await second.click('.sync-warning button:text("Reload")');
  await second.waitForSelector("header");
  assert.deepEqual(await second.evaluate(() => db.tasks.map((t) => t.title)), [
    "First version",
  ]);
  await second.click(".chat-launch");
  await second.fill("[data-form=chat] textarea", "Draft for this board");
  await second.evaluate(() => action("workspaces"));
  assert.equal(await second.locator("dialog[open]").count(), 0);
  assert.equal(
    await second.inputValue("[data-form=chat] textarea"),
    "Draft for this board",
  );
});

test("Leaving a workspace warns about unposted task comments without transmitting them", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const draft = "Confidential unposted comment";
  const sent = [];
  page.on("request", (r) => {
    if (
      r.postData()?.includes(draft) ||
      decodeURIComponent(r.url()).includes(draft)
    )
      sent.push(r.method());
  });
  await page.goto(server.url + "/?personal");
  await page.click("header [data-a=new]");
  await page.fill(".screen [name=title]", "Private task");
  await page.click(".screen .primary");
  await synced(page);
  const comment = page.locator("[data-form=comment] input");
  await comment.fill(draft);
  await page.click(".switch-workspace");
  const dialog = page.getByRole("dialog", { name: "Switch workspace" });
  assert.match(await dialog.innerText(), /unposted/i);
  assert.equal(await dialog.locator("a").count(), 0);
  await page.keyboard.press("Enter");
  assert.equal(await comment.inputValue(), draft);
  await page.click(".back");
  await page.click(".switch-workspace");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.locator("a").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".card").first().click();
  assert.equal(await comment.inputValue(), draft);
  await page.click(".switch-workspace");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.locator("a").click();
  await page.waitForSelector(".gate");
  assert.deepEqual(sent, []);
});
