import {preservePersonalHistory} from "./plan-apply.js";
import {noteError,images,imageKey} from './work-notes.js';
import {galleryError} from './collection.js';
import { validProjectColors } from "./project-icons.js";
import {deliveryError} from "./deliveries.js";
import { recovery, resumeRecordingCleanup } from "./personal-backup.js";
import { proposed as settingsUpdate } from "./transfer.js";
import { gateError } from "./gates.js";
import { goalError } from "./goals.js";
import { playbookError } from "./playbooks.js";
import { importError } from "./imports.js";
import { assignmentError } from "./assignments.js";
import { reportHistory } from "./metrics.js";
import { personalActivity } from "./activity-data.js";
import { positionAfter, changePage } from "./feed.js";
import { configure, runDue } from "./recurrence.js";
import { validateArchive } from "./archive.js";
import { linkError } from "./links.js";
import { changes, proposed } from "./history.js";
// Browser profile only. A read and conditional write share one IndexedDB transaction.
export async function openPersonal() {
  const storage = await new Promise((resolve, reject) => {
    const request = indexedDB.open("veritas-personal", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("board");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  // An upgrade request or a browser-forced close invalidates this handle.
  // Never reconnect queued writes to a different board at the same origin.
  const lifetime = new AbortController();
  storage.onclose = storage.onversionchange = () => {
    storage.close();
    lifetime.abort(Error("Personal storage closed. Copy unsaved edits before reloading. If your board is missing, restore a personal backup in Settings → Backups."));
  };
  await resumeRecordingCleanup(storage).catch(() => {}); // Retry on the next restore without blocking board access.
  const channel = new BroadcastChannel("veritas-personal");
  async function api(path, update) {
    lifetime.signal.throwIfAborted();
    if (
      ![
        "state",
        "activity",
        "metrics",
        "migration-receipt",
        "changes",
        "save",
        "transfer-settings",
        "history",
        "restore-field",
        "recurring",
        "tick",
      ].includes(path)
    )
      throw Error("Open the signed-in workspace for this action.");
    // Finish hashing before opening the transaction so IndexedDB cannot auto-commit mid-write.
    let key, signature;
    if ((path === "save" || path === "restore-field") && update?.mutation) {
      update = structuredClone(update);
      key = [update.workspace, update.mutation];
      const bytes = new TextEncoder().encode(JSON.stringify([path, update]));
      signature = await crypto.subtle.digest("SHA-256", bytes);
    }
    const lastNote=update?.data?.workNotes?.at(-1);
    const file=lastNote?.kind==="mark" && images(update.data.tasks.find(t=>t.id===lastNote.task)??{})[lastNote.index];
    const keyForFile=file && await imageKey(file.bytes);
    if(path==="migration-receipt") {
      const table=storage.transaction("board").objectStore("board");
      const receipt=table.get([update.workspace,update.mutation]);
      const state=table.get("personal");
      return new Promise((resolve,reject)=>{
        state.onerror=()=>reject(state.error);
        state.onsuccess=()=>{
          if(state.result?.workspace!==update.workspace)return reject(Error("Choose the original workspace."));
          resolve({receipt:receipt.result?{revision:receipt.result.revision}:null});
        };
      });
    }
    return new Promise((resolve, reject) => {
      const tx = storage.transaction("board", "readwrite");
      const table = tx.objectStore("board");
      let result,
        replay = false;
      tx.onabort = () =>
        reject(
          tx.error || Error("Cannot save this board. Check browser storage."),
        );
      tx.oncomplete = () => {
        if (
          update &&
          !replay &&
          path !== "history" &&
          path !== "metrics" &&
          path !== "activity" &&
          path !== "changes" &&
          result.changed !== false
        )
          channel.postMessage(result.revision);
        resolve(result);
      };
      const receipt = key && table.get(key);
      const read = table.get("personal");
      read.onsuccess = () => {
        const state = read.result || {
          personal: true,
          slot: 0,
          workspace: crypto.randomUUID(),
          revision: 0,
          version: 0,
          accounts: [{ id: crypto.randomUUID(), name: "You", role: "owner" }],
          shared: null,
          prefs: {
            dark: matchMedia("(prefers-color-scheme: dark)").matches,
            notify: true,
            views: [],
            alerts: [],
          },
          engines: [],
          invites: [],
        };
        delete state.lastMutation; // Older boards stored only an unverified ID.
        const { journal = [], ...view } = state;
        result = view;
        if (path === "metrics") {
          result = {
            revision: state.revision,
            events: reportHistory(state.shared, journal),
          };
          return;
        }
        if (path === "activity") {
          result = personalActivity(journal, state.shared, update);
          return;
        }
        if (path === "changes") {
          const prefix = state.workspace + ".personal.";
          try {
            const position = update.cursor
              ? positionAfter(update.cursor, prefix, journal.length)
              : 0;
            result = changePage(
              state.workspace,
              prefix,
              position,
              journal.slice(position, position + 51),
              50,
            );
          } catch (error) {
            reject(error);
          }
          return;
        }
        if (path === "history") {
          const rows = journal
            .filter(
              (r) =>
                r.task === update.task &&
                (!update.before || r.seq < update.before),
            )
            .reverse();
          result = {
            revision: state.revision,
            rows: rows.slice(0, 50),
            more: rows.length > 50,
          };
          return;
        }
        if (update) {
          if (state.workspace === update.workspace && receipt?.result) {
            if (indexedDB.cmp(receipt.result.signature, signature) !== 0) {
              reject(
                Object.assign(Error("This request ID has been used."), {
                  status: 409,
                }),
              );
              tx.abort();
              return;
            }
            replay = true;
            result = { revision: receipt.result.revision, version: 0 };
            return;
          }
          if (
            state.workspace !== update.workspace ||
            state.revision !== update.revision
          ) {
            reject(
              Object.assign(
                Error(
                  "This board changed in another tab. Download your edits before reloading.",
                ),
                { status: 409 },
              ),
            );
            tx.abort();
            return;
          }
          if (path === "transfer-settings") {
            try {
              const settings = settingsUpdate(state.accounts[0], update);
              Object.assign(state.prefs, settings);
              state.revision++;
              table.put(state, "personal");
              result = { revision: state.revision, version: 0, settings };
            } catch (error) {
              reject(error);
              tx.abort();
            }
            return;
          }
          let content;
          if (path === "tick" || path === "recurring") {
            content = structuredClone(state.shared);
            if (path === "tick") {
              if (!runDue(content, state.accounts, Date.now(), undefined, 0)) {
                result = { changed: false };
                return;
              }
            } else {
              if (!content) {
                reject(Error("Wait for the board to finish saving."));
                tx.abort();
                return;
              }
              const issue = configure(content, update, 0, Date.now());
              if (issue) {
                reject(Error(issue));
                tx.abort();
                return;
              }
            }
          } else if (path === "restore-field") {
            const row = journal.find(
              (r) => r.seq === update.seq && r.task === update.task,
            );
            content = structuredClone(state.shared);
            const target = content.tasks.find((t) => t.id === update.task);
            const value = proposed(row, update.field);
            if (
              value === null ||
              !target ||
              target.s === 3 ||
              target[update.field] === value
            ) {
              reject(Error("Field cannot be restored."));
              tx.abort();
              return;
            }
            target[update.field] = value;
          } else {
            const { people, accounts, invites, ...data } = update.data;
            content = data;
            const schedules = state.shared?.recurring;
            if (content.recurring === undefined && schedules) content.recurring = schedules;
            else if (JSON.stringify(content.recurring ?? []) !== JSON.stringify(schedules ?? [])) {
              reject(Error("Manage recurring work from Settings."));
              tx.abort();
              return;
            }
            state.accounts[0].name = update.name;
          }
          const error =
            (path==="save" && preservePersonalHistory(state.shared, content)) ||
            (!validProjectColors(content) && "Choose a project color from the palette.") ||
            noteError(state.shared,content,state.accounts,state.accounts[0].id,bytes=>bytes===file?.bytes?keyForFile:null) ||
            galleryError(state.shared,content,state.accounts,state.accounts[0].id) ||
            deliveryError(state.shared,content,state.accounts,state.accounts[0].id) ||
            goalError(state.shared, content, state.accounts[0].id) ||
            (content.goalEvents?.[state.shared?.goalEvents?.length ?? 0]?.run &&
              "Agent attempt unavailable on a personal board.") ||
            gateError(
              state.shared,
              content,
              state.accounts,
              state.accounts[0],
            ) ||
            linkError(content) ||
            playbookError(state.shared, content, state.accounts[0].id, 0) ||
            importError(state.shared, content) ||
            assignmentError(
              state.shared,
              content,
              state.accounts,
              [],
              state.accounts[0],
            ) ||
            validateArchive(state.shared, content, Date.now());
          if (error) {
            reject(Error(error));
            tx.abort();
            return;
          }
          for (const row of changes(
            state.shared,
            content,
            state.accounts[0].id,
            state.revision + 1,
            Date.now(),
          ))
            journal.push({
              ...row,
              origin: path === "tick" ? "system" : "human",
              seq: journal.length + 1,
            });
          state.journal = journal;
          state.shared = content;
          if (path === "save") state.prefs = {};

          state.revision++;
          if (key) table.add({ signature, revision: state.revision }, key);
          result = { revision: state.revision, version: 0 };
        }
        if (update || !read.result) table.put(state, "personal");
      };
    });
  }
  // WebKit can exit before localStorage reaches disk. Keep Mac launch choices
  // in separate device records, outside board revisions, exports and sync.
  async function launchPreferences(keys) {
    const values = new Map();
    await Promise.all(keys.map(key => new Promise((resolve, reject) => {
      const request = storage.transaction("board").objectStore("board").get(key);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        values.set(key, request.result);
        resolve();
      };
    })));
    return {
      values,
      pending: Promise.resolve(true),
      set(key, value) {
        if (values.get(key) === value) return;
        const tx = storage.transaction("board", "readwrite", { durability: "strict" });
        tx.objectStore("board").put(value, key);
        values.set(key, value);
        this.pending = new Promise(resolve => {
          tx.oncomplete = () => resolve(true);
          tx.onabort = () => {
            if (values.get(key) === value) values.set(key, undefined);
            resolve(false);
          };
        });
        return this.pending;
      },
    };
  }
  return { api, channel, storageClosed: lifetime.signal, launchPreferences, ...recovery(storage, channel) };
}
