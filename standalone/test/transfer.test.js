import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { mkdir, readFile } from "node:fs/promises";
import { start, synced, credentials, openBoard } from "./support.js";
import { storage } from "../store.js";
import { snapshot, validate } from "../public/transfer.js";

test("Only bounded preferences are portable", () => {
  const file = snapshot({
    username: "secret",
    password: "secret",
    chats: ["secret"],
    boardDefaults: { owner: false, extra: "secret" },
  });
  assert.doesNotMatch(JSON.stringify(file), /secret/);
  assert.equal(validate(file).boardDefaults.owner, false);
  for (const patch of [
    { highlight: 6 },
    { highlight: -1 },
    { dark: 1 },
    { hideHelp: null },
    { tasks: [] },
    { boardDefaults: { ...file.settings.boardDefaults, private: true } },
    { boardDefaults: { ...file.settings.boardDefaults, layout: "x" } },
  ])
    assert.throws(() =>
      validate({ ...file, settings: { ...file.settings, ...patch } }),
    );
  for (const invalid of [
    null,
    [],
    { ...file, version: 2 },
    { ...file, password: "x" },
    { ...file, settings: {} },
    JSON.parse('{"__proto__":{}}'),
  ])
    assert.throws(() => validate(invalid));
});

test("Settings writes are conditional, confirmed and bound to one human account", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const db = storage(host.dir);
  t.after(() => db.close());
  const admin = await db.auth("setup", credentials);
  const owner = () => db.session(admin.key);
  const { code } = db.admin(owner(), "invite", { label: "Reader" });
  const reader = await db.auth("join", {
    ...credentials,
    username: "eli",
    name: "Eli Park",
    code,
  });
  const user = () => db.session(reader.key);
  const body = {
    actor: reader.actor,
    role: "member",
    confirmed: true,
    operation: "import",
    version: user().version,
    file: snapshot({ highlight: 2 }),
  };
  const initial = db.read(owner());
  async function request(payload, status) {
    const r = await fetch(host.url + "/api/transfer-settings", {
      method: "POST",
      headers: {
        origin: host.url,
        "content-type": "application/json",
        cookie: "vk7=" + reader.key,
        "x-veritas-user": reader.actor,
      },
      body: JSON.stringify(payload),
    });
    assert.equal(r.status, status);
  }
  await request({ ...body, actor: admin.actor }, 403);
  await request({ ...body, confirmed: false }, 400);
  await request(
    { ...body, operation: "reset", file: undefined, confirmed: false },
    400,
  );
  await request({ ...body, file: { ...body.file, tasks: [] } }, 400);
  assert.deepEqual(db.read(owner()), initial);
  db.admin(owner(), "role", { id: reader.actor, role: "viewer" });
  const before = db.read(owner());
  await request(body, 403);
  body.role = "viewer";
  body.version = user().version;
  await request(body, 200);
  await request(body, 409);
  assert.equal(db.read(user()).prefs.highlight, 2);
  const after = db.read(owner());
  for (const key of ["revision", "shared", "prefs", "version"])
    assert.deepEqual(after[key], before[key]);
});

async function verify(page, name) {
  await page.evaluate(
    await readFile("node_modules/axe-core/axe.min.js", "utf8"),
  );
  assert.deepEqual(
    await page.evaluate(async () =>
      (
        await axe.run(document, {
          runOnly: {
            type: "tag",
            values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
          },
        })
      ).violations.map((v) => [v.id, v.nodes[0].target]),
    ),
    [],
  );
  assert.ok(
    await page.evaluate(() =>
      [document.documentElement, document.querySelector("dialog")].every(
        (el) => el.scrollWidth <= el.clientWidth,
      ),
    ),
  );
  if (process.env.TRANSFER_DIR) {
    await mkdir(process.env.TRANSFER_DIR, { recursive: true });
    await page.screenshot({
      path: join(process.env.TRANSFER_DIR, name + ".png"),
    });
  }
}
for (const personal of [false, true])
  test(
    "Settings round trip preserves work and restore history on " +
      (personal ? "personal" : "team") +
      " board",
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        viewport: { width: personal ? 320 : 1440, height: 900 },
        colorScheme: personal ? "dark" : "light",
      });
      page.setDefaultTimeout(6500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await openBoard(page, host.url, personal);
      await page.keyboard.press("n");
      await page.fill(".screen [name=title]", "Original");
      await page.click(".screen button.primary");
      await synced(page);
      await page.evaluate(() => {
        db.tasks[0].title = "Keep this task";
        db.highlight = 4;
        db.hideHelp = true;
        db.notify = false;
        db.boardDefaults = { layout: "list", owner: false };
        db.draft = "Private note";
        save();
      });
      await synced(page);
      await page.evaluate(() => visitSettings("maintenance", ""));
      await page.waitForSelector(".transfer");
      await synced(page);
      const persisted = () =>
        page.evaluate(async () => {
          const s = await api("state");
          return {
            tasks: s.shared.tasks,
            draft: workspace(s).draft,
            history: (await api("history", { task: 1 })).rows,
            file: settingsTransfer.snapshot(workspace(s)),
          };
        });
      const before = await persisted();
      assert.ok(before.history.length);
      const download = page.waitForEvent("download");
      await page.press("[data-a=exportSettings]", "Enter");
      const bytes = await readFile(await (await download).path());
      assert.deepEqual(JSON.parse(bytes), before.file);
      assert.doesNotMatch(
        bytes.toString(),
        /Private note|Keep this task|Sam Lee/,
      );
      const reset = "[data-a=resetSettings]",
        apply = "dialog .primary",
        input = "[data-change=importSettings]";
      await page.press(reset, "Enter");
      await page.waitForSelector(apply);
      await verify(page, personal ? "phone" : "desktop");
      await page.keyboard.press("Escape");
      await page.waitForSelector("dialog", { state: "detached" });
      assert.deepEqual(await persisted(), before);
      await page.press(reset, "Enter");
      await page.waitForSelector(apply);
      if (!personal) {
        const native = process.env.VERITAS_TEST_NATIVE;
        const sql = new DatabaseSync(join(host.dir, native ? "veritas-rust.sqlite" : "veritas.sqlite"));
        t.after(() => sql.close());
        sql.exec("PRAGMA busy_timeout=4000");
        const accounts = native ? "preview_accounts" : "users";
        sql.exec(
          `CREATE TRIGGER fail_settings AFTER UPDATE OF prefs ON ${accounts} BEGIN SELECT RAISE(ABORT,'disk unavailable'); END`,
        );
        await page.press(apply, "Enter");
        await page.waitForSelector("dialog [role=alert]:not(:empty)");
        assert.deepEqual(await persisted(), before);
        sql.exec("DROP TRIGGER fail_settings");
      }
      await page.press(apply, "Enter");
      await page.waitForSelector("dialog", { state: "detached" });
      const cleared = { ...before, file: snapshot() };
      assert.deepEqual(await persisted(), cleared);
      const upload = (buffer) =>
        page.setInputFiles(input, {
          name: "settings.json",
          mimeType: "application/json",
          buffer,
        });
      for (const bad of [
        Buffer.from("{"),
        Buffer.alloc(16385),
        Buffer.from(JSON.stringify({ ...before.file, token: "bad" })),
      ]) {
        await upload(bad);
        await page.waitForSelector(".transfer [role=alert]:not(:empty)");
        assert.equal(await page.locator("dialog").count(), 0);
        assert.deepEqual(await persisted(), cleared);
      }
      await upload(bytes);
      await page
        .getByRole("dialog", { name: "Import settings" })
        .getByRole("button", { name: "Cancel", exact: true })
        .press("Enter");
      await page.waitForSelector("dialog", { state: "detached" });
      assert.deepEqual(await persisted(), cleared);
      await upload(bytes);
      await page.press(apply, "Enter");
      await page.waitForSelector("dialog", { state: "detached" });
      await page.reload();
      await page.waitForSelector(".transfer");
      assert.deepEqual(await persisted(), before);
      assert.deepEqual(errors, []);
    },
  );
