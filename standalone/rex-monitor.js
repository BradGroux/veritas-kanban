import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const messages = new Map([
  ["working", ["working", "Working"]],
  ["blocked", ["blocked", "Blocked"]],
  ["permission", ["blocked:kind=permission", "Permission needed in VERITAS"]],
  ["finished", ["done", "Finished"]],
  ["failed", ["error", "Run failed"]],
]);
const encode = (s) => Buffer.from(s, "utf8").toString("base64");
export function reportStatus(status, supported = false) {
  const [state, text] = messages.get(status) ?? [
    "clear",
    "Monitor unavailable",
  ];
  return supported
    ? "\x1b]7501;state=" + state + ":app=veritas:msg=" + encode(text) + "\x1b\\"
    : text;
}
const attempt = z.strictObject({
  workspace: z.uuid(),
  client: z.uuid(),
  task: z.number().int().positive(),
  attempt: z.uuid(),
  session: z.string().regex(/^session:[a-f0-9-]{36}$/),
});
const checkout = (cwd) =>
  createHash("sha256").update(absolute.parse(cwd)).digest("hex");
const pane = z.strictObject({
  checkout: z.string().regex(/^[a-f0-9]{64}$/),
  window: z.string().regex(/^window:[a-f0-9-]{36}$/),
  block: z.string().regex(/^block:[a-f0-9-]{36}$/),
});
function requireAvailable(ok) {
  if (!ok)
    throw Error("Monitor unavailable. Select the current attempt in VERITAS.");
}
const absolute = z
  .string()
  .max(1024)
  .refine((p) => isAbsolute(p) && !/[\u0000-\u001f\u007f-\u009f]/.test(p));
export function viewerArgs(script, id) {
  return [
    process.execPath,
    absolute.parse(script),
    "--monitor",
    z.uuid().parse(id),
  ];
}
// The token belongs to the terminal. Only the fixed viewer entry and public
// monitor identifier survive restart. Reattachment still requires authorization.
export function resumeReport(script, id) {
  const token = process.env.OSC7577_TOKEN;
  if (!token) return "";
  const body = [
    "pid=" + process.pid,
    "time=" + Math.floor(Date.now() / 1000),
    "argv=" + viewerArgs(script, id).map(encode).join(","),
  ].join(":");
  const mac = createHash("sha256")
    .update(body + ":" + token)
    .digest("hex");
  return "\x1b]7577;" + body + ":mac=" + mac + "\x1b\\";
}
// resolve() is supplied by the local host. It must recheck the client session,
// task visibility and current attempt every time, including after restart.
export function monitors({ resolve, bind, inspect, open, script, port }) {
  const watchers = new Map();
  const launching = new Set();
  const url = new URL(
    "http://127.0.0.1:" + z.number().int().min(1).max(65535).parse(port) + "/",
  );
  async function authorize(identity) {
    const data = await resolve({ ...identity });
    requireAvailable(
      data?.local === true &&
        isDeepStrictEqual(data.identity, identity) &&
        messages.has(data.status),
    );
    return data;
  }
  async function selectedSession(id) {
    let session;
    try {
      session = await inspect(id);
    } catch {
      session = null;
    }
    requireAvailable(
      session?.session_id === id && Array.isArray(session.windows),
    );
    return session;
  }
  async function read(record) {
    const identity = attempt.parse(record.identity),
      view = pane.parse(record.view);
    const session = await selectedSession(identity.session);
    requireAvailable(
      session.windows.some(
        (w) => w.window_id === view.window && w.focused_block_id === view.block,
      ),
    );
    const { status, bound, cwd } = await authorize(identity);
    requireAvailable(checkout(cwd) === view.checkout);
    requireAvailable(isDeepStrictEqual(bound, view));
    return { status, link: url.href + "#task/VK-" + identity.task };
  }
  return {
    async launch(input) {
      const identity = attempt.parse(input);
      requireAvailable(!launching.has(identity.attempt));
      launching.add(identity.attempt);
      try {
        const { cwd, bound } = await authorize(identity);
        requireAvailable(!bound);
        await selectedSession(identity.session);
        // Inspection can outlive access or a worktree change.
        const current = await authorize(identity);
        requireAvailable(!current.bound && current.cwd === cwd);
        const result = await open([
          "window",
          "new",
          "-s",
          identity.session,
          "--focus=false",
          "--shell=none",
          "--json",
          "--cwd",
          absolute.parse(cwd),
          "VERITAS",
          "--",
          ...viewerArgs(script, identity.attempt),
        ]);
        requireAvailable(result.block_ids?.length === 1);
        const opened = await authorize(identity);
        requireAvailable(!opened.bound && opened.cwd === cwd);
        const view = pane.parse({
          checkout: checkout(cwd),
          window: result.window_id,
          block: result.block_ids[0],
        });
        const record = { identity, view };
        requireAvailable(await bind(structuredClone(record)));
        await read(record);
        return record;
      } finally {
        launching.delete(identity.attempt);
      }
    },
    async attach(input) {
      const record = {
        identity: attempt.parse(input.identity),
        view: pane.parse(input.view),
      };
      const key = record.identity.attempt;
      await read(record);
      const active = watchers.get(key);
      if (active) {
        requireAvailable(isDeepStrictEqual(active.record, record));
        return active.viewer;
      }
      const viewer = {
        async poll() {
          requireAvailable(watchers.get(key)?.viewer === viewer);
          try {
            const result = await read(record);
            requireAvailable(watchers.get(key)?.viewer === viewer);
            return result;
          } catch {
            viewer.close();
            throw Error("Monitor unavailable. Return to VERITAS.");
          }
        },
        close() {
          if (watchers.get(key)?.viewer === viewer) watchers.delete(key);
        },
      };
      watchers.set(key, { record, viewer });
      return viewer;
    },
  };
}

// Inspect only local CLI capabilities. Never auto-select or create a session.
export async function rexAvailable(binary) {
  try {
    const { stdout } = await promisify(execFile)(
      absolute.parse(binary),
      ["window", "new", "--help"],
      {
        env: { PATH: "/usr/bin:/bin" },
        timeout: 3000,
        killSignal: "SIGKILL",
        maxBuffer: 65536,
      },
    );
    return ["--shell", "--cwd", "--json", "--session", "--focus"].every(
      (flag) => stdout.includes(flag),
    );
  } catch {
    return false;
  }
}
