import assert from "node:assert/strict";
import { constants, openSync, fstatSync, readFileSync, closeSync } from "node:fs";
import { spawn } from "node:child_process";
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
    const args = native ? ["serve", "--task-preview", "--port", String(port), "--data", dir] : ["server.js"];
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
  await page.click("text=I saved my key");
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
  await page.click(".gate .primary");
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
