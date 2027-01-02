// Local rule transport shared by browser Personal mode and the Mac Personal WebView.
const version = 1;
const limit = 8 * 1024 * 1024;
let startup;

function packet(value) {
  return value?.version === version && typeof value.ok === "boolean" &&
    (value.ok ? Object.hasOwn(value, "result") :
      Number.isSafeInteger(value.error?.status) && typeof value.error?.message === "string")
    ? value : null;
}

function timed(operation, milliseconds) {
  let timer;
  return Promise.race([
    operation,
    new Promise((resolve) => { timer = setTimeout(() => resolve(null), milliseconds); }),
  ]).finally(() => clearTimeout(timer));
}

async function wasm() {
  if (typeof WebAssembly !== "object" || typeof fetch !== "function") return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch("/personal-core.wasm", {
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok || response.headers.get("content-type") !== "application/wasm") return null;
    const compiled = await WebAssembly.instantiate(await response.arrayBuffer(), {});
    const { memory, abi_version, reserve_inputs, execute, response: address, clear_response } =
      compiled.instance.exports;
    if (abi_version() !== version || !(memory instanceof WebAssembly.Memory)) return null;
    const encode = new TextEncoder();
    const decode = new TextDecoder("utf-8", { fatal: true });
    return (request) => {
      const bytes = encode.encode(JSON.stringify({ ...request, version }));
      if (bytes.length === 0 || bytes.length > limit) return null;
      const input = reserve_inputs(bytes.length) >>> 0;
      if (!input || input + bytes.length > memory.buffer.byteLength) return null;
      new Uint8Array(memory.buffer, input, bytes.length).set(bytes);
      try {
        const length = execute() >>> 0;
        const output = address() >>> 0;
        if (!output || !length || length > limit || output + length > memory.buffer.byteLength) return null;
        return packet(JSON.parse(decode.decode(new Uint8Array(memory.buffer, output, length))));
      } finally {
        clear_response();
      }
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function setup() {
  const handler = globalThis.webkit?.messageHandlers?.veritasCore;
  const method = typeof handler?.postMessage === "function" ? async (request) => {
    const reply = await timed(handler.postMessage(JSON.stringify({ ...request, version })), 1500);
    return typeof reply === "string" ? packet(JSON.parse(reply)) : null;
  } : await wasm();
  if (!method) return null;
  const send = async (request) => {
    try { return await method(request); } catch { return null; }
  };
  const reply = await send({action:"ping"});
  return reply?.ok ? send : null;
}

export function loadPersonalCore() {
  return startup ??= setup();
}

export function ruleMessage(reply) {
  return reply?.ok === false ? reply.error.message : "";
}

export function ruleResult(reply) {
  if (!reply?.ok) {
    throw Object.assign(Error(ruleMessage(reply)), { status: reply?.error.status });
  }
  return reply.result;
}

// Only transfer coordinates enter the planner. Preserve the existing browser
// tasks and the rest of the IndexedDB board outside the rule request.
export async function previewPersonalTransfer(board, file, destination) {
  const bridge = await loadPersonalCore();
  if (!bridge) return null;
  const copy = structuredClone(board);
  const { projects, types, order, tasks } = copy;
  const graph = tasks.map(({ id, parent, links, transferKey }) => ({ id, parent, links, transferKey }));
  const reply = await bridge({
    action: "work.transfer",
    board: { projects, types, order, tasks: graph },
    file,
    destination,
  });
  if (!reply) return null;
  const result = ruleResult(reply);
  const planned = result?.board;
  const mapped = planned?.tasks?.slice(tasks.length);
  if (!Array.isArray(planned?.projects) || !Array.isArray(planned?.types) ||
      !Array.isArray(mapped) || mapped.length !== file.tasks.length) {
    return null;
  }
  copy.projects = planned.projects;
  copy.types = planned.types;
  if (planned.order) copy.order = planned.order;
  copy.tasks.push(...mapped);
  return { data: copy, mapped };
}

export async function previewPersonalWorkflow(definition, event, access, commands) {
  const bridge = await loadPersonalCore();
  const reply = bridge && await bridge({ action: "workflow.simulate", definition, event, access, commands });
  return reply ? ruleResult(reply) : null;
}
