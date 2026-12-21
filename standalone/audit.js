import { z } from "zod";
import { isDeepStrictEqual as equal } from "node:util";
import { fields } from "./public/history.js";

// Only shared changes belong here. Private drafts, preferences and chats stay private.
const groups = {
  projects: ["projects", "projectInfo", "archived", "swatches", "demoIds"],
  taskTypes: ["types"],
  taskOrder: ["order"],
  templates: ["templates"],
  procedures: ["sops"],
  actions: ["actions", "removedActions"],
  goals: ["goalEvents"],
  helpers: ["helperProfiles"],
  discussion: ["messages"],
};
export const workspaceEvents = [
  ...Object.keys(groups),
  "workspaceCreated",
  "profile",
  "recurrence",
  "addSkill",
  "editSkill",
  "removeSkill",
  "addReference",
  "editReference",
  "removeReference",
];
export function recordWorkspace(audit, actor, old, next, profileChanged) {
  if (profileChanged) audit(actor, "profile", actor);
  if (!old) return audit(actor, "workspaceCreated");
  for (const [action, keys] of Object.entries(groups))
    if (keys.some((key) => !equal(old[key], next[key]))) audit(actor, action);
  const before = new Map(old.resources?.map((r) => [r.id, r]));
  for (const item of next.resources ?? []) {
    const previous = before.get(item.id);
    if (!equal(previous, item))
      audit(actor, (previous ? "edit" : "add") + item.kind, item.id);
    before.delete(item.id);
  }
  for (const item of before.values())
    audit(actor, "remove" + item.kind, item.id);
}

const query = z.strictObject({
  category: z
    .enum(["", "access", "workspace", "tasks", "messages"])
    .default(""),
  actor: z
    .union([
      z.literal(""),
      z.uuid(),
      z.literal("operator"),
      z.literal("anonymous"),
    ])
    .default(""),
  before: z
    .strictObject({ at: z.int().nonnegative(), key: z.string().max(64) })
    .nullish(),
});

// Audit IDs survive delivery from the pending queue. Use a source prefix to
// disambiguate simultaneous events across independently numbered tables.
export function auditPage(sql, workspace, input) {
  const { category, actor, before } = query.parse(input);
  const rows = sql
    .prepare(
      `
    WITH receipts AS (
      SELECT * FROM audit WHERE workspace=$workspace
      UNION ALL SELECT * FROM pending_audit WHERE workspace=$workspace
    ), events AS (
      SELECT at,'a'||id AS key,actor,action,target,
      CASE WHEN action IN (SELECT value FROM json_each($events)) THEN 'workspace' ELSE 'access' END AS category,
      NULL AS revision,NULL AS origin,NULL AS project,NULL AS seq FROM receipts
      UNION ALL
      SELECT at,printf('t%020d',seq),actor,CASE WHEN created THEN 'created' ELSE 'edited' END,
      task,'tasks',revision,origin,NULL,seq FROM journal
      UNION ALL
      SELECT at,printf('m%020d',seq),actor,'posted',task,'messages',NULL,NULL,project,NULL FROM room_messages
    )
    SELECT * FROM events WHERE ($actor='' OR actor=$actor)
      AND ($category='' OR category=$category)
      AND ($at IS NULL OR (at,key)<($at,$key))
    ORDER BY at DESC,key DESC LIMIT 26
  `,
    )
    .all({
      workspace,
      events: JSON.stringify(workspaceEvents),
      actor,
      category,
      at: before?.at ?? null,
      key: before?.key ?? null,
    });
  const delta = sql.prepare("SELECT delta FROM journal WHERE seq=?");
  const items = rows.slice(0, 25).map(({ seq, ...row }) => {
    if (seq != null)
      row.fields = Object.keys(JSON.parse(delta.get(seq).delta)).filter((key) =>
        Object.hasOwn(fields, key),
      );
    return row;
  });
  const last = items.at(-1);
  return {
    items,
    before: rows.length > 25 ? { at: last.at, key: last.key } : null,
  };
}
