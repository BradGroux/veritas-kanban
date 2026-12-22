// Explicit rehearsal using the installed Mac app or a pinned container with fictional data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectBundle, tables } from "../migration-check.js";
import { start, launch, synced, signup } from "./support.js";
import { test } from "node:test";
const image = process.env.VERITAS_TEST_64_IMAGE;
test(`${image ? "Container" : "Installed"} 6.4 export, rollback and 7.0 personal and team imports`, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "veritas-upgrade-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fixture = async (base) => {
    const { SqliteDatabase } = await import(
      base + "/storage/sqlite/database.js"
    );
    const { SqliteTaskRepository } = await import(
      base + "/storage/sqlite/task-repository.js"
    );
    const { SqlitePortabilityService } = await import(
      base + "/services/sqlite-portability-service.js"
    );
    const sqlitePath = process.cwd() + "/fiction.sqlite";
    const db = new SqliteDatabase({ databasePath: sqlitePath });
    db.open();
    const repo = new SqliteTaskRepository(db);
    const date = "2026-01-01T00:00:00Z";
    for (const [id, title, project] of [
      ["task_article", "Check accessibility", "Editorial"],
      ["task_api", "Verify pagination", "Software"],
      ["task_web", "Test infinite scroll", "Software"],
      ["task_old", "Review outline", "Editorial"],
    ]) {
      await repo.create({
        id,
        title,
        project,
        status: "todo",
        type: "task",
        priority: "medium",
        created: date,
        updated: date,
        description: "Fictional upgrade check",
        ...(id === "task_web" ? { blockedBy: ["task_api"] } : {}),
      });
    }
    await repo.archive("task_old");
    await repo.moveToBacklog("task_api");
    db.close();
    const service = new SqlitePortabilityService();
    await service.exportSqliteBackup({
      sqlitePath,
      outputDir: "scope",
      workspaceId: "local",
    });
    await service.exportSqliteBackup({ sqlitePath, outputDir: "full" });
    await service.importSqliteBackup({
      bundleDir: "full",
      sqlitePath: process.cwd() + "/restore.sqlite",
    });
    await service.exportSqliteBackup({
      sqlitePath: process.cwd() + "/restore.sqlite",
      outputDir: "restored",
    });
  };
  if (image) {
    // A new anonymous volume supplies WAL-compatible storage. Never attach a user volume.
    assert.match(image, /^sha256:[0-9a-f]{64}$/);
    const docker = (...args) =>
      execFileSync("docker", args, { encoding: "utf8", timeout: 60000 }).trim();
    const id = docker(
      "create",
      "--network=none",
      "-v",
      "/app/data",
      "-w",
      "/app/data",
      "-e",
      "HOME=/app/data",
      "-e",
      "VERITAS_DATA_DIR=/app/data",
      "-e",
      "NODE_ENV=test",
      image,
      "node",
      "--input-type=module",
      "-e",
      "await (" + fixture.toString() + ")('file:///app/server/dist')",
    );
    t.after(() => docker("rm", "-fv", id));
    docker("start", "-a", id);
    assert.equal(docker("inspect", "--format", "{{.State.ExitCode}}", id), "0");
    for (const dir of ["scope", "full", "restored"])
      docker("cp", id + ":/app/data/" + dir, join(root, dir));
  } else {
    const app = execFileSync(
      "swift",
      [
        "-e",
        'import AppKit; print(NSWorkspace.shared.urlForApplication(withBundleIdentifier:"io.digitalmeld.veritas-kanban")?.path ?? "")',
      ],
      { encoding: "utf8" },
    ).trim();
    assert.ok(
      app.endsWith(".app"),
      "Install the 6.4.0 Mac app before running this explicit rehearsal.",
    );
    assert.equal(
      execFileSync(
        "plutil",
        [
          "-extract",
          "CFBundleShortVersionString",
          "raw",
          join(app, "Contents/Info.plist"),
        ],
        { encoding: "utf8" },
      ).trim(),
      "6.4.0",
    );
    const dist = pathToFileURL(
      join(app, "Contents/Resources/server/dist"),
    ).href;
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "await (" + fixture.toString() + ")(" + JSON.stringify(dist) + ")",
      ],
      {
        cwd: root,
        env: {
          HOME: root,
          TMPDIR: root,
          DATA_DIR: root,
          VERITAS_DATA_DIR: root,
          NODE_ENV: "test",
        },
        timeout: 30000,
      },
    );
  }
  const scoped = inspectBundle(join(root, "scope"));
  assert.equal(scoped.tasks, 4);
  for (const item of Object.values(scoped.inventory)) {
    assert.equal(item.rows, item.records.length);
    assert.ok(
      item.records.every(
        (r, i) => r.index === i && r.fields.length && r.disposition,
      ),
    );
  }
  const rows = (folder, table) =>
    JSON.parse(
      readFileSync(join(root, folder, "data/sqlite", table + ".json")),
    );
  for (const table of tables)
    assert.deepEqual(rows("full", table), rows("restored", table), table);
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const personal of [true, false]) {
    const p = await browser.newPage();
    p.setDefaultTimeout(6000);
    if (personal) {
      await p.goto(host.url + "/?personal");
      await p.waitForSelector("header");
      await synced(p);
      await p.waitForFunction(
        () => navigator.serviceWorker.controller !== null,
      );
      await p.context().setOffline(true);
    } else await signup(p, host.url);
    await p.keyboard.press("Alt+p");
    await p.click(".migrate-start");
    await p.setInputFiles(
      ".issue-import [name=file]",
      join(root, "scope/data/sqlite/tasks.json"),
    );
    await p.waitForFunction(
      () => document.querySelector(".issue-import textarea").value.length > 0,
    );
    await p.click("#preview-import");
    await p.check("#backup-ready");
    await p.click("#apply-import");
    await p.locator("#cancel-import").filter({ hasText: "Done" }).waitFor();
    await p.reload();
    await p.waitForSelector("header");
    await synced(p);
    const tasks = await p.evaluate(() => db.tasks);
    assert.equal(tasks.length, 4);
    for (const row of rows("scope", "tasks")) {
      const task = tasks.find((t) => t.legacyId === row.id);
      assert.equal(task.title, row.title);
      assert.equal(
        task.bin,
        { active: "", backlog: "backlog", archived: "archive" }[
          row.storage_state
        ],
      );
    }
    assert.equal(
      tasks.find((t) => t.legacyId === "task_web").links[0].target,
      tasks.find((t) => t.legacyId === "task_api").id,
    );
    await p.context().close();
  }
});
