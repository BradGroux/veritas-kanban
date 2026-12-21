import { constants, openSync, fstatSync, readFileSync, closeSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright";
export const launch = () =>
  chromium.launch({
    args: ["--disable-gpu"],
    channel: process.env.TEST_BROWSER || "chrome",
  });
export async function start(extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), "vk7-test-"));
  const tcp = createServer().listen(0, "127.0.0.1");
  await once(tcp, "listening");
  const port = tcp.address().port;
  tcp.close();
  await once(tcp, "close");
  const url = "http://127.0.0.1:" + port;
  let child;
  async function run() {
    child = spawn(process.execPath, ["server.js"], {
      env: {
        PATH: process.env.PATH,
        PORT: String(port),
        VERITAS_DATA: dir,
        ...extra,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await once(child.stdout, "data");
  }
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    await once(child, "exit");
  }
  await run();
  return {
    url,
    dir,
    stop,
    async restart() {
      await stop();
      await run();
    },
    async close() {
      await stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
export function readPrivateFixture(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) throw Error("Expected private file");
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

export const credentials = {
  username: "samlee",
  name: "Sam Lee",
  password: "test passphrase 52",
};
export async function signup(page, url) {
  page.setDefaultTimeout(5000);
  await page.goto(url);
  for (const [key, val] of Object.entries({
    ...credentials,
    confirm: credentials.password,
  }))
    await page.fill("[name=" + key + "]", val);
  await page.click(".gate .primary");
  const recovery = await page.textContent(".gate code");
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
