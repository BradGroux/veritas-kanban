// Local host only. An operator selects the installation, detached checkout and
// loopback model. None of these options come from an HTTP request or task text.
import { execFileSync, spawn } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { piProbeFlags } from "./pi.js";
import { piTurn } from "./pi-turn.js";

const policy = z.strictObject({
  shared: z.literal(false),
  worktree: z
    .string()
    .min(2)
    .max(1024)
    .regex(/^\/[^*\x00-\x1f]+$/),
  revision: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/),
  port: z.int().min(1).max(65535),
});

export function checkTree({ worktree, revision }) {
  if (
    process.platform !== "darwin" ||
    !statSync("/usr/bin/sandbox-exec").isFile() ||
    realpathSync(worktree) !== worktree ||
    !statSync(join(worktree, ".git")).isFile()
  )
    throw Error("A local Mac with a linked worktree is required.");
  const state = execFileSync(
    "/usr/bin/sandbox-exec",
    [
      "-p",
      '(version 1)(allow default)(deny network* process-fork file-write*)(allow file-write-data (literal "/dev/null"))',
      "/usr/bin/git",
      "-c",
      "core.fsmonitor=false",
      "rev-parse",
      "--show-toplevel",
      "HEAD",
      "--abbrev-ref",
      "HEAD",
    ],
    {
      cwd: worktree,
      env: {
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
      encoding: "utf8",
      timeout: 3000,
      maxBuffer: 8192,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  if (state !== [worktree, revision, "HEAD", ""].join("\n"))
    throw Error("Review the changed worktree.");
}

function checkReviewTree(options) {
  checkTree(options);
  // Pi checks parent directories when no local skills directory exists.
  // Require a local boundary without widening access to the parent.
  const skills = join(options.worktree, ".agents", "skills");
  if (realpathSync(skills) !== skills || !statSync(skills).isDirectory())
    throw Error("Prepare .agents/skills in the review checkout.");
}

export function localPi(installation, options) {
  const approved = policy.parse(options);
  checkReviewTree(approved);
  const { worktree, model, port } = approved;
  let started = false;
  return async function start(identity, message, onStatus, signal) {
    if (started) throw Error("This launch has already been used.");
    const binding = z
      .strictObject({
        workspace: z.string().min(1),
        task: z.string().min(1),
        session: z.string().min(1),
        attempt: z.uuid(),
      })
      .parse(identity);
    if (
      typeof message !== "string" ||
      !message.trim() ||
      message.length > 16000
    )
      throw Error("Review the task message.");
    signal?.throwIfAborted();
    started = true;
    const entry = await installation.checkedEntry();
    signal?.throwIfAborted();
    if (!entry.endsWith("/dist/bundle/cli.js") || entry.includes("*"))
      throw Error("Choose the installed Pi bundle.");
    checkReviewTree(approved);
    const home = realpathSync(mkdtempSync(join(tmpdir(), "veritas-turn-")));
    const cleanup = () => rmSync(home, { recursive: true, force: true });
    let child;
    try {
      const agent = join(home, "profile");
      mkdirSync(agent, { mode: 0o700 });
      writeFileSync(
        join(agent, "models.json"),
        JSON.stringify({
          providers: {
            local: {
              baseUrl: "http://127.0.0.1:" + port + "/v1",
              api: "openai-completions",
              apiKey: "local-only",
              models: [{ id: model }],
            },
          },
        }),
        { mode: 0o600 },
      );
      const root = dirname(dirname(dirname(entry)));
      if (root === "/") throw Error("Invalid Pi installation.");
      const profile =
        '(version 1)(allow default)(deny network* process-fork file-write*)(allow network-outbound (remote ip "localhost:' +
        port +
        '"))(allow file-write* (subpath ' +
        JSON.stringify(home) +
        "))";
      child = spawn(
        "/usr/bin/sandbox-exec",
        [
          "-p",
          profile,
          process.execPath,
          "--permission",
          "--allow-fs-read=" + root,
          "--allow-fs-read=" + home,
          "--allow-fs-read=" + worktree,
          "--allow-fs-write=" + home,
          "--allow-net",
          entry,
          ...piProbeFlags,
          "--provider",
          "local",
          "--model",
          model,
        ],
        {
          cwd: worktree,
          env: {
            HOME: home,
            TMPDIR: home,
            PATH: "/usr/bin:/bin",
            PI_CODING_AGENT_DIR: agent,
            PI_OFFLINE: "1",
            PI_SKIP_VERSION_CHECK: "1",
          },
          stdio: "pipe",
        },
      );
      const turn = piTurn(child, binding, message, {
        selection: ["local", model],
        timeout: 45000,
        grace: 1200,
        onStatus,
      });
      let review;
      const done = turn.done.finally(cleanup).then((result) => {
        if (result.status === "review") review = result.reply;
        return result;
      });
      return {
        done,
        // Only the trusted host may call this after human review. The child
        // has exited and never receives write access to the checkout.
        saveReviewed(target, filename, text) {
          if (
            !review ||
            text !== review ||
            filename !== "VERITAS-review.txt" ||
            !isDeepStrictEqual(target, binding)
          )
            throw Error("Review this attempt and output first.");
          checkReviewTree(approved);
          writeFileSync(join(worktree, filename), review, {
            flag: "wx",
            mode: 0o600,
          });
          review = undefined;
        },
        attach(target) {
          return { ...turn.attach(target), done };
        },
      };
    } catch (error) {
      if (child) child.kill("SIGKILL");
      cleanup();
      throw error;
    }
  };
}
