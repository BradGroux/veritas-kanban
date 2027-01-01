import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  rm,
  realpath,
  readdir,
  open,
  constants,
} from "node:fs/promises";
import { dirname, join, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
const exec = promisify(execFile);
// Pi 1.8.0 supports the idle probe only. Qualify review versions individually.
export function isPiReviewVersion(version) {
  return version === "1.10.0" || version === "1.12.0";
}
export const piProbeFlags = Object.freeze([
  "--mode",
  "rpc",
  "--no-session",
  "--offline",
  "--no-tools",
  "--no-extensions",
  "--no-skills",
  "--no-themes",
  "--no-prompt-templates",
  "--no-context-files",
  "--no-mcp",
]);
const commands = [
  "get_state",
  "get_session_stats",
  "get_available_models",
  "abort",
];

// Only an operator-selected JS bundle runs, through the same Node binary as the host.
// Pin all shipped chunks, including any lazy imports, across checks.
async function identify(entry) {
  if (!isAbsolute(entry)) throw Error();
  const path = await realpath(entry);
  if (!/\/cli\.(?:js|mjs)$/.test(path)) throw Error();
  const root = dirname(path);
  const hash = createHash("sha256").update(
    JSON.stringify([path, piProbeFlags, commands, process.version]),
  );
  let count = 0,
    total = 0;
  async function visit(dir) {
    const names = await readdir(dir, { withFileTypes: true });
    if ((count += names.length) > 1024) throw Error();
    const entries = new Map(names.map(item => [item.name, item]));
    for (const name of [...entries.keys()].sort()) {
      const file = join(dir, name);
      const entry = entries.get(name);
      if (entry.isDirectory()) {
        await visit(file);
        continue;
      }
      if (!entry.isFile()) throw Error();
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await handle.stat();
        if (!info.isFile() || (total += info.size) > 64 * 1024 * 1024) throw Error();
        const data = Buffer.alloc(info.size);
        let offset = 0;
        while (offset < data.length) {
          const { bytesRead } = await handle.read(data, offset, data.length - offset);
          if (!bytesRead) throw Error();
          offset += bytesRead;
        }
        if ((await handle.stat()).size !== info.size) throw Error();
        hash.update(JSON.stringify([file, info.size])).update(data);
      } finally {
        await handle.close();
      }
    }
  }
  await visit(root);
  return { path, digest: hash.digest("hex") };
}
async function invoke(path, args, options, requests) {
  const root = path.endsWith("/dist/bundle/cli.js")
    ? dirname(dirname(dirname(path))) : dirname(path);
  const home = options.cwd;
  if ([root,home].some(p => p === "/" || /[*\x00-\x1f]/.test(p))) throw Error();
  const flags = [
    "--permission", "--allow-fs-read=" + root, "--allow-fs-read=" + home,
    "--allow-fs-write=" + home, path, ...args,
  ];
  // Never grant the discovery process the review model's network exception.
  const mac = process.platform === "darwin";
  if (!mac && !process.allowedNodeEnvironmentFlags.has("--allow-net")) throw Error();
  const run = mac
    ? exec("/usr/bin/sandbox-exec", [
        "-p", "(version 1)(allow default)(deny network* process-fork file-write*)" +
          "(allow file-write* (subpath " + JSON.stringify(home) + "))",
        process.execPath, ...flags,
      ], options)
    : exec(process.execPath, flags, options);
  run.child.stdin.on("error", () => {});
  run.child.stdin.end(
    requests?.map((r) => JSON.stringify(r) + "\n").join("") || "",
  );
  return (await run).stdout.trim();
}
export function readinessRequests() {
  return commands
    .filter((type) => type !== "abort")
    .map((type) => ({ type, id: randomUUID() }));
}

export function inspectReadiness(output, requests) {
  const results = new Map();
  for (const line of output.split("\n")) {
    const row = JSON.parse(line);
    if (
      row.type !== "response" ||
      row.success !== true ||
      results.has(row.command) ||
      !requests.some((r) => r.id === row.id && r.type === row.command)
    )
      throw Error();
    results.set(row.command, row.data);
  }
  const state = results.get("get_state"),
    stats = results.get("get_session_stats"),
    models = results.get("get_available_models")?.models;
  if (
    results.size !== requests.length ||
    state?.isStreaming !== false ||
    state.messageCount !== 0 ||
    state.pendingMessageCount !== 0 ||
    stats?.totalMessages !== 0 ||
    stats.toolCalls !== 0 ||
    !Array.isArray(models)
  )
    throw Error();
  const model = state.model;
  if (!model) return null;
  const identifier = (value) =>
    typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(value);
  if (!identifier(model.id) || !identifier(model.provider))
    throw Error();
  return models.some(m => m?.provider === model.provider && m.id === model.id)
    ? JSON.stringify([model.provider, model.id])
    : null;
}
export function piProfile(
  entry = process.env.VERITAS_PI_CLI ??
    "/opt/homebrew/opt/pi-coding-agent/libexec/bin/pi",
  timeout = 5000,
) {
  let pin, active;
  async function probe() {
    const result = {
      enabled: false,
      executable: "missing",
      version: null,
      protocol: "unchecked",
      model: "unchecked",
      policy: "disabled",
    };
    let cwd;
    try {
      const initial = await identify(entry);
      result.executable = "found";
      if (pin && pin.digest !== initial.digest)
        return { ...result, policy: "changed" };
      cwd = await mkdtemp(join(await realpath(tmpdir()), "veritas-pi-"));
      // Stop installed Pi looking above the disposable profile for project resources.
      const bundle = initial.path.endsWith("/dist/bundle/cli.js");
      if (bundle) {
        await mkdir(join(cwd, ".agents", "skills"), { recursive: true, mode: 0o700 });
        await mkdir(join(cwd, "home"), {mode:0o700});
      }
      const env = {
        HOME: bundle ? join(cwd, "home") : cwd,
        PATH: "/usr/bin:/bin",
        TMPDIR: cwd,
        PI_OFFLINE: "1",
        PI_SKIP_VERSION_CHECK: "1",
        PI_CODING_AGENT_DIR: join(cwd, "agent"),
      };
      const options = {
        cwd,
        env,
        timeout,
        maxBuffer: 128 * 1024,
        killSignal: "SIGKILL",
        windowsHide: true,
      };
      const version = await invoke(initial.path, ["--version"], options);
      if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error();
      result.version = version;
      if (version !== "1.8.0" && !isPiReviewVersion(version))
        return { ...result, protocol: "unsupported" };
      const requests = commands.map((type) => ({ type, id: randomUUID() }));
      const selection = inspectReadiness(
        await invoke(initial.path, piProbeFlags, options, requests),
        requests,
      );
      const after = await identify(entry);
      if (
        initial.digest !== after.digest ||
        (pin && (pin.selection !== selection || pin.version !== version))
      )
        return { ...result, policy: "changed" };
      pin ??= { ...initial, version, selection };
      return {
        ...result,
        protocol: "compatible",
        model: selection ? "available" : "missing",
        ...(selection && { selection: JSON.parse(selection) }),
        policy: "probe-only",
      };
    } catch (err) {
      if (result.executable === "missing")
        return err.code === "ENOENT"
          ? result
          : { ...result, executable: "invalid" };
      return { ...result, protocol: err.killed ? "timeout" : "incompatible" };
    } finally {
      if (cwd) await rm(cwd, { recursive: true, force: true });
    }
  }
  return {
    // Host only. Pin an explicit installation check before any launch.
    // The isolated child must still match the reviewed model and session.
    async checkedEntry() {
      if (!isPiReviewVersion(pin?.version))
        throw Error("Check Pi 1.10.0 or 1.12.0 before starting a task.");
      const fresh = await probe();
      if (fresh.protocol !== "compatible" || fresh.policy !== "probe-only")
        throw Error("Pi changed. Review the installation again.");
      return pin.path;
    },
    check() {
      return (active ??= probe().finally(() => {
        active = null;
      }));
    },
  };
}
