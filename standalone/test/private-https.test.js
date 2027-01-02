// End-to-end test only. The disposable TLS endpoint never listens outside loopback.
import test from "node:test";
import { localOnly } from "./owner-actions.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { createServer as httpServer, request } from "node:http";
import { createServer } from "node:https";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium } from "playwright";
import { prepareTeam, storage } from "../store.js";
import { boardAccounts, credentials, start, synced, readPrivateFixture } from "./support.js";

function planTeam(path, host, name, username, workspace) {
  const native = process.env.VERITAS_TEST_NATIVE && (process.env.VERITAS_TEST_CLI || process.env.VERITAS_TEST_NATIVE);
  if (!native) return prepareTeam(path, host, name, username, workspace);
  const args = [workspace ? "enroll-team" : "plan-team", path, host, name, username];
  if (workspace) args.push(workspace);
  return JSON.parse(execFileSync(native, args, {
    env: { PATH: "", HOME: path, VERITAS_DATA: path }, encoding: "utf8", timeout: 10000,
  }));
}

// Set up the enrolled team through a disposable local service before starting
// the proxy fixture. Verified invitation acceptance must not sign the user in.
async function enrolledTeam(t, path, host, invite) {
  const { workspace } = planTeam(path, host, "Studio", credentials.username);
  const { keyFile } = planTeam(path, host, "Studio", credentials.username, workspace);
  assert.equal(await realpath(dirname(keyFile)), await realpath(path));
  const native = process.env.VERITAS_TEST_NATIVE;
  const server = native ? await start({ VERITAS_DATA: path }) : { dir: path };
  try {
    const db = await boardAccounts(t, server);
    const owner = await db.auth("recover", { ...credentials, code: readPrivateFixture(keyFile).trim() });
    if (!invite) return { workspace };
    const { code } = await db.admin(owner, "invite", {
      label: "Eli", username: "eli", role: "member", verified: true,
    });
    const input = { ...credentials, code, username: "eli", name: "Eli" };
    if (!native) return { workspace, member: await db.auth("join", input) };
    const response = await fetch(server.url + "/api/join", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { origin: server.url, "content-type": "application/json" }, body: JSON.stringify(input),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.has("set-cookie"), false);
    const member = await response.json();
    assert.ok(member.accepted && member.actor);
    return { workspace, member };
  } finally {
    if (native) await server.close();
  }
}

test("Private HTTPS sign-in, browser save and live revocation through a loopback proxy", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vk-https-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const host = "board.test.ts.net",
    origin = "https://" + host;
  const path = join(dir, "board");
  const native = process.env.VERITAS_TEST_NATIVE;
  const { workspace, member } = await enrolledTeam(t, path, host, true);
  const cookieName = "vk7_" + workspace;
  let modelRequest;
  const model = httpServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    modelRequest = JSON.parse(body);
    res.end(JSON.stringify({ choices: [{ message: { content: "The venue has room for 80 guests." } }] }));
  }).listen(0, "127.0.0.1");
  await once(model, "listening");
  t.after(() => model.close());
  const server = await start({
    VERITAS_TEAM_HOST: host, VERITAS_DATA: path,
    ...(native ? { VERITAS_NATIVE_LOOPBACK_CHAT: "1" } : {}),
    VERITAS_TEAM_MODEL_URL: "http://127.0.0.1:" + model.address().port + "/chat",
    VERITAS_TEAM_MODEL_NAME: "fixture",
    VERITAS_TEAM_MODEL_EXTRA_MODELS: "fixture-writing",
    VERITAS_TEAM_MODEL_MONTHLY_REQUESTS: "3",
  });
  t.after(() => server.close());
  async function certificate(name) {
    const key = join(dir, name + ".key");
    const cert = join(dir, name + ".pem");
    execFileSync(
      "openssl",
      [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=" + host,
      ],
      { stdio: "pipe" },
    );
    return { key: await readFile(key), cert: await readFile(cert) };
  }
  const tls = await certificate("board");
  const publicKey = new X509Certificate(tls.cert).publicKey;
  const pin = createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("base64");
  const forward = (req) =>
    request(server.url + req.url, {
      method: req.method,
      headers: { ...req.headers, "x-forwarded-proto": "https" },
    }).on("error", () => req.destroy());
  const proxy = createServer(
    tls,
    (req, res) => {
      const upstream = forward(req);
      upstream.on("response", (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      req.pipe(upstream);
    },
  );
  // closeAllConnections omits upgraded sockets. Shut down both sides of
  // each live feed when simulating a proxy outage.
  const upgrades = new Set();
  proxy.on("upgrade", (req, incoming, head) => {
    upgrades.add(incoming);
    incoming.once("close", () => upgrades.delete(incoming));
    const upstream = forward(req);
    upstream.on("upgrade", (r, outgoing, data) => {
      incoming.once("close", () => outgoing.destroy());
      outgoing.once("close", () => incoming.destroy());
      incoming.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          Object.entries(r.headers)
            .map(([k, v]) => k + ": " + v + "\r\n")
            .join("") +
          "\r\n",
      );
      incoming.write(data);
      outgoing.write(head);
      incoming.on("error", () => outgoing.destroy()).pipe(outgoing);
      outgoing.on("error", () => incoming.destroy()).pipe(incoming);
    });
    upstream.on("response", () => incoming.destroy());
    upstream.end();
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => {
    for (const peer of upgrades) peer.destroy();
    proxy.closeAllConnections();
    proxy.close();
  });
  const browser = await chromium.launch({
    channel: process.env.TEST_BROWSER || "chrome",
    args: [
      "--disable-gpu",
      "--no-proxy-server",
      "--ignore-certificate-errors-spki-list=" + pin,
      "--host-resolver-rules=MAP " +
        host +
        " 127.0.0.1:" +
        proxy.address().port +
        ", MAP * ~NOTFOUND",
    ],
  });
  t.after(() => browser.close());
  async function login(username, width) {
    const context = await browser.newContext({
      viewport: { width, height: 850 },
      colorScheme: width === 320 ? "dark" : "light",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin);
    await page.waitForSelector(".gate [name=username]");
    assert.doesNotMatch(await page.innerText(".gate"), /Remote sign-in is disabled|Open personal board/);
    await page.fill("[name=username]", username);
    await page.fill("[name=password]", credentials.password);
    await page.press("[name=password]", "Enter");
    await page.waitForSelector("header");
    await page.waitForFunction(() => live?.readyState === 1);
    await page.evaluate((dark) => {
      if (isDark(db) !== dark) action("theme");
    }, width === 320);
    await synced(page);
    const cookie = (await page.context().cookies()).find(
      (c) => c.name === cookieName,
    );
    assert.ok(cookie?.secure && cookie.httpOnly);
    assert.equal(cookie.sameSite, "Lax");
    assert.equal(await page.evaluate(() => session.local), false);
    return page;
  }
  const a = await login(credentials.username, 1440),
    b = await reconnect(await login("eli", 320), workspace);
  // An invitation made at the private address works from other devices.
  await a.evaluate(() => showInvitation("sample", "dana"));
  assert.equal(await a.locator(".screen [name=link]").inputValue(), origin + "/#join=sample&user=dana");
  assert.equal(await a.locator(".invite-warning").count(), 0);
  await a.evaluate(() => action("close"));
  const sibling = "https://docs.test.ts.net";

  // Verify the proxy-facing login policy before the browser writes any work.
  for (const headers of [{ origin: sibling }, { origin: "https://launch.invalid" }, {}]) {
    const response = await new Promise((resolve, reject) => {
      const req = request(server.url + "/api/login", {
        method: "POST",
        headers: { host, "x-forwarded-proto": "https", "content-type": "application/json", ...headers },
      }, resolve);
      req.on("error", reject);
      req.end(JSON.stringify(credentials));
    });
    response.resume();
    assert.equal(response.statusCode, 403);
    assert.equal(response.headers["set-cookie"], undefined);
  }
  await a.keyboard.press("n");
  await a.fill(".screen [name=title]", "Confirm venue");
  await a.press(".screen .primary", "Enter");
  await synced(a);
  await b.waitForFunction(() =>
    db.tasks.some((x) => x.title === "Confirm venue"),
  );
  await b.evaluate(() => openTask(db.tasks[0].id));
  for (const [page, width] of [
    [a, 1440],
    [b, 320],
  ]) {
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (process.env.HTTPS_DIR) {
      await mkdir(process.env.HTTPS_DIR, { recursive: true });
      await page.screenshot({
        path: join(process.env.HTTPS_DIR, width + ".png"),
      });
    }
  }
  await a.evaluate(actor => {
    db.tasks[0].owner = db.accounts.findIndex(account => account.id === actor);
    db.tasks[0].reviewer = me;
    db.tasks[0].s = 1;
    commit();
  }, member.actor);
  await synced(a);
  await a.getByRole("button", { name: "Settings", exact: true }).click();
  await a.getByRole("button", { name: "Access", exact: true }).click();
  await a.getByRole("checkbox", { name: "fixture-writing", exact: true }).check();
  await a.getByRole("button", { name: "Save model access" }).click();
  await a.getByText("Model access saved.", { exact: true }).waitFor();
  await b.reload();
  await b.waitForSelector("header");
  await b.evaluate(() => openTask(db.tasks[0].id));
  await b.locator(".chat-launch").click();
  await b.getByRole("combobox", { name: "Agent", exact: true }).selectOption("Workspace model:fixture-writing");
  const message = b.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("How many guests fit in the venue?");
  await b.locator(".cloud-preview summary").click();
  await b.locator(".cloud-preview pre").filter({ hasText: "3 requests a month" }).waitFor();
  assert.equal(modelRequest, undefined);
  await message.press("Enter");
  await b.getByRole("button", { name: "Review as work product", exact: true }).click();
  assert.equal(modelRequest.model, "fixture-writing");
  const results = b.locator('form[data-form="output"]');
  assert.match(await results.locator("textarea").inputValue(), /^The venue has room for 80 guests\./);
  assert.equal(await b.evaluate(() => task().output ?? ""), "");
  await results.getByRole("button", { name: "Save", exact: true }).click();
  await synced(b);
  await a.waitForFunction(() => db.tasks[0]?.output?.includes("80 guests"));
  await b.getByRole("button", { name: "Results", exact: true }).click();
  await b.getByRole("button", { name: "Send to review", exact: true }).click();
  await synced(b);
  await a.waitForFunction(() => db.tasks[0]?.s === 2);
  await a.evaluate(() => openTask(db.tasks[0].id));
  await a.getByRole("button", { name: "Results", exact: true }).click();
  await a.getByRole("button", { name: "Approve and complete", exact: true }).click();
  await a.locator('form[data-form="approve"]').getByRole("button", { name: "Approve", exact: true }).click();
  await synced(a);
  await b.waitForFunction(() => db.tasks[0]?.decision === "Approved");

  const other = planTeam(join(dir, "other"), "other.test.ts.net", "Other", credentials.username);
  assert.ok(other.workspace && other.workspace !== workspace);
  async function denied(page, role) {
    const boundary = await page.evaluate(async id => {
      const read = await fetch("/api/state", { headers: { "x-veritas-workspace": id } });
      const write = await fetch("/api/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: id }),
      });
      const opened = await new Promise(resolve => {
        const socket = new WebSocket("wss://" + location.host + "/live/" + id);
        socket.onopen = () => { socket.close(); resolve(true); };
        socket.onerror = () => resolve(false);
      });
      return [read.status, write.status, opened, live.readyState];
    }, other.workspace);
    assert.deepEqual(boundary, [404, 404, false, 1], role);
    const results = await page.evaluate(async routes => {
      const outcomes = [];
      for (const [path, body] of routes) {
        try { await api(path, body); outcomes.push(200); }
        catch (error) { outcomes.push(error.status); }
      }
      return outcomes;
    }, localOnly);
    results.forEach((code, i) => {
      const [route] = localOnly[i];
      const available = ["owner", "admin", "member"].includes(role) &&
        ["agent/launch", "agent/status", "agent/cancel"].includes(route);
      assert.equal(code, available ? 400 : 403, role + " " + route);
    });
  }
  await denied(a, "owner");
  await denied(b, "member");
  for (const role of ["admin", "reviewer", "viewer"]) {
    await a.evaluate(([id, role]) => api("role", { id, role }), [member.actor, role]);
    await b.waitForFunction(role => db.accounts[me].role === role && live?.readyState === 1, role);
    await denied(b, role);
    if (role === "admin") await checkGrant(b);
  }
  await b.waitForFunction(() => cannotEditBoard() && live?.readyState === 1);
  const reconnects = [];
  b.on("websocket", (ws) => reconnects.push(ws.url()));
  await a.evaluate((id) => api("remove", { id }), member.actor);
  await b.waitForSelector(".gate [name=username]");
  assert.doesNotMatch(await b.innerText("body"), /Confirm venue/);
  await new Promise((resolve) => setTimeout(resolve, 1300));
  assert.equal(reconnects.length, 0);
  assert.equal(await a.evaluate(() => live.readyState), 1);
  // Leave both profiles on a different site so no upgraded connection
  // survives the route withdrawal. The browser retains its own Lax cookie.
  const external = "https://launch.invalid/";
  for (const page of [a, b]) {
    await page.route(external, route => route.fulfill({
      contentType: "text/html",
      body: '<a href="' + origin + '/">Board</a>',
    }));
    await page.goto(external);
  }
  const port = proxy.address().port;
  const stopped = once(proxy, "close");
  proxy.close();
  proxy.closeAllConnections();
  for (const peer of upgrades) peer.destroy();
  await stopped;
  // Close the failed visit before Chrome can reload its error page when
  // the proxy returns. Keep the revoked profile for both visits.
  const disconnected = await b.context().newPage();
  try {
    await assert.rejects(disconnected.goto(origin), /ERR_CONNECTION_REFUSED/);
  } finally {
    await disconnected.close();
  }
  const local = await fetch(server.url + "/api/state");
  assert.equal(local.status, 200);
  assert.equal((await local.json()).login, true);
  // The same name and port with another key must fail before HTTP.
  const probe = await a.context().newPage();
  const cookies = await probe.context().cookies(origin);
  assert.ok(cookies.some(c => c.name === cookieName && c.secure));
  let requests = 0;
  const replacement = createServer(await certificate("replacement"), (_, res) => {
    requests++;
    res.end();
  });
  replacement.listen(port, "127.0.0.1");
  await once(replacement, "listening");
  try {
    await assert.rejects(probe.goto(origin), /ERR_CERT_AUTHORITY_INVALID/);
    assert.equal(requests, 0);
  } finally {
    replacement.closeAllConnections();
    await new Promise(resolve => replacement.close(resolve));
    await probe.close();
  }
  proxy.listen(port, "127.0.0.1");
  await once(proxy, "listening");
  await a.getByRole("link", { name: "Board" }).click();
  await a.waitForFunction(
    () => typeof live !== "undefined" && live?.readyState === 1,
  );
  assert.equal(await a.evaluate(() => db.tasks[0].title), "Confirm venue");
  const restored = await a.evaluate(() => api("state"));
  assert.equal(restored.workspace, workspace);
  await b.goto(origin);
  await b.waitForSelector(".gate [name=username]");
  assert.doesNotMatch(await b.innerText("body"), /Confirm venue/);
  const current = async () => (await a.context().cookies()).find(c => c.name === cookieName);
  const previous = await current();
  const actor = await a.evaluate(() => session.accounts[me].id);
  const rotation = a.waitForEvent("domcontentloaded");
  const checked = await a.evaluate(async credentials => {
    const response = await api("login", credentials);
    return response.actor;
  }, credentials);
  assert.equal(checked, actor);
  const rotated = await current();
  assert.ok(rotated.secure && rotated.httpOnly && rotated.sameSite === "Lax");
  assert.ok(previous.value !== rotated.value);
  if (native) {
    const account = key => new Promise((resolve, reject) => {
      const req = request(server.url + "/api/state", {
        signal: AbortSignal.timeout(10000),
        headers: { host, origin, "x-forwarded-proto": "https", cookie: cookieName + "=" + key },
      }, res => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(Error("Expected a state response, got " + res.statusCode));
          return;
        }
        res.on("error", reject);
        let raw = "";
        res.setEncoding("utf8").on("data", chunk => { raw += chunk; });
        res.on("end", () => {
          try { resolve(JSON.parse(raw)); } catch (error) { reject(error); }
        });
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal((await account(previous.value)).login, true);
    const fresh = await account(rotated.value);
    assert.equal(fresh.accounts[fresh.slot].id, actor);
  } else {
    const sessions = storage(path);
    try {
      assert.ok(!sessions.session(previous.value));
      assert.equal(sessions.session(rotated.value).id, actor);
    } finally {
      sessions.close();
    }
  }
  await rotation;
  await a.waitForSelector("header");
  assert.equal(await a.evaluate(() => session.local), false);
  for (const headers of [{ origin: "https://other.invalid" }, { origin: sibling }, {}, { origin }]) {
    const status = await new Promise((resolve, reject) => {
      const req = request(server.url + "/api/logout", {
        method: "POST",
        headers: { host, "x-forwarded-proto":"https", "content-type":"application/json",
          cookie: cookieName + "=" + rotated.value, ...headers },
      }, res => { res.resume(); resolve(res.statusCode); });
      req.on("error", reject);
      req.end("{}");
    });
    assert.equal(status, headers.origin === origin ? 409 : 403);
  }
  assert.equal(await a.evaluate(async () => (await api("state")).login), undefined);
  await a.evaluate(() => teamAction("logout"));
  await a.waitForSelector(".gate [name=username]");
  assert.ok(!(await current())?.value);
  assert.equal(await a.evaluate(async () => (await api("state")).login), true);
});

test("Verified invitations reserve an identity, bind the role and separate acceptance from login", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vk-onboard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "board");
  const plan = (id) =>
    prepareTeam(path, "studio.test.ts.net", "Studio", credentials.username, id);
  const { workspace } = plan();
  const { keyFile } = plan(workspace);
  let now = Date.now();
  const db = storage(path, () => now);
  t.after(() => db.close());
  const account = await db.auth("recover", {
    ...credentials,
    code: (await readFile(keyFile, "utf8")).trim(),
  });
  const get = () => db.session(account.key);
  const issue = (username, extra = {}) =>
    db.admin(get(), "invite", {
      label: "Reader",
      username,
      role: "viewer",
      verified: true,
      ...extra,
    }).code;
  const accept = (username, code) =>
    db.auth("join", { ...credentials, username, code });
  assert.throws(() => issue("reader", { verified: false }));
  assert.throws(() => issue("reader", { role: "owner" }));
  const old = issue("reader");
  const pending = () =>
    db.read(get()).invites.find((x) => x.username === "reader");
  assert.ok(!JSON.stringify(pending()).includes(old));
  const code = issue("reader", { resend: pending().id });
  await assert.rejects(accept("reader", old));
  await assert.rejects(accept("wrong", code));
  const results = await Promise.allSettled([
    accept("reader", code),
    accept("reader", code),
  ]);
  const accepted = results.filter((r) => r.status === "fulfilled");
  assert.equal(accepted.length, 1);
  assert.ok(accepted[0].value.recovery);
  assert.equal(accepted[0].value.key, undefined);
  assert.ok(pending().accepted);
  const signed = await db.auth("login", { ...credentials, username: "reader" });
  const reader = db.session(signed.key);
  assert.equal(reader.role, "viewer");
  assert.equal(db.read(reader).workspace, workspace);
  assert.deepEqual(db.read(reader).invites, []);
  const existing = issue("reader");
  await assert.rejects(
    db.auth("join", {
      ...credentials,
      username: "reader",
      password: "different password",
      code: existing,
    }),
  );
  const same = await accept("reader", existing);
  assert.deepEqual(same, { actor: reader.id, accepted: true });
  const revoked = issue("reader");
  db.admin(get(), "revoke", { id: pending().id });
  await assert.rejects(accept("reader", revoked));
  const blocked = issue("reader");
  const accountData = { ...credentials, username: "reader" };
  let delivered = false;
  // Each operation has started its asynchronous credential check. Remove
  // membership before any can commit or issue a replacement session.
  const pendingActions = Promise.allSettled([
    db.auth("login", accountData),
    accept("reader", blocked),
    db.auth("recover", { ...accountData, code: accepted[0].value.recovery }),
    db.changePassword(
      signed.key,
      { current: credentials.password, password: "fictional replacement phrase" },
      "Rehearsal",
      () => { delivered = true; },
    ),
  ]);
  db.admin(get(), "remove", { id: reader.id });
  const outcomes = await pendingActions;
  assert.deepEqual(outcomes.map((r) => r.status), Array(4).fill("rejected"));
  assert.deepEqual(outcomes.map((r) => r.reason.status), [403, 403, 403, 401]);
  assert.equal(delivered, false);
  assert.ok(!db.session(signed.key));
  assert.equal(get().role, "owner");
  await assert.rejects(accept("reader", blocked));
  assert.throws(() => issue("reader"));
  const expired = issue("late");
  now += 86400001;
  await assert.rejects(accept("late", expired));
});

test("Owner reserves a read-only identity, recipient accepts before signing in", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vk-accept-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "board");
  const { workspace } = await enrolledTeam(t, path, "studio.test.ts.net", false);
  const host = await start({ VERITAS_DATA: path });
  const browser = await chromium.launch({
    channel: process.env.TEST_BROWSER || "chrome",
    args: ["--disable-gpu"],
  });
  t.after(async () => {
    await browser.close();
    await host.close();
  });
  const open = async (width) => {
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    p.setDefaultTimeout(6500);
    await p.goto(host.url);
    return p;
  };
  const login = async (p, username) => {
    await p.fill(".gate [name=username]", username);
    await p.fill(".gate [name=password]", credentials.password);
    await p.press(".gate [name=password]", "Enter");
    await p.waitForSelector("header");
    await synced(p);
  };
  const snap = async (p, width) => {
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (process.env.INVITE_DIR) {
      await mkdir(process.env.INVITE_DIR, { recursive: true });
      await p.screenshot({
        path: join(process.env.INVITE_DIR, width + ".png"),
        fullPage: true,
      });
    }
  };
  const a = await open(1440);
  await login(a, credentials.username);
  await a.evaluate(() => go("settings", 2));
  async function readCode() {
    const code = await a.innerText(".screen code");
    assert.ok(code.length);
    await a.keyboard.press("Escape");
    await a.waitForSelector(".screen code", { state: "detached" });
    await a.getByText(/Pending · expires .*\d/).waitFor();
    assert.ok(!(await a.innerText("body")).includes(code));
    assert.ok(!(await a.evaluate(() => JSON.stringify(db.invites))).includes(code));
    return code;
  }
  async function invite(name) {
    await a.locator("[data-a=invite]").first().press("Enter");
    await a.fill(".screen [name=title]", name);
    await a.fill(".screen [name=username]", name.toLowerCase());
    await a.selectOption(".screen [name=role]", "viewer");
    await a.selectOption(".screen [name=verified]", "yes");
    await a.press(".screen .primary", "Enter");
    // The link names the private address and the reserved username.
    const link = new URL(await a.locator(".screen [name=link]").inputValue());
    assert.equal(link.origin, await a.evaluate(() => location.origin));
    assert.equal(new URLSearchParams(link.hash.slice(1)).get("user"), name.toLowerCase());
    assert.equal(await a.locator(".invite-warning").count(), 1, "This server is on loopback.");
    return readCode();
  }
  await invite("Lee");
  await a.getByRole("button", { name: "Revoke", exact: true }).click();
  await a.getByText("No pending invitations.").waitFor();
  assert.equal(await a.evaluate(() => db.invites.length), 0);
  const first = await invite("Dana");
  await a.getByRole("button", { name: "Replace link" }).click();
  const code = await readCode();
  assert.ok(first !== code);
  await a.getByText(/Dana · @dana · Read-only/).waitFor();
  assert.equal(await a.evaluate(() => db.invites.length), 1);
  const b = await open(320);
  await b.press("[data-mode=join]", "Enter");
  for (const [k, v] of Object.entries({
    name: "Dana",
    username: "dana",
    code,
    password: credentials.password,
    confirm: credentials.password,
  }))
    await b.fill(".gate [name=" + k + "]", v);
  await b.press(".gate .primary", "Enter");
  await b.waitForSelector(".gate code");
  assert.equal((await b.context().cookies()).length, 0);
  await b.press(".gate .primary", "Enter");
  await b.waitForSelector("[data-mode=join]");
  await login(b, "dana");
  assert.equal(await b.evaluate(() => session.accounts[me].role), "viewer");
  assert.equal(await b.evaluate(() => session.workspace), workspace);
  await b.evaluate(() => {
    if (!isDark(db)) action("theme");
    go("settings", 2);
  });
  await synced(b);
  await snap(b, 320);
  await a.getByText(/Accepted ·/).waitFor();
  assert.equal(await a.locator('[data-a^="resendInvite:"], [data-a^="revoke:"]').count(), 0);
  for (const secret of [first, code])
    assert.ok(!(await a.innerText("body")).includes(secret));
  await snap(a, 1440);
});

// Exercise the same signed-in page through a full refresh and a separate
// transport interruption before the other profile delivers the first update.
async function reconnect(page, workspace) {
  await page.reload();
  await page.waitForFunction(() => typeof live !== "undefined" && live?.readyState === 1);
  const previous = await page.evaluateHandle(() => live);
  const connected = page.waitForEvent("websocket");
  await previous.evaluate(socket => socket.close());
  const socket = await connected;
  assert.equal(new URL(socket.url()).pathname, "/live/" + workspace);
  await page.waitForFunction(old => live !== old && live?.readyState === 1, previous);
  await previous.dispose();
  assert.equal(await page.evaluate(() => session.workspace), workspace);
  return page;
}

// Use the team admin's browser for issuance and a separate bearer-only client
// for every operation, including both board writers used for review decisions.
async function checkGrant(page) {
  const before = await page.evaluate(async () => (await api("state")).revision);
  for (const options of [
    { mode: "local" },
    { capabilities: ["local-agent"] },
    { scope: "task:write" },
    { role: "reviewer" },
  ]) {
    const status = await page.evaluate(async ({ revision, options }) => {
      try {
        await api("issueToken", { label: "Board totals", revision, ...options });
        return 200;
      } catch (error) {
        return error.status;
      }
    }, { revision: before, options });
    assert.equal(status, 400);
  }
  const result = await page.evaluate(async ({ revision, routes }) => {
    const { code } = await api("issueToken", { label: "Board totals", revision });
    const headers = { authorization: "Bearer " + code, "content-type": "application/json" };
    const client = { headers, credentials: "omit" };
    const summary = await fetch("/api/agent/summary", client);
    const statuses = [];
    for (const route of routes) {
      const response = await fetch("/api/" + route, { ...client, method: "POST", body: "{}" });
      statuses.push(response.status);
    }
    return [summary.status, Object.keys(await summary.json()).sort(), statuses];
  }, { revision: before, routes: grantRoutes() });
  assert.deepEqual(result, [200, ["agent", "counts"], grantRoutes().map(() => 403)]);
}

function grantRoutes() {
  return [...new Set([...localOnly.map(([path]) => path),
    "save", "workspace", "issueToken", "role", "invite", "join"])];
}
