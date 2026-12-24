// From mac/ after a debug build. Only the copied QA application and its
// dedicated Application Scripts directory are used for this exercise.
import { execFileSync, execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { join } from "node:path";
import { cpSync, mkdirSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import assert from "node:assert/strict";
const root = realpathSync(mkdtempSync("/tmp/vk7-pi-"));
const id = "io.digitalmeld.veritas.piqa." + randomUUID().toLowerCase();
const scripts = join(homedir(), "Library/Application Scripts", id);
const app = join(root, "VERITAS.app");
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
mkdirSync(scripts, { mode: 0o700 });
try {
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
  cpSync("dist/VERITAS.app", app, { recursive: true });
  execFileSync("plutil", [
    "-replace",
    "CFBundleIdentifier",
    "-string",
    id,
    join(app, "Contents/Info.plist"),
  ]);
  execFileSync("codesign", [
    "--sign",
    "-",
    "--options",
    "runtime",
    "--force",
    "--entitlements",
    "Veritas.entitlements",
    app,
  ]);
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
      ["--verify", "--verify-pi"],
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
  cpSync(
    join(root, "Library/Application Scripts/io.digitalmeld.veritas.mac"),
    scripts,
    { recursive: true },
  );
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
  rmSync(scripts, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
}
