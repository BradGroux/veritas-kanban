import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import {
  backupWorkspace,
  restoreWorkspace,
  digest,
  prepareTeam,
  storage,
} from "../store.js";
import { credentials } from "./support.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "vk-enrollment-"));
  const dir = join(root, "team");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const args = [dir, "studio.example.ts.net", "Studio", credentials.username];
  const plan = prepareTeam(...args);
  assert.equal(plan.status, "awaiting confirmation");
  const confirm = [...args, plan.workspace];
  const sql = new DatabaseSync(join(dir, "veritas.sqlite"));
  t.after(() => sql.close());
  const get = (q) => sql.prepare(q).get();
  function empty() {
    assert.equal(get("select id from installation").id, plan.workspace);
    assert.match(get("select owner from installation").owner, /^[0-9a-f-]{36}$/);
    for (const table of [
      "users",
      "sessions",
      "audit",
      "pending_audit",
      "invites",
    ])
      assert.equal(get("select count(*) n from " + table).n, 0);
  }
  empty();
  return { dir, args, confirm, sql, get, plan, empty };
}

for (const point of [
  "INSERT INTO users(slot,id,username,name,role,recovery,prefs)",
  "INSERT INTO audit VALUES",
  "COMMIT",
]) {
  test("Operator restart before " + point, async (t) => {
    const { dir, args, confirm, sql, get, plan, empty } = fixture(t);
    // Terminate only the disposable child, with an open SQLite transaction.
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
 import {DatabaseSync} from "node:sqlite";
 import {prepareTeam} from "./store.js";
 let enrolling=false;
 for(const method of ["prepare","exec"]){
   const original=DatabaseSync.prototype[method];
   DatabaseSync.prototype[method]=function(q,...args){
     if(q==="BEGIN EXCLUSIVE") enrolling=true;
     if(enrolling && q.startsWith(process.argv[1])) process.kill(process.pid,"SIGKILL");
     return original.call(this,q,...args);
   }
 }
 prepareTeam(...process.argv.slice(2));
 `,
        point,
        ...confirm,
      ],
      { timeout: 15000 },
    );
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    empty();
    assert.deepEqual(prepareTeam(...args), plan);
    const result = prepareTeam(...confirm);
    assert.equal(result.status, "enrolled");
    assert.equal(result.workspace, plan.workspace);
    assert.equal(statSync(result.keyFile).mode & 0o777, 0o600);
    assert.ok(statSync(result.backup).size > 0);
    assert.equal(prepareTeam(...confirm).status, "already enrolled");
    assert.equal(get("select count(*) n from users").n, 1);
    assert.equal(get("select count(*) n from audit").n, 1);
    const actor = get("select id from users where role='owner'").id;
    assert.equal(get("select owner from installation").owner, actor);
    const keys = readdirSync(dir).filter((n) => n.endsWith(".key"));
    assert.equal(
      keys.length,
      1,
      "Only the committed enrollment key should remain",
    );
    for (const role of ["member", "removed"]) {
      sql.prepare("update users set role=? where id=?").run(role, actor);
      assert.throws(() => prepareTeam(...confirm));
      assert.equal(get("select role from users").role, role);
    }
  });
}

test("Team owner audit rollback, private reset and durable logout", async (t) => {
  const { dir, args, confirm, sql, plan, empty } = fixture(t);
  sql.exec(
    "CREATE TRIGGER offline BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'offline'); END",
  );
  assert.throws(() => prepareTeam(...confirm), /offline/);
  empty();
  assert.equal(readdirSync(dir).filter((n) => n.endsWith(".key")).length, 0);
  sql.exec("DROP TRIGGER offline");
  assert.deepEqual(prepareTeam(...args), plan);
  const result = prepareTeam(...confirm);
  const key = readFileSync(result.keyFile, "utf8").trim();
  let db = storage(dir);
  try {
    const first = await db.auth("recover", { ...credentials, code: key });
    const reset = db.operatorReset(credentials.username);
    assert.equal(db.session(first.key), undefined);
    await assert.rejects(
      db.auth("recover", { ...credentials, code: first.recovery }),
    );
    const second = await db.auth("recover", { ...credentials, code: reset });
    db.logout(second.key);
    db.close();
    db = storage(dir);
    assert.equal(db.session(second.key), undefined);
    const rows = sql.prepare("select * from audit order by rowid").all();
    assert.deepEqual(
      rows.map((r) => r.action),
      ["setup", "recover", "operatorReset", "denied", "recover", "logout"],
    );
    assert.deepEqual(
      rows.map((r) => r.actor),
      [
        "operator",
        first.actor,
        "operator",
        "anonymous",
        first.actor,
        first.actor,
      ],
    );
    assert.ok(rows.every((r) => r.workspace === plan.workspace));
    for (const secret of [
      key,
      reset,
      first.key,
      first.recovery,
      second.key,
      second.recovery,
      credentials.password,
    ])
      assert.ok(!JSON.stringify([result, rows]).includes(secret));
  } finally {
    db.close();
  }
});

test("Owner survives a key delivery failure and can recover once", async (t) => {
  const { dir, confirm, get, plan } = fixture(t);
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import fs from "node:fs";
 import {syncBuiltinESMExports} from "node:module";
 const write=fs.writeFileSync;
 fs.writeFileSync=(path,...rest)=>{
   if(String(path).endsWith(".key")) throw Error("simulated write failure");
   return write(path,...rest);
 };
 syncBuiltinESMExports();
 process.argv.splice(1,0,"workspace.js");
 await import("./workspace.js");
 `,
      "enroll-team",
      ...confirm,
    ],
    { encoding: "utf8" },
  );
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Team owner enrolled.*operator reset/);
  assert.equal(child.stdout, "");
  assert.equal(prepareTeam(...confirm).status, "already enrolled");
  assert.equal(get("select count(*) n from users").n, 1);
  assert.equal(get("select count(*) n from audit where action='setup'").n, 1);
  const reset = spawnSync(
    process.execPath,
    ["server.js", "reset", credentials.username],
    { env: { VERITAS_DATA: dir }, encoding: "utf8" },
  );
  assert.equal(reset.status, 0, reset.stderr);
  const code = readFileSync(JSON.parse(reset.stdout).keyFile, "utf8").trim();
  assert.ok(!reset.stdout.includes(code));
  const db = storage(dir);
  try {
    const owner = await db.auth("recover", { ...credentials, code });
    assert.equal(owner.actor, get("select owner from installation").owner);
    assert.equal(plan.workspace, get("select id from installation").id);
    await assert.rejects(db.auth("recover", { ...credentials, code }));
  } finally {
    db.close();
  }
});

test("Only an approved dry run on a stopped workspace can create the first owner", (t) => {
  const { dir, args, confirm, sql, empty } = fixture(t);
  assert.throws(() =>
    prepareTeam(...args.slice(0, 3), "alternate", confirm.at(-1)),
  );
  assert.throws(() => prepareTeam(...args, "wrong"));
  assert.throws(() => prepareTeam(join(dir, "unplanned"), ...confirm.slice(1)));
  sql.exec("BEGIN IMMEDIATE");
  try {
    assert.throws(() => prepareTeam(...confirm), /locked|busy/);
  } finally {
    sql.exec("ROLLBACK");
  }
  empty();
  assert.equal(prepareTeam(...confirm).status, "enrolled");
});

test("Restart preserves the session binding and reset invalidates previous credentials", async (t) => {
  const { dir, confirm, sql, plan } = fixture(t);
  const { keyFile } = prepareTeam(...confirm);
  let db = storage(dir);
  try {
    const first = await db.auth("recover", {
      ...credentials,
      code: readFileSync(keyFile, "utf8").trim(),
    });
    db.close();
    db = storage(dir);
    const actor = db.session(first.key);
    const row = sql
      .prepare("select * from sessions where user=?")
      .get(actor.id);
    assert.equal(row.workspace, plan.workspace);
    assert.equal(row.key, digest(first.key));
    assert.notEqual(row.key, first.key);
    assert.equal(row.credential, actor.credential);
    // Start the asynchronous password check before the operator revokes it.
    const pendingLogin = db.auth("login", credentials);
    const reset = db.operatorReset(credentials.username);
    await assert.rejects(pendingLogin, { status: 403 });
    assert.equal(sql.prepare("SELECT count(*) AS n FROM sessions").get().n, 0);
    const second = await db.auth("recover", { ...credentials, code: reset });
    db.close();
    db = storage(dir);
    assert.equal(db.session(first.key), undefined);
    assert.equal(db.session(second.key).id, actor.id);
    assert.ok(db.session(second.key).credential > row.credential);
  } finally {
    db.close();
  }
});

test("Simultaneous operator reset and browser sign-out stay revoked after older restore", async (t) => {
  const { dir, confirm } = fixture(t);
  const file = join(dir, "..", "earlier.json");
  const destination = join(dir, "..", "restored");
  const { keyFile } = prepareTeam(...confirm);
  const code = readFileSync(keyFile, "utf8").trim();
  const db = storage(dir);
  let original;
  try {
    original = await db.auth("recover", { ...credentials, code });
  } finally {
    db.close();
  }
  backupWorkspace(dir, file);
  const source = `
 import {workerData as data,parentPort} from "node:worker_threads";
 import {storage} from "${new URL("../store.js", import.meta.url).href}";
 const db=storage(data.dir);
 try{
 parentPort.postMessage("ready");
 if(Atomics.wait(data.gate,0,0,10000)==="timed-out")throw Error("Barrier timed out");
 if(data.reset)db.operatorReset(data.username);
 else db.logout(data.key);
 }finally{db.close()}
 `;
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const workers = [true, false].map(
    (reset) =>
      new Worker(
        new URL("data:text/javascript," + encodeURIComponent(source)),
        {
          workerData: {
            dir,
            reset,
            gate,
            username: credentials.username,
            key: original.key,
          },
        },
      ),
  );
  t.after(() => Promise.all(workers.map((w) => w.terminate())));
  const ready = await Promise.all(workers.map((w) => once(w, "message")));
  assert.deepEqual(ready, [["ready"], ["ready"]]);
  const done = Promise.all(workers.map((w) => once(w, "exit")));
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  assert.deepEqual(await done, [[0], [0]]);
  restoreWorkspace(file, destination);
  for (const location of [dir, destination]) {
    const current = storage(location);
    try {
      assert.equal(current.session(original.key), undefined);
      await assert.rejects(current.auth("login", credentials));
      for (const token of [code, original.recovery])
        await assert.rejects(
          current.auth("recover", { ...credentials, code: token }),
        );
    } finally {
      current.close();
    }
  }
});

test("Confirming a team plan only inserts the reserved owner and audit row", t => {
  const { args, confirm, sql, get, plan } = fixture(t);
  sql.exec("UPDATE installation SET owner=NULL");
  assert.throws(() => prepareTeam(...confirm), /Repeat plan-team/);
  assert.deepEqual(prepareTeam(...args), plan);
  const reserved = get("SELECT * FROM installation");
  for (const {name} of sql.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    for (const op of ["UPDATE", "DELETE"])
      sql.exec(`CREATE TRIGGER deny_${op}_${name} BEFORE ${op} ON "${name}"
        BEGIN SELECT RAISE(ABORT,'unexpected change'); END`);
  }
  assert.equal(prepareTeam(...confirm).status, "enrolled");
  assert.deepEqual(get("SELECT * FROM installation"), reserved);
  assert.equal(get("SELECT id FROM users").id, reserved.owner);
  assert.equal(get("SELECT COUNT(*) AS n FROM audit").n, 1);
  assert.equal(prepareTeam(...confirm).status, "already enrolled");
});

test("Two operators confirming one plan publish one usable owner key", async (t) => {
  const { dir, confirm, get, plan } = fixture(t);
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const source = `
      import { parentPort, workerData } from "node:worker_threads";
      import { prepareTeam } from "${new URL("../store.js", import.meta.url)}";
      parentPort.postMessage("ready");
      if (Atomics.wait(workerData.gate, 0, 0, 10000) === "timed-out")
        throw Error("Confirmation barrier timed out");
      try {
        parentPort.postMessage(prepareTeam(...workerData.confirm));
      } catch (error) {
        if (!/locked|busy/.test(error.message)) throw error;
        parentPort.postMessage({ status: "busy" });
      }
  `;
  const workers = Array.from({ length: 2 }, () => new Worker(
    new URL("data:text/javascript," + encodeURIComponent(source)),
    { workerData: { confirm, gate } },
  ));
  t.after(() => Promise.all(workers.map(w => w.terminate())));
  const ready = await Promise.all(workers.map(w => once(w, "message")));
  assert.deepEqual(ready, [["ready"], ["ready"]]);
  const results = Promise.all(workers.map(w => once(w, "message")));
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  const replies = (await results).flat();
  const winners = replies.filter(r => r.status === "enrolled");
  assert.equal(winners.length, 1);
  const other = replies.find(r => r !== winners[0]);
  assert.ok(["busy", "already enrolled"].includes(other.status));
  assert.equal(other.keyFile, undefined);
  assert.equal(prepareTeam(...confirm).status, "already enrolled");
  assert.equal(get("SELECT count(*) n FROM users").n, 1);
  assert.equal(get("SELECT count(*) n FROM audit WHERE action='setup'").n, 1);
  assert.equal(readdirSync(dir).filter(name => name.endsWith(".key")).length, 1);
  const code = readFileSync(winners[0].keyFile, "utf8").trim();
  const db = storage(dir);
  t.after(() => db.close());
  const login = await db.auth("recover", { ...credentials, code });
  const actor = db.session(login.key);
  assert.equal(actor.role, "owner");
  assert.equal(db.read(actor).workspace, plan.workspace);
  await assert.rejects(db.auth("recover", { ...credentials, code }));
});
