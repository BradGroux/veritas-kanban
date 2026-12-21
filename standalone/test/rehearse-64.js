// Explicit integration fixture. Requires the tagged 6.4 source in local Git history.
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { inspectBundle, tables } from "../migration-check.js";
const revision = "206b89fa5ca35675a117c2de03b879c5774bd080";
const source = (file) =>
  execFileSync(
    "git",
    ["show", revision + ":server/src/storage/sqlite/" + file],
    { encoding: "utf8" },
  );
const db = new DatabaseSync(":memory:");
db.exec(
  source("database.ts").match(
    /CREATE TABLE IF NOT EXISTS schema_migrations [\s\S]*?;/,
  )[0],
);
const migrations = [
  ...source("migrations.ts").matchAll(/up: \x60([\s\S]*?)\x60/g),
];
assert.equal(migrations.length, 36);
for (const [, query] of migrations) db.exec(query);
const add = db.prepare(
  "INSERT INTO tasks(id,storage_state,title,description,type,status,priority,project,task_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
);
const date = "2026-01-01T00:00:00Z";
for (const state of ["active", "archived", "backlog"]) {
  const task = {
    id: "task_" + state,
    title: "Review " + state,
    description: "Exercise the tagged schema",
    type: "bug",
    status: "todo",
    priority: "high",
    project: "Shop",
  };
  add.run(
    task.id,
    state,
    task.title,
    task.description,
    task.type,
    task.status,
    task.priority,
    task.project,
    JSON.stringify(task),
    date,
    date,
  );
}
assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
db.exec("PRAGMA query_only=ON");
const dir = mkdtempSync(join(tmpdir(), "veritas64-"));
try {
  const root = join(dir, "data", "sqlite");
  mkdirSync(root, { recursive: true });
  const manifest = {
    formatVersion: 3,
    scope: { type: "workspace", workspaceId: "local" },
    tables: {},
  };
  const excluded = [];
  for (const name of tables) {
    const scoped = db
      .prepare("PRAGMA table_info(" + name + ")")
      .all()
      .some((c) => c.name === "workspace_id");
    const global = !scoped && !["workspaces", "users"].includes(name);
    if (global) excluded.push(name);
    const condition =
      name === "users"
        ? "id IN (SELECT user_id FROM workspace_memberships WHERE workspace_id='local')"
        : name === "workspaces"
          ? "id='local'"
          : scoped
            ? "workspace_id='local'"
            : "1=0";
    const exported = db
      .prepare("SELECT * FROM " + name + " WHERE " + condition)
      .all();
    manifest.tables[name] = exported.length;
    writeFileSync(join(root, name + ".json"), JSON.stringify(exported));
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  const result = inspectBundle(dir);
  assert.deepEqual(result.workspaceExclusions, excluded);
  assert.equal(result.tasks, 3);
  assert.equal(result.projects, 1);
  assert.equal(result.report.length, 3);
  assert.deepEqual(result, inspectBundle(dir));
  assert.equal(
    db.prepare("PRAGMA integrity_check").get().integrity_check,
    "ok",
  );
  console.log(
    "Rehearsed 36 schema migrations, 40 export arrays and three task states.",
  );
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
