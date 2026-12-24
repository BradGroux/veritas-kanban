import { execFile } from "node:child_process";
import { chmodSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { monitors, rexAvailable } from "./rex-monitor.js";
import { checkTree } from "./pi-local.js";

const config = z.strictObject({
  binary: z.string().startsWith("/"),
  socket: z.string().startsWith("/"),
  worktree: z.string().startsWith("/").max(1024),
  revision: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
});
export async function rexHost(raw, dispatcher, port) {
  const opts = config.parse(JSON.parse(raw));
  const { binary, socket, worktree: cwd } = opts;
  const info = statSync(socket);
  if (
    !info.isSocket() ||
    info.uid !== process.getuid() ||
    !(await rexAvailable(binary))
  )
    throw Error();
  checkTree(opts);
  const records = new Map();
  function shutdown() {
    for (const record of records.values()) record.stop();
    process.kill(process.pid, "SIGTERM");
  }
  async function run(args) {
    const now = statSync(socket);
    if (!now.isSocket() || now.uid !== info.uid) throw Error();
    const { stdout } = await promisify(execFile)(
      binary,
      ["-S", "unix://" + socket, "--autostart=false", ...args],
      {
        timeout: 3000,
        killSignal: "SIGKILL",
        maxBuffer: 131072,
        env: { PATH: "/usr/bin:/bin" },
      },
    );
    return JSON.parse(stdout);
  }
  const manager = monitors({
    script: realpathSync(
      fileURLToPath(new URL("./rex-viewer.js", import.meta.url)),
    ),
    port,
    inspect: (id) => run(["session", "inspect", id, "--json"]),
    open: run,
    resolve(identity) {
      const current = dispatcher.monitorStatus(
        identity,
        records.get(identity.attempt)?.binding,
      );
      if (!current) return;
      checkTree(opts);
      return {
        local: true,
        identity,
        cwd,
        status: current,
        bound: records.get(identity.attempt)?.view,
      };
    },
    bind({ identity, view }) {
      const record = records.get(identity.attempt);
      if (!record || record.view) return false;
      record.view = view;
      return true;
    },
  });
  return async function follow(key, task, ref, session) {
    if (records.size >= 8) throw Error();
    const { identity, binding } = dispatcher.monitorIdentity(
      key,
      task,
      ref,
      session,
    );
    const id = identity.attempt;
    if (records.has(id)) throw Error();
    const record = { binding };
    records.set(id, record);
    let viewer,
      client,
      timer,
      closed = false;
    const endpoint = "/tmp/vk7-" + id + ".sock";
    const host = createServer((connection) => {
      connection.on("error", () => connection.destroy());
      connection.setTimeout(5000, () => connection.destroy());
      let input = "";
      connection.on("data", (data) => {
        input += data.toString();
        if (input.length > 43) return connection.destroy();
        if (!input.endsWith("\n")) return;
        if (!/^block:[a-f0-9-]{36}\n$/.test(input) || client)
          return connection.destroy();
        client = connection;
        connection.setTimeout(0);
      });
      connection.once("close", () => {
        if (connection === client) client = null;
      });
      connection.blockId = () => input.trim();
    });
    record.stop = stop;
    let lastConnection = Date.now();
    function stop() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      records.delete(id);
      if (!records.size) process.off("SIGTERM", shutdown);
      viewer?.close();
      client?.destroy();
      host.close();
    }
    async function poll() {
      try {
        // Allow Rex to restore only the same block after a terminal restart.
        // No status is sent without a fresh authorization and pane check.
        if (!client) {
          if (
            Date.now() - lastConnection > 30000 ||
            !dispatcher.monitorStatus(identity, binding)
          )
            return stop();
          timer = setTimeout(poll, 500);
          return;
        }
        const { status, link } = await viewer.poll();
        lastConnection = Date.now();
        if (closed) return;
        if (client) {
          if (client.blockId() !== record.view.block) client.destroy();
          else if (!client.write(status + " " + link + "\n")) client.destroy();
        }
        timer = setTimeout(poll, 1500);
      } catch {
        stop();
      }
    }
    try {
      await new Promise((ok, fail) =>
        host.once("error", fail).listen(endpoint, ok),
      );
      chmodSync(endpoint, 0o600);
      if (!process.listeners("SIGTERM").includes(shutdown))
        process.once("SIGTERM", shutdown);
      const bound = await manager.launch(identity);
      viewer = await manager.attach(bound);
      await poll();
      if (closed) throw Error();
      return { window: record.view.window, block: record.view.block };
    } catch (error) {
      stop();
      throw error;
    }
  };
}
