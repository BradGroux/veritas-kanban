import { notifyTasks } from "./notifications.js";
import { z } from "zod";

const number = z.int().nonnegative(),
  project = z.int().min(-1);
export const roomMessage = z.strictObject({
  seq: number.positive(),
  actor: z.uuid(),
  request: z.uuid(),
  project,
  task: number.nullable(),
  body: z.string().min(1).max(10000),
  at: number,
});
export const roomRead = z.strictObject({
  task: number.optional(),
  actor: z.uuid(),
  project,
  seq: number.positive(),
});

export function migrateRooms(sql) {
  sql.exec(`CREATE TABLE room_messages(
 seq INTEGER PRIMARY KEY, actor TEXT NOT NULL REFERENCES users(id), request TEXT NOT NULL,
 project INTEGER NOT NULL, task INTEGER, body TEXT NOT NULL, at INTEGER NOT NULL,
 UNIQUE(actor,request));
 CREATE INDEX room_order ON room_messages(project,seq);
 CREATE TABLE room_reads(actor TEXT NOT NULL REFERENCES users(id),project INTEGER NOT NULL,seq INTEGER NOT NULL REFERENCES room_messages(seq),PRIMARY KEY(actor,project));
 PRAGMA user_version=4;`);
}
export function restoreRooms(sql, payload) {
  const message = sql.prepare(
    "INSERT INTO room_messages VALUES(?,?,?,?,?,?,?)",
  );
  for (const row of payload.roomMessages ?? [])
    message.run(
      row.seq,
      row.actor,
      row.request,
      row.project,
      row.task,
      row.body,
      row.at,
    );
  const read = sql.prepare("INSERT INTO room_reads VALUES(?,?,?,?)");
  for (const row of payload.roomReads ?? [])
    read.run(row.actor, row.project, row.seq, row.task ?? -1);
}
export function rooms(sql, workspace, transaction, clock, check) {
  const input = z.discriminatedUnion("action", [
    z.strictObject({
      workspace: z.literal(workspace),
      action: z.literal("summary"),
    }),
    z.strictObject({
      workspace: z.literal(workspace),
      project,
      action: z.literal("list"),
      task: number.nullish(),
      before: number.positive().optional(),
    }),
    z.strictObject({
      workspace: z.literal(workspace),
      project,
      action: z.literal("read"),
      task: number.nullish(),
      seq: number.positive(),
    }),
    z.strictObject({
      workspace: z.literal(workspace),
      project,
      action: z.literal("send"),
      request: z.uuid(),
      task: number.nullable(),
      body: z.string().trim().min(1).max(10000),
    }),
  ]);
  const last = sql.prepare(
    "SELECT coalesce(max(seq),0) AS seq FROM room_messages",
  );
  // A board read covers all visible messages. A task read only advances that thread.
  const counts =
    sql.prepare(`SELECT m.project,m.task,count(*) AS n FROM room_messages m
 LEFT JOIN room_reads r ON m.project=r.project AND r.actor=? AND r.task=-1
 LEFT JOIN room_reads t ON m.project=t.project AND t.actor=? AND t.task=m.task
 WHERE m.actor<>? AND m.seq>max(coalesce(r.seq,0),coalesce(t.seq,0)) GROUP BY m.project,m.task`);
  const firstUnread = sql.prepare(`SELECT min(m.seq) AS first FROM room_messages m
 LEFT JOIN room_reads r ON m.project=r.project AND r.actor=? AND r.task=-1
 LEFT JOIN room_reads t ON m.project=t.project AND t.actor=? AND t.task=m.task
 WHERE m.project=? AND m.task=? AND m.actor<>?
 AND m.seq>max(coalesce(r.seq,0),coalesce(t.seq,0))`);
  const active = (data, p) =>
    p === -1 || (!!data?.projects[p] && !data.archived?.includes(p));
  function summary(actor, data) {
    const unread = {},
      threads = {};
    const visible = new Map(
      (data?.tasks || [])
        .filter((t) => t.bin !== "archive")
        .map((t) => [t.id, t.p]),
    );
    for (const { project, task, n } of counts.all(actor, actor, actor)) {
      if (!active(data, project)) continue;
      unread[project] = (unread[project] || 0) + n;
      if (task != null && visible.get(task) === project) threads[task] = n;
    }
    return { unread, threads };
  }
  const action = (user, body) =>
    transaction(() => {
      const b = input.parse(body),
        p = b.project;
      const current = sql
        .prepare("SELECT role,credential FROM users WHERE id=?")
        .get(user.id);
      check(
        current &&
          current.role !== "removed" &&
          current.role === user.role &&
          current.credential === user.credential,
        "Access changed.",
        403,
      );
      const data = JSON.parse(
        sql.prepare("SELECT data FROM board WHERE id=1").get().data,
      );
      if (b.action === "summary") return summary(user.id, data);
      check(active(data, p), "Conversation unavailable.", 404);
      const tasks = new Map(
        (data?.tasks || [])
          .filter((t) => t.p === p && t.bin !== "archive")
          .map((t) => [t.id, t]),
      );
      if (b.task != null)
        check(tasks.has(b.task), "Linked task unavailable.", 404);
      if (b.action === "send") {
        check(user.role !== "viewer", "Viewer access is read-only.", 403);
        const prior = sql
          .prepare("SELECT * FROM room_messages WHERE actor=? AND request=?")
          .get(user.id, b.request);
        if (prior) {
          check(
            prior.body === b.body &&
              prior.task === b.task &&
              prior.project === p,
            "Request ID already used.",
            409,
          );
          return { seq: prior.seq };
        }

        const result = sql
          .prepare(
            "INSERT INTO room_messages(actor,request,project,task,body,at) VALUES(?,?,?,?,?,?)",
          )
          .run(user.id, b.request, p, b.task, b.body, clock());
        if (b.task != null)
          notifyTasks(sql, user, data, null, {
            task: tasks.get(b.task),
            body: b.body,
          });
        return { seq: result.lastInsertRowid };
      }
      if (b.action === "read") {
        check(
          sql
            .prepare(
              "SELECT 1 FROM room_messages WHERE seq=? AND project=? AND (? IS NULL OR task=?)",
            )
            .get(b.seq, p, b.task ?? null, b.task ?? null),
          "Message unavailable.",
          404,
        );
        sql
          .prepare(
            "INSERT INTO room_reads VALUES(?,?,?,?) ON CONFLICT(actor,project,task) DO UPDATE SET seq=max(seq,excluded.seq)",
          )
          .run(user.id, p, b.seq, b.task ?? -1);
        return summary(user.id, data);
      }
      const rows = sql
        .prepare(
          `SELECT m.seq,m.actor,u.name,m.task,m.body,m.at,m.request FROM room_messages m JOIN users u ON u.id=m.actor
 WHERE m.project=? AND m.seq<? ${b.task == null ? "" : "AND m.task=?"} ORDER BY m.seq DESC LIMIT 51`,
        )
        .all(
          p,
          b.before ?? Number.MAX_SAFE_INTEGER,
          ...(b.task == null ? [] : [b.task]),
        );
      return {
        ...(b.task != null && b.before == null
          ? { firstUnread: firstUnread.get(user.id, user.id, p, b.task, user.id).first }
          : {}),
        more: rows.length > 50,
        messages: rows
          .slice(0, 50)
          .reverse()
          .map((row) => {
            const task = tasks.get(row.task);
            if (row.actor !== user.id) delete row.request;
            return {
              ...row,
              task: task ? { id: task.id, title: task.title } : null,
            };
          }),
      };
    });
  return { action, summary, revision: () => last.get().seq };
}
