import { positionAfter, changePage } from "./public/feed.js";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { changes, fields, visibleValue } from "./public/history.js";

const id = z.int().nonnegative();
const value = z.union([z.string(), z.number(), z.null()]);
export const entry = z
  .strictObject({
    seq: id,
    revision: id,
    task: id,
    actor: z.uuid(),
    origin: z.enum(["human", "system", "agent"]).optional(),
    at: id,
    created: z.boolean(),
    delta: z.record(
      z.string().refine((k) => Object.hasOwn(fields, k)),
      z.tuple([value, value]),
    ),
  })
  .refine((row) =>
    Object.entries(row.delta).every(([field, pair]) =>
      pair.every((v) => visibleValue(field, v) === v),
    ),
  );

export function migrateHistory(db) {
  db.exec(`CREATE TABLE journal(seq INTEGER PRIMARY KEY,revision INTEGER NOT NULL,task INTEGER NOT NULL,actor TEXT NOT NULL,at INTEGER NOT NULL,created INTEGER NOT NULL,delta TEXT NOT NULL);
 CREATE INDEX journal_task ON journal(task,seq);
 CREATE TABLE mutations(actor TEXT,request TEXT,fingerprint TEXT,revision INTEGER,version INTEGER,PRIMARY KEY(actor,request));
 CREATE TABLE stream(epoch TEXT PRIMARY KEY);
 PRAGMA user_version=3;`);
  db.prepare("INSERT INTO stream VALUES(?)").run(randomUUID());
}
export function insertEntry(db, row) {
  db.prepare("INSERT INTO journal VALUES(?,?,?,?,?,?,?,?)").run(
    row.seq ?? null,
    row.revision,
    row.task,
    row.actor,
    row.at,
    Number(row.created),
    JSON.stringify(row.delta),
    row.origin ?? null,
  );
}
export function unpack({ origin, ...row }) {
  return {
    ...row,
    ...(origin ? { origin } : {}),
    created: Boolean(row.created),
    delta: JSON.parse(row.delta),
  };
}
export function record(db, old, board, user, revision, at, origin = "human") {
  for (const row of changes(old, board, user.id, revision, at))
    insertEntry(db, { ...row, origin });
}
export function fingerprint(payload) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}
export function feed(db, workspace, params, check) {
  const allowed = ["cursor", "since", "limit"];
  check(
    [...params.keys()].every(
      (k) => allowed.includes(k) && params.getAll(k).length === 1,
    ),
  );
  const cursor = params.get("cursor"),
    since = params.get("since"),
    limit = Number(params.get("limit") ?? 50);
  check(
    Number.isInteger(limit) && limit > 0 && limit <= 200 && !(cursor && since),
  );
  const epoch = db.prepare("SELECT epoch FROM stream").get().epoch;
  const prefix = workspace + "." + epoch + ".";
  let position = 0,
    time = 0;
  if (cursor !== null)
    position = positionAfter(
      cursor,
      prefix,
      db.prepare("SELECT coalesce(max(seq),0) AS n FROM journal").get().n,
    );
  if (since !== null) {
    time = /^\d+$/.test(since) ? Number(since) : Date.parse(since);
    check(Number.isSafeInteger(time) && time >= 0);
    // An empty timestamp page must resume after the existing journal, even after a clock rollback.
    position = db
      .prepare(
        "SELECT coalesce(min(CASE WHEN at>=? THEN seq END)-1,max(seq),0) AS n FROM journal",
      )
      .get(time).n;
  }
  const rows = db
    .prepare(
      "SELECT seq,revision,task,actor,at,created,delta FROM journal WHERE seq>? ORDER BY seq LIMIT ?",
    )
    .all(position, limit + 1);
  const result = changePage(workspace, prefix, position, rows, limit);
  return { result, etag: '"' + fingerprint(result) + '"' };
}
