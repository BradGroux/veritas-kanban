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

test("Personal Settings and shell offer the same optional team switch offline", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const writes = [];
  page.on("request", req => {
    if (req.method() === "POST") writes.push(req.url());
  });
  await page.goto(host.url + "/?personal");
  await page.waitForSelector("header");
  await synced(page);
  await page.context().setOffline(true);
  await page.click('[data-a="go:settings"]');
  await page.getByRole("button", { name: "Access", exact: true }).click();
  for (const selector of ['button[data-a="workspaces"]', ".switch-workspace"]) {
    await page.locator(selector).first().press("Enter");
    const picker = page.locator("dialog[open]");
    assert.equal(await picker.locator("a.mac-personal").count(), 0);
    for (const host of ["wrong.invalid", "-bad.example.ts.net", "qa.bad-.ts.net", "a".repeat(64) + ".example.ts.net"]) {
      await picker.getByLabel("Team address").fill(host);
      await picker.locator(".primary").click();
      await picker.getByText(/different private Tailscale hostname/).waitFor();
    }
    await picker.getByRole("button", { name: "Close" }).click();
    assert.equal(await page.evaluate(() => session.personal), true);
    assert.equal(page.url(), host.url + "/?personal");
  }
  assert.deepEqual(writes, []);
});

test("Shared device deep links clear task names and counts on logout, removal and reload", async (t) => {
  const { credentials } = await import("./support.js");
  const { storage } = await import("../store.js");
  const server = await start();
  t.after(() => server.close());
  const store = storage(server.dir);
  t.after(() => store.close());
  const owner = await store.auth("setup", credentials);
  const user = () => store.session(owner.key);
  const { code } = store.admin(user(), "invite", { label: "Editor" });
  const editor = await store.auth("join", { ...credentials, username: "editor", code });
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(9000);
  const login = async name => {
    await page.fill("[name=username]", name);
    await page.fill("[name=password]", credentials.password);
    await page.click(".gate .primary");
    await page.waitForSelector("header");
    await synced(page);
  };
  const locked = async () => {
    await page.waitForSelector(".gate [name=username]");
    assert.doesNotMatch(await page.title() + await page.innerText("body"), /Confidential roadmap|unread/i);
    assert.equal(await page.locator(".chat-unread, .card, [data-task], .chat-log").count(), 0);
  };
  await page.goto(server.url);
  await login(credentials.username);
  await page.click("header [data-a=new]");
  await page.fill(".screen [name=title]", "Confidential roadmap");
  await page.click(".screen .primary");
  await synced(page);
  await page.evaluate(() => api("room", {
    workspace: session.workspace, action: "send", project: 0,
    task: 1, body: "Confidential roadmap", request: crypto.randomUUID(),
  }));
  const link = server.url + "/#task/1";
  await page.goto(link);
  await page.waitForSelector("article h1");
  assert.equal(await page.locator(".chat-launch .chat-unread").count(), 0);
  await page.evaluate(() => teamAction("logout"));
  await locked();
  await login("editor");
  await page.goto(link);
  await page.reload();
  await page.getByRole("heading", { name: "Confidential roadmap" }).waitFor();
  await page.locator(".chat-launch .chat-unread").waitFor();
  assert.equal(await page.locator(".chat-launch .chat-unread").textContent(), "1");
  store.admin(user(), "remove", { id: editor.actor });
  await locked();
  await page.goto(link);
  await page.reload();
  await locked();
  await login(credentials.username);
  await page.goto(link);
  await page.getByRole("heading", { name: "Confidential roadmap" }).waitFor();
  assert.equal(await page.locator(".chat-launch .chat-unread").count(), 0);
});

test("Denied workspace switch keeps the authorized draft and subscription until a confirmed departure", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const sockets = [];
  const draft = "Pending team decision";
  const leaked = [];
  page.on("websocket", socket => sockets.push(socket));
  page.on("request", request => {
    if (request.postData()?.includes(draft)) leaked.push(request.method());
  });
  await signup(page, server.url);
  await page.click("header [data-a=new]");
  await page.fill(".screen [name=title]", "Shared rollout");
  await page.click(".screen .primary");
  await synced(page);
  await page.waitForFunction(() => live?.readyState === 1);
  const current = sockets.at(-1);
  // Observe departure from another member. Navigation destroys the first page's event listeners.
  const { credentials } = await import("./support.js");
  const { code } = await page.evaluate(() => api("invite", { label: "Observer" }));
  const observer = await browser.newPage();
  observer.setDefaultTimeout(9000);
  await observer.goto(server.url);
  await observer.click("[data-mode=join]");
  for (const [key, value] of Object.entries({
    username: "observer", name: "Observer", password: credentials.password,
    confirm: credentials.password, code,
  })) await observer.fill("[name=" + key + "]", value);
  await observer.click(".gate .primary");
  await observer.click("text=I saved my key");
  await observer.waitForSelector("header");
  await observer.evaluate(() => go("settings", 2));
  const ownerStatus = observer.locator('small[data-presence="0"]');
  await observer.waitForSelector('small[data-presence="0"][data-state="Online"]');
  const comment = page.locator("[data-form=comment] input");
  await comment.fill(draft);
  const picker = page.getByRole("dialog", { name: "Switch workspace" });
  const choose = async () => {
    await page.click(".switch-workspace");
    await picker.getByRole("button", { name: "Continue" }).click();
  };
  await choose();
  await picker.getByLabel("Team address").fill("wrong.invalid");
  await picker.locator(".primary").click();
  await picker.getByText(/different private Tailscale hostname/).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await comment.inputValue(), draft);
  assert.equal(await page.innerText("article h1"), "Shared rollout");
  assert.equal(sockets.length, 1);
  assert.equal(current.isClosed(), false);
  await choose();
  assert.equal(await ownerStatus.textContent(), "Online");
  await picker.locator('a[href="/?personal"]').click();
  await page.waitForFunction(() => document.querySelector("header") && session.personal);
  await observer.waitForSelector('small[data-presence="0"][data-state="Disconnected"]');
  assert.equal(sockets.length, 1);
  assert.deepEqual(await page.evaluate(() => db.tasks), []);
  assert.doesNotMatch(await page.innerText("body"), /Shared rollout|Pending team decision/);
  assert.deepEqual(leaked, []);
});
