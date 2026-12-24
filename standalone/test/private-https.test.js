// End-to-end test only. The disposable TLS endpoint never listens outside loopback.
import test from "node:test";
import { localOnly } from "./owner-actions.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { createServer } from "node:https";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { prepareTeam, storage } from "../store.js";
import { credentials, start, synced } from "./support.js";

test("Private HTTPS sign-in, browser save and live revocation through a loopback proxy", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vk-https-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const host = "board.test.ts.net",
    origin = "https://" + host;
  const path = join(dir, "board");
  const prepare = (id) =>
    prepareTeam(path, host, "Studio", credentials.username, id);
  const { workspace } = prepare();
  const { keyFile } = prepare(workspace);
  const db = storage(path);
  const owner = await db.auth("recover", {
    ...credentials,
    code: (await readFile(keyFile, "utf8")).trim(),
  });
  const { code } = db.admin(db.session(owner.key), "invite", {
    label: "Eli",
    username: "eli",
    role: "member",
    verified: true,
  });
  const member = await db.auth("join", {
    ...credentials,
    code,
    username: "eli",
    name: "Eli",
  });
  db.close();
  const server = await start({ VERITAS_TEAM_HOST: host, VERITAS_DATA: path });
  t.after(() => server.close());
  const key = join(dir, "key.pem"),
    cert = join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=" + host,
    ],
    { stdio: "pipe" },
  );
  const forward = (req) =>
    request(server.url + req.url, {
      method: req.method,
      headers: { ...req.headers, "x-forwarded-proto": "https" },
    }).on("error", () => req.destroy());
  const proxy = createServer(
    { key: await readFile(key), cert: await readFile(cert) },
    (req, res) => {
      const upstream = forward(req);
      upstream.on("response", (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      req.pipe(upstream);
    },
  );
  proxy.on("upgrade", (req, incoming, head) => {
    const upstream = forward(req);
    upstream.on("upgrade", (r, outgoing, data) => {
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
    proxy.closeAllConnections();
    proxy.close();
  });
  const browser = await chromium.launch({
    channel: process.env.TEST_BROWSER || "chrome",
    args: [
      "--disable-gpu",
      "--no-proxy-server",
      "--host-resolver-rules=MAP " +
        host +
        " 127.0.0.1:" +
        proxy.address().port +
        ", MAP * ~NOTFOUND",
    ],
  });
  t.after(() => browser.close());
  async function login(username, width) {
    const page = await browser.newPage({
      ignoreHTTPSErrors: true,
      viewport: { width, height: 850 },
      colorScheme: width === 320 ? "dark" : "light",
    });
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
    await synced(page);
    const cookie = (await page.context().cookies()).find(
      (c) => c.name === "vk7_" + workspace,
    );
    assert.ok(cookie?.secure && cookie.httpOnly);
    assert.equal(cookie.sameSite, "Lax");
    assert.equal(await page.evaluate(() => session.local), false);
    return page;
  }
  const a = await login(credentials.username, 1440),
    b = await reconnect(await login("eli", 320), workspace);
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
  async function denied(page, role) {
    const results = await page.evaluate(async routes => {
      const outcomes = [];
      for (const [path, body] of routes) {
        try { await api(path, body); outcomes.push(200); }
        catch (error) { outcomes.push(error.status); }
      }
      return outcomes;
    }, localOnly);
    results.forEach((code, i) => assert.equal(code, 403, role + " " + JSON.stringify(localOnly[i])));
  }
  await denied(a, "owner");
  await denied(b, "member");
  for (const role of ["admin", "reviewer", "viewer"]) {
    await a.evaluate(([id, role]) => api("role", { id, role }), [member.actor, role]);
    await b.waitForFunction(role => db.accounts[me].role === role && live?.readyState === 1, role);
    await denied(b, role);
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
  await a.reload();
  await a.waitForFunction(
    () => typeof live !== "undefined" && live?.readyState === 1,
  );
  assert.equal(await a.evaluate(() => db.tasks[0].title), "Confirm venue");
  const cookieName = "vk7_" + workspace;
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
  const sessions = storage(path);
  try {
    assert.ok(!sessions.session(previous.value));
    assert.equal(sessions.session(rotated.value).id, actor);
  } finally {
    sessions.close();
  }
  await rotation;
  await a.waitForSelector("header");
  assert.equal(await a.evaluate(() => session.local), false);
  for (const headers of [{ origin: "https://other.invalid" }, {}, { origin }]) {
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
  db.admin(get(), "remove", { id: reader.id });
  await assert.rejects(accept("reader", blocked));
  assert.throws(() => issue("reader"));
  const expired = issue("late");
  now += 86400001;
  await assert.rejects(accept("late", expired));
});

test("Owner reserves a read-only identity, recipient accepts before signing in", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vk-accept-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "board"),
    plan = (id) =>
      prepareTeam(
        path,
        "studio.test.ts.net",
        "Studio",
        credentials.username,
        id,
      );
  const { workspace } = plan();
  const { keyFile } = plan(workspace);
  const db = storage(path);
  await db.auth("recover", {
    ...credentials,
    code: (await readFile(keyFile, "utf8")).trim(),
  });
  db.close();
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
    return readCode();
  }
  await invite("Lee");
  await a.getByRole("button", { name: "Revoke", exact: true }).click();
  await a.getByText("No pending invitations.").waitFor();
  assert.equal(await a.evaluate(() => db.invites.length), 0);
  const first = await invite("Dana");
  await a.getByRole("button", { name: "Replace code" }).click();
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
