import test from "node:test";
import assert from "node:assert/strict";
import { launch, start, signup, synced, credentials } from "./support.js";

async function workspace(t, dark) {
  const host = await start();
  let browser, owner;
  t.after(async () => {
    try {
      // A poll can still be inside the request handler after Retry succeeds.
      await owner?.unrouteAll({ behavior: "wait" });
    } finally {
      await browser?.close();
      await host.close();
    }
  });
  browser = await launch();
  owner = await browser.newPage();
  await signup(owner, host.url);
  await owner.evaluate(mode => {
    if (isDark(db) !== mode) action("theme");
  }, dark);
  await synced(owner);
  await owner.evaluate(() => go("settings", 2));
  return { owner, browser, host };
}

// Keep background polling offline until the user explicitly retries.
async function disconnectUntilRetry(owner) {
  await owner.evaluate(() => {
    document.addEventListener("click", event => {
      if (event.target.closest(".refresh-notice button")) window.retried = true;
    }, true);
  });
  await owner.route("**/api/state", async route => {
    if (await owner.evaluate(() => window.retried)) await route.continue();
    else await route.abort();
  });
}

for (const dark of [false, true]) {
  const mode = dark ? "dark" : "light";
  test("A successful invitation survives a failed member refresh · " + mode, async t => {
    const { owner } = await workspace(t, dark);
    let sent = 0;
    await owner.route("**/api/invite", async route => {
      sent++;
      const result = await route.fetch();
      await disconnectUntilRetry(owner);
      await route.fulfill({ response: result });
    });
    await owner.click("[data-a=invite]");
    await owner.fill("[name=title]", "Launch reviewer");
    await owner.click(".screen .primary");
    await owner.waitForSelector(".screen code", { timeout: 2500 });
    assert.ok(await owner.evaluate(() => document.querySelector(".screen code").textContent.length > 0));
    await owner.click(".screen [data-a=close]");
    await owner.click(".refresh-notice button");
    await owner.getByText("Launch reviewer", { exact: false }).first().waitFor();
    assert.equal(sent, 1);
    assert.equal(await owner.locator(".screen code").count(), 0);
  });

  test("An invite can be retried without retyping and a reset key survives a disconnect · " + mode, async t => {
    const { owner, browser, host } = await workspace(t, dark);
    await owner.route("**/api/invite", r => r.fulfill({
      status: 503, json: { error: "Try again" },
    }), { times: 1 });
    await owner.click("[data-a=invite]");
    await owner.fill("[name=title]", "Launch reviewer");
    await owner.click(".screen .primary");
    await owner.waitForFunction(() => document.querySelector(".screen .primary:enabled"));
    assert.equal(await owner.inputValue("[name=title]"), "Launch reviewer");
    await owner.click(".screen .primary");
    const code = await owner.innerText(".screen code");
    await owner.click(".screen [data-a=close]");
    const user = await browser.newPage();
    await user.goto(host.url);
    await user.evaluate(async data => { await api("join", data); }, {
      ...credentials, username: "reviewerone", name: "Alex", code,
    });
    await owner.evaluate(() => syncWorkspace());
    await owner.click('[data-a="resetMember:1"]');
    let resets = 0;
    await owner.route("**/api/resetMember", async route => {
      resets++;
      const result = await route.fetch();
      await disconnectUntilRetry(owner);
      await route.fulfill({ response: result });
    });
    await owner.click(".screen .primary");
    await owner.waitForSelector(".screen code");
    assert.ok(await owner.evaluate(() => document.querySelector(".screen code").textContent.length > 0));
    await owner.click(".screen [data-a=close]");
    await owner.click(".refresh-notice button");
    await owner.waitForSelector(".refresh-notice", { state: "detached" });
    assert.equal(resets, 1);
  });

  test("Older audit events retry in place and access loss clears the list · " + mode, async t => {
    const { owner } = await workspace(t, dark);
    await owner.evaluate(async () => {
      for (let i = 0; i < 26; i++)
        await api("room", {
          workspace: session.workspace, action: "send", request: crypto.randomUUID(),
          project: -1, task: null, body: "Fixture " + i,
        });
      go("settings", 7);
    });
    const log = owner.locator("vk-audit-log");
    await log.locator("summary").press("Enter");
    await log.locator("[name=category]").selectOption("messages");
    const more = log.getByRole("button", { name: "Older events" });
    await log.getByText("25 events shown").waitFor();
    const first = await log.locator("li").allTextContents();
    const fail = (status, error) => owner.route("**/api/audit",
      route => route.fulfill({ status, json: { error } }), { times: 1 });
    await fail(503, "Service interrupted");
    await more.press("Enter");
    await log.getByText("Service interrupted", { exact: false }).waitFor();
    assert.deepEqual(await log.locator("li").allTextContents(), first);
    assert.equal(await more.isEnabled(), true);
    await more.press("Enter");
    await log.getByText("26 events shown").waitFor();
    assert.deepEqual((await log.locator("li").allTextContents()).slice(0, 25), first);
    await log.getByText("Refresh log").press("Enter");
    await log.getByText("25 events shown").waitFor();
    await fail(403, "Access changed");
    await more.press("Enter");
    await log.getByText("Access changed").waitFor();
    assert.equal(await log.locator("li").count(), 0);
    assert.equal(await more.isVisible(), false);
  });

  test("Earlier messages retry without clearing the conversation or draft · " + mode, async t => {
    const { owner } = await workspace(t, dark);
    await owner.evaluate(async () => {
      for (let i = 0; i < 51; i++)
        await roomApi({ action: "send", request: crypto.randomUUID(),
          project: -1, task: null, body: "Message " + i });
    });
    await owner.click("aside [data-a=boardChat]");
    const earlier = owner.locator("[data-a=olderMessages]");
    await earlier.waitFor();
    await owner.fill("[data-form=room] textarea", "Draft");
    let failures = 0;
    await owner.route("**/api/room", route => {
      if (route.request().postDataJSON()?.before && !failures++) {
        return route.fulfill({ status: 503, json: { error: "Unavailable" } });
      }
      return route.continue();
    });
    // Hold a background refresh while the user asks for the previous page.
    await owner.waitForFunction(() => !roomView.loading);
    const refresh = owner.waitForRequest(request =>
      request.url().endsWith("/api/room") && request.postDataJSON()?.action === "list",
    );
    const release = Promise.withResolvers();
    await owner.route("**/api/room", async route => {
      const data = route.request().postDataJSON();
      if (data.action !== "list" || data.before) return route.fallback();
      await release.promise;
      return route.continue();
    });
    try {
      await owner.evaluate(() => { loadRoom(roomView); });
      await refresh;
      await earlier.press("Enter");
    } finally {
      release.resolve();
    }
    await owner.getByText("Retry earlier messages").waitFor();
    assert.equal(await owner.locator(".chat-log article").count(), 50);
    await earlier.press("Enter");
    await owner.locator(".chat-log").getByText("Message 0", { exact: true }).waitFor();
    assert.equal(await owner.locator(".chat-log article").count(), 51);
    assert.equal(await owner.inputValue("[data-form=room] textarea"), "Draft");
  });

  test("Task history retries a failed first page in place · " + mode, async t => {
    const { owner } = await workspace(t, dark);
    await owner.evaluate(() => loadDemo(1));
    await synced(owner);
    await owner.evaluate(() => openTask(1));
    await owner.route("**/api/history", route => route.fulfill({
      status: 503, json: { error: "Service interrupted" },
    }), { times: 1 });
    await owner.evaluate(() => fieldHistory());
    const panel = owner.locator("[data-field-history]");
    await panel.getByText("Service interrupted").waitFor();
    await panel.getByRole("button", { name: "Retry" }).press("Enter");
    await owner.waitForFunction(() => {
      const panel = document.querySelector("[data-field-history]");
      return panel && !panel.textContent.includes("Service interrupted") &&
        (panel.querySelector(".history-list section") || panel.textContent.includes("No recorded"));
    });
  });

  test("A failed network check clears the busy status and allows retry · " + mode, async t => {
    const { owner } = await workspace(t, dark);
    await owner.evaluate(() => go("settings", 7));
    await owner.route("**/api/tailscale", r => r.fulfill({json:{message:"Ready"}}));
    await owner.route("**/api/tailscale", r => r.fulfill({status:503,json:{error:"Check unavailable"}}), {times:1});
    await owner.click("[data-a=network]");
    await owner.locator("#network-status").getByText("Check unavailable").waitFor({timeout:2000});
    await owner.click("[data-a=network]");
    await owner.waitForFunction(() => document.querySelector("#network-status")?.textContent === "Ready");
  });

  test("Reviewer and read-only accounts can open existing demos and read templates · " + mode, async t => {
    const { owner, browser, host } = await workspace(t, dark);
    await owner.evaluate(() => loadDemo(1));
    await synced(owner);
    for (const role of ["reviewer", "viewer"]) {
      const code = await owner.evaluate(async label => (await api("invite", { label })).code, role);
      const user = await browser.newPage({ viewport: { width: 390, height: 844 } });
      user.setDefaultTimeout(4000);
      await user.goto(host.url);
      await user.evaluate(async data => { await api("join", data); }, {
        ...credentials, username: role + "one", name: "Alex " + role, code,
      });
      await owner.evaluate(async role => {
        const account = (await api("state")).accounts.find(a => a.username === role + "one");
        await api("role", { id: account.id, role });
      }, role);
      await user.reload();
      await user.waitForSelector("header");
      await user.evaluate(mode => { if (isDark(db) !== mode) action("theme"); }, dark);
      await synced(user);
      assert.deepEqual(await user.evaluate(() => [db.accounts[me].role, isDark(db)]), [role,dark]);
      await user.evaluate(() => action("guide"));
      assert.equal(await user.locator('.screen [data-a=new],.screen [data-a=browseTemplates]').count(), 0);
      await user.click('.screen [data-a="go:library"]');
      await user.waitForFunction(() => page === "library");
      await user.evaluate(() => action("demos"));
      assert.equal(await user.locator('.screen [data-a^="demo:"]').count(), 0);
      await user.click('.screen [data-a^="pr:"]');
      await user.waitForFunction(() => page === "project" && db.demoIds[p] === 1);
      await user.evaluate(() => go("library", 0));
      assert.equal(await user.locator('main [data-a^="use:"],main [data-a^="template"]').count(), 0);
      await user.evaluate(() => action("search"));
      const title = await user.evaluate(() => db.templates[0][0]);
      await user.fill('[name=query]', title);
      await user.click('[data-a="readTemplate:0"]');
      await user.waitForFunction(title => document.querySelector(".screen h2")?.textContent === title, title);
      assert.equal(await user.innerText(".screen h2"), title);
      assert.equal(await user.locator(".screen form").count(), 0);
      for (const width of [390, 1280]) {
        await user.setViewportSize({ width, height: 844 });
        assert.equal(await user.innerText(".screen h2"), title);
        assert.ok(await user.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const back = user.locator("main button[data-a=close]").first();
        await back.waitFor();
        for (let step = 0; step < 40; step++) {
          await user.keyboard.press("Tab");
          if (await back.evaluate(el => el === document.activeElement)) break;
        }
        assert.ok(await back.evaluate(el => el === document.activeElement), "Back is reachable by keyboard");
      }
      await user.keyboard.press("Enter");
      await user.waitForFunction(() => page === "library" && !document.querySelector(".screen"));
      await user.close();
    }
  });
}

for (const dark of [false, true]) {
  test(`An open browser session list keeps focus across updates · ${dark ? "dark" : "light"}`, async t => {
    const { owner } = await workspace(t, dark);
    await owner.evaluate(() => go("settings", 7));
    const summary = owner.locator("vk-browsers summary");
    await summary.press("Enter");
    await owner.locator("vk-browsers [data-list] .note").waitFor();
    await summary.focus();
    await owner.evaluate(async () => {
      // Force the same board repaint as an unrelated incoming change.
      session.version = "stale";
      await syncWorkspace();
    });
    assert.equal(await owner.locator("vk-browsers details").evaluate(el => el.open), true);
    assert.equal(await summary.evaluate(el => document.activeElement === el), true);
    assert.equal(await owner.locator("vk-browsers [data-list] .note").count(), 1);
  });
}
