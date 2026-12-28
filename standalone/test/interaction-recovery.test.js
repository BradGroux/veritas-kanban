import test from "node:test";
import assert from "node:assert/strict";
import { launch, start, signup, synced, credentials } from "./support.js";

async function workspace(t, dark) {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await browser.newPage();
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
      await user.close();
    }
  });
}
