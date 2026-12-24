// Explicit opt-in. Uses two configured providers and a temporary local Rex server.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fixture } from "../../mac/runner/fixture.mjs";
import { dispatch, profiles } from "../../mac/runner/providers.mjs";
import { execute } from "../../mac/runner/run.mjs";
import { start, credentials, launch } from "./support.js";
import { storage } from "../store.js";
import { monitors, rexAvailable } from "../rex-monitor.js";

const pair = process.argv.slice(2);
assert.ok(pair.length === 2 && pair.every((p) => profiles.includes(p)));
const rex = process.env.TEST_REX;
assert.ok(await rexAvailable(rex));
const root = realpathSync(mkdtempSync("/tmp/veritas-rex-"));
const script = join(root, "view.mjs");
const socket = join(root, "rex.sock");
const address = "unix://" + socket;
const env = {
  HOME: root,
  PATH: "/usr/bin:/bin",
  SHELL: "/bin/sh",
  XDG_CONFIG_HOME: root,
  XDG_STATE_HOME: root,
};
const run = (...args) =>
  execFileSync(rex, ["-S", address, "--autostart=false", ...args], {
    env,
    timeout: 4000,
    encoding: "utf8",
    stdio: "pipe",
  });
const child = spawn(
  rex,
  [
    "server",
    "run",
    "--listen",
    address,
    "--state-dir",
    join(root, "state"),
    "--no-fs",
  ],
  { env, stdio: "ignore" },
);
const stopped = once(child, "close");
const jobs = [];
let server, db, browser;
async function waitFor(predicate) {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return;
    await delay(40);
  }
  throw Error("Timed out waiting for the private viewer.");
}
try {
  await waitFor(() => existsSync(socket));
  const session = JSON.parse(
    run(
      "new",
      "Assignments",
      "--shell=none",
      "--json",
      "--",
      "/bin/sleep",
      "180",
    ),
  ).session_id;
  writeFileSync(
    script,
    `
    import {writeFileSync, readFileSync, existsSync} from "node:fs";
    import {join,dirname} from "node:path";
    import {reportStatus} from ${JSON.stringify(new URL("../rex-monitor.js", import.meta.url).href)};
    const [,script,flag,id]=process.argv;
    if(flag!=="--monitor" || process.argv.length!==4) process.exit(1);
    const file=join(dirname(script),id);
    writeFileSync(file, JSON.stringify([process.cwd(), process.env.REX_BLOCK]));
    setInterval(()=>{
      if(!existsSync(file+".status")) return;
      const status=readFileSync(file+".status","utf8");
      process.stdout.write(reportStatus(status,true));
      writeFileSync(file+"."+status,"");
    },100);
  `,
  );
  server = await start();
  db = storage(server.dir);
  browser = await launch();
  const owner = await db.auth("setup", credentials);
  const user = () => db.session(owner.key);
  const client = user().id;
  const workspace = db.workspace;
  const tasks = pair.map((profile, index) => ({
    id: index + 1,
    title: "Verify order total with " + profile,
    p: 0,
    owner: 0,
    reviewer: -1,
    minutes: 0,
    s: 1,
    type: 0,
    checks: [],
    events: [],
    bin: "",
    date: "",
  }));
  const initial = db.read(user());
  db.write(user(), {
    ...initial,
    name: credentials.name,
    data: {
      ...initial.prefs,
      projects: ["Checkout"],
      types: ["Work"],
      messages: [],
      templates: [],
      tasks,
    },
  });
  const sessionBrowser = await browser.newContext();
  await sessionBrowser.addCookies([
    { name: "vk7", value: owner.key, url: server.url, httpOnly: true },
  ]);
  const rows = new Map();
  const manager = monitors({
    port: Number(new URL(server.url).port),
    script,
    resolve(id) {
      const current = user();
      if (!current || current.id !== id.client || db.workspace !== id.workspace)
        return;
      const board = db.read(current).shared;
      if (
        !board.tasks.some(
          (t) => t.id === id.task && !t.bin && !board.archived?.includes(t.p),
        )
      )
        return;
      return rows.get(id.attempt);
    },
    bind({ identity, view }) {
      const row = rows.get(identity.attempt);
      if (!row || row.bound) return false;
      row.bound = view;
      return true;
    },
    inspect: (id) => JSON.parse(run("session", "inspect", id, "--json")),
    open: (args) => JSON.parse(run(...args)),
  });
  const ready = Promise.withResolvers();
  ready.promise.catch(() => {}); // Both launches can fail before either waits.
  const viewers = [];
  const results = await Promise.allSettled(
    pair
      .map(async (profile, index) => {
        const job = { ...fixture(), profile };
        jobs.push(job);
        const identity = {
          session,
          workspace,
          client,
          task: index + 1,
          attempt: randomUUID(),
        };
        const marker = join(root, identity.attempt);
        const row = { identity, local: true, status: "working" };
        rows.set(identity.attempt, row);
        let viewer;
        const result = await execute(
          job,
          () => {},
          AbortSignal.timeout(150000),
          async (context) => {
            row.cwd = context.cwd;
            const record = await manager.launch(identity);
            await waitFor(() => existsSync(marker));
            assert.deepEqual(JSON.parse(readFileSync(marker)), [
              realpathSync(context.cwd),
              record.view.block,
            ]);
            viewer = await manager.attach(record);
            const state = await viewer.poll();
            assert.equal(state.link, server.url + "/#task/VK-" + identity.task);
            const page = await sessionBrowser.newPage();
            try {
              await page.goto(state.link);
              assert.equal(
                await page.innerText(".detail h1", { timeout: 8000 }),
                tasks[index].title,
              );
              assert.equal(await page.evaluate(() => task().id), identity.task);
              console.log(profile, "returned to its own task");
            } finally {
              await page.close();
            }
            writeFileSync(marker + ".status", state.status);
            await waitFor(() => existsSync(marker + ".working"));
            viewers.push(record);
            if (viewers.length === 2) {
              assert.notEqual(
                viewers[0].view.checkout,
                viewers[1].view.checkout,
              );
              assert.notEqual(viewers[0].view.block, viewers[1].view.block);
              ready.resolve();
            }
            await ready.promise;
            const running = dispatch(context);
            try {
              if (!index) {
                run("window", "close", "-s", session, record.view.window);
                await assert.rejects(viewer.poll(), /unavailable/);
              }
            } finally {
              await running;
            }
          },
        );
        assert.equal(result.exit, 0);
        if (index) {
          row.status = "finished";
          writeFileSync(marker + ".status", (await viewer.poll()).status);
          await waitFor(() => existsSync(marker + ".finished"));
          db.logout(owner.key);
          assert.ok(!user());
          await assert.rejects(viewer.poll(), /unavailable/);
        }
        const cwd = job.repository;
        execFileSync("/usr/bin/git", ["apply", "--index", "-"], {
          cwd,
          input: result.diff,
          stdio: "pipe",
        });
        assert.equal(
          execFileSync("/usr/bin/git", ["diff", "--cached", "--name-only"], {
            cwd,
            encoding: "utf8",
          }).trim(),
          "price.cjs",
        );
        execFileSync(process.execPath, ["--test"], {
          cwd,
          timeout: 15000,
          stdio: "pipe",
        });
        console.log(profile, "passed original tests with a separate viewer");
      })
      .map((p) =>
        p.catch((error) => {
          ready.reject(error);
          throw error;
        }),
      ),
  );
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
} finally {
  child.kill("SIGTERM");
  await stopped;
  await browser?.close();
  db?.close();
  await server?.close();
  for (const job of jobs)
    rmSync(job.repository, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
}
