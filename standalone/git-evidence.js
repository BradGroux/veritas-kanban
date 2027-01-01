import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isAbsolute, join } from "node:path";
import { lstat } from "node:fs/promises";
const run = promisify(execFile);
export async function resolveCommit(root, ref) {
  if (typeof ref !== "string" || !/^[0-9a-f]{4,64}$/i.test(ref))
    return { error: "Enter at least four hexadecimal characters." };
  if (typeof root !== "string" || !isAbsolute(root))
    return { error: "No repository configured for this project." };
  // Only use this checkout. Never discover a parent repository or fetch missing objects.
  const dir = join(root, ".git");
  async function git(...args) {
    const { stdout } = await run(
      "git",
      ["--no-replace-objects", "--git-dir=" + dir, ...args],
      {
        cwd: root,
        timeout: 3000,
        maxBuffer: 65536,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_ALLOW_PROTOCOL: "",
          GIT_NO_LAZY_FETCH: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
        },
      },
    );
    return stdout.trim();
  }
  try {
    if (!(await lstat(dir)).isDirectory())
      return { error: "Repository unavailable." };
    const candidates = await git(
      "rev-parse",
      "--disambiguate=" + ref.toLowerCase(),
    );
    if (!candidates) return { error: "No matching object." };
    if (candidates.includes("\n"))
      return { error: "Ambiguous ID. Enter more characters." };
    if (
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(candidates) ||
      (await git("cat-file", "-t", candidates)) !== "commit"
    )
      return { error: "Choose a commit object." };
    const timestamp = await git(
      "show",
      "--no-patch",
      "--no-show-signature",
      "--no-notes",
      "--format=%cI",
      candidates,
    );
    // Keep the stored numeric offset when Git spells UTC with a trailing Z.
    const date = timestamp.replace(/Z$/, "+00:00");
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/.test(date))
      return { error: "Commit time unavailable." };
    return { hash: candidates, date };
  } catch {
    return { error: "Repository unavailable. Check its location on the host." };
  }
}

// The host selects a checkout by immutable project slot. No path comes from the request.
export async function gitChange(store, user, key, input, check) {
  const state = store.read(user);
  const board = state.shared;
  const task = board?.tasks.find((t) => t.id === input.task);
  check(
    task && !task.bin && !board.archived?.includes(task.p),
    "Open an active task.",
    404,
  );
  check(
    input.revision === state.revision && input.version === state.version,
    "Reload the current task.",
    409,
  );
  check(
    input.action === "link" || input.action === "unlink",
    "Choose link or unlink.",
  );
  const links = (task.commits ??= []);
  let proof, verb;
  if (input.action === "link") {
    let paths;
    try {
      paths = JSON.parse(process.env.VERITAS_GIT_REPOSITORIES || "{}");
    } catch {}
    const config = paths?.[task.p];
    const result = await resolveCommit(config?.path, input.ref);
    check(!result.error, result.error);
    check(!links.some((c) => c.hash === result.hash), "Already linked.");
    proof = { ...result, project: task.p };
    if (
      typeof config.github === "string" &&
      /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(config.github)
    )
      proof.repo = config.github;
    links.push(proof);
    verb = "Linked";
  } else {
    const index = links.findIndex((c) => c.hash === input.ref);
    check(index >= 0, "Commit no longer linked.", 404);
    proof = links.splice(index, 1)[0];
    verb = "Unlinked";
  }
  const current = store.session(key, false);
  check(
    current?.id === user.id && current.role === "owner",
    "Sign in again.",
    401,
  );
  task.events.push([
    user.slot,
    verb + " commit " + proof.hash,
    new Date().toISOString(),
    "git",
  ]);
  return store.write(
    current,
    {
      revision: input.revision,
      version: input.version,
      name: user.name,
      data: { ...board, ...state.prefs },
    },
    false,
    false,
    [],
    {},
    true,
  );
}
