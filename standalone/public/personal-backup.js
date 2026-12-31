import { validWorkflowRecord } from './automation.js';
import {validRule} from "./recurrence.js";
import {validNote} from './work-notes.js';
import {validEntry} from './collection.js';
import { openRecordingStore } from "./recording-store.js";
import { validProjectColors } from "./project-icons.js";
import { validHistory } from "./deliveries.js";
import { linkError } from "./links.js";

const format = "veritas-personal-backup";
const limit = 128 * 1024 * 1024;
const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
function check(ok) {
  if (!ok)
    throw Error(
      "Invalid personal backup. Use an intact VERITAS 7 personal backup file."
    );
}
async function digest(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0")
  ).join("");
}
function validAttachment(file) {
  if (typeof file?.name !== "string" || typeof file.bytes !== "string") return false;
  try {
    return btoa(atob(file.bytes)) === file.bytes;
  } catch {
    return false;
  }
}
const text = (value) => typeof value === "string";
const resourceId = (value) => text(value) &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const index = (value) => Number.isSafeInteger(value) && value >= 0;
const slot = (value) => value === -1 || index(value);
const list = (value, valid) => Array.isArray(value) && value.every(valid);
const optionalList = (value, valid) => value === undefined || list(value, valid);

// Built-in templates predate saved defaults. Drafts and archives use the same tuples.
function validTemplate(row) {
  if (!Array.isArray(row) || !text(row[0]) || !text(row[1])) return false;
  if (row.length === 2) return true;
  const defaults = row[2];
  return row.length === 3 && text(defaults?.taskTitle) && text(defaults.description) &&
    text(defaults.days) && index(defaults.kind) && slot(defaults.projectId) &&
    slot(defaults.assignee) && slot(defaults.reviewBy);
}
function validAction(action) {
  return text(action?.name) && text(action.usage) &&
    ["inputs", "output", "limits", "failure"].every(
      (key) => action[key] === undefined || text(action[key])
    ) &&
    [undefined, "Read only", "Create or update", "Send or publish", "Delete"].includes(action.effect) &&
    (action.approval === undefined || action.approval === "Ask before each use" ||
      (action.approval === "No approval for reads" && action.effect === "Read only"));
}
function validEdition(sop) {
  return text(sop?.name) && list(sop.steps, text) &&
    optionalList(sop.tools, index) && optionalList(sop.allowed, validAction) &&
    optionalList(sop.missingActions, text) &&
    (sop.version === undefined || index(sop.version)) &&
    (sop.kind === undefined || index(sop.kind)) &&
    (sop.owner === undefined || slot(sop.owner));
}
function validProcedure(sop) {
  return validEdition(sop) && optionalList(sop.history, validEdition);
}
function validContent(row) {
  return text(row?.name) && text(row.summary) && text(row.body) &&
    text(row.examples) && text(row.tests) && list(row.references, resourceId);
}
function validResource(item) {
  return validContent(item) && resourceId(item.id) && ["Skill", "Reference"].includes(item.kind) &&
    list(item.sops, index) && optionalList(item.versions,
      (version) => validContent(version) && Number.isSafeInteger(version.at));
}
function validateLibrary(board) {
  check(list(board.templates, validTemplate) &&
    optionalList(board.templateArchive, validTemplate) &&
    optionalList(board.checklistDrafts, validTemplate) &&
    optionalList(board.actions, validAction) &&
    optionalList(board.removedActions, (i) => index(i) && !!board.actions?.[i]) &&
    optionalList(board.sops, validProcedure) &&
    optionalList(board.procedureDrafts, (draft) => validProcedure(draft) &&
      (draft.base == null || (index(draft.base.index) && index(draft.base.version)))) &&
    optionalList(board.resources, validResource) &&
    optionalList(board.workflows, validWorkflowRecord) &&
    optionalList(board.resourceArchive, (entry) =>
      validResource(entry?.item) && list(entry.links, resourceId)));
}
function validate(state) {
  const board = state?.shared,
    owner = state?.accounts?.[0];
  check(
    validProjectColors(board) &&
      state?.personal === true &&
      state.slot === 0 &&
      Array.isArray(state.accounts) && state.accounts.length === 1 &&
      owner?.role === "owner" &&
      typeof owner.id === "string" &&
      typeof owner.name === "string" &&
      Number.isSafeInteger(state.revision) &&
      state.revision >= 1 &&
      state.version === 0 &&
      state.invites?.length === 0 &&
      state.engines?.length === 0
  );
  check(
    Array.isArray(board?.projects) &&
      board.projects.every((x) => typeof x === "string") &&
      Array.isArray(board.types) &&
      board.types.every((x) => typeof x === "string")
  );
  if (board.recurring !== undefined)
    check(Array.isArray(board.recurring) && board.recurring.length <= 50 &&
      board.recurring.every(rule => validRule(rule) && rule.actor === 0 && rule.project < board.projects.length && (rule.include ?? []).every(id => id < board.projects.length)) &&
      new Set(board.recurring.map(rule => rule.id)).size === board.recurring.length);
  validateLibrary(board);
  for (const field of ["tasks", "messages", "views", "alerts"])
    check(Array.isArray(board[field]));
  for (const t of board.tasks) {
    check(
      Number.isSafeInteger(t?.id) &&
        typeof t.title === "string" &&
        Number.isInteger(t.p) &&
        t.p >= 0 &&
        t.p < board.projects.length &&
        Number.isInteger(t.type) &&
        t.type >= 0 &&
        t.type < board.types.length &&
        [0, 1, 2, 3].includes(t.s) &&
        (t.procedure === undefined || validProcedure(t.procedure)) &&
        Array.isArray(t.events) &&
        t.events.every(
          (event) =>
            Array.isArray(event) &&
            Number.isSafeInteger(event[0]) &&
            typeof event[1] === "string" &&
            typeof event[2] === "string"
        ) &&
        (t.sources === undefined || (Array.isArray(t.sources) && t.sources.every(validAttachment))) &&
        Array.isArray(t.checks) &&
        t.checks.every(
          (item) =>
            Array.isArray(item) &&
            typeof item[0] === "string" &&
            typeof item[1] === "boolean" &&
            (item.length === 2 || (item.length === 3 && typeof item[2] === "string"))
        )
    );
  }
  check(board.workNotes===undefined||(Array.isArray(board.workNotes)&&board.workNotes.length<=5000&&board.workNotes.every(validNote)));
  check(board.gallery === undefined || (Array.isArray(board.gallery) && board.gallery.length <= 5000 && board.gallery.every(validEntry)));
  check(!linkError(board) && validHistory(board.deliveries));
  check(
    Array.isArray(state.journal) &&
      state.journal.every(
        (r, i) => r?.seq === i + 1 && r.revision <= state.revision
      )
  );
}
export async function makeBackup(state, recordings) {
  // A JSON round trip removes undefined optional properties before checksumming.
  const data = JSON.parse(
    JSON.stringify({
      format,
      version: recordings ? 2 : 1,
      recordings,
      created: new Date().toISOString(),
      state,
    })
  );
  validate(data.state);
  const bytes = encode(data);
  if (bytes.length > limit - 256)
    throw Error(
      "This board exceeds the 128 MiB backup limit. Keep this profile intact."
    );
  return { ...data, sha256: await digest(bytes) };
}
async function recordingIndex(media) {
  const size = new DataView(await media.slice(0, 4).arrayBuffer()).getUint32(0);
  check(size <= 1048576 && size + 4 <= media.size);
  const bytes = await media.slice(4, 4 + size).arrayBuffer();
  return {
    count: JSON.parse(new TextDecoder().decode(bytes)).files.length,
    sha256: await digest(bytes),
  };
}
function storeFor(state, workspace) {
  const tasks = new Set(state.shared.tasks.map((t) => t.id));
  return openRecordingStore(workspace, (id) => tasks.has(id));
}
async function pack(state) {
  const store = await storeFor(state, state.workspace);
  try {
    const media = await store.backup(state.shared.tasks.map((t) => t.id));
    const index = await recordingIndex(media);
    if (!index.count) return makeBackup(state);
    const backup = await makeBackup(state, index);
    const json = encode(backup);
    const length = new DataView(new ArrayBuffer(4));
    length.setUint32(0, json.length);
    return {
      ...backup,
      blob: new Blob(["VKB2", length, json, media], {
        type: "application/octet-stream",
      }),
    };
  } finally {
    store.close();
  }
}
export async function readBackup(file) {
  let media;
  if (
    file?.size >= 8 &&
    file.slice &&
    (await file.slice(0, 4).text()) === "VKB2"
  ) {
    const size = new DataView(await file.slice(4, 8).arrayBuffer()).getUint32(
      0
    );
    check(size <= limit && size + 12 <= file.size);
    media = file.slice(8 + size);
    file = file.slice(8, 8 + size);
  }
  if (!file || file.size > limit)
    throw Error("Choose a personal backup up to 128 MiB.");
  let backup;
  try {
    backup = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer()
      ),
      (k, v) => {
        check(!["__proto__", "prototype", "constructor"].includes(k));
        return v;
      }
    );
  } catch {
    check(false);
  }
  if (backup?.manifest?.format === "veritas-personal-copy")
    throw Error(
      "This is a partial copy. Download a personal backup from the original board."
    );
  check(
    backup?.format === format &&
      backup.version === (media ? 2 : 1) &&
      Number.isFinite(Date.parse(backup.created))
  );
  const { sha256, ...data } = backup;
  check((await digest(encode(data))) === sha256);
  validate(data.state);
  if (media) {
    const index = await recordingIndex(media);
    check(
      index.count > 0 &&
        index.count === data.recordings?.count &&
        index.sha256 === data.recordings.sha256
    );
    const store = await storeFor(data.state, data.state.workspace);
    try {
      await store.restore(media, undefined, { verifyOnly: true });
    } finally {
      store.close();
    }
    data.media = media;
  } else check(!data.recordings);
  return data;
}
// Board and media live in separate databases. Only the new random workspace
// can be staged. Committing its board removes the marker in the same transaction.
const marker = "pending-recording-restore";
const restoreLock = "veritas-personal-media-restore";
function staging(storage, value) {
  return new Promise((resolve, reject) => {
    const tx = storage.transaction(
      "board",
      value === undefined ? "readonly" : "readwrite",
      {
        durability: "strict",
      }
    );
    const table = tx.objectStore("board");
    const request =
      value === undefined
        ? table.get(marker)
        : value === null
          ? table.delete(marker)
          : table.put(value, marker);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () =>
      reject(tx.error || Error("Could not update recording recovery."));
  });
}
async function clearInterrupted(storage) {
  const pending = await staging(storage);
  if (!pending) return;
  const current = await new Promise((resolve, reject) => {
    const read = storage
      .transaction("board")
      .objectStore("board")
      .get("personal");
    read.onsuccess = () => resolve(read.result);
    read.onerror = () => reject(read.error);
  });
  if (current?.workspace === pending.workspace) {
    await staging(storage, null);
    return;
  }
  const tasks = new Set(pending.tasks);
  const store = await openRecordingStore(pending.workspace, (id) =>
    tasks.has(id)
  );
  try {
    for (const task of tasks)
      for (const ref of await store.list(task))
        await store.access(ref, "unlink");
    await staging(storage, null);
  } finally {
    store.close();
  }
}
export async function resumeRecordingCleanup(storage) {
  if (!navigator.locks || !(await staging(storage))) return;
  await navigator.locks.request(
    restoreLock,
    { ifAvailable: true },
    (lock) => lock && clearInterrupted(storage)
  );
}
export function recovery(storage, channel) {
  function transaction(expected, replacement, staged = false) {
    return new Promise((resolve, reject) => {
      const tx = storage.transaction(
        "board",
        replacement ? "readwrite" : "readonly"
      );
      const table = tx.objectStore("board");
      const request = table.get("personal");
      let result;
      tx.onabort = () =>
        reject(Error("Recovery stopped. Check storage and reopen your board."));
      tx.oncomplete = () => {
        if (replacement) {
          try {
            channel.postMessage(result.revision);
          } catch {
            /* A closed channel cannot roll back a committed board. */
          }
        }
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
              "Use a fresh personal board. Existing data will be preserved."
            )
          );
          tx.abort();
          return;
        }
        result = {
          ...replacement,
          workspace: replacement.workspace,
          restoredAt: Date.now(),
        };
        table.put(result, "personal");
        if (staged) table.delete(marker);
      };
    });
  }
  return {
    // Reserve the same envelope allowance as makeBackup, without hashing the board.
    estimatedBackupBytes: async (expected) =>
      new Blob([JSON.stringify(await transaction(expected))]).size + 256,
    backup: async (expected) => {
      const state = await transaction(expected);
      const result = await pack(state);
      await transaction(state);
      return result;
    },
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
        recordings: data.recordings?.count ?? 0,
        restore: async () => {
          const workspace = crypto.randomUUID();
          const replacement = { ...data.state, workspace, shared: {...shared} };
          if (shared.recurring)
            replacement.shared.recurring = shared.recurring.map(rule => ({...rule, paused:true}));
          if (!data.media) return transaction(destination, replacement);
          if (!navigator.locks)
            throw Error(
              "Open this backup in a browser that supports Web Locks to restore recordings safely."
            );
          return navigator.locks.request(restoreLock, async () => {
            await clearInterrupted(storage);
            await transaction(destination);
            await staging(storage, {
              workspace,
              tasks: shared.tasks.map((t) => t.id),
            });
            try {
              const store = await storeFor(data.state, workspace);
              try {
                await store.restore(data.media, undefined, {
                  source: data.state.workspace,
                });
              } finally {
                store.close();
              }
              return await transaction(destination, replacement, true);
            } catch (error) {
              await clearInterrupted(storage);
              throw error;
            }
          });
        },
      };
    },
  };
}
