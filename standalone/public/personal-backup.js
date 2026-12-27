import { validProjectColors } from "./project-icons.js";
import {validHistory} from "./deliveries.js";
import { linkError } from "./links.js";

const format = "veritas-personal-backup";
const limit = 128 * 1024 * 1024;
const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
function check(ok) {
  if (!ok)
    throw Error(
      "Invalid personal backup. Use an intact VERITAS 7 personal backup file.",
    );
}
async function digest(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
function validate(state) {
  const board = state?.shared,
    owner = state?.accounts?.[0];
  check(
    validProjectColors(board) &&
    state?.personal === true &&
      state.slot === 0 &&
      state.accounts.length === 1 &&
      owner.role === "owner" &&
      typeof owner.id === "string" &&
      typeof owner.name === "string" &&
      Number.isSafeInteger(state.revision) &&
      state.revision >= 1 &&
      state.version === 0 &&
      state.invites?.length === 0 &&
      state.engines?.length === 0,
  );
  check(
    Array.isArray(board?.projects) &&
      board.projects.every((x) => typeof x === "string") &&
      Array.isArray(board.types) &&
      board.types.every((x) => typeof x === "string"),
  );
  for (const field of ["tasks", "templates", "messages", "views", "alerts"])
    check(Array.isArray(board[field]));
  for (const t of board.tasks) {
    check(
      Number.isSafeInteger(t.id) &&
        typeof t.title === "string" &&
        Number.isInteger(t.p) &&
        t.p >= 0 &&
        t.p < board.projects.length,
    );
    for (const f of t.sources ?? [])
      check(
        typeof f.name === "string" &&
          typeof f.bytes === "string" &&
          btoa(atob(f.bytes)) === f.bytes,
      );
  }
  check(!linkError(board) && validHistory(board.deliveries));
  check(
    Array.isArray(state.journal) &&
      state.journal.every(
        (r, i) => r.seq === i + 1 && r.revision <= state.revision,
      ),
  );
}
export async function makeBackup(state) {
  // A JSON round trip removes undefined optional properties before checksumming.
  const data = JSON.parse(
    JSON.stringify({
      format,
      version: 1,
      created: new Date().toISOString(),
      state,
    }),
  );
  validate(data.state);
  const bytes = encode(data);
  if (bytes.length > limit - 256)
    throw Error(
      "This board exceeds the 128 MiB backup limit. Keep this profile intact.",
    );
  return { ...data, sha256: await digest(bytes) };
}
export async function readBackup(file) {
  if (!file || file.size > limit)
    throw Error("Choose a personal backup up to 128 MiB.");
  let backup;
  try {
    backup = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      ),
      (k, v) => {
        check(!["__proto__", "prototype", "constructor"].includes(k));
        return v;
      },
    );
  } catch {
    check(false);
  }
  if (backup?.manifest?.format === "veritas-personal-copy")
    throw Error(
      "This is a partial copy. Download a personal backup from the original board.",
    );
  check(
    backup?.format === format &&
      backup.version === 1 &&
      Number.isFinite(Date.parse(backup.created)),
  );
  const { sha256, ...data } = backup;
  check((await digest(encode(data))) === sha256);
  validate(data.state);
  return data;
}
export function recovery(storage, channel) {
  function transaction(expected, replacement) {
    return new Promise((resolve, reject) => {
      const tx = storage.transaction(
        "board",
        replacement ? "readwrite" : "readonly",
      );
      const table = tx.objectStore("board");
      const request = table.get("personal");
      let result;
      tx.onabort = () =>
        reject(Error("Recovery stopped. Check storage and reopen your board."));
      tx.oncomplete = () => {
        if (replacement) channel.postMessage(result.revision);
        resolve(result);
      };
      request.onsuccess = () => {
        const current = request.result;
        if (
          !current ||
          expected.workspace !== current.workspace ||
          expected.revision !== current.revision
        ) {
          reject(Error("The board changed. Reload and try again."));
          tx.abort();
          return;
        }
        result = current;
        if (!replacement) return;
        if (
          current.revision !== 1 ||
          current.shared?.tasks?.length ||
          current.journal?.length ||
          current.restoredAt
        ) {
          reject(
            Error(
              "Use a fresh personal board. Existing data will be preserved.",
            ),
          );
          tx.abort();
          return;
        }
        result = {
          ...replacement,
          workspace: crypto.randomUUID(),
          restoredAt: Date.now(),
        };
        table.put(result, "personal");
      };
    });
  }
  return {
    // Reserve the same envelope allowance as makeBackup, without hashing the board.
    estimatedBackupBytes: async (expected) =>
      new Blob([JSON.stringify(await transaction(expected))]).size + 256,
    backup: async (expected) => makeBackup(await transaction(expected)),
    preview: async (file, expected) => {
      const data = await readBackup(file);
      const destination = {
        workspace: expected.workspace,
        revision: expected.revision,
      };
      const { shared, journal } = data.state;
      return {
        sourceWorkspace: data.state.workspace,
        created: data.created,
        projects: shared.projects.length,
        tasks: shared.tasks.length,
        changes: journal.length,
        restore: () => transaction(destination, data.state),
      };
    },
  };
}
