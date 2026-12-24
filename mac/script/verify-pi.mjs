// From mac/ after a debug build. Only the isolated QA store and its
// temporary rehearsal action are used for this exercise.
import { execFileSync, execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { inspect } from "./inspect-signed.mjs";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { join } from "node:path";
import { cpSync, readdirSync, lstatSync, mkdirSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import assert from "node:assert/strict";
const [channel = "debug", app = "dist/VERITAS.app", revision] = process.argv.slice(2);
assert.ok(["debug", "direct", "testflight"].includes(channel));
if (channel !== "debug") {
  assert.match(revision ?? "", /^[a-f0-9]{40}$/);
  assert.equal(inspect(app, channel === "testflight").commit, revision);
  console.log(channel, revision);
}
const root = realpathSync(mkdtempSync("/tmp/vk7-pi-"));
const folder = "Library/Application Scripts/io.digitalmeld.veritas.mac";
const scripts = join(homedir(), folder);
const action = join(scripts, "veritas-pi-rehearsal");
let installed = false;
let modules;
const git = (...args) =>
  execFileSync("/usr/bin/git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
let calls = 0;
const server = createServer(async (req, res) => {
  try {
    calls++;
    assert.equal(calls, 1);
    assert.equal(req.url, "/v1/chat/completions");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const data = JSON.parse(raw);
    const content = data.messages.findLast((m) => m.role === "user").content;
    const prompt = Array.isArray(content)
      ? content.map((c) => c.text).join("")
      : content;
    assert.ok(
      prompt.includes("Mac recovery check") &&
        prompt.includes("What is the title"),
    );
    assert.equal(data.model, "smoke");
    const text = execFileSync(
      "/usr/bin/swift",
      ["../standalone/test/pi-apple.swift"],
      { input: prompt, encoding: "utf8", timeout: 35000 },
    ).trim();
    assert.ok(text.includes("Mac recovery check"));
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [
      [{ role: "assistant", content: text }, null],
      [{}, "stop"],
    ]) {
      res.write(
        "data: " +
          JSON.stringify({
            id: "turn",
            object: "chat.completion.chunk",
            created: 1,
            model: "smoke",
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    }
    res.end("data: [DONE]\n\n");
  } catch (e) {
    console.error("Local model check failed", e.name);
    res.destroy();
  }
});
mkdirSync(scripts, { mode: 0o700, recursive: true });
try {
  assert.equal(lstatSync(action, { throwIfNoEntry: false }), undefined);
  const worktree = join(root, "review");
  git("init", "-q", "repo");
  git(
    "-C",
    "repo",
    "-c",
    "user.name=QA",
    "-c",
    "user.email=qa@example.test",
    "commit",
    "--allow-empty",
    "-m",
    "QA",
  );
  git("-C", "repo", "worktree", "add", "--detach", worktree, "HEAD");
  mkdirSync(join(worktree, ".agents", "skills"), { recursive: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const options = {
    shared: false,
    worktree,
    revision: git("-C", worktree, "rev-parse", "HEAD"),
    port: server.address().port,
    model: "smoke",
  };
  const run = () =>
    promisify(execFile)(
      join(app, "Contents/MacOS/VeritasMac"),
      ["--rehearse-release", "--pi-check"],
      { timeout: 120000 },
    );
  await assert.rejects(
    run(),
    (e) =>
      e.code === 21 && e.stdout.includes("Install or update the veritas-pi"),
  );
  assert.equal(calls, 0);
  execFileSync("/bin/bash", ["runner/install-pi.sh"], {
    env: {
      ...process.env,
      HOME: root,
      VERITAS_PI_REVIEW: JSON.stringify(options),
    },
    timeout: 120000,
  });
  const stage = join(root, folder);
  const dir = readdirSync(stage).find(name => /^pi\.[A-Za-z0-9]{8}$/.test(name));
  assert.ok(dir);
  mkdirSync(join(scripts, dir), { mode: 0o700 });
  modules = join(scripts, dir);
  cpSync(join(stage, dir), modules, { recursive: true });
  cpSync(join(stage, "veritas-pi"), action, { force: false, errorOnExist: true });
  installed = true;
  const { stdout } = await run().catch((e) => {
    console.error(e.stdout?.slice(-400));
    throw Error("Pi run failed");
  });
  assert.match(
    stdout,
    /Pi task review preview, saved reply and unchanged task passed/,
  );
  assert.equal(calls, 1);
  assert.equal(git("-C", worktree, "status", "--porcelain"), "");
  console.log(
    "Missing action fallback, Pi preview, one on-device response, saved reply and unchanged task passed.",
  );
} finally {
  server.closeAllConnections();
  server.close();
  if (installed) rmSync(action);
  if (modules) rmSync(modules, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
}
