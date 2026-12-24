import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import {
  mkdtempSync,
  realpathSync,
  writeFileSync,
  rmSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import {
  rexAvailable,
  reportStatus,
  monitors,
  viewerArgs,
} from "../rex-monitor.js";
test("Rex reports only fixed states and falls back to plain text", () => {
  for (const [name, value] of Object.entries({
    working: "working",
    blocked: "blocked",
    permission: "blocked:kind=permission",
    finished: "done",
    failed: "error",
    ["\x1b]private\n"]: "clear",
  })) {
    const report = reportStatus(name, true);
    assert.ok(
      report.startsWith("\x1b]7501;state=" + value + ":app=veritas:msg="),
    );
    const text = reportStatus(name);
    assert.doesNotMatch(text, /private|[\u0000-\u001f]/);
    assert.equal(
      Buffer.from(report.split("msg=")[1].slice(0, -2), "base64").toString(),
      text,
    );
    assert.ok(report.length < 160);
  }
  assert.throws(() => viewerArgs("/tmp/no\n", randomUUID()));
});
test("No Rex installation leaves monitoring unavailable", async () => {
  assert.equal(await rexAvailable("/missing-vk-fixture/rex"), false);
  assert.equal(await rexAvailable("rex"), false);
});
const rex = process.env.TEST_REX;
test(
  "Separate local Rex viewers survive a server restart and revalidate access and attempt identity",
  { skip: !rex },
  async (t) => {
    assert.equal(await rexAvailable(rex), true);
    const root = realpathSync(mkdtempSync("/tmp/vk7rex."));
    const socket = join(root, "server"),
      address = "unix://" + socket;
    const env = {
      HOME: root,
      PATH: "/usr/bin:/bin",
      SHELL: "/bin/sh",
      XDG_CONFIG_HOME: root,
      XDG_STATE_HOME: root,
    };
    const cwd = join(root, "review");
    const script = join(root, "viewer.mjs");
    const config = join(root, "init.lua");
    writeFileSync(
      config,
      `rex.set("resume.trust.veritas", {
      command = { ${JSON.stringify(process.execPath)}, ${JSON.stringify(script)}, "--monitor", rex.match.uuid },
      dir = ${JSON.stringify(cwd)},
    })`,
    );
    const startFixture = () =>
      spawn(
        rex,
        [
          "server",
          "run",
          "--listen",
          address,
          "--state-dir",
          join(root, "state"),
          "--config",
          config,
          "--restore=true",
          "--no-fs",
        ],
        { env, stdio: "ignore" },
      );
    let child = startFixture();
    async function stopFixture() {
      if (child.exitCode === null && child.signalCode === null) {
        const ended = once(child, "exit");
        child.kill("SIGTERM");
        await ended;
      }
    }
    t.after(async () => {
      await stopFixture();
      rmSync(root, { recursive: true, force: true });
    });
    async function wait(fn) {
      for (let i = 0; i < 100; i++) {
        if (fn()) return;
        await delay(40);
      }
      throw Error("Fixture timed out");
    }
    await wait(() => existsSync(socket));
    const run = (...args) =>
      execFileSync(rex, ["-S", address, "--autostart=false", ...args], {
        env,
        timeout: 4000,
        stdio: "pipe",
        encoding: "utf8",
      });
    const git = (...args) =>
      execFileSync("/usr/bin/git", args, { env, cwd: root, stdio: "pipe" });
    git("init", "-q", cwd);
    const { session_id: session } = JSON.parse(
      run("new", "Fixture", "--shell=none", "--json", "--", "/bin/sleep", "60"),
    );
    const module = pathToFileURL(resolve("rex-monitor.js")).href;
    writeFileSync(
      script,
      `
 import {writeFileSync,renameSync} from "node:fs";
 import {join,dirname} from "node:path";
 import {reportStatus,resumeReport} from ${JSON.stringify(module)};
 const [script,mode,id]=process.argv.slice(1);
 if(mode!=="--monitor"||process.argv.length!==4)process.exit(1);
 const resume=resumeReport(script,id);
 process.stdout.write(resume+reportStatus("working",true));
 const file=join(dirname(script),id);
 writeFileSync(file+".tmp",JSON.stringify({pid:process.pid,cwd:process.cwd(),block:process.env.REX_BLOCK,registered:!!resume}));
 renameSync(file+".tmp",file);
 setInterval(()=>{},1000);
 `,
    );
    let connected = true,
      launches = 0;
    const tasks = new Map();
    const args = {
      port: 7030,
      script,
      resolve: (id) => tasks.get(id.attempt),
      bind({ identity, view }) {
        const row = tasks.get(identity.attempt);
        if (!row || row.bound) return false;
        row.bound = view;
        return true;
      },
      inspect: (s) =>
        connected ? JSON.parse(run("session", "inspect", s, "--json")) : null,
      open: (args) => {
        assert.equal(args[args.indexOf("--") + 2], script);
        launches++;
        return JSON.parse(run(...args));
      },
    };
    const manager = monitors(args);
    const client = randomUUID(),
      workspace = randomUUID();
    for (const [task, provider] of [
      [1, "Codex"],
      [2, "GitHub Copilot"],
    ]) {
      const identity = {
        session,
        workspace,
        client,
        task,
        attempt: randomUUID(),
      };
      tasks.set(identity.attempt, {
        local: true,
        identity,
        cwd,
        provider,
        status: "working",
      });
    }
    const [a, b] = [...tasks.values()];
    await assert.rejects(manager.launch({ ...a.identity, session: "" }));
    await assert.rejects(
      manager.launch({ ...a.identity, client: randomUUID() }),
    );
    await assert.rejects(
      manager.launch({ ...a.identity, workspace: randomUUID() }),
    );
    a.local = false;
    await assert.rejects(manager.launch(a.identity));
    a.local = true;
    assert.equal(launches, 0);
    const records = await Promise.all([
      manager.launch(a.identity),
      manager.launch(b.identity),
    ]);
    for (const record of records) {
      const marker = join(root, record.identity.attempt);
      await wait(() => existsSync(marker));
      const result = JSON.parse(readFileSync(marker, "utf8"));
      assert.equal(result.block, record.view.block);
      assert.equal(result.registered, true);
      assert.equal(result.cwd, cwd);
    }
    const [first, second] = await Promise.all(
      records.map((r) => manager.attach(r)),
    );
    assert.equal(first, await manager.attach(records[0]));
    a.status = "permission";
    b.status = "finished";
    assert.deepEqual(await first.poll(), {
      status: "permission",
      link: "http://127.0.0.1:7030/#task/VK-1",
    });
    assert.equal((await second.poll()).status, "finished");
    await assert.rejects(
      manager.attach({ ...records[0], view: records[1].view }),
    );
    await assert.rejects(
      monitors(args).attach({ ...records[0], view: records[1].view }),
    );
    await assert.rejects(manager.launch(a.identity));
    // Disconnect real viewers before recreating the host bindings.
    await stopFixture();
    await assert.rejects(first.poll(), /unavailable/);
    await assert.rejects(second.poll(), /unavailable/);
    await assert.rejects(
      monitors(args).attach(records[0]),
      /Monitor unavailable/,
    );
    const snapshot = JSON.stringify(records);
    const before = records.map(
      ({ identity }) =>
        JSON.parse(readFileSync(join(root, identity.attempt), "utf8")).pid,
    );
    child = startFixture();
    await wait(() => existsSync(socket));
    const restoredManager = monitors(args);
    for (const [i, record] of JSON.parse(snapshot).entries()) {
      const marker = join(root, record.identity.attempt);
      await wait(
        () => JSON.parse(readFileSync(marker, "utf8")).pid !== before[i],
      );
      const resumed = JSON.parse(readFileSync(marker, "utf8"));
      assert.equal(resumed.block, record.view.block);
      assert.equal(resumed.cwd, cwd);
      assert.equal(resumed.registered, true);
    }
    const retained = JSON.parse(snapshot);
    a.local = false;
    await assert.rejects(restoredManager.attach(retained[0]), /unavailable/);
    a.local = true;
    const reopened = await restoredManager.attach(retained[0]);
    assert.equal(await restoredManager.attach(retained[0]), reopened);
    const peer = await restoredManager.attach(records[1]);
    assert.equal((await reopened.poll()).status, "permission");
    run("window", "close", "-s", session, records[0].view.window);
    await assert.rejects(reopened.poll());
    assert.equal((await peer.poll()).status, "finished");
    connected = false;
    await assert.rejects(peer.poll());
    connected = true;
    const restored = await restoredManager.attach(records[1]);
    tasks.delete(b.identity.attempt);
    await assert.rejects(restored.poll());
    await assert.rejects(restoredManager.attach(records[1]));
    assert.equal(launches, 2);
  },
);

test("Concurrent monitor launches open just one window and a failed launch can retry", async () => {
  const identity = {
    workspace: randomUUID(),
    client: randomUUID(),
    task: 1,
    attempt: randomUUID(),
    session: "session:" + randomUUID(),
  };
  const view = {
    window: "window:" + randomUUID(),
    block: "block:" + randomUUID(),
  };
  const row = { local: true, identity, cwd: "/tmp", status: "working" };
  let opens = 0,
    phase = "revoke";
  const host = monitors({
    script: "/tmp/fixture.js",
    port: 7030,
    resolve: () => row,
    inspect() {
      if (phase === "revoke") row.local = false;
      if (phase === "move") row.cwd = "/tmp/elsewhere";
      return {
        session_id: identity.session,
        windows: [{ window_id: view.window, focused_block_id: view.block }],
      };
    },
    open() {
      if (phase === "move-on-open") row.cwd = "/tmp/changed";
      opens++;
      return { window_id: view.window, block_ids: [view.block] };
    },
    bind(record) {
      if (row.bound) return false;
      row.bound = record.view;
      return true;
    },
  });
  await assert.rejects(host.launch(identity), /unavailable/);
  assert.equal(opens, 0);
  row.local = true;
  phase = "move";
  await assert.rejects(host.launch(identity), /unavailable/);
  assert.equal(opens, 0);
  phase = "move-on-open";
  await assert.rejects(host.launch(identity), /unavailable/);
  assert.equal(row.bound, undefined);
  assert.equal(opens, 1);
  phase = "ready";
  const launches = await Promise.allSettled([
    host.launch(identity),
    host.launch(identity),
  ]);
  assert.deepEqual(
    launches.map((x) => x.status),
    ["fulfilled", "rejected"],
  );
  assert.equal(opens, 2);
  const [first, second] = await Promise.all([
    host.attach(launches[0].value),
    host.attach(launches[0].value),
  ]);
  assert.equal(first, second);
  row.cwd = "/tmp/replaced";
  await assert.rejects(first.poll(), /unavailable/);
  await assert.rejects(host.attach(launches[0].value), /unavailable/);
  first.close();
  await assert.rejects(second.poll(), /unavailable/);
});
