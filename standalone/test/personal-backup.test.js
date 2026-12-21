import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { launch, start, synced } from "./support.js";
import { readBackup } from "../public/personal-backup.js";
test("personal backup restores saved work offline, preserves history and protects other tabs", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const errors = [];
  async function fresh() {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(host.url + "/?personal");
    await page.waitForSelector("header");
    await synced(page);
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
    );
    return page;
  }
  async function settings(p) {
    await p.evaluate(() => visitSettings("maintenance", ""));
    await p.waitForSelector("vk-backup input");
  }
  const p = await fresh();
  await p.keyboard.press("n");
  await p.fill(".screen [name=title]", "Review orders API");
  await p.click(".screen button.primary");
  await synced(p);
  await p.evaluate(() => {
    db.tasks[0].sources = [{ name: "result.txt", bytes: "YWJj" }];
    db.templates.push(["Regression", "Check pagination"]);
    db.chats = [
      {
        id: crypto.randomUUID(),
        project: 0,
        title: "Review",
        messages: [
          {
            role: "user",
            author: "You",
            body: "Check the pagination",
            time: now(),
          },
        ],
      },
    ];
    db.highlight = 3;
    db.draft = "Private draft";
    db.tasks[0].desc = "Verified";
    save();
  });
  await synced(p);
  await settings(p);
  const download = p.waitForEvent("download");
  await p.click("vk-backup button.border");
  const buffer = await readFile(await (await download).path());
  const file = { name: "backup.json", mimeType: "application/json", buffer };
  const backup = JSON.parse(buffer);
  assert.ok(backup.state.journal.length >= 2);
  const damaged = JSON.parse(buffer);
  damaged.state.shared.tasks[0].title = "changed";
  await assert.rejects(
    readBackup(new Blob([JSON.stringify(damaged)])),
    /Invalid personal/,
  );
  await assert.rejects(
    readBackup(new Blob(['{"manifest":{"format":"veritas-personal-copy"}}'])),
    /partial/,
  );
  await p.setInputFiles("vk-backup input", file);
  await p.waitForSelector(
    "vk-backup [role=status]:has-text('Use a new browser')",
  );
  await p.waitForSelector("vk-storage-status:has-text('Last checked backup')");
  const dest = await fresh();
  await settings(dest);
  await dest.context().setOffline(true);
  await dest.evaluate(() => go("settings", 6));
  await dest.click("[data-history] summary");
  assert.match(await dest.innerText("[data-history]"), /Upgrading from 6.4/);
  await settings(dest);
  await dest.setInputFiles("vk-backup input", file);
  await dest.waitForSelector("vk-backup button.primary:visible");
  await Promise.all([
    dest.waitForEvent("load"),
    dest.click("vk-backup button.primary"),
  ]);
  await dest.waitForSelector("header");
  await synced(dest);
  const restored = await dest.evaluate(
    async () => await browserBoard.backup(session),
  );
  await settings(dest);
  await dest.waitForSelector("vk-storage-status:has-text('Restored on')");
  assert.notEqual(restored.state.workspace, backup.state.workspace);
  for (const key of ["shared", "prefs", "accounts", "journal"])
    assert.deepEqual(restored.state[key], backup.state[key]);
  await assert.rejects(
    dest.evaluate(async (file) => {
      const plan = await browserBoard.preview(new Blob([file]), session);
      await plan.restore();
    }, buffer.toString()),
    /fresh personal/,
  );
  const other = await fresh();
  await assert.rejects(
    other.evaluate(async (file) => {
      const plan = await browserBoard.preview(new Blob([file]), session);
      db.draft = "Other edit";
      save();
      await savingDone;
      await plan.restore();
    }, buffer.toString()),
    /board changed/,
  );
  assert.equal(
    await other.evaluate(async () => (await api("state")).shared.draft),
    "Other edit",
  );
  assert.deepEqual(errors, []);
});
