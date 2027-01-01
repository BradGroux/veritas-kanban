import {readPrivate,restorePrivate,privateState,validatePrivate} from "./private-backup.js";
import { saveRecordings, readRecordings, restoreRecordings } from "./recording-backup.js";
import { pruneInbox } from "./notifications.js";
import { workspaceEvents } from "./audit.js";
import { roomMessage, roomRead, migrateRooms, restoreRooms } from "./rooms.js";
import { entry, migrateHistory, insertEntry, unpack } from "./journal.js";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";
import { z } from "zod";

const excluded = [
  "sessions",
  "invites",
  "users.password",
  "users.recovery",
  "server environment and provider tokens",
];
const account = z.strictObject({
  slot: z.int().nonnegative(),
  id: z.uuid(),
  username: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,47}$/),
  name: z.string().trim().min(1).max(100),
  role: z.enum(["owner", "admin", "member", "reviewer", "viewer", "removed"]),
  prefs: z.string(),
  version: z.int().nonnegative(),
});
const event = z.strictObject({
  id: z.uuid(),
  workspace: z.uuid(),
  actor: z.union([z.uuid(), z.literal("operator"), z.literal("anonymous")]),
  action: z.enum([
    ...workspaceEvents,
    "setup",
    "login",
    "join",
    "recover",
    "issueToken",
    "revokeToken",
    "invite",
    "resetMember",
    "operatorReset",
    "role",
    "logout",
    "revoke-browser",
    "revoke",
    "restore",
    "denied",
    "remove",
    "password",
  ]),
  target: z.uuid().nullable(),
  at: z.int().nonnegative(),
});
const schema = z.strictObject({
  team: z
    .strictObject({
      name: z.string().min(1).max(80),
      host: z.string().regex(/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/),
    })
    .optional(),
  workspace: z.uuid(),
  revision: z.int().nonnegative(),
  data: z.string().nullable(),
  accounts: z.array(account),
  privateState: privateState.optional(),
  history: z.array(entry).optional(),
  roomMessages: z.array(roomMessage).optional(),
  roomReads: z.array(roomRead).optional(),
  audit: z.array(event),
  pending: z.array(event),
});
const hash = (b) =>
  createHash("sha256").update(JSON.stringify(b)).digest("hex");
function requireValid(ok) {
  if (!ok) throw Error("Invalid or incomplete workspace backup.");
}
export function verifyDb(db) {
  requireValid(
    db.prepare("PRAGMA quick_check").get().quick_check === "ok" &&
      !db.prepare("PRAGMA foreign_key_check").get(),
  );
}
function manifest(payload, recordings) {
  return {
    format: "veritas-web-7",
    version: recordings ? 2 : 1,
    ...(recordings ? { recordings } : {}),
    scope:
      "All persisted workspace content and account profiles. Access must be reissued.",
    excluded: [...excluded, "agent_tokens"],
    counts: {
      accounts: payload.accounts.length,
      audit: payload.audit.length,
      pending: payload.pending.length,
      tasks: JSON.parse(payload.data)?.tasks.length ?? 0,
    },
    sha256: hash(recordings ? { payload, recordings } : payload),
  };
}
function validate(payload, models) {
  requireValid(schema.safeParse(payload).success);
  validatePrivate(payload.privateState,payload.accounts);
  for (const [i, user] of payload.accounts.entries()) {
    requireValid(user.slot === i && (user.role === "owner") === (i === 0));
    const profile = JSON.parse(user.prefs);
    requireValid(equal(profile, models.personal.parse(profile)));
  }
  if (payload.data !== null) {
    const board = JSON.parse(payload.data);
    requireValid(
      payload.accounts.length > 0 && equal(board, models.shared.parse(board)),
    );
    models.sourceStats(board);
    requireValid(
      (board.recurring ?? []).every(
        (r) =>
          r.actor < payload.accounts.length &&
          r.project < board.projects.length,
      ),
    );
    requireValid(
      board.tasks.every(
        (t) =>
          t.owner < payload.accounts.length &&
          t.reviewer < payload.accounts.length &&
          t.p < board.projects.length &&
          t.type < board.types.length,
      ),
    );
  }
  const actors = new Set(payload.accounts.map((u) => u.id));
  const board = JSON.parse(payload.data);
  for (const task of board?.tasks ?? []) {
    const ids = task.watchers ?? [];
    requireValid(
      ids.length === new Set(ids).size && ids.every((id) => actors.has(id)),
    );
  }
  const bySequence = new Map();
  const taskIds = new Set(board?.tasks.map((t) => t.id));
  for (const row of board?.goalEvents ?? [])
    requireValid(actors.has(row.actor) && taskIds.has(row.task));
  for (const item of payload.roomMessages ?? []) {
    requireValid(
      actors.has(item.actor) &&
        (item.project === -1 || item.project < board?.projects.length) &&
        (item.task === null || (item.project >= 0 && taskIds.has(item.task))),
    );
    bySequence.set(item.seq, item);
  }
  for (const read of payload.roomReads ?? [])
    requireValid(
      actors.has(read.actor) &&
        bySequence.get(read.seq)?.project === read.project &&
        (read.task == null || bySequence.get(read.seq)?.task === read.task),
    );
  let seq = 0;
  for (const row of payload.history ?? []) {
    requireValid(
      actors.has(row.actor) &&
        row.revision <= payload.revision &&
        row.seq > seq,
    );
    seq = row.seq;
  }
  for (const e of [...payload.audit, ...payload.pending])
    requireValid(e.workspace === payload.workspace);
}
function snapshot(db, models, legacy = false) {
  const version = db.prepare("PRAGMA user_version").get().user_version;
  const v2 = version >= 2,
    v3 = version >= 3,
    v4 = version >= 4;
  const expected = [
    ...(version >= 5 ? ["agent_tokens"] : []),
    ...(v4 ? ["room_messages", "room_reads"] : []),
    ...(v3 ? ["journal", "stream", "mutations"] : []),
    "board",
    "users",
    "sessions",
    "invites",
    ...(legacy ? [] : ["installation", "audit", "pending_audit"]),
  ];
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )
    .all()
    .map((r) => r.name);
  requireValid(equal(tables.sort(), expected.sort()));
  for (const [name, columns] of Object.entries({
    ...(v3
      ? {
          journal:
            "seq revision task actor at created delta" +
            (version >= 6 ? " origin" : ""),
          stream: "epoch",
          mutations: "actor request fingerprint revision version",
        }
      : {}),
    ...(v4
      ? {
          room_messages: "seq actor request project task body at",
          room_reads:
            version >= 7 ? "actor project seq task" : "actor project seq",
        }
      : {}),
    ...(version >= 5
      ? { agent_tokens: "id issuer credential digest label expires" }
      : {}),
    board: "id revision data",
    users:
      "slot id username name role password recovery prefs version" +
      (v2 ? " credential" : ""),
    sessions:
      "key user expires" +
      (v2 ? " workspace credential idle" : "") +
      (version >= 8 ? " client" : ""),
    invites:
      "id key label expires" +
      (version >= 9 ? " username recipient role accepted" : ""),
    ...(legacy
      ? {}
      : {
          installation: v2 ? "id name host owner" : "id",
          audit: "id workspace actor action target at",
          pending_audit: "id workspace actor action target at",
        }),
  })) {
    const fields = db
      .prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid")
      .all(name)
      .map((x) => x.name);
    requireValid(equal(fields, columns.split(" ")));
  }
  const { revision, data } = db
    .prepare("SELECT revision,data FROM board WHERE id=1")
    .get();
  const users = db
    .prepare(
      "SELECT slot,id,username,name,role,prefs,version FROM users ORDER BY slot",
    )
    .all();
  const payload = JSON.parse(
    JSON.stringify({
      team: v2
        ? db
            .prepare(
              "SELECT name,host FROM installation WHERE host IS NOT NULL",
            )
            .get()
        : undefined,
      workspace: legacy
        ? randomUUID()
        : db.prepare("SELECT id FROM installation").get().id,
      revision,
      data,
      accounts: users,
      roomMessages: v4
        ? db.prepare("SELECT * FROM room_messages ORDER BY seq").all()
        : undefined,
      roomReads: v4
        ? db
            .prepare(
              "SELECT * FROM room_reads ORDER BY actor,project" +
                (version >= 7 ? ",task" : ""),
            )
            .all()
            .map((row) => {
              if (row.task === -1) delete row.task;
              return row;
            })
        : undefined,
      history: v3
        ? db.prepare("SELECT * FROM journal ORDER BY seq").all().map(unpack)
        : undefined,
      audit: legacy
        ? []
        : db.prepare("SELECT * FROM audit ORDER BY rowid").all(),
      pending: legacy
        ? []
        : db.prepare("SELECT * FROM pending_audit ORDER BY rowid").all(),
    }),
  );
  validate(payload, models);
  return payload;
}
function save(file, payload, dir = dirname(file)) {
  const extra = readPrivate(dir,payload.workspace);
  if(extra){
    validatePrivate(extra,payload.accounts);
    payload = {...payload,privateState:extra};
  }
  const withVideo = saveRecordings(dir, file, payload, manifest);
  if (withVideo) return withVideo;
  const metadata = manifest(payload);
  const serialized = JSON.stringify({ manifest: metadata, payload });
  writeFileSync(file, serialized, {
    mode: 0o600,
    flag: "wx",
    flush: true,
  });
  // Compare the flushed backup with the validated source before migration can proceed.
  requireValid(readFileSync(file, "utf8") === serialized);
  return metadata;
}
function checkWorkspaceSchema(db) {
  const version = db.prepare("PRAGMA user_version").get().user_version;
  if (version > 9)
    throw Error("This database needs a newer version of Veritas.");
  // Reject unrelated databases before changing their journal mode.
  if (version || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
    const tables = db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('users','board','sessions','invites')",
      )
      .get();
    if (tables.n !== 4)
      throw Error("Expected a standalone workspace database.");
  }
  return version;
}

// Even a read-only SQLite connection can leave -wal and -shm files on disk.
// Probe a closed file without shared memory. Never take data from this probe:
// the normal connection must see live transactions and check the schema again.
export function openWorkspaceReader(dir) {
  refuseIncomplete(dir);
  const file = join(dir, "veritas.sqlite");
  if (!existsSync(file + "-wal") && !existsSync(file + "-journal")) {
    const probe = new DatabaseSync(pathToFileURL(file).href + "?immutable=1", {
      readOnly: true,
    });
    try {
      checkWorkspaceSchema(probe);
    } finally {
      probe.close();
    }
  }
  return new DatabaseSync(file, { readOnly: true });
}

export function backup(dir, file, models) {
  const db = openWorkspaceReader(dir);
  try {
    db.exec("BEGIN");
    verifyDb(db);
    const version = db.prepare("PRAGMA user_version").get().user_version;
    requireValid(
      version === 0 ||
        version === 1 ||
        version === 2 ||
        version === 3 ||
        version === 4 ||
        version === 5 ||
        version === 6 ||
        version === 7 ||
        version === 8 ||
        version === 9,
    );
    const payload = snapshot(db, models, version === 0);
    requireValid(payload.accounts.length > 0);
    return save(file, payload, dir);
  } finally {
    db.close();
  }
}
export function initialize(db, dir, models, base) {
  db.exec(
    "PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;",
  );
  const version = checkWorkspaceSchema(db);
  db.exec("PRAGMA journal_mode=WAL; BEGIN IMMEDIATE");
  try {
    if (db.prepare("PRAGMA user_version").get().user_version === 0) {
      let workspace = randomUUID();
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table'").get()) {
        verifyDb(db);
        const payload = snapshot(db, models, true);
        save(join(dir, "before-v1-" + randomUUID() + ".json"), payload);
        workspace = payload.workspace;
      }
      db.exec(base);
      db.exec(
        "CREATE TABLE installation(id TEXT PRIMARY KEY); CREATE TABLE audit(id TEXT PRIMARY KEY,workspace TEXT,actor TEXT,action TEXT,target TEXT,at INTEGER); CREATE TABLE pending_audit(id TEXT PRIMARY KEY,workspace TEXT,actor TEXT,action TEXT,target TEXT,at INTEGER); PRAGMA user_version=1;",
      );
      db.prepare("INSERT INTO installation VALUES(?)").run(workspace);
      verifyDb(db);
    }
    if (db.prepare("PRAGMA user_version").get().user_version === 1) {
      if (version === 1) {
        verifyDb(db);
        save(
          join(dir, "before-v2-" + randomUUID() + ".json"),
          snapshot(db, models),
        );
      }
      db.exec(`ALTER TABLE installation ADD COLUMN name TEXT;
        ALTER TABLE installation ADD COLUMN host TEXT;
        ALTER TABLE installation ADD COLUMN owner TEXT;
        UPDATE installation SET owner=(SELECT id FROM users WHERE slot=0 AND role='owner');
        ALTER TABLE users ADD COLUMN credential INTEGER NOT NULL DEFAULT 1;
        DELETE FROM sessions;
        ALTER TABLE sessions ADD COLUMN workspace TEXT;
        ALTER TABLE sessions ADD COLUMN credential INTEGER;
        ALTER TABLE sessions ADD COLUMN idle INTEGER;
        PRAGMA user_version=2;`);
      verifyDb(db);
    }
    if (db.prepare("PRAGMA user_version").get().user_version === 2) {
      verifyDb(db);
      if (version === 2)
        save(
          join(dir, "before-v3-" + randomUUID() + ".json"),
          snapshot(db, models),
        );
      migrateHistory(db);
    }
    if (db.prepare("PRAGMA user_version").get().user_version === 3) {
      verifyDb(db);
      if (version === 3 && db.prepare("SELECT 1 FROM users LIMIT 1").get())
        save(
          join(dir, "before-v4-" + randomUUID() + ".json"),
          snapshot(db, models),
        );
      migrateRooms(db);
    }
    if (db.prepare("PRAGMA user_version").get().user_version === 4) {
      verifyDb(db);
      if (version === 4 && db.prepare("SELECT 1 FROM users LIMIT 1").get())
        save(
          join(dir, "before-v5-" + randomUUID() + ".json"),
          snapshot(db, models),
        );
      db.exec(`CREATE TABLE agent_tokens(
        id TEXT PRIMARY KEY, issuer TEXT NOT NULL REFERENCES users(id),
        credential INTEGER NOT NULL, digest TEXT UNIQUE NOT NULL,
        label TEXT NOT NULL, expires INTEGER NOT NULL);
        CREATE TRIGGER invalidate_agent_tokens AFTER UPDATE OF role,credential ON users
        WHEN NEW.role NOT IN ('owner','admin') OR NEW.credential<>OLD.credential
        BEGIN DELETE FROM agent_tokens WHERE issuer=NEW.id; END;
        PRAGMA user_version=5;`);
    }
    if (db.prepare("PRAGMA user_version").get().user_version === 5) {
      verifyDb(db);
      if (version === 5 && db.prepare("SELECT 1 FROM users LIMIT 1").get())
        save(
          join(dir, "before-v6-" + randomUUID() + ".json"),
          snapshot(db, models),
        );
      db.exec(`ALTER TABLE journal ADD COLUMN origin TEXT CHECK(origin IN ('human','system','agent'));
      CREATE INDEX journal_time ON journal(at DESC,seq DESC);
      PRAGMA user_version=6;`);
    }
    if (db.prepare("PRAGMA user_version").get().user_version === 6) {
      verifyDb(db);
      if (version === 6 && db.prepare("SELECT 1 FROM users LIMIT 1").get())
        save(
          join(dir, "before-v7-" + randomUUID() + ".json"),
          snapshot(db, models),
        );
      db.exec(`ALTER TABLE room_reads RENAME TO old_reads;
      CREATE TABLE room_reads(actor TEXT NOT NULL REFERENCES users(id),project INTEGER NOT NULL,seq INTEGER NOT NULL REFERENCES room_messages(seq), task INTEGER NOT NULL DEFAULT -1 CHECK(task>=-1), PRIMARY KEY(actor,project,task));
      INSERT INTO room_reads(actor,project,seq) SELECT actor,project,seq FROM old_reads;
      DROP TABLE old_reads;
      CREATE INDEX IF NOT EXISTS task_messages ON room_messages(project,task,seq);
      PRAGMA user_version=7;`);
    }
    if (db.prepare("PRAGMA user_version").get().user_version === 7) {
      if (version === 7 && db.prepare("SELECT 1 FROM users LIMIT 1").get())
        save(
          join(dir, "before-v8-" + randomUUID() + ".json"),
          snapshot(db, models),
        );
      db.exec(
        "ALTER TABLE sessions ADD COLUMN client TEXT; PRAGMA user_version=8;",
      );
    }
    if (db.prepare("PRAGMA user_version").get().user_version === 8) {
      if (version === 8 && db.prepare("SELECT 1 FROM users LIMIT 1").get())
        save(
          join(dir, "before-v9-" + randomUUID() + ".json"),
          snapshot(db, models),
        );
      db.exec(`ALTER TABLE invites ADD COLUMN username TEXT;
      ALTER TABLE invites ADD COLUMN recipient TEXT;
      ALTER TABLE invites ADD COLUMN role TEXT;
      ALTER TABLE invites ADD COLUMN accepted INTEGER;
      PRAGMA user_version=9;`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
function readBackup(file, models) {
  const archive = readRecordings(file);
  const bundle = archive?.bundle ?? JSON.parse(readFileSync(file, "utf8"));
  const { manifest: meta, payload } = bundle;
  requireValid(Object.keys(bundle).length === 2);
  validate(payload, models);
  const expected = manifest(payload, archive?.media);
  requireValid(
    (equal(meta, expected) || equal(meta, { ...expected, excluded })) &&
      payload.accounts.length > 0,
  );
  return bundle;
}

// This check never opens the running database or creates a destination.
export function inspectBackup(file, models) {
  const { manifest: meta, payload } = readBackup(file, models);
  const board = JSON.parse(payload.data);
  const prefs = payload.accounts.map((user) => JSON.parse(user.prefs));
  return {
    ...meta,
    revision: payload.revision,
    inventory: {
      projects: board?.projects.length ?? 0,
      attachments: models.sourceStats(board ?? { tasks: [] }),
      procedures: board?.sops?.length ?? 0,
      privateDrafts: prefs.reduce(
        (n, p) => n + (p.procedureDrafts?.length ?? 0),
        0,
      ),
      privateChats: prefs.reduce((n, p) => n + (p.chats?.length ?? 0), 0),
      ...(payload.privateState ? {privateReviews:payload.privateState.rounds.length,connectionRequests:payload.privateState.connection_jobs.length,
        ...(payload.privateState.runs ? {workflowRuns:payload.privateState.runs.length} : {})}:{}),
      boardMessages: payload.roomMessages?.length ?? 0,
      historyEntries: payload.history?.length ?? 0,
      schedulesToPause: board?.recurring?.filter((r) => !r.paused).length ?? 0,
    },
  };
}

export function restore(file, destination, models, base) {
  const { manifest: meta, payload } = readBackup(file, models);
  mkdirSync(destination, { mode: 0o700 });
  const marker = join(destination, ".restoring");
  writeFileSync(marker, "Recovery in progress", { flag: "wx", mode: 0o600 });
  const path = join(destination, "veritas.sqlite");
  const expected = structuredClone(payload);
  delete expected.privateState;
  const db = new DatabaseSync(path);
  try {
    initialize(db, destination, models, base);
    db.exec("BEGIN IMMEDIATE");
    db.prepare("UPDATE installation SET id=?,name=?,host=?,owner=?").run(
      payload.workspace,
      payload.team?.name ?? null,
      payload.team?.host ?? null,
      payload.accounts[0].id,
    );
    const restored = JSON.parse(payload.data);
    for (const user of expected.accounts) {
      if (user.slot && user.role !== "removed") user.role = "viewer";
      const profile = JSON.parse(user.prefs);
      if (restored && profile.notices?.some(n => n.reason === "review")) {
        pruneInbox(profile, restored, user);
        user.prefs = JSON.stringify(profile);
      }
    }
    // Only the original owner retains review authority after restore.
    for (const task of restored?.tasks ?? []) {
      if (task.decision !== "Approved") continue;
      const reviewer = task.events.findLast(e => e[3] === "decision")?.[0];
      if (reviewer !== 0 || task.reviewer > 0)
        task.decision = "Earlier decision · review updated work";
    }
    for (const r of restored?.recurring || []) r.paused = true;
    if (restored) expected.data = JSON.stringify(restored);
    db.prepare("UPDATE board SET revision=?,data=? WHERE id=1").run(
      payload.revision,
      expected.data,
    );
    for (const u of expected.accounts)
      db.prepare(
        "INSERT INTO users(slot,id,username,name,role,prefs,version) VALUES(?,?,?,?,?,?,?)",
      ).run(
        u.slot,
        u.id,
        u.username,
        u.name,
        u.role,
        u.prefs,
        u.version,
      );
    for (const [table, events] of [
      ["audit", payload.audit],
      ["pending_audit", payload.pending],
    ])
      for (const e of events)
        db.prepare("INSERT INTO " + table + " VALUES(?,?,?,?,?,?)").run(
          e.id,
          e.workspace,
          e.actor,
          e.action,
          e.target,
          e.at,
        );
    verifyDb(db);
    for (const row of payload.history ?? []) insertEntry(db, row);
    restoreRooms(db, payload);
    expected.roomMessages ??= [];
    expected.roomReads ??= [];
    expected.history ??= [];
    requireValid(equal(snapshot(db, models), expected));
    const event = {
      id: randomUUID(), workspace: payload.workspace, actor: "operator",
      action: "restore", target: null, at: Date.now(),
    };
    db.prepare("INSERT INTO audit VALUES(?,?,?,?,?,?)").run(
      event.id, event.workspace, event.actor, event.action, event.target, event.at,
    );
    expected.audit.push(event);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  // Reopen before clearing the startup guard. The portable snapshot deliberately
  // omits credentials and the operator binding, so verify those separately.
  const persisted = new DatabaseSync(path, { readOnly: true });
  try {
    persisted.exec("BEGIN");
    verifyDb(persisted);
    requireValid(equal(snapshot(persisted, models), expected));
    const installations = persisted.prepare("SELECT owner FROM installation").all();
    requireValid(installations.length === 1 && installations[0].owner === expected.accounts[0].id);
    requireValid(!persisted.prepare(
      "SELECT 1 FROM users WHERE password IS NOT NULL OR recovery IS NOT NULL LIMIT 1",
    ).get());
    for (const table of ["sessions", "invites", "agent_tokens"])
      requireValid(!persisted.prepare("SELECT 1 FROM " + table + " LIMIT 1").get());
  } finally {
    persisted.close();
  }
  restorePrivate(destination,payload.workspace,payload.privateState);
  if (meta.recordings) restoreRecordings(file, destination, payload, meta);
  unlinkSync(marker);
  return {
    owner: payload.accounts[0].username,
    locked: payload.accounts.length,
    counts: meta.counts,
  };
}
export function refuseIncomplete(dir, planning = false) {
  const root = lstatSync(dir, { throwIfNoEntry: false });
  if (!root) return;
  if (
    !root.isDirectory() ||
    (process.getuid && (root.uid !== process.getuid() || root.mode & 0o077))
  )
    throw Error(
      "Choose a private workspace directory owned by the current user.",
    );
  const file = lstatSync(join(dir, "veritas.sqlite"), {
    throwIfNoEntry: false,
  });
  if (file && (!file.isFile() || file.nlink !== 1))
    throw Error("Expected a standalone workspace database file.");
  if (existsSync(join(dir, ".restoring")))
    throw Error("Incomplete recovery. Restore to another fresh directory.");
  if (
    !file &&
    readdirSync(dir).some((name) => !planning || name !== "team-plan.json")
  )
    throw Error(
      "Choose an empty directory for a new workspace. Existing files cannot be adopted.",
    );
}

export function saveSnapshot(sql, models, path) {
  verifyDb(sql);
  return save(path, snapshot(sql, models), dirname(sql.location()));
}
