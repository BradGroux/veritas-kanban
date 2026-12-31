import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { launch, start, synced } from "./support.js";
import { readBackup } from "../public/personal-backup.js";
test("backup warns about and preserves an autosaved task draft before creation", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  await page.goto(host.url + "/?personal");
  await page.waitForSelector("header");
  await synced(page);
  await page.keyboard.press("n");
  await page.fill(".screen [name=title]", "Unsubmitted task title");
  await synced(page);
  // Keep the editor open and download from a second tab on the same board.
  const settings = await context.newPage();
  settings.setDefaultTimeout(6500);
  await settings.goto(host.url + "/?personal");
  await settings.waitForSelector("header");
  await synced(settings);
  await settings.getByRole("button", { name: "Settings", exact: true }).click();
  await settings.getByRole("button", { name: "Backups", exact: true }).click();
  await settings.waitForSelector("vk-backup input");
  assert.match(await settings.locator("vk-backup").innerText(), /task draft/);
  const download = settings.waitForEvent("download");
  await settings.getByRole("button", { name: "Download personal backup" }).click();
  const file = await readFile(await (await download).path());
  const { state } = JSON.parse(file);
  assert.equal(state.shared.tasks.length, 0);
  assert.equal(state.shared.taskDraft.title, "Unsubmitted task title");
});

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
  const summary = p.locator("vk-backup [role=status]");
  assert.match(await summary.innerText(), /1 task · \d+ history entries · 0 recordings\./);
  await p.evaluate(() => {
    window.veritasBuild = { channel: "direct", number: 20 };
  });
  await p.setInputFiles("vk-backup input", file);
  await p.waitForSelector("vk-backup [role=status]:has-text('already has saved data')");
  assert.doesNotMatch(await summary.innerText(), /browser profile/);
  assert.equal(await p.locator("vk-backup button.primary").isVisible(), false);
  const dest = await fresh();
  await settings(dest);
  await dest.context().setOffline(true);
  await dest.evaluate(() => go("settings", 6));
  await dest.click("[data-history] summary");
  assert.match(await dest.innerText("[data-history]"), /Upgrading from 6.4/);
  await dest.getByRole("button", { name: "Personal", exact: true }).click();
  await dest.getByRole("button", { name: "Backups", exact: true }).click();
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

test("Personal backups reject incomplete tasks even with a matching checksum", async () => {
  const { makeBackup } = await import("../public/personal-backup.js");
  const task = {
    id: 1, p: 0, type: 0, title: "Launch", s: 0,
    sources: [{name: "price.txt", bytes: "NDg="}],
    events: [[0, "Check pricing", "2026-12-28T12:00:00Z", "comment"]],
    checks: [["Confirm date", false], ["Write copy", true, "Editor"]],
    owner: -1, reviewer: -1, minutes: 0, bin: "", date: "",
  };
  const state = {
    personal: true, slot: 0, workspace: "local", revision: 2, version: 0,
    accounts: [{ id: "owner", name: "You", role: "owner" }],
    shared: {
      projects: ["Launch"], types: ["Content"], tasks: [task],
      templates: [], views: [], alerts: [], messages: [],
    },
    journal: [], invites: [], engines: [],
  };
  const file = (backup) => new Blob([JSON.stringify(backup)]);
  const { sha256, ...data } = await makeBackup(state);
  assert.deepEqual((await readBackup(file({ ...data, sha256 }))).state, state);
  async function rejectBoard(changes) {
    const invalid = { ...state, shared: { ...state.shared, ...changes } };
    await assert.rejects(makeBackup(invalid), /Invalid personal backup/);
    const altered = { ...data, state: invalid };
    const bytes = new TextEncoder().encode(JSON.stringify(altered));
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
    await assert.rejects(readBackup(file({ ...altered, sha256: hash })), /Invalid personal backup/);
  }
  for (const change of [
    { checks: undefined }, { checks: [null] }, { checks: [["Review", "false"]] },
    { type: 1 }, { s: 4 }, { events: undefined }, { events: [null] },
    { events: [[]] }, { sources: [null] }, { sources: {} },
    { checks: [["Review", true, {}]] }, { sources: [{ name: "x", bytes: "%" }] },
  ]) {
    await rejectBoard({ tasks: [{ ...task, ...change }] });
  }
  const defaults = {
    taskTitle: "Check terms", projectId: -1, kind: 0, assignee: 0,
    reviewBy: -1, description: "Compare prices", days: "2",
  };
  const template = ["Review", "Check pricing", defaults];
  const action = { name: "Read terms", usage: "Check the current offer" };
  const original = { name: "Review", steps: ["Read terms"], tools: [0] };
  const sop = { ...original, allowed: [action], history: [original], version: 2 };
  const content = {
    name: "review-terms", summary: "Check terms", body: "Read the current offer",
    examples: "", tests: "", references: [],
  };
  const reference = { ...content, kind: "Reference", id: crypto.randomUUID(), sops: [0] };
  const skill = {
    ...content, kind: "Skill", id: crypto.randomUUID(), sops: [],
    references: [reference.id], versions: [{ ...content, at: Date.now() }],
  };
  const library = {
    templates: [template.slice(0, 2), template], checklistDrafts: [template],
    templateArchive: [template], actions: [action], removedActions: [0],
    sops: [sop], procedureDrafts: [{ ...original, base: { index: 0, version: 2 } }],
    resources: [reference, skill],
    resourceArchive: [{ item: { ...reference, id: crypto.randomUUID() }, links: [skill.id] }],
    tasks: [{ ...task, procedure: { ...original, allowed: [action] } }],
  };
  const saved = { ...state, shared: { ...state.shared, ...library } };
  assert.deepEqual((await readBackup(file(await makeBackup(saved)))).state, saved);
  for (const change of [
    { templates: [null] }, { templates: [["Review", "Check", null]] },
    { templateArchive: [["Review"]] }, { checklistDrafts: [false] },
    { actions: [null] }, { removedActions: [1] },
    { sops: [{ ...sop, history: [null] }] }, { sops: [{ ...sop, steps: [1] }] },
    { procedureDrafts: [{ ...original, base: {} }] },
    { resources: [null] }, { resources: [{ ...skill, versions: [null] }] },
    { resources: [{ ...skill, references: [""] }] },
    { resources: [{ ...reference, sops: ["0"] }] },
    { resourceArchive: [{ item: reference, links: [null] }] },
    { resourceArchive: [{ item: null, links: [] }] },
    { tasks: [{ ...task, procedure: { ...original, allowed: [null] } }] },
  ]) await rejectBoard({ ...library, ...change });
});

test("Personal and System expose full backup and restore without a settings search", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const width of [320, 1180]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(5000);
    await page.goto(host.url + "/?personal");
    await page.waitForSelector("header");
    await synced(page);
    const sidebar = async (action) => {
      if (width <= 1000) await page.click("header [data-a=menu]");
      await page.click(`aside [data-a="${action}"]`);
    };
    const button = (name) => page.getByRole("button", { name, exact: true });
    for (const dark of [false, true]) {
      if (await page.evaluate(() => db.dark) !== dark) {
        await sidebar("theme");
        await synced(page);
      }
      await sidebar("go:settings");
      for (const entry of ["Backups", "System"]) {
        await button("Personal").click();
        const box = await button("Backups").boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width);
        await button(entry).click();
        await button("Download personal backup").waitFor();
        assert.equal(await page.locator("vk-backup input").count(), 1);
        assert.equal(await page.locator("#settings-search").count(), 0);
        assert.match(await page.locator("main").innerText(), /partial export/);
      }
    }
    await page.close();
  }
});
