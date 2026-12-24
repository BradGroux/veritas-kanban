// Local read-only rehearsal. Never import raw rows into the shared board.
import { readFileSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { planMigration, capacity } from "./public/migrate.js";
import { pathToFileURL } from "node:url";
export const tables = [
  "workspaces",
  "users",
  "workspace_memberships",
  "workspace_invitations",
  "app_config_documents",
  "tasks",
  "task_attachments",
  "task_deliverables",
  "managed_list_items",
  "task_templates",
  "prompt_templates",
  "prompt_versions",
  "prompt_usage",
  "activity_events",
  "status_history",
  "telemetry_events",
  "decision_records",
  "governance_decision_traces",
  "feedback_records",
  "scoring_profiles",
  "scoring_evaluations",
  "drift_alerts",
  "drift_baselines",
  "audit_entries",
  "agent_policies",
  "tool_policies",
  "workflow_definitions",
  "workflow_acls",
  "workflow_audit_events",
  "workflow_runs",
  "chat_sessions",
  "chat_messages",
  "squad_messages",
  "notifications",
  "thread_subscriptions",
  "scheduled_deliverables",
  "scheduled_deliverable_runs",
  "work_products",
  "work_product_versions",
  "work_product_artifacts",
];
export function openBundle(dir) {
  const read = (path) => {
    if (!lstatSync(path).isFile())
      throw Error("Use regular files in an isolated backup.");
    const bytes = readFileSync(path);
    let rows;
    try {
      rows = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
    } catch {
      throw Error("Invalid UTF-8 JSON in backup.");
    }
    return { rows, sha256: createHash("sha256").update(bytes).digest("hex") };
  };
  const root = join(dir, "data", "sqlite");
  if (![dir, join(dir, "data"), root].every((d) => lstatSync(d).isDirectory()))
    throw Error("Use an unlinked backup directory.");
  const { rows: manifest } = read(join(dir, "manifest.json"));
  if (
    manifest.formatVersion !== 3 ||
    !["database", "workspace"].includes(manifest.scope?.type) ||
    Object.keys(manifest.tables).length !== tables.length ||
    readdirSync(root).filter((f) => f.endsWith(".json")).length !==
      tables.length
  )
    throw Error("Expected a complete 6.4 format 3 export.");
  function readTable(name) {
    if (!tables.includes(name)) throw Error("Unknown export table.");
    const data = read(join(root, name + ".json"));
    if (!Array.isArray(data.rows) || data.rows.length !== manifest.tables[name])
      throw Error("Row count mismatch for " + name);
    return data;
  }
  return { manifest, readTable };
}
export function inspectBundle(dir) {
  const { manifest, readTable } = openBundle(dir);
  const inventory = {};
  let plan;
  for (const name of tables) {
    const { rows, sha256 } = readTable(name);
    const records = rows.map((row, index) => {
      if (!row || typeof row !== "object" || Array.isArray(row))
        throw Error("Invalid record in " + name);
      if (
        manifest.scope.type === "workspace" &&
        ((Object.hasOwn(row, "workspace_id") &&
          row.workspace_id !== manifest.scope.workspaceId) ||
          (name === "workspaces" && row.id !== manifest.scope.workspaceId))
      )
        throw Error("Workspace mismatch in " + name);
      const entry = {
        index,
        fields: Object.keys(row),
        disposition: "archive and reconcile",
      };
      if (name === "tasks") {
        const task = JSON.parse(row.task_json);
        entry.source = row.id;
        entry.disposition =
          row.deleted_at != null ? "deleted, archive only" : "see task mapping";
        entry.taskFields = Object.keys(task);
      }
      return entry;
    });
    inventory[name] = { rows: rows.length, sha256, records };
    if (name === "tasks" && rows.length) {
      plan = planMigration(
        { projects: [], types: [], tasks: [] },
        JSON.stringify(rows),
      );
      if (
        manifest.scope.type === "workspace" &&
        manifest.scope.workspaceId !== plan.workspace
      )
        throw Error("Workspace mismatch.");
    }
  }
  return {
    inventory,
    estimatedEmptyBoardSave: plan
      ? capacity({ ...plan, revision: 1, version: 0 }, "You", 8388608)
      : null,
    workspaceExclusions:
      manifest.scope.type === "workspace"
        ? [
            "app_config_documents",
            "managed_list_items",
            "task_templates",
            "prompt_templates",
            "prompt_versions",
            "prompt_usage",
          ]
        : [],
    attachmentMetadata: plan?.attachments.length ?? 0,
    attachmentRows: inventory.task_attachments.rows,
    filesVerified: false,
    workspace: plan?.workspace,
    projects: plan?.projects ?? 0,
    tasks: plan?.tasks.length ?? 0,
    report: plan?.report ?? [],
  };
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    if (process.argv.length !== 3)
      throw Error("Usage: node migration-check.js BACKUP_DIRECTORY");
    console.log(JSON.stringify(inspectBundle(process.argv[2]), null, 2));
  } catch (e) {
    console.error(e.code ? "Could not read the complete backup." : e.message);
    process.exitCode = 1;
  }
}
