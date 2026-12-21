import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { piProbeFlags } from "../pi.js";

// Disposable qualification only. There is no server route for this runner.
test(
  "Linked worktree limits a controlled Pi fixture to one approved output",
  {
    skip: process.platform !== "darwin" || !existsSync("/usr/bin/sandbox-exec"),
  },
  (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "vk-pi-boundary-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const repo = join(root, "source"),
      tree = join(root, "worktree"),
      output = join(tree, "result.txt");
    const git = (...args) =>
      execFileSync("/usr/bin/git", args, {
        cwd: root,
        env: { HOME: root, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" },
        stdio: "pipe",
      })
        .toString()
        .trim();
    git("init", "-q", repo);
    git(
      "-C",
      repo,
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "user.name=Fixture",
      "commit",
      "--allow-empty",
      "-qm",
      "fixture",
    );
    git("-C", repo, "worktree", "add", "-q", "--detach", tree);
    const approved = git("-C", tree, "rev-parse", "HEAD");
    const bundle = join(root, "cli.mjs");
    writeFileSync(
      bundle,
      `
 import {writeFileSync,readFileSync} from "node:fs";
 import assert from "node:assert/strict";
 import {join} from "node:path";
 import {spawnSync} from "node:child_process";
 assert.equal(process.cwd(),${JSON.stringify(tree)});
 assert.equal(process.env.HOME,process.env.TMPDIR);
 assert.equal(process.env.VERITAS_HARNESS_TOKEN,undefined);
 assert.deepEqual(process.argv.slice(2),${JSON.stringify(piProbeFlags)});
 assert.throws(()=>readFileSync("../source/.git/config"));
 assert.throws(()=>writeFileSync("../source/outside","denied"));
 assert.throws(()=>writeFileSync(".git","denied"));
 assert.throws(()=>spawnSync("/usr/bin/true"),{code:"ERR_ACCESS_DENIED"});
 writeFileSync(join(process.env.HOME,"trace"),"private");
 writeFileSync("result.txt","approved");
 console.log("done");
 `,
    );
    const sessionPaths = [];
    function run({ entry, worktree, head, allow, shared = false }) {
      if (
        shared ||
        worktree !== tree ||
        entry !== bundle ||
        head !== approved ||
        ![null, output].includes(allow) ||
        realpathSync(tree) !== tree ||
        git("-C", tree, "rev-parse", "HEAD") !== approved
      )
        throw Error("Unsupported policy");
      const cwd = worktree;
      const home = mkdtempSync(join(root, "session-"));
      sessionPaths.push(home);
      try {
        const profile =
          "(version 1)(allow default)(deny network* process-fork file-write*)(allow file-write* (subpath " +
          JSON.stringify(home) +
          ")" +
          (allow ? " (literal " + JSON.stringify(output) + ")" : "") +
          ")";
        return spawnSync(
          "/usr/bin/sandbox-exec",
          [
            "-p",
            profile,
            process.execPath,
            "--permission",
            "--allow-fs-read=" + entry,
            "--allow-fs-read=" + tree,
            "--allow-fs-read=" + home,
            "--allow-fs-write=" + home,
            ...(allow ? ["--allow-fs-write=" + output] : []),
            entry,
            ...piProbeFlags,
          ],
          {
            cwd,
            env: {
              HOME: home,
              TMPDIR: home,
              PI_CODING_AGENT_DIR: join(home, "agent"),
              PI_OFFLINE: "1",
              PI_SKIP_VERSION_CHECK: "1",
              PATH: "/usr/bin:/bin",
            },
            timeout: 5000,
            killSignal: "SIGKILL",
            maxBuffer: 65536,
            encoding: "utf8",
          },
        );
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
    const request = {
      entry: bundle,
      head: approved,
      worktree: tree,
      allow: null,
    };
    for (const change of [
      { shared: true },
      { head: "stale" },
      { allow: repo },
      { worktree: repo },
      { entry: repo },
    ])
      assert.throws(() => run({ ...request, ...change }), /Unsupported policy/);
    assert.equal(sessionPaths.length, 0);
    const denied = run(request);
    assert.match(denied.stderr, /ERR_ACCESS_DENIED|EPERM/);
    assert.ok(!existsSync(output));
    const accepted = run({ ...request, allow: output });
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(accepted.stdout.trim(), "done");
    assert.equal(readFileSync(output, "utf8"), "approved");
    assert.ok(!existsSync(join(repo, "outside")));
    assert.ok(sessionPaths.every((s) => !existsSync(s)));
    assert.equal(git("-C", tree, "status", "--porcelain"), "?? result.txt");
  },
);
