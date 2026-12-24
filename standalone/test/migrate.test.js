import { readFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { attachSelected, planMigration } from "../public/migrate.js";
import { launch, start, signup, synced } from "./support.js";
const board = { projects: ["Private"], types: ["Work"], order: [0], tasks: [] };
function row(id, details = {}, storage_state = "active") {
  const base = {
    id: "task_" + id,
    title: "Fix " + id,
    project: "Shop",
    priority: "high",
    type: "bug",
    status: "todo",
  };
  return {
    ...base,
    workspace_id: "local",
    storage_state,
    deleted_at: null,
    task_json: JSON.stringify({
      ...base,
      description: "Check title",
      ...details,
    }),
  };
}
const rows = [
  row(1, {
    blockedBy: ["task_2"],
    assignee: "legacy-owner",
    agent: "custom-launch-provider",
    comments: [{ author: "Sam", text: "Reproduced", timestamp: "2026-12-10" }],
    subtasks: [{ title: "Test", completed: true }],
    timeTracking: { totalSeconds: 121 },
    attachments: [
      {
        filename: "att_1_note.txt",
        originalName: "note.txt",
        size: 3,
        validationStatus: "valid",
        retentionStatus: "active",
        sha256: createHash("sha256").update("abc").digest("hex"),
      },
    ],
    attempt: { secret: "EXCLUDED" },
  }),
  row(2, {}, "backlog"),
  row(3, {}, "archived"),
  { ...row(4), deleted_at: "yesterday" },
];
const raw = JSON.stringify(rows);
test("conversion preserves source, records exceptions and rejects collisions or broken dependencies", () => {
  const { data, tasks, report } = planMigration(board, raw);
  assert.equal(board.tasks.length, 0);
  assert.equal(tasks.length, 3);
  assert.equal(report.length, 4);
  assert.deepEqual(report[0].backupFields, ["assignee", "agent", "attachments", "attempt"]);
  assert.ok(!JSON.stringify(data).includes("EXCLUDED"));
  assert.deepEqual(
    tasks.map((t) => t.bin),
    ["", "backlog", "archive"],
  );
  assert.equal(tasks[0].minutes, 2);
  assert.equal(tasks[0].links[0].target, tasks[1].id);
  assert.deepEqual(data.order, [0, 1]);
  assert.throws(() => planMigration(data, raw), /Already imported/);
  for (const input of [
    [row(1), row(1)],
    [rows[0]],
    [rows[0], row(2, { blockedBy: ["task_1"] })],
    [row(1), { ...row(2), workspace_id: "another" }],
    [{ ...row(1), title: "different" }],
  ])
    assert.throws(() => planMigration(board, JSON.stringify(input)));
});
for (const personal of [true, false])
  test(
    "6.4 migration preview, cancellation and reload " +
      (personal ? "personal" : "server"),
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage();
      page.setDefaultTimeout(4500);
      page.on("pageerror", (e) => console.error(e));
      if (personal) {
        await page.goto(host.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, host.url);
      const identity = () => page.evaluate(() => ({
        accounts: db.accounts.map(({id, role}) => [id, role]),
        people: db.people,
        defaultAgent: db.defaultAgent,
        theme: db.dark,
      }));
      const initial = await identity();
      async function preview() {
        await page.keyboard.press("Alt+p");
        await page.click(".migrate-start");
        await page.setInputFiles(".issue-import [name=file]", {
          name: "tasks.json",
          mimeType: "application/json",
          buffer: Buffer.from(raw),
        });
        await page.waitForFunction(
          () =>
            document.querySelector(".issue-import textarea").value.length > 0,
        );
        await page.setInputFiles(".issue-import [name=attachments]", {
          name: "att_1_note.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("abc"),
        });
        await page.click("#preview-import");
      }
      await preview();
      await page.waitForSelector("#apply-import:visible");
      assert.match(
        await page.innerText("#summary"),
        /1 of 1 attachments selected.*3 tasks/,
      );
      async function report(phase) {
        const download = page.waitForEvent("download");
        await page.click("#download-map");
        const raw = await readFile(await (await download).path(), "utf8");
        assert.doesNotMatch(raw, /Reproduced|EXCLUDED|YWJj/);
        const map = JSON.parse(raw);
        assert.equal(map.phase, phase);
        assert.equal(map.rows.length, 4);
        assert.equal(map.rows[0].attachments[0].disposition, "selected");
        assert.deepEqual(map.rows[0].dependencies, ["VK-2"]);
        assert.match(map.rows[3].disposition, /Deleted/);
        return map;
      }
      assert.equal(await page.isDisabled("#apply-import"), true);
      const before = await report("preview");
      assert.equal(before.committedRevision, null);
      await page.click("#cancel-import");
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
      await preview();
      await page.check("#backup-ready");
      if (personal) {
        // Fail after the task writes are staged but before IndexedDB commits.
        await page.evaluate(() => {
          const put = IDBObjectStore.prototype.put;
          IDBObjectStore.prototype.put = function(value, key) {
            const request = put.call(this, value, key);
            if (key === "personal" && value.shared?.tasks?.length === 3) {
              IDBObjectStore.prototype.put = put;
              this.transaction.abort();
            }
            return request;
          };
        });
      } else {
        // SQLite has committed, but the browser never sees the response.
        await page.route("**/api/save", async route => {
          const response = await route.fetch();
          assert.ok(response.ok());
          await route.abort();
        }, { times: 1 });
      }
      await page.click("#apply-import");
      await page.getByText("Save unconfirmed.", {exact:false}).waitFor();
      const uncertain = await report("unconfirmed");
      assert.equal(uncertain.committedRevision, null);
      const persisted = await page.evaluate(async () => (await api("state")).shared.tasks.length);
      assert.equal(persisted, personal ? 0 : 3);
      await page.getByRole("button", {name:"Retry", exact:true}).click();
      await page.waitForFunction(
        () =>
          document.querySelector("#cancel-import").textContent === "Done" ||
          document.querySelector(".issue-import [role=alert]").textContent,
      );
      assert.equal(await page.innerText(".issue-import [role=alert]"), "");
      const after = await report("committed");
      assert.equal(after.committedRevision, before.baseRevision + 1);
      assert.equal(after.rows[0].target, before.rows[0].target);
      await page.click("#cancel-import");
      await page.reload();
      await page.waitForSelector("header");
      await synced(page);
      const tasks = await page.evaluate(() => db.tasks);
      assert.equal(tasks.length, 3);
      assert.deepEqual(await identity(), initial);
      assert.ok(tasks.every(t => t.owner === -1 && t.reviewer === -1 && !t.watchers?.length && !t.executor));
      assert.doesNotMatch(JSON.stringify(tasks), /legacy-owner|custom-launch-provider/);
      assert.match(tasks[0].desc, /Reproduced/);
      assert.deepEqual(tasks[0].sources, [{ name: "note.txt", bytes: "YWJj" }]);
      assert.equal(tasks[0].legacyId, "task_1");
      assert.equal(tasks[0].links[0].target, 2);
      await preview();
      assert.match(
        await page.innerText(".issue-import [role=alert]"),
        /Already imported/,
      );
    },
  );
import { inspectBundle, tables } from "../migration-check.js";
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("format 3 rehearsal reads every exported table, rejects count drift and does not change files", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "vk64-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const root = join(folder, "data", "sqlite");
  mkdirSync(root, { recursive: true });
  const manifest = {
    formatVersion: 3,
    scope: { type: "workspace", workspaceId: "local" },
    tables: {},
  };
  for (const name of tables) {
    const items = name === "tasks" ? rows : [];
    manifest.tables[name] = items.length;
    writeFileSync(join(root, name + ".json"), JSON.stringify(items));
  }
  writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest));
  const result = inspectBundle(folder);
  assert.equal(Object.keys(result.inventory).length, 40);
  assert.equal(result.tasks, 3);
  assert.equal(
    result.inventory.tasks.records[3].disposition,
    "deleted, archive only",
  );
  assert.ok(result.inventory.tasks.records[0].taskFields.includes("attempt"));
  assert.ok(!JSON.stringify(result).includes("EXCLUDED"));
  assert.equal(result.workspaceExclusions.length, 6);
  assert.equal(result.attachmentMetadata, 1);
  assert.equal(result.filesVerified, false);
  assert.deepEqual(result, inspectBundle(folder));
  const roles = ["owner", "admin", "member", "reviewer", "read-only", "agent"];
  const memberships = roles.flatMap(role => ["active", "disabled"].map(status => ({
    workspace_id: "local", role, status, user_id: "legacy-" + role + "-" + status,
  })));
  const configs = ["custom-launch-provider", "custom-review-provider"].map(key => ({
    key, document_json: JSON.stringify({ provider: key, enabled: true }),
  }));
  manifest.scope = { type: "database" };
  const fixtures = { workspace_memberships: memberships, app_config_documents: configs };
  for (const [name, values] of Object.entries(fixtures)) {
    manifest.tables[name] = values.length;
    writeFileSync(join(root, name + ".json"), JSON.stringify(values));
  }
  writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest));
  const full = inspectBundle(folder);
  assert.doesNotMatch(JSON.stringify(full), /legacy-owner|custom-launch-provider|custom-review-provider/);
  for (const [name, values] of Object.entries(fixtures)) {
    const inventory = full.inventory[name];
    assert.equal(inventory.records.length, values.length);
    assert.ok(inventory.records.every(r => r.disposition === "archive and reconcile"));
    assert.equal(inventory.sha256, createHash("sha256").update(JSON.stringify(values)).digest("hex"));
    assert.deepEqual(JSON.parse(readFileSync(join(root, name + ".json"), "utf8")), values);
  }
  writeFileSync(join(root, "work_product_versions.json"), "[{}]");
  assert.throws(() => inspectBundle(folder), /count mismatch/);
});

test("attachment preview rejects unsafe or ambiguous selections without partial copies", async () => {
  const file = new File(["abc"], "att_1_note.txt");
  for (const patch of [
    { sha256: null },
    { validationStatus: "quarantined" },
    { retentionStatus: "deleted" },
    { originalName: "../note" },
  ]) {
    const plan = planMigration(board, raw);
    Object.assign(plan.attachments[0].metadata, patch);
    await assert.rejects(attachSelected(plan, [file]));
  }
  const plan = planMigration(board, raw);
  await assert.rejects(
    attachSelected(plan, [new File(["bad"], file.name)]),
    /checksum/,
  );
  await assert.rejects(attachSelected(plan, [file, file]));
  assert.equal(plan.tasks[0].sources, undefined);
  const big = new File([new Uint8Array(262145)], file.name);
  plan.attachments[0].metadata.size = big.size;
  await assert.rejects(attachSelected(plan, [big]));
  plan.attachments.push(plan.attachments[0]);
  await assert.rejects(attachSelected(plan, [file]), /Ambiguous/);
  await attachSelected(plan, []);
  assert.equal(plan.tasks[0].sources, undefined);
});

test("oversized linked projects stay together and import only with enough capacity", async (t) => {
  const a = row(10, {
    description: "é".repeat(4200000),
    blockedBy: ["task_11"],
  });
  const b = row(11, { project: "API" });
  b.project = "API";
  const buffer = Buffer.from(JSON.stringify([a, b]));
  const browser = await launch();
  t.after(() => browser.close());
  for (const size of [8, 12]) {
    const host = await start(
      size === 8 ? {} : { VERITAS_SAVE_MIB: String(size) },
    );
    t.after(() => host.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await signup(page, host.url);
    await page.keyboard.press("Alt+p");
    await page.click(".migrate-start");
    await page.setInputFiles(".issue-import [name=file]", {
      name: "tasks.json",
      mimeType: "application/json",
      buffer,
    });
    await page.waitForFunction(
      () => document.querySelector(".issue-import textarea").value.length > 0,
    );
    await page.click("#preview-import");
    await page.waitForSelector("#download-map:visible");
    assert.equal(await page.isVisible("#apply-import"), size > 8);
    if (size === 8) {
      assert.match(
        await page.innerText(".issue-import [role=alert]"),
        /Over the save limit/,
      );
      assert.equal(
        await page.evaluate(
          async () => (await api("state")).shared.tasks.length,
        ),
        0,
      );
    } else {
      await page.check("#backup-ready");
      await page.click("#apply-import");
      await page
        .locator("#cancel-import")
        .filter({ hasText: "Done" })
        .waitFor();
      await page.reload();
      await page.waitForSelector("header");
      await synced(page);
      const result = await page.evaluate(() =>
        db.tasks.map((t) => [t.p, t.links?.[0]?.target ?? null, t.desc.length]),
      );
      assert.equal(result.length, 2);
      assert.notEqual(result[0][0], result[1][0]);
      assert.equal(result[0][1], 2);
      assert.ok(result[0][2] > 4200000);
    }
    await page.context().close();
  }
});
