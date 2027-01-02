import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, signup, start, synced, watchPage } from "./support.js";

const native = process.env.VERITAS_TEST_NATIVE;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check, message, seconds = 45) {
  for (let i = 0; i < seconds * 10; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.fail(message);
}

test("New work starts an approved agent on its owner's computer", { skip: !native }, async (t) => {
  const host = await start();
  t.after(() => host.close());
  const folder = await mkdtemp(join(tmpdir(), "vk-wake-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  watchPage(t, page);
  await signup(page, host.url);
  await page.evaluate(() => { db.projects.splice(0, db.projects.length, "Launch"); commit(); });
  await synced(page);
  const token = join(folder, "token");
  await writeFile(token, await page.evaluate(async () => (await api("issueToken", {
    label: "Atlas", revision: (await api("state")).revision, project: 0, days: 7,
    permissions: ["read", "create", "comment"],
  })).code), { mode: 0o600 });

  // The stand-in agent leaves a process behind. Its second start never ends.
  const log = join(folder, "log"), script = join(folder, "agent.mjs");
  await writeFile(script, `
    import { spawn } from "node:child_process";
    import { appendFileSync, readFileSync, existsSync } from "node:fs";
    const again = existsSync(process.argv[2]);
    const child = spawn("/bin/sleep", ["300"], { stdio: "ignore" });
    appendFileSync(process.argv[2], JSON.stringify({ items: process.env.VERITAS_WAKE_ITEMS, pid: process.pid, child: child.pid }) + "\\n");
    if (again) setInterval(() => {}, 1000); else process.exit(0);
  `);
  const starts = async () => (await readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const env = { PATH: process.env.PATH, PORT: new URL(host.url).port, VERITAS_AGENT_TOKEN_FILE: token };
  const launcher = () => {
    const child = spawn(native, ["agent", "wake", "--", process.execPath, script, log], { env, stdio: ["ignore", "ignore", "pipe"] });
    child.output = "";
    child.stderr.on("data", (d) => (child.output += d));
    child.ended = new Promise((done) => child.on("close", done));
    t.after(() => child.kill("SIGKILL"));
    return child;
  };
  const ask = async (body) => (await fetch(host.url + "/api/agent/tasks", { method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", authorization: "Bearer " + (await readFile(token, "utf8")) } })).json();
  const { task } = await ask({ action: "create", request: crypto.randomUUID(), title: "Write the brief" });

  // It refuses to wait until the owner approves it.
  const refused = launcher();
  assert.equal(await refused.ended, 1);
  assert.match(refused.output, /in Settings/);

  await page.goto(host.url + "/#settings/multi-user");
  const choice = page.getByLabel("Let new work start Atlas");
  await choice.selectOption({ label: "Up to 12 starts a day" });
  await page.getByText("not started yet").waitFor();
  const running = launcher();
  await until(() => /Workers are paused/.test(running.output), "The launcher reports the pause.");
  await page.evaluate(() => api("native/jobs", { workspace: session.workspace, version: 1, command: { action: "pause", paused: false } }));
  const agent = await page.evaluate(() => session.agents[0].id);
  await page.evaluate(([agent, task]) => api("agents", { action: "assign", agent, task, kind: "work" }), [agent, task]);

  const [first] = await until(async () => (await starts()).length && starts(), "New work starts the agent.");
  assert.equal(first.items, "1");
  await until(() => /The agent finished/.test(running.output), "The launcher reports the end.");
  await until(() => !alive(first.child), "Nothing the agent started is left running.");
  // Starting the agent leaves its inbox alone and doesn't repeat.
  assert.equal((await ask({ action: "inbox" })).total, 1);
  assert.equal((await ask({ action: "wake" })).status, "idle");

  await page.evaluate((task) => api("room", { action: "send", workspace: session.workspace, project: 0,
    task, request: crypto.randomUUID(), body: "@atlas one more thing" }), task);
  const second = await until(async () => (await starts())[1], "A later mention starts it again.");
  assert.equal(second.items, "2");
  running.kill("SIGTERM");
  assert.equal(await running.ended, 0);
  // A busy computer can take a moment to clear away a stopped process.
  await until(() => !alive(second.pid) && !alive(second.child), "Stopping the launcher stops the agent.", 5);
  await page.reload();
  await page.getByText(/last start .*, stopped/).waitFor();
  if (process.env.AGENT_SHOT) await page.locator("[data-agent]").first().locator("..").screenshot({ path: process.env.AGENT_SHOT + "-wake.png" });
});
