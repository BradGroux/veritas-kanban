import assert from "node:assert/strict";
import { constants, openSync, fstatSync, readFileSync, closeSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright";
export const launch = () =>
  chromium.launch({
    args: ["--disable-gpu"],
    channel: process.env.TEST_BROWSER || "chrome",
  });
export async function start(extra = {}) {
  // Only HTTP/browser comparisons opt in. Tests that open the reference
  // SQLite database directly require their own native storage fixtures.
  const native = process.env.VERITAS_TEST_NATIVE;
  if (native && !isAbsolute(native)) throw Error("Choose an absolute path to vk.");
  // A restored fixture belongs to its caller. Clean up only our own temporary directory.
  const temp = await mkdtemp(join(tmpdir(), "vk7-test-"));
  const dir = extra.VERITAS_DATA ?? temp;
  // Let the server claim a free port atomically. Keep that origin on restart.
  let port = 0;
  let child;
  async function run() {
    const args = native ? ["serve", "--port", String(port), "--data", dir] : ["server.js"];
    child = spawn(native || process.execPath, args, {
      env: {
        PATH: process.env.PATH,
        PORT: String(port),
        VERITAS_DATA: dir,
        ...extra,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const output = createInterface({ input: child.stdout });
    child.once("error", () => output.close());
    try {
      for await (const line of output) {
        const match = /^VERITAS listening at http:\/\/127\.0\.0\.1:([1-9]\d*)$/.exec(line);
        if (!match || (port && Number(match[1]) !== port)) break;
        port = Number(match[1]);
        return;
      }
      throw Error("Expected a bound loopback port from VERITAS");
    } catch (error) {
      await stop();
      throw error;
    } finally {
      output.close();
    }
  }
  async function stop() {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    await once(child, "exit");
  }
  try {
    await run();
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
  return {
    url: "http://127.0.0.1:" + port,
    dir,
    stop,
    async restart() {
      await stop();
      await run();
    },
    async close() {
      await stop();
      await rm(temp, { recursive: true, force: true });
    },
  };
}
export function readPrivateFixture(path, encoding = "utf8") {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) throw Error("Expected private file");
    return readFileSync(fd, encoding);
  } finally {
    closeSync(fd);
  }
}

export const credentials = {
  username: "samlee",
  name: "Sam Lee",
  password: "test passphrase 52",
};

export function watchPage(t, page) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400 && r.request().resourceType() === "image")
      errors.push(`Image ${new URL(r.url()).pathname} returned ${r.status()}`);
  });
  t.after(() => assert.deepEqual(errors, []));
}

export async function openBoard(page, url, personal) {
  if (!personal) {
    await signup(page, url);
    return;
  }
  await page.goto(url + "/?personal");
  await page.waitForSelector("header");
  await synced(page);
}

export async function inviteEditor(t, server) {
  const { storage } = await import("../store.js");
  const store = storage(server.dir);
  t.after(() => store.close());
  const owner = await store.auth("setup", credentials);
  const user = () => store.session(owner.key);
  const { code } = store.admin(user(), "invite", { label: "Editor" });
  const editor = await store.auth("join", { ...credentials, username: "editor", code });
  return { store, user, editor };
}

// Confirm the recovery key page, as someone who saved the key would.
export async function saveKey(page) {
  const key = await page.innerText("[data-save-key] code");
  await page.getByRole("button", { name: "I saved my key" }).click();
  await page.fill("[name=ending]", key.slice(-4));
  await page.click("[data-save-key] .primary");
  return key;
}

export async function joinAsEli(page, url, code) {
  await page.goto(url);
  await page.click("[data-mode=join]");
  for (const [key, value] of Object.entries({
    ...credentials,
    name: "Eli Park",
    username: "elipark",
    confirm: credentials.password,
    code,
  }))
    await page.fill("[name=" + key + "]", value);
  await page.click(".gate .primary");
  await saveKey(page);
  await page.waitForSelector("header");
  await synced(page);
}

export async function submitLogin(page, username) {
  await page.fill("[name=username]", username);
  await page.fill("[name=password]", credentials.password);
  await page.click(".gate .primary");
  await page.waitForSelector("header");
}

export async function signup(page, url) {
  page.setDefaultTimeout(5000);
  await page.goto(url);
  for (const [key, val] of Object.entries({
    ...credentials,
    confirm: credentials.password,
  }))
    await page.fill("[name=" + key + "]", val);
  await page.click(".gate .primary");
  // The server creates the key asynchronously. Observe its arrival on the
  // next frame instead of backing off while waiting for the selector.
  const key = await page.waitForFunction(() => document.querySelector(".gate code")?.textContent);
  const recovery = await key.jsonValue();
  await key.dispose();
  await saveKey(page);
  await page.waitForSelector("header");
  await synced(page);
  return recovery;
}
export async function synced(page) {
  await page.waitForFunction(
    () => (typeof saving !== "undefined" && !saving && !queued) || failed,
  );
  if (await page.evaluate(() => failed))
    throw Error(await page.innerText("dialog"));
}

// Recreate the board-only read markers used by schemas 4–6 in migration fixtures.
export function legacyRoomReads(sql) {
  sql.exec(`ALTER TABLE invites DROP COLUMN accepted; ALTER TABLE invites DROP COLUMN role; ALTER TABLE invites DROP COLUMN recipient; ALTER TABLE invites DROP COLUMN username; ALTER TABLE sessions DROP COLUMN client; DROP INDEX task_messages;
  ALTER TABLE room_reads RENAME TO thread_reads;
  CREATE TABLE room_reads(actor TEXT NOT NULL REFERENCES users(id),project INTEGER NOT NULL,seq INTEGER NOT NULL REFERENCES room_messages(seq),PRIMARY KEY(actor,project));
  INSERT INTO room_reads SELECT actor,project,seq FROM thread_reads WHERE task=-1;
  DROP TABLE thread_reads;`);
}

// Keep the original in-process Node assertions. A native fixture goes through
// the running loopback service and never opens its data with the Node store.
export async function boardAccounts(t, server) {
  if (!process.env.VERITAS_TEST_NATIVE) {
    const { storage } = await import("../store.js");
    const db = storage(server.dir);
    t.after(() => db.close());
    return {
      get workspace() { return db.workspace; },
      auth: async (...args) => ({ ...await db.auth(...args), cookieName: "vk7" }),
      active: account => Boolean(db.session(account.key)),
      read: account => db.read(db.session(account.key)),
      admin: (account, action, input) => db.admin(db.session(account.key), action, input),
      saveInbox: async (account, input) => db.saveInbox(db.session(account.key), input),
      room: async (account, input) => db.discussion.action(db.session(account.key), input),
      write: (account, input) => db.write(db.session(account.key), input),
    };
  }
  const origin = server.url;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d*$/);
  let workspace;
  async function request(account, route, input) {
    const headers = { origin };
    if (account) {
      headers.cookie = account.cookieName + "=" + account.key;
      headers["x-veritas-user"] = account.actor;
    }
    if (input) headers["content-type"] = "application/json";
    const reply = await fetch(origin + "/api/" + route, {
      method: input ? "POST" : "GET", headers, body: JSON.stringify(input),
      redirect: "error", signal: AbortSignal.timeout(10000),
    });
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error(body.error ?? "Fixture request failed"), { status: reply.status });
    if (body.workspace) {
      workspace ??= body.workspace;
      assert.equal(body.workspace, workspace);
    }
    return { body, headers: reply.headers };
  }
  return {
    get workspace() { return workspace; },
    async auth(route, input) {
      const { body, headers } = await request(null, route, input);
      const [cookieName, key] = headers.get("set-cookie").split(";", 1)[0].split("=");
      assert.ok(body.actor && cookieName && key, "Expected a new local account session");
      return { ...body, key, cookieName };
    },
    active: async account => !(await request(account, "state")).body.login,
    read: async account => (await request(account, "state")).body,
    admin: async (account, action, input) => (await request(account, action, input)).body,
    saveInbox: async (account, input) => (await request(account, "save-inbox", input)).body,
    room: async (account, input) => (await request(account, "room", input)).body,
    write: async (account, { workspace, revision, version, name, data, mutation = crypto.randomUUID() }) =>
      (await request(account, "save", { workspace, revision, version, name, data, mutation })).body,
  };
}

// These browser fixtures archive a newly initialized single-owner board with
// no work in flight. Verify both real archives and compare every table row.
// Restore can advance the board revision, pause connections and add one audit
// event. Any other data change in these fixtures fails the comparison.
export function nativeBackupRoundtrip(vk, data, file) {
  assert.ok(isAbsolute(vk), "Choose an absolute path to vk");
  const run = (directory, ...args) => JSON.parse(execFileSync(vk, args, {
    env: { PATH: "", HOME: data, VERITAS_DATA: directory }, encoding: "utf8", timeout: 10_000,
  }));
  const archive = run(data, "backup", file);
  assert.deepEqual(run(data, "verify", file), archive);
  assert.equal(archive.counts.accounts, 1);
  const original = readFileSync(file);

  function tables(bytes, report) {
    const lines = bytes.toString("utf8").split("\n");
    assert.equal(lines.pop(), "");
    assert.equal(lines.pop(), report.sha256);
    const [format, count] = JSON.parse(lines[0]);
    assert.equal(format, report.format);
    const rows = new Map();
    let offset = 1;
    for (let table = 0; table < count; table++) {
      const [name, size] = JSON.parse(lines[offset++]);
      assert.ok(!rows.has(name));
      rows.set(name, lines.slice(offset, offset + size).map(line => JSON.parse(line)));
      offset += size;
    }
    assert.equal(offset, lines.length);
    return rows;
  }

  return (destination, copy) => {
    assert.deepEqual(readFileSync(file), original);
    const started = Date.now();
    const restored = run(data, "restore", file, destination);
    const finished = Date.now();
    const verified = run(destination, "backup", copy);
    assert.deepEqual(run(destination, "verify", copy), verified);
    assert.deepEqual(readFileSync(file), original);
    const expected = tables(original, archive);
    const actual = tables(readFileSync(copy), verified);
    const [workspace] = expected.get("workspace");
    const [snapshot] = expected.get("record_snapshots");
    assert.equal(workspace[1], archive.workspace);
    assert.equal(workspace[2], archive.revision);
    const revision = archive.revision + snapshot[2];
    const [[, , username]] = expected.get("accounts");
    assert.deepEqual(restored, { ...archive, owner: username, restoredRevision: revision, locked: 1 });
    assert.deepEqual(verified, { ...archive, revision, sha256: verified.sha256,
      counts: { ...archive.counts, audit: archive.counts.audit + 1 } });
    workspace[2] = revision;
    if (snapshot[2]) snapshot[1] = revision;
    assert.deepEqual(expected.get("connection_control"), [[1, 0]]);
    expected.set("connection_control", [[1, 1]]);
    const audit = expected.get("identity_audit");
    const added = actual.get("identity_audit").pop();
    assert.deepEqual(added.slice(0, 4), [(audit.at(-1)?.[0] ?? 0) + 1, "operator", "restore", null]);
    assert.ok(Number.isSafeInteger(added[4]) && started <= added[4] && added[4] <= finished);
    assert.deepEqual(actual, expected);
  };
}
