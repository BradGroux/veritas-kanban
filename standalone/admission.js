import { stop as workflowStop } from "./public/workflow.js";
import { helperChoices } from "./public/assignments.js";
import { handoffs } from "./handoffs.js";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { check, digest } from "./store.js";

const id = z.uuid();
const launch = z.object({
  previewRevision: z.int().nonnegative().optional(),
  providerRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  requestId: id,
  threadId: id,
  task: z.int().nonnegative().optional(),
  engine: z.string(),
  mode: z
    .enum(["start", "follow-up", "resume", "fork", "acp"])
    .default("start"),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(100000),
      }),
    )
    .min(1)
    .max(60),
});
const managedEngine = "(engine = 'Workspace model' OR engine GLOB 'Workspace model:*')";
const active = new Set(["queued", "running"]);
function describe(row) {
  const info = {
    ...(row.engine === "Pi" ? { task: row.task } : {}),
    queueId: row.queue,
    attemptId: row.attempt,
    agent: row.engine,
    threadId: row.thread,
    mode: row.mode,
    status: row.status,
    revision: row.revision,
    enqueuedAt: new Date(row.created).toISOString(),
  };
  if (row.status === "queued")
    Object.assign(info, {
      retryAfterMs: 1000,
      limitingScopes: [{ scope: "global", scopeId: "global" }],
    });
  if (row.status === "completed") info.reply = row.reply;
  if (row.status === "failed" && row.reply) info.notice = row.reply;
  return info;
}

// A single dispatcher owns this private, disposable database. No queue is imported on workspace restore.
export function admission(
  dir,
  store,
  engines,
  execute,
  changed = () => {},
  clock = Date.now,
  workspaceRunLimit = 0,
  personalProvider = () => undefined,
  configuredEngine = name => Object.hasOwn(engines, name) ? engines[name] : undefined,
) {
  const db = new DatabaseSync(join(dir, "admission.sqlite"));
  db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;
 BEGIN EXCLUSIVE;
 CREATE TABLE IF NOT EXISTS controls(id INTEGER PRIMARY KEY, value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS pi_progress(attempt TEXT PRIMARY KEY,phase TEXT,input INTEGER,output INTEGER);
 CREATE TABLE IF NOT EXISTS approvals(attempt TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS usage(attempt TEXT PRIMARY KEY,started INTEGER NOT NULL,engine TEXT,task INTEGER,status TEXT,ended INTEGER);
 UPDATE usage SET status='interrupted' WHERE status='running';
 CREATE TABLE IF NOT EXISTS requests(
 queue TEXT PRIMARY KEY, attempt TEXT UNIQUE NOT NULL, request TEXT UNIQUE NOT NULL, signature TEXT NOT NULL,
 workspace TEXT NOT NULL, actor TEXT NOT NULL, binding TEXT NOT NULL, thread TEXT NOT NULL,
 mode TEXT NOT NULL, engine TEXT NOT NULL, profile TEXT NOT NULL, created INTEGER NOT NULL,
 revision INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, messages TEXT, reply TEXT, task INTEGER);
 CREATE TRIGGER IF NOT EXISTS clear_pi_progress AFTER DELETE ON requests
 BEGIN DELETE FROM pi_progress WHERE attempt=old.attempt; END;
 CREATE UNIQUE INDEX IF NOT EXISTS single_turn ON requests(workspace,actor,thread) WHERE status IN ('queued','running');
 UPDATE requests SET status='interrupted',messages=NULL,revision=revision+1 WHERE status='running';
 COMMIT;`);
  const get = (q, ...args) => db.prepare(q).get(...args);
  const run = (q, ...args) => db.prepare(q).run(...args);
  // The private queue is the sole owner of attempt state, independent of board saves.
  if (
    !db
      .prepare("PRAGMA table_info(requests)")
      .all()
      .some((c) => c.name === "task")
  ) {
    // Prior queues keyed requests by thread. Preserve the oldest pending turn per linked task.
    db.exec("BEGIN EXCLUSIVE; ALTER TABLE requests ADD COLUMN task INTEGER");
    const reserved = new Set();
    for (const row of db
      .prepare(
        "SELECT queue,binding,thread FROM requests WHERE status='queued' ORDER BY rowid",
      )
      .all()) {
      const user = store.sessionByHash(row.binding);
      if (!user) continue;
      const task = JSON.parse(user.prefs).chats?.find(
        (c) => c.id === row.thread,
      )?.task;
      if (task == null) continue;
      if (reserved.has(task) || !store.taskThread(user, row.thread, task)) {
        run(
          "UPDATE requests SET status='cancelled',revision=revision+1,messages=NULL WHERE queue=?",
          row.queue,
        );
      } else {
        run("UPDATE requests SET task=? WHERE queue=?", task, row.queue);
        reserved.add(task);
      }
    }
    db.exec("COMMIT");
  }
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS task_turn ON requests(workspace,task) WHERE task IS NOT NULL AND status IN ('queued','running')",
  );
  db.exec("DELETE FROM pi_progress WHERE attempt NOT IN (SELECT attempt FROM requests)");
  function progress(row) {
    if (row.engine !== "Pi") return {};
    const update = get("SELECT phase,input,output FROM pi_progress WHERE attempt=?", row.attempt);
    return update ? { progress: update } : {};
  }
  const byId = (q) => get("SELECT * FROM requests WHERE queue=?", q);
  const resolveEngine = (name, binding) =>
    configuredEngine(name) ?? personalProvider(name, binding);
  const profile = (name, binding) => {
    const engine = resolveEngine(name, binding);
    return engine ? digest(JSON.stringify([engine.target.href, engine.model, ...(engine.generation ? [engine.generation] : [])])) : null;
  };
  const authorizedUser = (user) => store.team
    ? ["owner", "admin", "member"].includes(user?.role)
    : user?.role === "owner";
  function authorized(row) {
    if (row.workspace !== store.workspace) return false;
    const u = store.sessionByHash(row.binding);
    return authorizedUser(u) && row.actor === u.id;
  }
  function attached(row) {
    if (row.task == null) return true;
    const u = store.sessionByHash(row.binding);
    if (!u) return false;
    return store.taskThread(u, row.thread, row.task);
  }
  let worker = null,
    closed = false;
  function transition(row, status, reply = null) {
    const applied =
      run(
        `UPDATE requests SET status=?,reply=?,messages=NULL,revision=revision+1
    WHERE queue=? AND attempt=? AND revision=? AND status=? AND engine=?`,
        status,
        reply,
        row.queue,
        row.attempt,
        row.revision,
        row.status,
        row.engine,
      ).changes === 1;
    if (applied)
      run(
        "UPDATE usage SET status=?,ended=? WHERE attempt=?",
        status,
        clock(),
        row.attempt,
      );
    if (applied && row.task != null) changed();
    return applied;
  }
  function finish({ queueId, attemptId, revision, agent }, status, reply) {
    if (closed) return false;
    const row = byId(queueId);
    if (
      !row ||
      row.status !== "running" ||
      row.attempt !== attemptId ||
      row.revision !== revision ||
      row.engine !== agent
    )
      return false;
    if (
      !authorized(row) ||
      !attached(row) ||
      profile(row.engine, row.binding) !== row.profile
    ) {
      transition(row, "cancelled");
      return false;
    }
    return transition(row, status, reply);
  }
  function acknowledge(ticket, reply) {
    if (
      !ticket?.queueId ||
      !ticket.attemptId ||
      !Number.isInteger(ticket.revision) ||
      !ticket.agent
    )
      return {
        accepted: false,
        reason:
          "A bound queue ID, agent, attempt ID and revision are required.",
      };
    if (typeof reply !== "string" || !reply.trim())
      return { accepted: false, reason: "Missing reply." };
    return finish(ticket, "completed", reply)
      ? { accepted: true }
      : { accepted: false, reason: "Attempt is stale or no longer active." };
  }
  const policy = () =>
    JSON.parse(
      get("SELECT value FROM controls WHERE id=1")?.value ??
        '{"paused":false,"approve":false,"limit":0,"hard":false,"profiles":{},"revision":0}',
    );
  function used(managed = false) {
    const d = new Date(clock());
    return get(
      "SELECT count(*) AS n FROM usage WHERE started>=?" + (managed ? " AND " + managedEngine : ""),
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1),
    ).n;
  }
  function oversight(key, input) {
    const user = store.session(key);
    check(authorizedUser(user) && (!store.team || input.action === "preview"), "Agent controls unavailable.", 403);
    const config = policy();
    if (input.action === "preview") {
      const binding = digest(key);
      const provider = resolveEngine(input.engine, binding);
      check(provider, "Provider unavailable.", 409);
      return { revision: config.revision, instructions: config.profiles[input.engine] || "",
        ...((provider.apiKey || provider.managed) ? { providerRevision: profile(input.engine, binding) } : {}) };
    }
    sweep();
    if (input.action === "approve" || input.action === "reject") {
      const row = get(
        "SELECT * FROM requests WHERE attempt=? AND binding=? AND status='queued'",
        id.parse(input.attempt),
        digest(key),
      );
      check(
        row && authorized(row) && attached(row),
        "Request changed. Refresh the queue.",
        409,
      );
      if (input.action === "reject") cancel(row);
      else run("INSERT OR IGNORE INTO approvals VALUES(?)", row.attempt);
    } else if (
      input.action === "configure" ||
      input.action === "pause" ||
      input.action === "resume"
    ) {
      check(
        input.action === "pause" || input.revision === config.revision,
        "Controls changed. Refresh before saving.",
        409,
      );
      if (input.action === "configure") {
        const settings = z
          .object({
            limit: z.int().min(0).max(1000000),
            approve: z.boolean(),
            hard: z.boolean(),
            profiles: z.record(z.string(), z.string().max(16000)),
          })
          .parse(input);
        check(
          Object.keys(settings.profiles).every((k) =>
            Object.hasOwn(engines, k),
          ),
        );
        Object.assign(config, settings);
      } else config.paused = input.action === "pause";
      config.revision++;
      run(
        "INSERT OR REPLACE INTO controls VALUES(1,?)",
        JSON.stringify(config),
      );
      if (config.paused)
        for (const row of db
          .prepare("SELECT * FROM requests WHERE status='running'")
          .all())
          cancel(row);
    } else check(input.action === "read");
    pump();
    const waiting = db
      .prepare(
        "SELECT attempt,engine,task,messages FROM requests WHERE binding=? AND status='queued' ORDER BY rowid",
      )
      .all(digest(key))
      .map((row) => ({
        attempt: row.attempt,
        engine: row.engine,
        task: row.task,
        preview: JSON.parse(row.messages).at(-1).content,
        approved: !!get("SELECT 1 FROM approvals WHERE attempt=?", row.attempt),
      }));
    return {
      ...config,
      used: used(),
      waiting,
      history: db
        .prepare(
          "SELECT started,ended,engine,task,status FROM usage ORDER BY rowid DESC LIMIT 50",
        )
        .all(),
    };
  }
  function pump() {
    const config = policy();
    if (
      closed ||
      worker ||
      config.paused ||
      (!store.team && config.hard && config.limit && used() >= config.limit)
    )
      return;
    for (;;) {
      const row = get(
        "SELECT * FROM requests WHERE status='queued' AND (?=0 OR attempt IN (SELECT attempt FROM approvals)) ORDER BY rowid LIMIT 1",
        Number(config.approve),
      );
      if (!row) return;
      if (resolveEngine(row.engine, row.binding)?.managed && used(true) >= workspaceRunLimit) {
        transition(row, "cancelled");
        continue;
      }
      if (
        !authorized(row) ||
        !attached(row) ||
        profile(row.engine, row.binding) !== row.profile
      ) {
        transition(row, "cancelled");
        continue;
      }
      run(
        "UPDATE requests SET status='running',revision=revision+1 WHERE queue=? AND status='queued'",
        row.queue,
      );
      run(
        "INSERT INTO usage(attempt,started,engine,task,status) VALUES(?,?,?,?,'running')",
        row.attempt,
        clock(),
        row.engine,
        row.task,
      );
      const ticket = Object.freeze(describe(byId(row.queue)));
      const controller = new AbortController();
      worker = { ticket, controller };
      if (row.task != null) changed();
      Promise.resolve()
        .then(() => {
          if (controller.signal.aborted) throw Error("Cancelled");
          return execute(
            { engine: row.engine, provider: resolveEngine(row.engine, row.binding), messages: JSON.parse(row.messages) },
            controller.signal,
            ticket,
            () => {
              if (!closed && worker?.ticket === ticket && row.task != null) {
                worker.waiting = true;
                changed();
              }
            },
            (phase, usage) => {
              if (closed || worker?.ticket !== ticket || controller.signal.aborted) return;
              run("INSERT OR REPLACE INTO pi_progress VALUES(?,?,?,?)",
                row.attempt,phase,usage?.input ?? null,usage?.output ?? null);
            },
          );
        })
        .then(
          (result) => {
            if (typeof result?.notice === "string") {
              finish(ticket, "failed", result.notice);
              return;
            }
            const ack = acknowledge(ticket, result?.reply);
            if (!ack.accepted) finish(ticket, "failed");
          },
          (error) =>
            finish(
              ticket,
              error?.name === "TimeoutError" ? "expired" : "failed",
            ),
        )
        .finally(() => {
          if (worker?.ticket === ticket) worker = null;
          pump();
        });
      return;
    }
  }
  const transfers = handoffs(db, {
    clock,
    authorized,
    attached,
    stop,
    pump,
    changed,
  });
  function cancel(row) {
    if (active.has(row.status) && transition(row, "cancelled")) stop(row);
  }
  function stop(row) {
    if (worker?.ticket.attemptId === row.attempt) {
      const prior = worker;
      worker = null;
      prior.controller.abort();
      queueMicrotask(pump);
    }
  }
  function sweep() {
    for (const row of db
      .prepare(
        "SELECT * FROM requests WHERE task IS NOT NULL AND status IN ('queued','running')",
      )
      .all())
      if (!attached(row)) cancel(row);
    for (const row of db
      .prepare("SELECT DISTINCT binding, actor, workspace FROM requests")
      .all()) {
      if (authorized(row)) continue;
      const running = get(
        "SELECT * FROM requests WHERE binding=? AND status='running'",
        row.binding,
      );
      if (running) cancel(running);
      run("DELETE FROM requests WHERE binding=?", row.binding);
    }
    transfers.sweep();
  }
  function lookup(key, data) {
    const row = get(
      "SELECT * FROM requests WHERE request=?",
      digest(id.parse(data.requestId)),
    );
    check(
      row &&
        row.binding === digest(key) &&
        row.thread === data.threadId &&
        authorized(row) &&
        (data.queueId === undefined || data.queueId === row.queue) &&
        (data.attemptId === undefined || data.attemptId === row.attempt),
      "Request unavailable. Check your session before sending again.",
      404,
    );
    return row;
  }
  function submit(key, body, legacy = false) {
    const u = store.session(key);
    check(authorizedUser(u) && (!store.team || !legacy), "Agent access is unavailable for this account.", 403);
    const data = launch.parse(body);
    const binding = digest(key);
    const { requestId, threadId, mode, engine, messages } = data,
      request = digest(requestId);
    const signature = digest(JSON.stringify(data));
    if (get("SELECT 1 FROM requests WHERE request=?", request)) {
      const prior = lookup(key, data);
      check(
        signature === prior.signature,
        "Request ID already used for another message.",
        409,
      );
      return describe(prior);
    }
    sweep();
    const controls = policy();
    check((!store.team && data.previewRevision === undefined) || data.previewRevision === controls.revision,
      "Agent settings changed. Review the message again.", 409);
    const selectedProvider = resolveEngine(engine, binding);
    if (selectedProvider?.apiKey || selectedProvider?.managed)
      check(data.providerRevision === profile(engine, binding), "Provider settings changed. Review the message again.", 409);
    check(!controls.paused, "Agents paused in Settings → Automation.", 409);
    check(
      !legacy || !controls.approve,
      "Use the approval-aware launch endpoint.",
      409,
    );
    const managed = !!selectedProvider?.managed;
    const limit = managed ? workspaceRunLimit : !store.team && controls.hard ? controls.limit : 0;
    check(!limit || used(managed) +
      get("SELECT count(*) AS n FROM requests WHERE status='queued'" + (managed ? " AND " + managedEngine : "")).n < limit,
      "Monthly run limit reached.", 429);
    if (controls.profiles[engine])
      messages.unshift({ role: "user", content: controls.profiles[engine] });
    const linked = JSON.parse(u.prefs).chats?.find(
      (c) => c.id === threadId,
    )?.task;
    check(
      data.task === undefined || data.task === linked,
      "Task chat unavailable.",
      409,
    );
    if (engine === "Pi") {
      check(linked != null && data.task === linked && JSON.stringify(messages, null, 2).length <= 16000,
        "Open a task and keep the Pi review under 16,000 characters.", 409);
    }
    if (linked != null) {
      check(
        attached({ task: linked, thread: threadId, binding: digest(key) }),
        "Task chat unavailable.",
        409,
      );
      const board = store.read(u).shared;
      const task = board.tasks.find((t) => t.id === linked);
      const provider = helperChoices(
        board,
        task,
        [],
        [...Object.keys(engines), ...(selectedProvider ? [engine] : [])],
      ).find((c) => c.key === engine);
      check(
        !workflowStop(task) && (store.team
          ? selectedProvider && !task.bin && !task.block && task.s !== 3 && !task.procedure?.allowed?.length
          : provider && !provider.limits.length),
        "Resolve task or provider restrictions before sending.",
        409,
      );
      check(
        !get(
          "SELECT 1 FROM requests WHERE task=? AND status IN ('queued','running')",
          linked,
        ),
        "Another agent session already holds this task.",
        409,
      );
    }
    const encoded = JSON.stringify(messages);
    check(
      profile(engine, binding) && encoded.length <= 100000,
      "Choose an available agent and shorten the conversation.",
    );
    check(
      !get(
        "SELECT 1 FROM requests WHERE thread=? AND status IN ('running','queued')",
        threadId,
      ),
      "A reply is already pending for this chat.",
      409,
    );
    check(
      get("SELECT count(*) AS n FROM requests WHERE status='queued'").n < 20,
      "Agent queue full. Try later.",
      429,
    );
    const queue = randomUUID();
    run(
      `INSERT INTO requests(queue,attempt,request,signature,workspace,actor,binding,thread,mode,engine,profile,created,status,messages,task)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?)`,
      queue,
      randomUUID(),
      request,
      signature,
      store.workspace,
      u.id,
      digest(key),
      threadId,
      mode,
      engine,
      profile(engine, binding),
      Date.now(),
      encoded,
      linked ?? null,
    );
    pump();
    if (linked != null && worker?.ticket.queueId !== queue) changed();
    return describe(byId(queue));
  }
  function inspect(key, data, stop = false) {
    const row = lookup(key, data);
    if (stop) {
      check(
        row.queue === data.queueId && row.attempt === data.attemptId,
        "Both queue and attempt IDs are required.",
        409,
      );
      cancel(row);
    }
    return { ...describe(byId(row.queue)), ...progress(row) };
  }
  sweep();
  pump();
  const timer = setInterval(() => {
    sweep();
    if (!worker) pump();
  }, 1000);
  timer.unref();
  return {
    submit,
    oversight,
    inspect,
    handoff(key, data) {
      const user = store.session(key);
      check(
        !store.team && user?.role === "owner",
        "Personal owner required.",
        403,
      );
      sweep();
      transfers.apply(key, data, store.workspace, user.id);
      return this.holders(user, key);
    },
    holders(user, key) {
      sweep();
      const rows = db
        .prepare(
          `SELECT workspace,actor,binding,task,engine,status,attempt FROM requests
       WHERE workspace=? AND actor=? AND task IS NOT NULL AND rowid IN
       (SELECT max(rowid) FROM requests WHERE workspace=? AND actor=? AND task IS NOT NULL GROUP BY task)`,
        )
        .all(store.workspace, user.id, store.workspace, user.id);
      const result = Object.fromEntries(
        rows.map((r) => [
          r.task,
          {
            ...(key ? transfers.summary(r, key) : {}),
            session: digest(r.attempt).slice(0, 10),
            agent: r.engine,
            state:
              {
                queued: "Queued",
                running:
                  worker?.ticket.attemptId === r.attempt && worker.waiting
                    ? "Waiting"
                    : "Working",
                interrupted: "Interrupted",
                expired: "Expired",
              }[r.status] ?? "Released",
          },
        ]),
      );
      if (key) {
        // Logout removes private turns but keeps their non-secret transfer history.
        for (const row of db
          .prepare(
            "SELECT DISTINCT task,workspace,actor FROM handoffs WHERE workspace=? AND actor=?",
          )
          .all(store.workspace, user.id)) {
          if (!result[row.task])
            result[row.task] = {
              transfers: transfers.summary(row, key).transfers,
            };
        }
      }
      return result;
    },
    reservations() {
      sweep();
      return db
        .prepare(
          "SELECT task FROM requests WHERE task IS NOT NULL AND status IN ('queued','running')",
        )
        .all()
        .map((row) => row.task);
    },
    capacity() {
      return {
        full:
          get("SELECT count(*) AS n FROM requests WHERE status='queued'").n >=
          20,
        busy: Object.keys(engines).filter((name) =>
          get(
            "SELECT 1 FROM requests WHERE engine=? AND status IN ('running','queued')",
            name,
          ),
        ),
      };
    },
    monitorIdentity(key, task, ref, session) {
      const row = get("SELECT * FROM requests WHERE task=? ORDER BY rowid DESC LIMIT 1", task);
      check(row && row.binding === digest(key) && digest(row.attempt) === ref &&
        authorized(row) && attached(row), "Select your current attempt.", 403);
      return { identity: {workspace:row.workspace,client:row.actor,attempt:row.attempt,task,session}, binding:row.binding };
    },
    monitorStatus(identity, binding) {
      const row = get("SELECT * FROM requests WHERE task=? ORDER BY rowid DESC LIMIT 1", identity.task);
      if (!row || row.binding !== binding || row.attempt !== identity.attempt ||
          row.workspace !== identity.workspace || row.actor !== identity.client ||
          !authorized(row) || !attached(row)) return;
      if (row.status === "queued")
        return policy().approve && !get("SELECT 1 FROM approvals WHERE attempt=?", row.attempt)
          ? "permission" : "blocked";
      return row.status === "running" ? "working" : row.status === "completed" ? "finished" : "failed";
    },
    attempts(key, user, task, selected) {
      const threads = store.taskThreads(user, task);
      const rows = db
        .prepare(
          `SELECT attempt,engine,profile,mode,created,status FROM requests
        WHERE workspace=? AND actor=? AND binding=? AND task=?
        AND thread IN (SELECT value FROM json_each(?))
        ORDER BY rowid DESC`,
        )
        .all(
          store.workspace,
          user.id,
          digest(key),
          task,
          JSON.stringify(threads),
        );
      const items = rows.map((row) => ({
        ...progress(row),
        ref: digest(row.attempt),
        agent: row.engine,
        mode: row.mode,
        at: row.created,
        status: row.status,
        model:
          profile(row.engine, row.binding) === row.profile
            ? resolveEngine(row.engine, row.binding)?.model
            : undefined,
      }));
      const i =
        selected == null ? 0 : items.findIndex((r) => r.ref === selected);
      const current = items[i];
      return {
        items,
        current,
        ...(current?.status === "completed"
          ? {
              reply: get(
                "SELECT reply FROM requests WHERE attempt=?",
                rows[i].attempt,
              ).reply,
            }
          : {}),
      };
    },
    recent(key, user, threads) {
      // No prompts, signatures or private connection details leave the queue.
      return db
        .prepare(
          `SELECT thread, attempt, engine, profile, created, status, reply
        FROM requests WHERE workspace=? AND actor=? AND binding=?
        AND thread IN (SELECT value FROM json_each(?))
        ORDER BY created DESC, rowid DESC LIMIT 25`,
        )
        .all(store.workspace, user.id, digest(key), JSON.stringify(threads))
        .map((row) => ({
          threadId: row.thread,
          attemptId: row.attempt,
          agent: row.engine,
          model:
            profile(row.engine, row.binding) === row.profile
              ? resolveEngine(row.engine, row.binding).model
              : undefined,
          at: row.created,
          status: row.status,
          ...(row.status === "completed" ? { reply: row.reply } : {}),
        }));
    },
    acknowledge,
    close() {
      closed = true;
      clearInterval(timer);
      worker?.controller.abort();
      db.close();
    },
  };
}
