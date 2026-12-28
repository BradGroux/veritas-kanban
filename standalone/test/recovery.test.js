import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  chmodSync,
  rmSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  existsSync,
  statSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import {
  storage,
  backupWorkspace,
  verifyWorkspaceBackup,
  restoreWorkspace,
  digest,
} from "../store.js";
import { credentials, readPrivateFixture } from "./support.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "vk7-recovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    dir: join(root, "source"),
    file: join(root, "workspace.json"),
    dest: join(root, "restored"),
  };
}
function db(dir) {
  return new DatabaseSync(join(dir, "veritas.sqlite"));
}
function cli(dir, ...args) {
  return JSON.parse(
    execFileSync(process.execPath, ["workspace.js", ...args], {
      env: { VERITAS_DATA: dir },
      encoding: "utf8",
    }),
  );
}
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
test("CLI restores shared and private data to a new store with no previous access", async (t) => {
  const { root, dir, dest, file } = fixture(t);
  const source = storage(dir);
  const owner = await source.auth("setup", credentials);
  const actor = source.session(owner.key);
  const { code } = source.admin(actor, "invite", { label: "First" });
  const invitee = { ...credentials, username: "writer", name: "Eli", code };
  const member = await source.auth("join", invitee);
  source.admin(actor, "role", { id: member.actor, role: "admin" });
  const pending = source.admin(actor, "invite", { label: "Pending" });
  const state = source.read(actor);
  const task = {
    id: 1,
    p: 0,
    title: "Launch pricing",
    watchers: [member.actor],
    s: 0,
    owner: 1,
    reviewer: 0,
    type: 0,
    minutes: 0,
    date: "",
    bin: "archive",
    sources: [{ name: "pricing.bin", bytes: "AP+A" }],
    checks: [["Check date", false]],
    events: [[0, "Draft", "today", "comment"]],
  };
  const board = {
    projects: ["Launch"],
    tasks: [task],
    types: ["Content"],
    templates: [["Pricing", "Check dates"]],
    messages: [[0, "Hello", "today", 0]],
    sops: [{ name: "Mail", steps: ["Check dates"] }],
  };
  const chats = [
    {
      id: crypto.randomUUID(),
      title: "Private",
      project: 0,
      messages: [{ author: "Sam", body: "Private draft", time: "today" }],
    },
  ];
  source.write(actor, {
    ...state,
    name: actor.name,
    data: { ...state.prefs, ...board, chats },
  });
  source.discussion.action(source.session(member.key), {
    workspace: source.workspace,
    action: "send",
    project: 0,
    task: null,
    request: crypto.randomUUID(),
    body: "Shared rehearsal note",
  });
  const audit = source.auditLog(actor, {});
  assert.equal(audit.before, null);
  assert.deepEqual(
    new Set(audit.items.map((row) => row.category)),
    new Set(["access", "tasks", "workspace", "messages"]),
  );
  const before = source.read(source.session(owner.key));
  const metadata = cli(dir, "backup", file);
  assert.equal(metadata.counts.tasks, 1);
  assert.equal(metadata.counts.accounts, 2);
  const backup = readPrivateFixture(file);
  const missing = join(root, "unused");
  const verified = cli(missing, "verify", file);
  assert.equal(existsSync(missing), false);
  assert.equal(readPrivateFixture(file), backup);
  assert.equal(verified.sha256, metadata.sha256);
  assert.equal(verified.revision, before.revision);
  assert.deepEqual(verified.inventory.attachments, {
    files: 1,
    bytes: 3,
    archivedFiles: 1,
  });
  assert.equal(verified.inventory.procedures, 1);
  assert.equal(verified.inventory.privateChats, 1);
  assert.equal(verified.inventory.projects, 1);
  assert.equal(
    verified.counts.audit +
      verified.counts.pending +
      verified.inventory.historyEntries +
      verified.inventory.boardMessages,
    audit.items.length,
  );
  assert.doesNotMatch(
    JSON.stringify(verified),
    /pricing.bin|Launch pricing|Private draft|samlee/,
  );
  for (const value of [
    credentials.password,
    actor.password,
    owner.key,
    owner.recovery,
    member.key,
    member.recovery,
    pending.code,
    code,
    digest(pending.code),
    digest(owner.key),
    digest(owner.recovery),
  ])
    assert.ok(!backup.includes(value));
  source.admin(actor, "revoke", { id: before.invites[0].id });
  source.operatorReset(actor.username);
  source.operatorReset("writer");
  assert.throws(() => backupWorkspace(dir, file), { code: "EEXIST" });
  assert.throws(() => restoreWorkspace(file, dir), { code: "EEXIST" });
  assert.equal(source.session(owner.key), undefined);
  source.close();
  const report = cli(dir, "restore", file, dest);
  assert.equal(report.locked, 2);
  // Compare every exported field before the first login changes account state.
  const copy = join(root, "roundtrip.json");
  cli(dest, "backup", copy);
  const original = JSON.parse(backup);
  const roundtrip = read(copy);
  assert.deepEqual(verified.counts, {
    accounts: 2,
    tasks: 1,
    audit: original.payload.audit.length,
    pending: 0,
  });
  assert.deepEqual(report.counts, verified.counts);
  assert.deepEqual(verified.inventory, {
    projects: 1,
    attachments: { files: 1, bytes: 3, archivedFiles: 1 },
    procedures: 1,
    privateDrafts: 0,
    privateChats: 1,
    boardMessages: 1,
    historyEntries: original.payload.history.length,
    schedulesToPause: 0,
  });
  assert.deepEqual(cli(dest, "verify", copy).inventory, verified.inventory);
  const expected = structuredClone(original.payload);
  expected.accounts[1].role = "viewer";
  const added = roundtrip.payload.audit.filter((event) => event.action === "restore");
  assert.equal(added.length, 1);
  assert.equal(added[0].actor, "operator");
  roundtrip.payload.audit = roundtrip.payload.audit.filter((event) => event.action !== "restore");
  assert.deepEqual(roundtrip.payload, expected);
  for (const field of Object.keys(verified.counts)) {
    const changed = structuredClone(original);
    changed.manifest.counts[field]++;
    const path = join(root, "wrong-" + field + ".json");
    writeFileSync(path, JSON.stringify(changed), { mode: 0o600 });
    assert.throws(() => verifyWorkspaceBackup(path));
    assert.throws(() => restoreWorkspace(path, missing));
    assert.equal(existsSync(missing), false);
  }
  const restored = storage(dest);
  assert.equal(restored.initial(), false);
  assert.equal(restored.session(owner.key), undefined);
  assert.equal(restored.session(member.key), undefined);
  for (const [action, b] of [
    ["login", credentials],
    ["login", invitee],
    ["recover", { ...credentials, code: owner.recovery }],
    ["recover", { ...invitee, code: member.recovery }],
    ["join", { ...credentials, username: "third", code: pending.code }],
  ]) {
    await assert.rejects(restored.auth(action, b), { status: 403 });
  }
  const { keyFile } = JSON.parse(
    execFileSync(process.execPath, ["server.js", "reset", report.owner], {
      env: { VERITAS_DATA: dest },
      encoding: "utf8",
    }),
  );
  const reset = readPrivateFixture(keyFile).trim();
  rmSync(keyFile);
  const fresh = await restored.auth("recover", {
    ...credentials,
    code: reset,
    password: "entirely new test phrase",
  });
  const after = restored.read(restored.session(fresh.key));
  const recovered = restored.auditLog(restored.session(fresh.key), {});
  const keys = new Set(audit.items.map((row) => row.key));
  assert.deepEqual(
    recovered.items.filter((row) => keys.has(row.key)),
    audit.items,
  );
  for (const action of ["restore", "operatorReset"])
    assert.ok(
      recovered.items.some(
        (row) => row.action === action && row.actor === "operator",
      ),
    );
  assert.doesNotMatch(
    JSON.stringify(recovered),
    /Shared rehearsal note|Private draft|Launch pricing/,
  );
  assert.deepEqual(after.shared, before.shared);
  assert.deepEqual(after.prefs, before.prefs);
  assert.equal(after.accounts[1].role, "viewer");
  assert.equal(after.accounts[1].id, member.actor);
  assert.equal(after.invites.length, 0);
  const code2 = restored.admin(restored.session(fresh.key), "resetMember", {
    id: member.actor,
  }).code;
  const user = await restored.auth("recover", {
    ...invitee,
    code: code2,
    password: "another new test phrase",
  });
  const view = restored.read(restored.session(user.key));
  assert.equal(view.prefs.chats, undefined);
  assert.throws(() => restored.auditLog(restored.session(user.key), {}), {
    status: 403,
  });
  const { archivedAt } = before.shared.tasks[0];
  assert.ok(Number.isSafeInteger(archivedAt));
  assert.deepEqual(view.shared, {
    ...board,
    tasks: [{ ...board.tasks[0], archivedAt }],
  });
  restored.close();
  // Even an internally consistent bundle must meet live write limits.
  for (const [key, length, count] of [
    ["one", 262145, 1],
    ["total", 262144, 8],
  ]) {
    const bundle = read(file);
    const saved = JSON.parse(bundle.payload.data);
    saved.tasks[0].sources = Array.from({ length: count }, () => ({
      name: "data.bin",
      bytes: Buffer.alloc(length).toString("base64"),
    }));
    bundle.payload.data = JSON.stringify(saved);
    bundle.manifest.sha256 = digest(JSON.stringify(bundle.payload));
    const oversized = join(root, key + ".json");
    writeFileSync(oversized, JSON.stringify(bundle));
    assert.throws(() => verifyWorkspaceBackup(oversized), /Source file/);
    assert.throws(() => restoreWorkspace(oversized, missing), /Source file/);
    assert.equal(existsSync(missing), false);
  }
  const damaged = read(file);
  const bad = join(root, "bad.json");
  writeFileSync(bad, JSON.stringify({ ...damaged, extra: true }));
  assert.throws(() => verifyWorkspaceBackup(bad));
  assert.throws(() => restoreWorkspace(bad, missing));
  assert.equal(existsSync(missing), false);
  const altered = JSON.parse(damaged.payload.data);
  altered.tasks[0].sources[0].bytes = "AQIDBA==";
  damaged.payload.data = JSON.stringify(altered);
  writeFileSync(bad, JSON.stringify(damaged));
  assert.throws(() => verifyWorkspaceBackup(bad));
  assert.throws(() => restoreWorkspace(bad, missing));
  assert.equal(existsSync(missing), false);
  damaged.payload.data = read(file).payload.data;
  damaged.payload.accounts.pop();
  writeFileSync(bad, JSON.stringify(damaged));
  assert.throws(() => restoreWorkspace(bad, join(root, "unsafe")));
  assert.ok(!existsSync(join(root, "unsafe")));
});
test("Migration snapshots a populated unversioned database and refuses unknown tables and future versions", async (t) => {
  const { dir, dest, file } = fixture(t);
  const store = storage(dir);
  const owner = await store.auth("setup", credentials);
  store.close();
  const sql = db(dir);
  sql.exec(
    "ALTER TABLE invites DROP COLUMN accepted; ALTER TABLE invites DROP COLUMN role; ALTER TABLE invites DROP COLUMN recipient; ALTER TABLE invites DROP COLUMN username; ALTER TABLE sessions DROP COLUMN client; DROP TRIGGER invalidate_agent_tokens; DROP TABLE agent_tokens; DROP TABLE room_reads; DROP TABLE room_messages; DROP TABLE journal;DROP TABLE stream;DROP TABLE mutations;ALTER TABLE users DROP COLUMN credential;ALTER TABLE sessions DROP COLUMN workspace;ALTER TABLE sessions DROP COLUMN credential;ALTER TABLE sessions DROP COLUMN idle;DROP TABLE audit;DROP TABLE pending_audit;DROP TABLE installation;PRAGMA user_version=0;CREATE TABLE extra(data TEXT)",
  );
  assert.throws(() => storage(dir));
  assert.equal(sql.prepare("PRAGMA user_version").get().user_version, 0);
  sql.exec("DROP TABLE extra");
  const next = storage(dir);
  assert.equal(next.session(owner.key), undefined);
  assert.equal((await next.auth("login", credentials)).actor, owner.actor);
  next.close();
  const files = readdirSync(dir).filter((n) => n.startsWith("before-v1-"));
  assert.equal(files.length, 1);
  const path = join(dir, files[0]);
  assert.equal(read(path).payload.accounts[0].id, owner.actor);
  restoreWorkspace(path, dest);
  const recovered = storage(dest);
  assert.equal(recovered.session(owner.key), undefined);
  recovered.close();
  sql.exec("PRAGMA user_version=200");
  assert.throws(() => storage(dir), /newer version/);
  assert.throws(() => backupWorkspace(dir, file));
  assert.equal(sql.prepare("PRAGMA user_version").get().user_version, 200);
  sql.close();
});
test("Audit outage rolls back grants and reset but preserves revocations across restart", async (t) => {
  const { dir } = fixture(t);
  let store = storage(dir);
  const sql = db(dir);
  const fail = () =>
    sql.exec(
      "CREATE TRIGGER offline BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'offline'); END",
    );
  const resume = () => sql.exec("DROP TRIGGER offline");
  fail();
  await assert.rejects(store.auth("setup", credentials), /offline/);
  assert.ok(store.initial());
  resume();
  const owner = await store.auth("setup", credentials);
  const actor = store.session(owner.key);
  const { code } = store.admin(actor, "invite", { label: "Invite" });
  const member = { ...credentials, username: "writer", code };
  fail();
  await assert.rejects(store.auth("join", member), /offline/);
  assert.equal(store.read(actor).invites.length, 1);
  assert.throws(() => store.operatorReset(actor.username), /offline/);
  await assert.rejects(
    store.auth("recover", { ...credentials, code: owner.recovery }),
    /offline/,
  );
  assert.ok(store.session(owner.key));
  resume();
  const joined = await store.auth("join", member);
  const invite = store.admin(actor, "invite", { label: "Revoke" });
  fail();
  store.admin(actor, "role", { id: joined.actor, role: "viewer" });
  assert.equal(store.session(joined.key).role, "viewer");
  assert.throws(
    () => store.admin(actor, "role", { id: joined.actor, role: "admin" }),
    /offline/,
  );
  sql.exec(
    "CREATE TRIGGER no_receipt BEFORE INSERT ON pending_audit BEGIN SELECT RAISE(ABORT,'offline'); END",
  );
  assert.throws(() => store.logout(joined.key), { status: 503 });
  assert.ok(store.session(joined.key));
  sql.exec("DROP TRIGGER no_receipt");
  assert.throws(
    () => store.admin(actor, "resetMember", { id: joined.actor }),
    /offline/,
  );
  assert.ok(store.session(joined.key));
  store.admin(actor, "revoke", { id: store.read(actor).invites[0].id });
  store.logout(owner.key);
  assert.equal(store.session(owner.key), undefined);
  assert.equal(sql.prepare("SELECT count(*) n FROM pending_audit").get().n, 3);
  store.close();
  resume();
  store = storage(dir);
  assert.equal(store.session(owner.key), undefined);
  await assert.rejects(
    store.auth("join", { ...member, username: "third", code: invite.code }),
    { status: 403 },
  );
  assert.equal(sql.prepare("SELECT count(*) n FROM pending_audit").get().n, 0);
  const rows = sql.prepare("SELECT * FROM audit ORDER BY rowid").all();
  assert.deepEqual(
    rows.map((r) => r.action),
    ["setup", "invite", "join", "invite", "role", "revoke", "logout", "denied"],
  );
  const workspace = sql.prepare("SELECT id FROM installation").get().id;
  assert.ok(
    rows.every(
      (e) =>
        e.workspace === workspace &&
        [owner.actor, joined.actor, "anonymous"].includes(e.actor),
    ),
  );
  for (const value of [
    owner.key,
    actor.password,
    owner.recovery,
    credentials.password,
    code,
    invite.code,
    joined.key,
    joined.recovery,
  ])
    assert.ok(!JSON.stringify(rows).includes(value));
  sql.close();
  store.close();
});

test("Interrupted schema 9 upgrade keeps a verified snapshot and rolls back without granting access", async (t) => {
  const { dir, dest, file, root } = fixture(t);
  const original = storage(dir);
  const owner = await original.auth("setup", credentials);
  const actor = original.session(owner.key);
  const { code } = original.admin(actor, "invite", { label: "Writer" });
  const member = await original.auth("join", {
    ...credentials,
    username: "writer",
    name: "Writer",
    code,
  });
  const state = original.read(actor);
  const binary = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const attachment = { name: "release.bin", bytes: binary.toString("base64") };
  original.write(actor, {
    ...state,
    name: actor.name,
    data: {
      ...state.prefs,
      dark: true,
      projects: ["Release"],
      messages: [],
      templates: [],
      types: ["Content"],
      tasks: [
        {
          id: 1,
          p: 0,
          title: "Check document",
          s: 0,
          owner: 1,
          reviewer: 0,
          type: 0,
          minutes: 0,
          date: "",
          bin: "",
          checks: [],
          events: [],
          output: "Release notes",
          sources: [attachment],
        },
        {
          id: 2,
          p: 0,
          title: "Previous release",
          s: 0,
          owner: 0,
          reviewer: 1,
          type: 0,
          minutes: 0,
          date: "",
          bin: "archive",
          checks: [],
          events: [],
          sources: [{ name: "release.bin", bytes: "AP+A" }],
        },
      ],
    },
  });
  const pending = original.admin(actor, "invite", { label: "Pending" });
  const agent = original.admin(actor, "issueToken", {
    label: "Release counts",
    revision: original.read(actor).revision,
  });
  assert.ok(original.agentSummary(agent.code).agent);
  const baseline = original.read(original.session(owner.key));
  original.close();
  const sql = db(dir);
  sql.exec(
    "ALTER TABLE invites DROP COLUMN accepted;ALTER TABLE invites DROP COLUMN role;ALTER TABLE invites DROP COLUMN recipient;ALTER TABLE invites DROP COLUMN username;PRAGMA user_version=8;",
  );
  sql.close();
  const legacyDir = join(root, "legacy");
  mkdirSync(legacyDir, { mode: 0o700 });
  const archived = join(legacyDir, "file-backed.json");
  const legacy = JSON.stringify({
    tasks: baseline.shared.tasks,
    memberships: ["owner", "admin", "member", "reviewer", "read-only", "agent"]
      .flatMap(role => ["active", "disabled"].map(status => ({ role, status }))),
    settings: { dark: true, provider: "custom-release" },
    providers: ["custom-release", "custom-review"],
    attachments: ["notes.txt"],
  });
  writeFileSync(archived, legacy, { mode: 0o600 });
  writeFileSync(join(legacyDir, "notes.txt"), "Release notes", { mode: 0o600 });
  assert.throws(() => storage(legacyDir), /cannot be adopted/);
  assert.equal(existsSync(join(legacyDir, "veritas.sqlite")), false);
  backupWorkspace(dir, file);
  const expected = read(file);
  for (const mode of ["short", "interrupt"]) {
    const script = `
 import fs from "node:fs";
 import {syncBuiltinESMExports} from "node:module";
 import {DatabaseSync} from "node:sqlite";
 const write=fs.writeFileSync;
 fs.writeFileSync=function(path,data,...args){
   if(process.env.FAULT==="short"&&path.includes("before-v9-"))data=data.slice(0,-1);
   return write.call(this,path,data,...args);
 };
 syncBuiltinESMExports();
 const exec=DatabaseSync.prototype.exec;
 DatabaseSync.prototype.exec=function(sql){
   if(sql==="COMMIT")process.exit(72);
   return exec.call(this,sql);
 };
 const {storage}=await import("./store.js");
 try{storage(process.env.SOURCE)}catch(e){
   if(e.message==="Invalid or incomplete workspace backup.")process.exit(71);
   throw e;
 }`;
    assert.throws(
      () =>
        execFileSync(process.execPath, ["--input-type=module", "-e", script], {
          env: { SOURCE: dir, FAULT: mode },
        }),
      { status: mode === "short" ? 71 : 72 },
    );
    const check = db(dir);
    assert.equal(check.prepare("PRAGMA user_version").get().user_version, 8);
    assert.ok(
      !check
        .prepare("PRAGMA table_info(invites)")
        .all()
        .some((c) => c.name === "username"),
    );
    check.close();
  }
  const snapshots = () =>
    readdirSync(dir)
      .filter((n) => n.startsWith("before-v9-"))
      .map((n) => join(dir, n));
  assert.equal(snapshots().length, 2);
  const verified = snapshots().find(
    (f) => readFileSync(f, "utf8") === JSON.stringify(expected),
  );
  assert.ok(verified);
  assert.equal(statSync(verified).mode & 0o777, 0o600);
  assert.throws(() =>
    restoreWorkspace(
      snapshots().find((f) => f !== verified),
      dest,
    ),
  );
  assert.equal(existsSync(dest), false);
  const checkFiles = (shared) => {
    assert.deepEqual(
      Buffer.from(shared.tasks[0].sources[0].bytes, "base64"),
      binary,
    );
    assert.deepEqual(
      Buffer.from(shared.tasks[1].sources[0].bytes, "base64"),
      Buffer.from([0, 255, 128]),
    );
  };
  assert.deepEqual(verifyWorkspaceBackup(verified).inventory.attachments, {
    files: 2,
    bytes: 259,
    archivedFiles: 1,
  });
  const upgraded = storage(dir);
  const after = upgraded.read(upgraded.session(owner.key));
  checkFiles(after.shared);
  assert.deepEqual(after.shared, baseline.shared);
  assert.deepEqual(after.prefs, baseline.prefs);
  assert.equal(after.accounts[1].id, member.actor);
  upgraded.close();
  restoreWorkspace(verified, dest);
  const restored = storage(dest);
  assert.equal(restored.session(owner.key), undefined);
  assert.equal(restored.session(member.key), undefined);
  await assert.rejects(restored.auth("login", credentials), { status: 403 });
  const checkOldAccess = async () => {
    assert.equal(restored.session(owner.key), undefined);
    assert.equal(restored.session(member.key), undefined);
    assert.throws(() => restored.agentSummary(agent.code), { status: 401 });
    for (const [action, fields] of [
      ["login", credentials],
      ["login", { ...credentials, username: "writer" }],
      ["recover", { ...credentials, code: owner.recovery }],
      ["recover", { ...credentials, username: "writer", code: member.recovery }],
      ["join", { ...credentials, username: "third", code: pending.code }],
      ["join", { ...credentials, username: "fourth", code }],
    ]) await assert.rejects(restored.auth(action, fields), { status: 403 });
  };
  await checkOldAccess();
  const reset = restored.operatorReset(actor.username);
  const fresh = await restored.auth("recover", {
    ...credentials,
    code: reset,
    password: "new recovery phrase for test",
  });
  await checkOldAccess();
  const recovered = restored.read(restored.session(fresh.key));
  assert.deepEqual(recovered.shared, baseline.shared);
  checkFiles(recovered.shared);
  assert.deepEqual(recovered.prefs, baseline.prefs);
  assert.equal(recovered.accounts[1].id, member.actor);
  restored.close();
  assert.deepEqual(readdirSync(legacyDir).sort(), ["file-backed.json", "notes.txt"]);
  for (const f of [archived, join(legacyDir, "notes.txt")])
    assert.equal(statSync(f).mode & 0o777, 0o600);
  assert.equal(readFileSync(archived, "utf8"), legacy);
  assert.equal(
    readFileSync(join(legacyDir, "notes.txt"), "utf8"),
    "Release notes",
  );
});
test(
  "Workspace initialization refuses shared directories and links before opening SQLite",
  { skip: !process.getuid },
  (t) => {
    const { dir, root } = fixture(t);
    mkdirSync(dir);
    chmodSync(dir, 0o755);
    assert.throws(() => storage(dir), /private workspace/);
    chmodSync(dir, 0o700);
    const link = join(root, "alias");
    symlinkSync(dir, link);
    assert.throws(() => storage(link), /private workspace/);
    const target = join(root, "untouched");
    symlinkSync(target, join(dir, "veritas.sqlite"));
    assert.throws(() => storage(dir), /standalone workspace/);
    assert.equal(existsSync(target), false);
  },
);

test("Foreign SQLite workspace retains journal mode, version and provider routing", (t) => {
  const { dir } = fixture(t);
  mkdirSync(dir, { mode: 0o700 });
  const sql = db(dir);
  sql.exec(
    "CREATE TABLE providers(route TEXT); INSERT INTO providers VALUES('custom'); PRAGMA user_version=8;",
  );
  const journal = sql.prepare("PRAGMA journal_mode").get().journal_mode;
  sql.close();
  assert.throws(() => storage(dir), /standalone workspace/);
  const check = db(dir);
  assert.equal(
    check.prepare("PRAGMA journal_mode").get().journal_mode,
    journal,
  );
  assert.equal(check.prepare("PRAGMA user_version").get().user_version, 8);
  assert.equal(
    check.prepare("SELECT route FROM providers").get().route,
    "custom",
  );
  check.close();
});

test("Rejected standalone backup leaves no WAL or shared memory beside a closed foreign WAL database", (t) => {
  const { root, file } = fixture(t);
  const dir = join(root, "other #1 %");
  mkdirSync(dir, { mode: 0o700 });
  const sql = db(dir);
  sql.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE providers(route TEXT); INSERT INTO providers VALUES('fixture'); PRAGMA user_version=8;",
  );
  sql.close();
  const path = join(dir, "veritas.sqlite");
  const before = readFileSync(path);
  assert.deepEqual(readdirSync(dir), ["veritas.sqlite"]);
  assert.throws(() => backupWorkspace(dir, file));
  assert.equal(existsSync(file), false);
  assert.deepEqual(readdirSync(dir), ["veritas.sqlite"]);
  assert.deepEqual(readFileSync(path), before);
});

test("An older backup restores no access after token rotation and owner recovery", async (t) => {
  const { dir, file, dest } = fixture(t);
  const source = storage(dir);
  t.after(() => source.close());
  const first = await source.auth("setup", credentials);
  const actor = source.session(first.key);
  const issue = (store, user) => store.admin(user, "issueToken", {
    label: "Reporting",
    revision: store.read(user).revision,
  }).code;
  const previous = issue(source, actor);
  assert.ok(source.agentSummary(previous).agent);
  const pending = source.admin(actor, "invite", { label: "Reviewer" });
  cli(dir, "backup", file);
  const before = source.read(actor);
  source.admin(actor, "revokeToken", {
    id: before.agentTokens[0].id,
    revision: before.revision,
  });
  source.admin(actor, "revoke", { id: before.invites[0].id });
  assert.throws(() => source.agentSummary(previous), { status: 401 });
  const changed = { ...credentials, password: "new source test password" };
  const reset = source.operatorReset(actor.username);
  const second = await source.auth("recover", { ...changed, code: reset });
  const replacement = issue(source, source.session(second.key));
  assert.ok(source.agentSummary(replacement).agent);
  const backup = readPrivateFixture(file);
  for (const secret of [previous, replacement, first.key, first.recovery, pending.code, reset]) {
    assert.ok(!backup.includes(secret) && !backup.includes(digest(secret)));
  }

  cli(dir, "restore", file, dest);
  const restored = storage(dest);
  t.after(() => restored.close());
  const checkTokens = () => {
    for (const code of [previous, replacement])
      assert.throws(() => restored.agentSummary(code), { status: 401 });
  };
  checkTokens();
  for (const old of [first, second]) {
    assert.equal(restored.session(old.key), undefined);
    await assert.rejects(restored.auth("recover", { ...credentials, code: old.recovery }), { status: 403 });
  }
  for (const user of [credentials, changed])
    await assert.rejects(restored.auth("login", user), { status: 403 });
  await assert.rejects(restored.auth("join", {
    ...credentials, username: "reviewer", code: pending.code,
  }), { status: 403 });
  const fresh = await restored.auth("recover", {
    ...credentials, code: restored.operatorReset(actor.username),
    password: "restored workspace test password",
  });
  const owner = restored.session(fresh.key);
  assert.deepEqual(restored.read(owner).agentTokens, []);
  assert.deepEqual(restored.read(owner).invites, []);
  const current = issue(restored, owner);
  assert.ok(restored.agentSummary(current).agent);
  checkTokens();
  assert.ok(source.agentSummary(replacement).agent);
});

test("Private startup, interrupted restores and isolated retries under a permissive umask", async t => {
  const { start } = await import("./support.js");
  const { root, file, dir } = fixture(t);
  const previous = process.umask(0);
  let server;
  try {
    server = await start({ VERITAS_DATA: dir });
    const response = await fetch(server.url + "/api/setup", {
      method: "POST", headers: { origin: server.url, "content-type": "application/json" },
      body: JSON.stringify(credentials),
    });
    assert.equal(response.status, 200);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    for (const suffix of ["", "-wal", "-shm"])
      assert.equal(statSync(join(dir, "veritas.sqlite" + suffix)).mode & 0o777, 0o600);
    cli(dir, "backup", file);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.throws(() => restoreWorkspace(file, dir), { code: "EEXIST" });
    await server.stop();
    const original = readFileSync(file);
    const { spawnSync } = await import("node:child_process");
    const changes = {
      board: "UPDATE board SET revision=revision+1",
      audit: "DELETE FROM audit WHERE action='restore'",
      owner: "UPDATE installation SET owner=NULL",
      password: "UPDATE users SET password='fixture'",
      recovery: "UPDATE users SET recovery='fixture'",
      session: "INSERT INTO sessions(key) VALUES ('fixture')",
      invitation: "INSERT INTO invites(id) VALUES ('fixture')",
      token: "INSERT INTO agent_tokens SELECT 'fixture',id,1,'fixture','fixture',0 FROM users WHERE slot=0",
    };
    for (const phase of ["before", "after", "full", ...Object.keys(changes)]) {
      const destination = join(root, "crash-" + phase);
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import { DatabaseSync } from "node:sqlite";
        import { restoreWorkspace } from "./store.js";
        const [phase, file, dest, change] = process.argv.slice(1);
        const exec = DatabaseSync.prototype.exec;
        let restoring = false;
        const prepare = DatabaseSync.prototype.prepare;
        DatabaseSync.prototype.prepare = function(sql) {
          if (sql.startsWith("UPDATE installation SET id=")) restoring = true;
          return prepare.call(this, sql);
        };
        DatabaseSync.prototype.exec = function(sql) {
          if (restoring && sql === "COMMIT") {
            if (change) {
              exec.call(this, sql);
              return exec.call(this, change);
            }
            if (phase === "full") throw Object.assign(Error("disk full"), {code:"ENOSPC"});
            if (phase === "after") exec.call(this, sql);
            process.kill(process.pid, "SIGKILL");
          }
          return exec.call(this, sql);
        };
        try { restoreWorkspace(file, dest); }
        catch (e) {
          if (e.code === "ENOSPC") process.exit(72);
          if (change && e.message === "Invalid or incomplete workspace backup.") process.exit(73);
          throw e;
        }
      `, phase, file, destination, changes[phase] ?? ""], { timeout: 15000 });
      if (phase === "full") assert.equal(child.status, 72);
      else if (changes[phase]) assert.equal(child.status, 73, phase + ": " + child.stderr);
      else assert.equal(child.signal, "SIGKILL");
      assert.throws(() => storage(destination), /Incomplete recovery/);
      assert.throws(() => restoreWorkspace(file, destination), {code:"EEXIST"});
      assert.deepEqual(readFileSync(file), original);
    }
    for (const [index, suffix] of ["", "-wal", "-shm"].entries()) {
      const partial = join(root, "partial-" + index);
      mkdirSync(partial, {mode: 0o700});
      writeFileSync(join(partial, ".restoring"), "Recovery in progress", {mode: 0o600});
      const files = ["", "-wal", "-shm"].slice(0, index + 1);
      for (const ext of files)
        writeFileSync(join(partial, "veritas.sqlite" + ext), "incomplete" + ext, {mode: 0o600});
      assert.throws(() => storage(partial), /Incomplete recovery/);
      assert.throws(() => restoreWorkspace(file, partial), {code: "EEXIST"});
      for (const ext of files)
        assert.equal(readFileSync(join(partial, "veritas.sqlite" + ext), "utf8"), "incomplete" + ext);
      const retry = join(root, "retry-" + index);
      cli(dir, "restore", file, retry);
      assert.equal(statSync(join(retry, "veritas.sqlite")).mode & 0o777, 0o600);
      const restored = db(retry);
      try {
        assert.equal(restored.prepare("SELECT username FROM users WHERE slot=0").get().username, credentials.username);
      } finally { restored.close(); }
      assert.deepEqual(readFileSync(file), original, "source changed after " + suffix);
    }
  } finally {
    process.umask(previous);
    await server?.close();
  }
});

test("a restored check cannot pass when its cited file is missing", async (t) => {
  const { dir, dest, file, root } = fixture(t);
  const source = storage(dir);
  const owner = await source.auth("setup", credentials);
  const actor = source.session(owner.key);
  const state = source.read(actor);
  const task = {
    id: 1, p: 0, title: "Review prices", s: 0, owner: 0, reviewer: -1,
    type: 0, minutes: 0, date: "", bin: "", checks: [], events: [],
  };
  source.write(actor, { ...state, name: actor.name, data: {
    ...state.prefs, projects: ["Launch"], types: ["Content"],
    tasks: [task], templates: [], messages: [],
  }});
  source.close();
  backupWorkspace(dir, file);
  // Older imports may retain the citation without the attachment itself.
  const bundle = read(file);
  const board = JSON.parse(bundle.payload.data);
  const entry = (kind, fields) => ({
    kind, id: crypto.randomUUID(), at: Date.now(), actor: actor.id, task: 1, ...fields,
  });
  const goal = entry("create", { title: "Launch" });
  const check = entry("add", { goal: goal.id, method: "Test", title: "Price" });
  board.goalEvents = [goal, check, entry("record", {
    goal: goal.id, check: check.id, note: "See rate card", outcome: "Passed",
    revision: 1, edition: 1, source: 0,
  })];
  bundle.payload.data = JSON.stringify(board);
  bundle.manifest.sha256 = digest(JSON.stringify(bundle.payload));
  const legacy = join(root, "missing-file.json");
  writeFileSync(legacy, JSON.stringify(bundle));
  const before = verifyWorkspaceBackup(legacy);
  restoreWorkspace(legacy, dest);
  const copy = join(root, "restored.json");
  backupWorkspace(dest, copy);
  const after = verifyWorkspaceBackup(copy);
  assert.equal(after.counts.tasks, before.counts.tasks);
  assert.equal(after.counts.accounts, before.counts.accounts);
  assert.deepEqual(after.inventory.attachments, before.inventory.attachments);
  const restored = JSON.parse(read(copy).payload.data);
  assert.deepEqual(restored.goalEvents, board.goalEvents);
  const { projectGoals, evidenceTrail } = await import("../public/goals.js");
  const { evidenceState } = await import("../public/gates.js");
  const g = projectGoals(restored.goalEvents).get(goal.id);
  const accounts = [{ id: actor.id, role: "owner", name: actor.name }];
  assert.equal(evidenceState(restored.tasks[0], g, g.checks.get(check.id), accounts), "Needs recheck");
  const [row] = evidenceTrail({ ...restored, accounts }, 1);
  assert.equal(row.status, "Stale");
  assert.match(row.reason, /missing attachment/);
});
