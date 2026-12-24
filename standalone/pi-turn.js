import { inspectReadiness, readinessRequests } from "./pi.js";
import { randomUUID } from "node:crypto";

// One already isolated 1.10.0 child per attempt. No provider selection or launch
// from an HTTP request. A reply is evidence for review, never a task mutation.
export function piTurn(
  child,
  identity,
  message,
  { selection, timeout = 30000, grace = 500, onStatus = () => {} } = {},
) {
  const binding = ["workspace", "task", "session", "attempt"];
  const key = binding.map((k) => identity[k]);
  if (
    !key.every((x) => typeof x === "string" && x.length > 0) ||
    !message?.trim() ||
    message.length > 16000
  )
    throw Error("Missing attempt identity or prompt");
  // Snapshot the reviewed selection before the asynchronous handshake.
  const expected = JSON.stringify(selection);
  const checks = readinessRequests();
  let pending = [];
  const id = randomUUID(),
    abortId = randomUUID();
  let reply = "",
    buffer = "",
    streaming = false,
    accepted = false,
    settled = false,
    failed = false,
    aborted = false,
    ending,
    killTimer,
    bytes = 0,
    closed = false;
  const events = [],
    usage = { input: 0, output: 0 };
  let resolve;
  const done = new Promise((r) => {
    resolve = r;
  });
  const record = (kind) => {
    if (events.length >= 1024) throw Error();
    events.push(kind);
    onStatus(kind);
  };
  const watchdog = setTimeout(() => stop("timeout"), timeout);
  function stop(reason) {
    if (ending || closed) return;
    ending = reason;
    clearTimeout(watchdog);
    killTimer = setTimeout(() => {
      if (!closed) child.kill("SIGKILL");
    }, grace);
    if (reason === "cancelled" || reason === "timeout")
      child.stdin.write(JSON.stringify({ id: abortId, type: "abort" }) + "\n");
    child.stdin.end();
  }
  function finish() {
    if (closed) return;
    closed = true;
    clearTimeout(watchdog);
    clearTimeout(killTimer);
    const status =
      ending === "review" && child.exitCode !== 0
        ? "interrupted"
        : ending || "interrupted";
    resolve({ status, events, usage, reply: status === "review" ? reply : "" });
  }
  function countUsage(delta) {
    for (const field of Object.keys(usage)) {
      const value = delta?.[field] ?? 0;
      if (
        !Number.isSafeInteger(value) ||
        value < 0 ||
        !Number.isSafeInteger(usage[field] + value)
      )
        throw Error();
      usage[field] += value;
    }
  }
  function consume(row) {
    if (!row || typeof row.type !== "string") throw Error();
    if (pending) {
      if (row.type !== "response") throw Error();
      pending.push(JSON.stringify(row));
      if (pending.length < checks.length) return;
      const selected = inspectReadiness(pending.join("\n"), checks);
      if (!selected || selected !== expected) return stop("changed");
      pending = null;
      child.stdin.write(JSON.stringify({ type: "prompt", id, message }) + "\n");
      return;
    }
    if (settled && row.type !== "response") throw Error();
    if (row.type === "response") {
      if (
        row.command !== "prompt" ||
        row.id !== id ||
        accepted ||
        typeof row.success !== "boolean"
      )
        throw Error();
      if (!row.success) return stop("rejected");
      const disposition = row.data?.disposition;
      if (disposition === "handled") return stop("handled");
      if (disposition !== "started") throw Error();
      accepted = true;
      record("accepted");
    } else if (row.type === "agent_settled") {
      if (settled || typeof row.aborted !== "boolean") throw Error();
      settled = true;
      aborted = row.aborted;
      record("settled");
    } else if (row.type === "message_update") {
      const update = row.assistantMessageEvent;
      if (typeof update?.type !== "string") throw Error();
      if (update.type.startsWith("toolcall_")) {
        record("unexpected tool");
        return stop("denied");
      }
      // Record progress once per message. Never publish partial text or reasoning.
      if (update.type === "text_delta") {
        if (typeof update.delta !== "string") throw Error();
        if (!streaming && update.delta) {
          streaming = true;
          reply = "";
          record("streaming");
        }
      }
    } else if (row.type === "message_end") {
      const m = row.message;
      if (!m?.role) throw Error();
      if (m.role === "assistant") {
        streaming = false;
        if (
          Array.isArray(m.content) &&
          m.content.some((c) => c?.type === "toolCall")
        ) {
          record("unexpected tool");
          return stop("denied");
        }
        countUsage(m.usage);
        if (
          m.stopReason === "stop" &&
          (!Array.isArray(m.content) ||
            m.content.some(
              (c) => c.type === "text" && typeof c.text !== "string",
            ))
        )
          throw Error();
        failed = m.stopReason !== "stop";
        reply = failed
          ? ""
          : m.content
              .filter((c) => c.type === "text")
              .map((c) => c.text)
              .join("\n")
              .trim();
        if (reply.length > 64000) throw Error();
        record(failed ? "incomplete" : "assistant");
      }
    } else if (
      [
        "auto_retry_start",
        "auto_retry_end",
        "compaction_start",
        "compaction_end",
        "agent_start",
        "agent_end",
      ].includes(row.type)
    ) {
      if (row.type === "compaction_end") countUsage(row.result?.usage);
      if (row.type === "agent_start") streaming = false;
      record(row.type);
      if (
        row.type === "auto_retry_start" ||
        row.willRetry ||
        row.type === "agent_start"
      )
        reply = "";
      if (row.type === "auto_retry_end" && row.success === false) failed = true;
    } else if (row.type.startsWith("tool_execution_")) {
      record("unexpected tool");
      return stop("denied");
    }
    if (accepted && settled)
      stop(aborted ? "cancelled" : failed || !reply ? "failed" : "review");
  }
  child.once("close", finish);
  child.on("error", () => stop("interrupted"));
  child.stdin.on("error", () => stop("interrupted"));
  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    if (ending || closed) return;
    try {
      if ((bytes += Buffer.byteLength(chunk)) > 2 * 1024 * 1024) throw Error();
      buffer += chunk;
      let i;
      while (!ending && (i = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        consume(JSON.parse(line));
      }
    } catch {
      stop("invalid");
    }
  });
  child.stdin.write(checks.map((r) => JSON.stringify(r) + "\n").join(""));
  return {
    done,
    attach(target) {
      if (closed || ending || !binding.every((k, i) => key[i] === target?.[k]))
        throw Error(
          "Attempt unavailable. Refresh before starting another run.",
        );
      return { done, cancel: () => stop("cancelled") };
    },
  };
}
