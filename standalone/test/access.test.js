import { browserFor } from "./browser-fixture.js";
import { request } from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "ws";
import { backupWorkspace, restoreWorkspace, storage } from "../store.js";
import { saveKey, readPrivateFixture, credentials, signup, start, synced } from "./support.js";

function temporary(t) {
  const path = mkdtempSync(join(tmpdir(), "vk7-access-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
test("Session rotation, idle and absolute expiry, recovery races and missing owner", async (t) => {
  const dir = temporary(t);
  let now = Date.now();
  const db = storage(dir, () => now);
  t.after(() => db.close());
  const first = await db.auth("setup", credentials);
  const next = await db.auth("login", credentials, first.key);
  assert(!db.session(first.key));
  const halfDay = 43200000;
  now += halfDay;
  assert(db.session(next.key));
  now += halfDay;
  assert(!db.session(next.key));
  const busy = await db.auth("login", credentials);
  for (let i = 1; i < 28; i++) {
    now += halfDay;
    assert(db.session(busy.key, true));
  }
  now += halfDay;
  assert(!db.session(busy.key, true));
  const old = await db.auth("login", credentials);
  const results = await Promise.allSettled(
    [1, 2].map(() =>
      db.auth("recover", { ...credentials, code: first.recovery }),
    ),
  );
  const successes = results.filter((r) => r.status === "fulfilled");
  assert.equal(successes.length, 1);
  assert(!db.session(old.key));
  const key = successes[0].value.key;
  assert(db.session(key));
  const sql = new DatabaseSync(join(dir, "veritas.sqlite"));
  sql.exec("DELETE FROM sessions; DELETE FROM users");
  sql.close();
  assert(!db.session(key));
  assert(!db.initial());
  await assert.rejects(db.auth("setup", credentials));
});

test(
  "Explicit team enrollment isolates both HTTP and live connections",
  { timeout: 15000 },
  async (t) => {
    const dir = join(temporary(t), "studio"),
      host = "box.example.ts.net";
    const run = promisify(execFile);
    async function cli(action, ...args) {
      const { stdout } = await run(process.execPath, [
        "workspace.js", action, dir, host, "Studio", credentials.username, ...args,
      ]);
      return JSON.parse(stdout);
    }
    function refused(path, domain) {
      const r = spawnSync(process.execPath, ["server.js"], {
        timeout: 2000,
        env: { VERITAS_DATA: path, VERITAS_TEAM_HOST: domain, PORT: "0" },
      });
      assert.equal(r.signal, null);
      assert.equal(r.status, 1);
    }
    const post = (url, path, body, headers = {}) => {
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
      return fetch(url + "/api/" + path, {
        redirect: "error",
        method: "POST",
        headers: {
          origin: url,
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      });
    };
    async function personalWorkspace() {
      const personal = await start();
      t.after(() => personal.close());
      const account = await post(personal.url, "setup", credentials);
      const ownCookie = account.headers.get("set-cookie").split(";")[0];
      const own = await (
        await fetch(personal.url + "/api/state", {
          headers: { cookie: ownCookie },
        })
      ).json();
      refused(personal.dir, host);
      return { personal, ownCookie, own };
    }
    async function planTeam() {
      const plan = await cli("plan-team");
      assert.deepEqual(await cli("plan-team"), plan);
      return plan;
    }
    // Separate directories. Join both tasks before assertions or fixture cleanup.
    const [local, team] = await Promise.allSettled([personalWorkspace(), planTeam()]);
    if (local.status === "rejected") throw local.reason;
    if (team.status === "rejected") throw team.reason;
    const { personal, ownCookie, own } = local.value;
    const plan = team.value;
    await assert.rejects(cli("enroll-team", own.workspace), { code: 1 });
    assert.deepEqual(await cli("plan-team"), plan);
    assert.notEqual(plan.workspace, own.workspace);
    refused(dir, host);
    const result = await cli("enroll-team", plan.workspace);
    assert.equal(result.status, "enrolled");
    const keys = readdirSync(dir).filter(name => /^enrollment-[0-9a-f-]{36}\.key$/.test(name));
    assert.equal(keys.length, 1);
    const fixture = join(dir, keys[0]);
    assert.equal(result.keyFile, fixture);
    const code = readPrivateFixture(fixture).trim();
    assert.match(code, /^[a-zA-Z0-9_-]{43}$/);
    assert(!JSON.stringify(result).includes(code));
    assert(!readFileSync(result.backup, "utf8").includes(code));
    assert.equal((await cli("enroll-team", plan.workspace)).status, "already enrolled");
    refused(dir, "other.example.ts.net");
    await checkOwnerProtection(dir, host, plan.workspace, personal.url, ownCookie, own);
    const server = await start({
      VERITAS_DATA: dir,
      VERITAS_TEAM_HOST: host,
      VERITAS_MODEL_URL: "http://127.0.0.1:8888/",
    });
    t.after(() => server.close());
    const url = server.url;
    assert.equal((await fetch(url + "/api/personal")).status, 403);
    assert.equal((await fetch(url + "/personal-worker.js")).status, 403);
    assert.equal((await post(url, "setup", credentials)).status, 403);
    assert.equal((await post(url, "login", credentials)).status, 403);
    // Consume the private enrollment file locally. Only the newly issued
    // recovery key belongs in the browser recovery exercise.
    const enrolled = storage(dir);
    let r, consumedRecovery;
    try {
      const first = await enrolled.auth("recover", { ...credentials, code });
      assert.notEqual(first.recovery, code);
      assert(enrolled.session(first.key));
      await assert.rejects(
        enrolled.auth("recover", { ...credentials, code }),
        { status: 403 },
      );
      r = await post(url, "recover", { ...credentials, code: first.recovery });
      assert.equal(r.status, 200);
      consumedRecovery = first.recovery;
      assert(!enrolled.session(first.key));
    } finally {
      enrolled.close();
    }
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const state = await (
      await fetch(url + "/api/state", { headers: { cookie } })
    ).json();
    const guest = await (await fetch(url + "/api/state")).json();
    assert.equal(guest.login, true);
    for (const field of ["workspace", "accounts", "shared", "prefs", "engines"])
      assert.equal(Object.hasOwn(guest, field), false);
    assert.equal(state.workspace, plan.workspace);
    assert.notEqual(state.accounts[0].id, own.accounts[0].id);
    assert.deepEqual(state.engines, []);
    const headers = { cookie, "x-veritas-user": state.accounts[0].id };
    for (const path of ["agent", "tailscale"])
      assert.equal((await post(url, path, {}, headers)).status, 403);
    assert.equal(
      (await post(url, "save", { workspaceId: own.workspace }, headers)).status,
      404,
    );
    assert.equal(
      (
        await fetch(url + "/api/state", {
          headers: { cookie, "x-veritas-workspace": own.workspace },
        })
      ).status,
      404,
    );
    for (const [base, c] of [
      [url, ownCookie],
      [personal.url, cookie],
    ])
      assert.equal(
        (
          await (
            await fetch(base + "/api/state", { headers: { cookie: c } })
          ).json()
        ).login,
        true,
      );
    // Exercise proxy headers entirely over disposable loopback, without a network route.
    async function proxy(path, body, extra = {}) {
      const req = request(url + "/api/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          host,
          origin: "https://" + host,
          "x-forwarded-proto": "https",
          "content-type": "application/json",
          ...extra,
        },
      });
      const response = once(req, "response");
      req.end(JSON.stringify(body));
      const [res] = await response;
      let raw = "";
      for await (const chunk of res) raw += chunk;
      return {
        status: res.statusCode,
        cookie: res.headers["set-cookie"]?.[0],
        body: JSON.parse(raw),
      };
    }
    for (const invalid of [
      { "x-forwarded-proto": "http" },
      { origin: "https://wrong.invalid" },
      { forwarded: "proto=https" },
      { host: "wrong.example.ts.net" },
    ])
      assert.equal((await proxy("login", credentials, invalid)).status, 403);
    const stale = await proxy("recover", { ...credentials, code: consumedRecovery }, {
      "x-forwarded-for": "192.0.2.12", "tailscale-user-login": "fixture@example.invalid",
    });
    assert.equal(stale.status, 403);
    assert.equal(stale.cookie, undefined);
    const forwardedGuest = await proxy("state", undefined, {
      "x-forwarded-for": "192.0.2.12", "tailscale-user-login": "fixture@example.invalid",
    });
    assert.equal(forwardedGuest.body.login, true);
    assert.equal(forwardedGuest.body.accounts, undefined);
    const login = await proxy("login", credentials);
    assert.equal(login.status, 200);
    assert(
      login.cookie.includes("; Secure") &&
        login.cookie.includes("; HttpOnly") &&
        login.cookie.includes("; SameSite=Lax"),
    );
    const remote = { ...headers, cookie: login.cookie.split(";")[0] };
    assert.equal((await proxy("state", undefined, remote)).body.local, false);
    assert.equal((await proxy("agent", {}, remote)).status, 403);
    assert.equal((await proxy("git", {}, remote)).status, 403);
    const mixed = await proxy("state", undefined, {
      ...remote, authorization: "Bearer fixture",
    });
    assert.equal(mixed.status, 403);
    assert.equal((await proxy("logout", {}, remote)).status, 200);
    assert.equal((await proxy("state", undefined, remote)).body.login, true);
    const backup = join(dir, "team-backup.json"),
      recovered = join(dir, "rehearsal");
    backupWorkspace(dir, backup);
    restoreWorkspace(backup, recovered);
    const restored = storage(recovered);
    try {
      assert.deepEqual(restored.team, { host, name: "Studio" });
      assert.equal(restored.workspace, plan.workspace);
      assert(!restored.session(cookie.split("=")[1]));
      await assert.rejects(restored.auth("login", credentials));
      await assert.rejects(restored.auth("setup", credentials));
    } finally {
      restored.close();
    }
    const connect = (workspace, c, origin) =>
      new WebSocket(url.replace("http:", "ws:") + "/live/" + workspace, {
        headers: { cookie: c, ...(origin ? { origin } : {}) },
      });
    async function rejected(...args) {
      const client = connect(...args);
      const [, response] = await once(client, "unexpected-response");
      response.resume();
      assert.equal(response.statusCode, 403);
    }
    await rejected(own.workspace, cookie, url);
    await rejected(plan.workspace, ownCookie, url);
    await rejected(plan.workspace, cookie, "https://wrong.invalid");
    await rejected(plan.workspace, cookie);
    const client = connect(plan.workspace, cookie, url);
    const [message] = await once(client, "message");
    assert.deepEqual(JSON.parse(message), {
      revision: state.revision,
      version: state.version,
    });
    const closed = once(client, "close");
    const sql = new DatabaseSync(join(dir, "veritas.sqlite"));
    sql.exec("UPDATE sessions SET idle=0");
    sql.close();
    assert.equal((await closed)[0], 4401);
    await rejected(plan.workspace, cookie, url);
  },
);

test("Open browsers receive assignments and lose access after removal or password change", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const a = await browser.newPage(),
    b = await browser.newPage(),
    other = await browser.newPage();
  for (const page of [a, b, other]) page.setDefaultTimeout(5000);
  await signup(a, server.url);
  async function enter(page, fields) {
    await page.goto(server.url);
    if (fields.code) await page.click("[data-mode=join]");
    for (const [k, v] of Object.entries(fields))
      await page.fill("[name=" + k + "]", v);
    await page.click(".gate .primary");
    if (fields.code) await saveKey(page);
    await page.waitForSelector("header");
    await page.waitForFunction(() => live?.readyState === 1);
    await synced(page);
  }
  await enter(other, {
    username: credentials.username,
    password: credentials.password,
  });
  await a.evaluate(() => go("settings", 2));
  await a.click("[data-a=invite]");
  await a.fill("[name=title]", "Eli Park");
  await a.click(".screen .primary");
  const code = await a.innerText(".screen code");
  await enter(b, {
    username: "elipark",
    name: "Eli Park",
    code,
    password: credentials.password,
    confirm: credentials.password,
  });
  await a.reload();
  await a.click("header [data-a=new]");
  await a.fill("[name=title]", "Check release notes");
  await a.selectOption("[name=assignee]", "1");
  await a.click(".screen .primary");
  await synced(a);
  await b.waitForSelector("text=Check release notes", { timeout: 3000 });
  await a.evaluate(() => go("settings", 2));
  await a.selectOption('[data-change="role:1"]', "1");
  await a.click("dialog .primary");
  await b.waitForFunction(() => session.accounts[me].role === "viewer");
  await b.waitForFunction(() => live?.readyState === 1);
  await a.waitForSelector('small[data-presence="1"][data-state="Online"]');
  await a.click('[data-a="removeMember:1"]');
  await a.click("dialog .danger");
  await b.waitForSelector(".gate");
  assert.equal(await b.locator("main").count(), 0);
  await a.evaluate(() => go("settings", 7));
  const cookieName = process.env.VERITAS_TEST_NATIVE
    ? "vk7_" + (await a.evaluate(() => session.workspace))
    : "vk7";
  const sessionCookie = async () =>
    (await a.context().cookies(server.url)).find(c => c.name === cookieName);
  const before = await sessionCookie();
  await a.click("[data-a=password]");
  for (const [k, v] of Object.entries({
    current: credentials.password,
    password: "new password for test",
    confirm: "new password for test",
  }))
    await a.fill("[name=" + k + "]", v);
  await a.click(".screen .primary");
  await other.waitForSelector(".gate");
  const after = await sessionCookie();
  assert.equal(after.httpOnly, true);
  assert.equal(after.sameSite, "Lax");
  assert.match(after.value, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(after.value, before.value);
  assert.notEqual(after.value, credentials.password);
  assert.notEqual(after.value, "new password for test");
  await a.waitForSelector(".screen", { state: "detached" });
  await a.waitForSelector("header");
  await a.reload();
  await a.waitForSelector("header");
});

test("Browser management restricts session visibility and sign-out across roles and restarts", async (t) => {
  const dir = temporary(t);
  let db = storage(dir);
  const owner = await db.auth("setup", credentials);
  db.close();
  const sql = new DatabaseSync(join(dir, "veritas.sqlite"));
  sql.exec(
    "ALTER TABLE invites DROP COLUMN accepted; ALTER TABLE invites DROP COLUMN role; ALTER TABLE invites DROP COLUMN recipient; ALTER TABLE invites DROP COLUMN username; ALTER TABLE sessions DROP COLUMN client; PRAGMA user_version=7",
  );
  sql.close();
  db = storage(dir);
  t.after(() => db.close());
  const adminUser = db.session(owner.key);
  const joinUser = async (username) =>
    db.auth("join", {
      ...credentials,
      username,
      code: db.admin(adminUser, "invite", { label: username }).code,
    });
  const admin = await joinUser("alex"),
    member = await joinUser("eli");
  db.admin(adminUser, "role", { id: admin.actor, role: "admin" });
  const list = db.browsers(owner.key);
  assert.equal(list.length, 3);
  assert.equal(list.find((row) => row.current).client, "Browser");
  assert.equal(db.browsers(admin.key).length, 2);
  assert.equal(db.browsers(member.key).length, 1);
  const ownerId = list.find((row) => row.current).id;
  for (const row of list) {
    assert.ok(row.expires > row.last);
    assert.deepEqual(Object.keys(row).sort(), [
      "client",
      "current",
      "expires",
      "id",
      "last",
      "user",
      "username",
    ]);
  }
  for (const key of [admin.key, member.key])
    assert.throws(() => db.browsers(key, ownerId), { status: 404 });
  assert.throws(() => db.browsers(owner.key, ownerId), { status: 409 });
  const target = list.find((r) => r.user === member.actor).id;
  db.browsers(admin.key, target);
  assert.throws(() => db.browsers(admin.key, target), { status: 404 });
  assert.equal(db.session(member.key), undefined);
  assert.ok(db.session(owner.key));
  backupWorkspace(dir, join(dir, "after-revoke.json"));
});

test("Confirmed sign-out clears only the chosen connected browser", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const primary = await browser.newPage({
    viewport: { width: 320, height: 900 },
    colorScheme: "dark",
  });
  const other = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
  });
  other.setDefaultTimeout(7000);
  await signup(primary, server.url);
  await primary.keyboard.press("n");
  await primary.fill(".screen [name=title]", "Weekend plan");
  await primary.press(".screen .primary", "Enter");
  await synced(primary);
  await other.goto(server.url);
  await other.getByRole("link", { name: "Open personal board" }).waitFor();
  assert.doesNotMatch(
    await other.innerText(".gate"),
    /Remote sign-in is disabled/,
  );
  await other.fill("[name=username]", credentials.username);
  await other.fill("[name=password]", credentials.password);
  await other.press("[name=password]", "Enter");
  await other.waitForSelector("header");
  for (const [page, width] of [
    [other, 1440],
    [primary, 320],
  ]) {
    await page.waitForFunction(() => live?.readyState === 1);
    await page.evaluate((dark) => {
      if (isDark(db) !== dark) action("theme");
    }, width === 320);
    await synced(page);
    await page.evaluate(() => go("settings", 7));
    await page.press("vk-browsers summary", "Enter");
    await page.waitForSelector("[data-end]");
    assert.match(
      await page.innerText("vk-browsers"),
      /Remote sign-in is disabled[\s\S]*API tokens active[\s\S]*This browser[\s\S]*Last active[\s\S]*Expires/,
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const sessions = page.locator("vk-browsers [data-list] .note");
    assert.equal(await sessions.count(), 2);
    const labels = await sessions.locator("strong").allTextContents();
    assert.match(labels[0], /^.+ · This browser$/);
    assert.doesNotMatch(labels[1], /This browser/);
    for (const item of await sessions.all()) {
      const text = await item.innerText();
      assert.match(text, /Last active · .*\d/);
      assert.match(text, /Expires · .*\d/);
      assert.doesNotMatch(text, /Invalid Date|[A-Za-z0-9_-]{43}/);
    }
    if (process.env.BROWSER_DIR) {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(process.env.BROWSER_DIR, { recursive: true });
      await page.locator("vk-browsers summary").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(process.env.BROWSER_DIR, width + ".png"),
        fullPage: true,
      });
    }
  }
  await other.evaluate(() => openTask(db.tasks[0].id));
  await primary.press("[data-end]", "Enter");
  await primary.keyboard.press("Escape");
  await primary.waitForSelector("dialog", { state: "detached" });
  assert.equal(await other.evaluate(() => live.readyState), 1);
  const connections = [];
  other.on("websocket", (ws) => connections.push(ws.url()));
  await primary.press("[data-end]", "Enter");
  await primary.press("[data-confirm-exit]", "Enter");
  await other.waitForSelector(".gate [name=username]");
  assert.doesNotMatch(await other.innerText("body"), /Weekend plan/);
  await new Promise((resolve) => setTimeout(resolve, 1400));
  assert.equal(connections.length, 0);
  assert.equal(await primary.evaluate(() => live.readyState), 1);
  assert.equal(await primary.locator("[data-end]").count(), 0);
});

test(
  "Demotion closes both live sessions before the next revision and invalidates the issuer's token",
  { timeout: 15000 },
  async (t) => {
    const server = await start();
    t.after(() => server.close());
    const origin = server.url;
    async function requestAs(user, action, data, expected = 200) {
      const response = await fetch(origin + "/api/" + action, {
        method: data ? "POST" : "GET",
        headers: {
          origin,
          cookie: user.cookie || "",
          "x-veritas-user": user.actor || "",
          "content-type": "application/json",
        },
        body: JSON.stringify(data),
      });
      assert.equal(response.status, expected, action);
      const result = await response.json();
      if (result.actor) {
        user.actor = result.actor;
        user.cookie = response.headers.get("set-cookie").split(";")[0];
      }
      return result;
    }
    const owner = {},
      first = {},
      second = {};
    await requestAs(owner, "setup", credentials);
    const account = { ...credentials, username: "coordinator", name: "Alex" };
    const { code } = await requestAs(owner, "invite", { label: account.name });
    await requestAs(first, "join", { ...account, code });
    await requestAs(second, "login", account);
    assert.equal(first.actor, second.actor);
    assert.ok(first.cookie && second.cookie && first.cookie !== second.cookie);
    const id = first.actor;
    await requestAs(owner, "role", { id, role: "admin" });
    const { workspace, revision } = await requestAs(first, "state");
    const token = await requestAs(first, "issueToken", {
      revision,
      label: "Team totals",
    });
    async function totals(expected) {
      const response = await fetch(origin + "/api/agent/summary", {
        headers: { authorization: "Bearer " + token.code },
      });
      assert.equal(response.status, expected);
      return response.json();
    }
    assert.ok((await totals(200)).agent);
    const liveURL = origin.replace("http:", "ws:") + "/live/" + workspace;
    // Agent tokens are HTTP-only, even while the issuer is an admin.
    const agent = new WebSocket(liveURL, {
      headers: { origin, authorization: "Bearer " + token.code },
    });
    const [request, response] = await once(agent, "unexpected-response");
    response.resume();
    assert.equal(response.statusCode, 403);
    request.destroy();
    const connect = async (user) => {
      const ws = new WebSocket(liveURL, {
        headers: { origin, cookie: user.cookie },
      });
      t.after(() => ws.terminate());
      const [initial] = await once(ws, "message");
      const seen = JSON.parse(initial).revision;
      assert.equal(seen, (await requestAs(user, "state")).revision);
      const frames = [];
      ws.on("message", (frame) => frames.push(JSON.parse(frame)));
      return { ws, frames, closed: once(ws, "close"), seen };
    };
    const observer = await connect(owner);
    const admins = await Promise.all([first, second].map(connect));
    const changed = once(observer.ws, "message");
    await requestAs(owner, "role", { id, role: "viewer" });
    assert.ok(JSON.parse((await changed)[0]).revision > observer.seen);
    for (const socket of admins) {
      assert.equal((await socket.closed)[0], 4403);
      assert.deepEqual(socket.frames, []);
    }
    await totals(401);
    for (const viewer of [first, second]) {
      const state = await requestAs(viewer, "state");
      assert.equal(state.accounts[state.slot].role, "viewer");
      assert.equal(state.agentTokens, undefined);
      await requestAs(
        viewer,
        "issueToken",
        { revision: state.revision, label: "Team totals" },
        403,
      );
    }
    const viewers = await Promise.all([first, second].map(connect));
    const [other] = (await requestAs(first, "browsers", {})).filter(
      (row) => !row.current,
    );
    await requestAs(first, "revoke-browser", { id: other.id });
    assert.equal((await viewers[1].closed)[0], 4401);
    assert.equal((await requestAs(second, "state")).expired, true);
    const promoted = once(observer.ws, "message");
    await requestAs(owner, "role", { id, role: "admin" });
    assert.ok(JSON.parse((await promoted)[0]).revision > viewers[0].seen);
    assert.equal((await viewers[0].closed)[0], 4403);
    for (const socket of viewers) assert.deepEqual(socket.frames, []);
    await totals(401);
    await requestAs(second, "login", account);
    const departing = await connect(second);
    await requestAs(second, "logout", {});
    assert.equal((await departing.closed)[0], 4401);
    assert.deepEqual(departing.frames, []);
    await requestAs(second, "login", account);
    const oldSessions = await Promise.all([first, second].map(connect));
    const password = account.password + " revised";
    await requestAs(first, "password", { current: account.password, password });
    for (const old of oldSessions) {
      assert.equal((await old.closed)[0], 4401);
      assert.deepEqual(old.frames, []);
    }
    await requestAs(first, "login", { ...account, password });
    const restored = await connect(first);
    const removed = once(observer.ws, "message");
    await requestAs(owner, "remove", { id });
    assert.ok(JSON.parse((await removed)[0]).revision > restored.seen);
    assert.equal((await restored.closed)[0], 4401);
    assert.deepEqual(restored.frames, []);
    assert.equal((await requestAs(first, "state")).expired, true);
    assert.equal(observer.ws.readyState, WebSocket.OPEN);
    observer.frames.length = 0;
    await requestAs(owner, "password", {
      current: credentials.password,
      password: "new test passphrase 77",
    });
    assert.equal((await observer.closed)[0], 4401);
    assert.deepEqual(observer.frames, []);
    assert.equal((await requestAs(owner, "state")).expired, true);
  },
);

async function checkOwnerProtection(dir, host, id, url, cookie, before) {
  const { prepareTeam } = await import("../store.js");
  assert.throws(() => prepareTeam(dir, host, "Studio", "differentowner", id));
  assert.equal(
    prepareTeam(dir, host, "Studio", credentials.username, id).status,
    "already enrolled",
  );
  const state = await fetch(url + "/api/state", { headers: { cookie } });
  assert.equal(state.status, 200);
  const after = await state.json();
  for (const field of ["workspace", "accounts", "revision", "shared", "prefs"])
    assert.deepEqual(after[field], before[field]);
}

test("An unavailable owner stays unavailable after restart without changing the member role", async (t) => {
  for (const state of ["removed", "missing"]) {
    const dir = temporary(t);
    const initial = storage(dir);
    const owner = await initial.auth("setup", credentials);
    const { code } = initial.admin(initial.session(owner.key), "invite", { label: "Morgan" });
    const member = await initial.auth("join", {
      ...credentials, username: "morgan", name: "Morgan", code,
    });
    initial.close();
    const sql = new DatabaseSync(join(dir, "veritas.sqlite"));
    try {
      if (state === "removed") {
        sql.exec("UPDATE users SET role='removed' WHERE slot=0");
      } else {
        sql.exec("DELETE FROM sessions WHERE user IN (SELECT id FROM users WHERE slot=0); DELETE FROM users WHERE slot=0");
      }
    } finally {
      sql.close();
    }
    const reopened = storage(dir);
    try {
      assert.equal(reopened.initial(), false);
      assert.equal(reopened.session(owner.key), undefined);
      assert.equal(reopened.session(member.key).role, "member");
      await assert.rejects(reopened.auth("setup", credentials));
      await assert.rejects(reopened.auth("login", credentials));
      await assert.rejects(reopened.auth("recover", { ...credentials, code: owner.recovery }));
      assert.equal(reopened.session(member.key).role, "member");
    } finally {
      reopened.close();
    }
  }
});

test("Installation and account budgets expire at the minute boundary", async () => {
  const { requestLimits } = await import("../request-limits.js");
  let now = 1000;
  const { authentication } = requestLimits(() => now);
  for (let i = 0; i < 12; i++) authentication("member");
  now += 59999;
  assert.throws(() => authentication("MEMBER"), {status: 429});
  now++;
  authentication("member");
  for (let i = 1; i < 50; i++) authentication("account" + i);
  assert.throws(() => authentication("another"), {status: 429});
  now += 60000;
  authentication("another");
});

test("Fresh local setup rejects legacy credentials and keeps SQLite private under a permissive umask", async t => {
  const dir = temporary(t);
  const env = { PATH: process.env.PATH, VERITAS_DATA: dir, PORT: "0" };
  for (const key of ["VERITAS_ADMIN_KEY", "VERITAS_API_KEYS", "VERITAS_AUTH_LOCALHOST_BYPASS"]) {
    const value = key.endsWith("BYPASS") ? "true" : "unused-test-placeholder";
    const result = spawnSync(process.execPath, ["server.js"], {
      env: { ...env, [key]: value }, encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Remove legacy authentication settings/);
    assert.doesNotMatch(result.stderr, /unused-test-placeholder/);
    assert.deepEqual(readdirSync(dir), []);
  }
  const { spawn } = await import("node:child_process");
  const { statSync } = await import("node:fs");
  const child = spawn(process.execPath, ["--input-type=module", "-e",
    'process.umask(0); await import("./server.js");'], { env });
  t.after(async () => {
    if (child.exitCode === null && child.kill()) await once(child, "exit");
  });
  const [output] = await once(child.stdout, "data", { signal: AbortSignal.timeout(10000) });
  const url = String(output).trim().match(/^VERITAS listening at (http:\/\/127\.0\.0\.1:\d+)$/)?.[1];
  assert.ok(url);
  const state = await (await fetch(url + "/api/state")).json();
  assert.deepEqual(state, { login: true, remoteLogin: false, personalAvailable: true, teamInvite: false, setup: true });
  for (const suffix of ["", "-wal", "-shm"])
    assert.equal(statSync(join(dir, "veritas.sqlite" + suffix)).mode & 0o777, 0o600);
});

test("Remote sign-in notice is hidden at local addresses and shown to remote visitors", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const setupPage = await browser.newPage();
  setupPage.setDefaultTimeout(7000);
  await signup(setupPage, server.url);
  await setupPage.close();

  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  for (const url of [
    server.url,
    server.url.replace("127.0.0.1", "localhost"),
  ]) {
    await page.goto(url);
    await page.waitForSelector(".gate [name=username]");
    assert.doesNotMatch(
      await page.innerText(".gate"),
      /Remote sign-in is disabled/,
    );
  }

  await page.route("https://board.test.ts.net/**", async (route) => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.pathname === "/api/state") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          login: true,
          remoteLogin: false,
          personalAvailable: false,
          teamInvite: false,
          setup: false,
        }),
      });
    }
    const res = await fetch(server.url + reqUrl.pathname + reqUrl.search);
    return route.fulfill({
      status: res.status,
      contentType: res.headers.get("content-type") || undefined,
      body: Buffer.from(await res.arrayBuffer()),
    });
  });
  await page.goto("https://board.test.ts.net/");
  await page.waitForSelector(".gate [name=username]");
  assert.match(
    await page.innerText(".gate"),
    /Remote sign-in is disabled\. Sign in on the computer running VERITAS using its local address\./,
  );

  const rejected = await fetch(server.url + "/api/login", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://board.test.ts.net",
    },
    body: JSON.stringify(credentials),
  });
  assert.equal(rejected.status, 403);
});

