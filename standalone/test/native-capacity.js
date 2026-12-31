// Untimed setup and restore for the native variant of capacity.js. The measured
// requests and the assertions on review history stay in the original harness.
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  workspaceFixture,
  privateKey,
  expect,
} from "../../scripts/rust-reference/identity-support.mjs";

const binary = process.env.VERITAS_TEST_NATIVE;
const local = { remote: false };
const call = async (client, method, body, status = 200) =>
  expect(await client.call(method, body, local), status, method);
function cli(dir, ...args) {
  const result = spawnSync(binary, args, {
    env: { PATH: "", VERITAS_DATA: dir },
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(result.status, 0, args[0] + " " + result.stderr);
  return JSON.parse(result.stdout);
}
export async function nativeTier(root, n, clients, agents, board) {
  assert.ok(isAbsolute(binary));
  const service = await workspaceFixture(root, "initial", binary);
  const backup = await workspaceFixture(root, "restored", binary);
  const { dir, login, planArgs } = service;
  const { workspace } = cli(dir, "plan-team", ...planArgs);
  // Drop the operator's reply pipe before enrollment can report success.
  // The key and team record must still be durable when the command exits.
  const child = spawn(binary, ["enroll-team", ...planArgs, workspace], {
    env: { PATH: "" },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15000,
  });
  child.stdout.destroy();
  let message = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    message += chunk;
  });
  const [exit] = await once(child, "close");
  assert.equal(exit, 1);
  assert.match(message, /Could not report the operator result/);
  assert.equal(cli(dir, "plan-team", ...planArgs).workspace, workspace);
  assert.equal(
    cli(dir, "enroll-team", ...planArgs, workspace).status,
    "already enrolled",
  );
  const keys = readdirSync(dir).filter((f) => f.endsWith(".key"));
  assert.equal(keys.length, 1);
  const db = new DatabaseSync(join(dir, "veritas-rust.sqlite"), {
    readOnly: true,
  });
  try {
    assert.equal(
      db.prepare("SELECT owner FROM preview_team").get().owner,
      db
        .prepare(
          "SELECT id FROM preview_accounts WHERE role='owner' AND slot=0",
        )
        .get().id,
    );
    for (const table of ["preview_accounts", "preview_identity_audit"])
      assert.equal(db.prepare("SELECT count(*) AS n FROM " + table).get().n, 1);
  } finally {
    db.close();
  }
  const code = await privateKey(service, join(dir, keys[0]));
  const owner = service.client();
  try {
    await service.start();
    await call(owner, "recover", { ...login, code });
    await call(service.client(), "recover", { ...login, code }, 403);
    clients.push(owner.session);
    for (let i = 1; i < n; i++) {
      const name = "user" + i;
      const invitation = await call(owner, "invite", {
        username: name,
        label: name,
        verified: true,
        role: i === 2 || i === 3 ? "reviewer" : "member",
      });
      const user = { ...login, username: name, name };
      const account = service.client();
      await call(account, "join", { ...user, code: invitation.code });
      await call(account, "login", user);
      clients.push(account.session);
    }
    const state = await call(owner, "state");
    await call(owner, "save", {
      workspace,
      revision: state.revision,
      version: state.version,
      mutation: crypto.randomUUID(),
      name: login.name,
      data: board(state.prefs),
    });
    for (let i = 0; i < 2; i++)
      agents.push(
        (
          await call(owner, "issueToken", {
            label: "Counts " + i,
            revision: (await call(owner, "state")).revision,
          })
        ).code,
      );
    const server = {
      url: service.origin,
      stop: service.stop,
      close: service.stop,
      restart: async () => {
        await service.stop();
        await service.start();
      },
    };
    async function recover(file, unsent, verifyReviews, reviewerSlots, sent) {
      cli(dir, "backup", file);
      cli(dir, "restore", file, backup.dir);
      const reset = cli(backup.dir, "reset", login.username);
      try {
        await backup.start({ hostname: service.host });
        for (const c of clients)
          assert.equal(
            (
              await call(
                backup.client({ actor: c.actor, cookie: c.cookie }),
                "state",
              )
            ).login,
            true,
          );
        const next = backup.client();
        await call(next, "recover", {
          ...login,
          password: "replacement test phrase 52",
          code: await privateKey(backup, reset.keyFile),
        });
        const restored = await call(next, "state");
        assert.equal(restored.shared.tasks[0].title, "Pending review");
        assert.ok(restored.accounts.slice(1).every((a) => a.role === "viewer"));
        await call(next, "save", unsent, 409);
        assert.equal(
          unsent.data.tasks[0].title,
          "Unsent draft across recovery",
        );
        const latest = await call(next, "state");
        assert.equal(latest.revision, restored.revision);
        assert.deepEqual(latest.shared, restored.shared);
      } finally {
        await backup.stop();
      }
      for (const location of [dir, backup.dir]) {
        const sql = new DatabaseSync(join(location, "veritas-rust.sqlite"), {
          readOnly: true,
        });
        try {
          const tasks = sql
            .prepare(
              "SELECT value FROM preview_record_items WHERE field='tasks' ORDER BY position",
            )
            .all()
            .map((r) => JSON.parse(r.value));
          verifyReviews(
            tasks,
            location === backup.dir ? reviewerSlots.filter(Boolean) : [1],
          );
          assert.equal(tasks[0].title, "Pending review");
          const ids = sql
            .prepare("SELECT request FROM preview_room_messages")
            .all()
            .map((r) => r.request);
          assert.equal(ids.length, sent.size);
          assert.deepEqual(new Set(ids), sent);
        } finally {
          sql.close();
        }
      }
      return {
        archiveBytes: statSync(file).size,
        dbBytes: statSync(join(dir, "veritas-rust.sqlite")).size,
      };
    }
    return { workspace, server, recover };
  } catch (e) {
    await service.stop();
    throw e;
  }
}

export function nativeRounds(directory, workspace) {
  const sql = new DatabaseSync(join(directory, "veritas-rust.sqlite"), {
    readOnly: true,
  });
  try {
    return sql
      .prepare(
        "SELECT seq,id,task,data FROM preview_rounds WHERE workspace=? ORDER BY seq",
      )
      .all(workspace);
  } finally {
    sql.close();
  }
}

export async function planningRecovery(
  server,
  credentials,
  workspace,
  measure,
  expected,
  rounds,
) {
  const copy = await workspaceFixture(server.dir, "planning", binary);
  const file = join(server.dir, "snapshot");
  await measure("backup", () => cli(server.dir, "backup", file));
  await measure("restore", () => cli(server.dir, "restore", file, copy.dir));
  // The portable archive must contain every original row, byte for byte.
  // The locked copy must also retire live authority for the former reviewers.
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  const at = lines.indexOf(JSON.stringify(["preview_rounds", rounds.length]));
  assert.ok(at > 0);
  assert.deepEqual(
    lines.slice(at + 1, at + 1 + rounds.length).map((line) => JSON.parse(line)),
    rounds.map((r) => [r.seq, workspace, r.task, r.id, r.data]),
  );
  const locked = nativeRounds(copy.dir, workspace);
  assert.equal(locked.length, rounds.length);
  for (const [index, row] of rounds.entries()) {
    const before = JSON.parse(row.data);
    assert.equal(before.decision.action, "approve");
    assert.equal(before.accessChanged, undefined);
    assert.deepEqual(
      { ...locked[index] },
      { ...row, data: JSON.stringify({ ...before, accessChanged: true }) },
    );
  }
  const { keyFile } = cli(copy.dir, "reset", credentials.username);
  try {
    await copy.start({ teamMode: false });
    const owner = copy.client();
    await call(owner, "recover", {
      ...credentials,
      password: crypto.randomUUID(),
      code: await privateKey(copy, keyFile),
    });
    assert.deepEqual((await call(owner, "state")).shared.tasks, expected);
  } finally {
    await copy.stop();
  }
}
