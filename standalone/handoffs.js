import { randomUUID } from "node:crypto";
import { z } from "zod";
import { check, digest } from "./store.js";

const command = z
  .object({
    action: z.enum(["request", "accept", "deny", "cancel", "recover"]),
    task: z.int().nonnegative(),
    session: z.string().regex(/^[a-f0-9]{10}$/),
    id: z.uuid().optional(),
  })
  .strict();
const label = (binding) => digest("handoff/" + binding).slice(0, 10);
const reference = (attempt) => digest(attempt).slice(0, 10);

// Only pending requests retain a browser binding. The private audit survives logout.
export function handoffs(
  db,
  { clock, authorized, attached, stop, pump, changed },
) {
  db.exec(`CREATE TABLE IF NOT EXISTS handoffs(
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL, actor TEXT NOT NULL, task INTEGER NOT NULL,
    attempt TEXT NOT NULL, holder TEXT NOT NULL, requester TEXT NOT NULL,
    binding TEXT, created INTEGER NOT NULL, status TEXT NOT NULL, resolved INTEGER, successor TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS one_recipient ON handoffs(attempt, binding);
    CREATE INDEX IF NOT EXISTS handoff_task ON handoffs(workspace, actor, task);`);
  const pending = db.prepare(
    "SELECT * FROM handoffs WHERE binding IS NOT NULL",
  );
  function resolve(id, status, successor = null) {
    db.prepare(
      "UPDATE handoffs SET binding=NULL,status=?,resolved=?,successor=? WHERE id=? AND binding IS NOT NULL",
    ).run(status, clock(), successor, id);
  }
  function sweep() {
    let dirty = false;
    for (const h of pending.all()) {
      const row = db
        .prepare("SELECT status FROM requests WHERE attempt=?")
        .get(h.attempt);
      if (!["running", "queued"].includes(row?.status)) resolve(h.id, "Ended");
      else if (clock() >= h.created + 60000 || !authorized(h))
        resolve(h.id, "Expired");
      else continue;
      dirty = true;
    }
    if (dirty) changed();
  }
  function summary(row, key) {
    const viewer = digest(key);
    const history = db
      .prepare(
        "SELECT * FROM handoffs WHERE workspace=? AND actor=? AND task=? ORDER BY binding IS NOT NULL DESC,rowid DESC LIMIT 12",
      )
      .all(row.workspace, row.actor, row.task);
    return {
      browser: label(row.binding),
      mine: row.binding === viewer,
      transfers: history.map((h) => ({
        id: h.id,
        holder: h.holder,
        requester: h.requester,
        mine: h.binding === viewer,
        status: h.status,
        created: h.created,
        resolved: h.resolved,
        successor: h.successor,
        session: reference(h.attempt),
      })),
    };
  }
  function apply(key, input, workspace, actor) {
    const { action, task, session, id } = command.parse(input);
    const binding = digest(key),
      now = clock();
    const row = db
      .prepare(
        "SELECT * FROM requests WHERE workspace=? AND actor=? AND task=? AND status IN ('queued','running')",
      )
      .get(workspace, actor, task);
    check(
      row &&
        reference(row.attempt) === session &&
        authorized(row) &&
        attached(row),
      "Session changed. Review the current holder.",
      409,
    );
    const mine = row.binding === binding;
    if (action === "request") {
      check(
        !mine && !id,
        "Use a different signed-in browser to request control.",
        403,
      );
      check(
        !db
          .prepare("SELECT 1 FROM handoffs WHERE attempt=? AND binding=?")
          .get(row.attempt, binding),
        "Request already pending.",
        409,
      );
      check(
        db
          .prepare(
            "SELECT count(*) n FROM handoffs WHERE attempt=? AND binding IS NOT NULL",
          )
          .get(row.attempt).n < 10,
        "Too many pending requests.",
        429,
      );
      db.prepare(
        "INSERT INTO handoffs(id,workspace,actor,task,attempt,holder,requester,binding,created,status) VALUES(?,?,?,?,?,?,?,?,?,'Pending')",
      ).run(
        randomUUID(),
        workspace,
        actor,
        task,
        row.attempt,
        label(row.binding),
        label(binding),
        binding,
        now,
      );
    } else {
      const h = db
        .prepare(
          "SELECT * FROM handoffs WHERE attempt=? AND id=? AND binding IS NOT NULL",
        )
        .get(row.attempt, id ?? null);
      check(
        h && h.created + 60000 > now && authorized(h),
        "Request expired or resolved.",
        409,
      );
      check(
        ["cancel", "recover"].includes(action) ? h.binding === binding : mine,
        "This browser cannot decide that request.",
        403,
      );
      if (action === "deny" || action === "cancel")
        resolve(h.id, action === "deny" ? "Denied" : "Cancelled");
      else {
        const recovery = action === "recover";
        check(
          !recovery || now >= h.created + 30000,
          "Wait 30 seconds before releasing a disconnected session.",
          409,
        );
        const next = recovery ? null : randomUUID();
        db.exec("BEGIN IMMEDIATE");
        try {
          const updated = recovery
            ? db
                .prepare(
                  "UPDATE requests SET status='cancelled',messages=NULL,revision=revision+1 WHERE attempt=? AND revision=? AND binding=?",
                )
                .run(row.attempt, row.revision, row.binding)
            : db
                .prepare(
                  "UPDATE requests SET attempt=?,binding=?,revision=revision+1,status='queued',created=? WHERE attempt=? AND revision=? AND binding=?",
                )
                .run(
                  next,
                  h.binding,
                  now,
                  row.attempt,
                  row.revision,
                  row.binding,
                );
          check(updated.changes === 1, "Session changed.", 409);
          resolve(
            h.id,
            recovery ? "Recovered" : "Accepted",
            next ? reference(next) : null,
          );
          db.prepare(
            "UPDATE handoffs SET status='Superseded',binding=NULL,resolved=? WHERE attempt=? AND binding IS NOT NULL",
          ).run(now, row.attempt);
          db.exec("COMMIT");
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
        stop(row);
        pump();
      }
    }
    changed();
  }
  return { sweep, summary, apply };
}
