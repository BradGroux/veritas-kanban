let accessPolicy,
  settingsTransfer,
  gates,
  deliveries,
  skillStarters,
  noteModel,
  goalModel,
  workflow,
  starterProcedures, procedureProblem, missingActions, recipeFrom, recipeFields, fillRecipe, recipeStep,
  catalog,
  assignments,
  reportMath,
  taskLinks,
  archivePolicy,
  recurrence;
let historyModel,
  reviewEvidence,
  ending = false,
  active = false;
function settingsAccessChanged() {
  if (ending) return;
  sessionStorage.setItem("vk-access-change", "1");
  leaveSession();
}
function leaveSession() {
  if (ending) return;
  ending = true;
  if (session && !session.login && !session.personal) draftShelf.clearAccount();
  document.body.replaceChildren();
  location.reload();
}
let guideDraft, briefEditor, browserBoard, projectIcons, projectPalette;
let session,
  me,
  queued,
  saving = false,
  failed = false;
async function api(path, data, signal) {
  if (browserBoard)
    return browserBoard.api(
      path,
      data && { ...data, workspace: session.workspace },
    );
  const res = await fetch("/api/" + path, {
    method: data ? "POST" : "GET",
    headers: {
      ...(session?.workspace
        ? { "X-Veritas-Workspace": session.workspace }
        : {}),
      ...(active ? { "X-Veritas-Activity": "1" } : {}),
      ...(path.startsWith("changes?")
        ? { "X-Veritas-User": session.accounts[me].id }
        : {}),
      ...(data
        ? {
            "Content-Type": "application/json",
            "X-Veritas-User": session?.accounts?.[me]?.id || "",
          }
        : {}),
    },
    signal,
    body: data && JSON.stringify(data),
    cache: "no-store",
  });
  if (path === "reviews" && [404, 405, 501].includes(res.status)) {
    throw Object.assign(new Error("Independent reviews are unavailable. Read the task in Results and check with the reviewer before trying again."), {
      status: res.status, unsupportedReview: true,
    });
  }
  const result = await res.json();
  if (!res.ok) {
    if (res.status === 401) leaveSession();
    // The Node server sends no code. Only failures worth reporting have a
    // request, and its first part finds the cause in the server log.
    const reference = ["internal", "storage_failed"].includes(result.code) && result.request
      ? ` Server log reference: ${result.request.slice(0, 8)}.` : "";
    throw Object.assign(new Error(result.error + reference), {
      status: res.status, code: result.code, request: result.request,
    });
  }
  return result;
}
const gate = document.getElementById("app");
function macBoardLink() {
  return window.veritasServerWindow
    ? '<a class="mac-personal" href="https://personal.veritas.invalid/?personal">Open Mac Personal Board</a>'
    : "";
}
// An invitation link keeps its code after the #, which browsers never send to a
// server. Read it once, then remove it from the address.
function takeInvite() {
  const params = new URLSearchParams(location.hash.slice(1));
  const code = params.get("join");
  if (!code) return;
  history.replaceState(null, "", location.pathname + location.search);
  return { code, username: params.get("user") || "" };
}
// Copy text, or select it so the person can copy it by hand.
async function copyField(field, status, name) {
  try {
    await navigator.clipboard.writeText(field.value);
    status.textContent = name + " copied.";
  } catch {
    field.focus();
    field.select();
    status.textContent = `Couldn’t copy. The ${name.toLowerCase()} is selected. Press ${/Mac/.test(navigator.platform) ? "⌘C" : "Ctrl+C"}.`;
  }
}
// Show a recovery key once. The person proves they saved it before moving on.
// The key stays in this page's memory: never in storage, the address or a log.
function saveKeyPage(root, { key, username, intro, finish, done }) {
  const leaving = (event) => event.preventDefault();
  addEventListener("beforeunload", leaving);
  function showKey() {
    root.innerHTML = `${intro}<code class="note" tabindex="-1"></code>
      <div class="wrap"><button type="button" class="border" data-key-copy>Copy key</button><button type="button" class="border" data-key-download>Download key</button></div>
      <p role="status"></p><button type="button" class="primary">I saved my key</button>`;
    const shown = root.querySelector("code"), status = root.querySelector("[role=status]");
    shown.textContent = key;
    root.querySelector("[data-key-copy]").onclick = () => copyField({
      value: key, focus() {}, select: () => getSelection().selectAllChildren(shown),
    }, status, "Key");
    root.querySelector("[data-key-download]").onclick = () => {
      const url = URL.createObjectURL(new Blob([
        `VERITAS recovery key\n\nWorkspace: ${session.team?.name ? session.team.name + " · " : ""}${location.origin}\nUsername: ${username}\nSaved: ${new Date().toLocaleString()}\n\nRecovery key:\n${key}\n\nTo use it, open the workspace address and choose Forgot password. It works once and is then replaced. Keep this file private.\n`,
      ], { type: "text/plain" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `veritas-recovery-key-${username}-${location.host}`.replace(/[^\w.-]+/g, "-") + ".txt";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      status.textContent = "Downloading the key. Check that the file opens, then move it somewhere private.";
    };
    root.querySelector(".primary").onclick = confirmKey;
    shown.focus();
  }
  function confirmKey() {
    root.innerHTML = `<form class="stack"><p>Open the copy you saved and type its last 4 characters.</p>
      <label class="field">Last 4 characters<input name="ending" required maxlength="4" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
      <p role="alert" class="danger"></p><button class="primary">${finish}</button><button type="button" data-key-again>Show my key again</button></form>`;
    const field = root.querySelector("input");
    root.querySelector("[data-key-again]").onclick = showKey;
    root.querySelector("form").onsubmit = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (field.value !== key.slice(-4)) {
        root.querySelector("[role=alert]").textContent = "That doesn’t match the end of the key. Capital letters matter. Check your copy, or show the key again.";
        return field.select();
      }
      removeEventListener("beforeunload", leaving);
      done();
    };
    field.focus();
  }
  showKey();
  return () => removeEventListener("beforeunload", leaving);
}
function localAddress(hostname = location.hostname) {
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(
    String(hostname || "").toLowerCase(),
  );
}
function credentials(mode, invite) {
  const signup = ["join", "setup"].includes(mode),
    reset = mode === "recover";
  const title = {
    setup: "Create your workspace",
    join: "Join workspace",
    login: "Sign in",
    recover: "Reset password",
  }[mode];
  gate.innerHTML = `<div class="gate stack">${aboutButton}
 <h1>${title}</h1>
 ${mode === "login" && session.remoteLogin === false && !localAddress() ? "<p>Remote sign-in is disabled. Sign in on the computer running VERITAS using its local address.</p>" : ""}
 ${mode === "join" && session.teamInvite ? "<p>Use the username and code your operator gave you. Choose a password for a new account or enter your existing password. Accept first, then sign in separately. Existing names and roles stay the same.</p>" : ""}
 ${["setup", "login"].includes(mode) ? macBoardLink() : ""}
 ${session.personalAvailable && ["setup", "login"].includes(mode) ? '<a class="personal-choice" href="/?personal">' + (window.veritasServerWindow ? "Open this port’s separate browser board" : "Open personal board") + '</a><small>No account required. Saved only in this browser profile. Anyone using this profile can open it.</small><h2 class="sectionhead">Password-protected workspace</h2>' : ""}
 <form class="stack">
 ${signup ? '<label class="field">Display name<input name="name" required maxlength="100" autocomplete="name"></label>' : ""}
 <label class="field">Username<input required name="username" minlength="2" maxlength="48" autocomplete="username" autocapitalize="off"></label>
 ${reset || mode === "join" ? '<label class="field">' + (reset ? "Recovery key" : "Invitation code") + '<input name="code" required autocomplete="off"></label>' : ""}
 <label class="field">${reset ? "New password" : "Password"}<input name="password" required type="password" autocomplete="${mode === "login" ? "current" : "new"}-password" minlength="12" maxlength="256"></label>
 ${mode === "login" ? "" : '<small>Use at least 12 characters.</small><label class="field">Confirm password<input name="confirm" type="password" autocomplete="new-password" required></label>'}
 <p role="alert" class="danger"></p><button class="primary">${title}</button></form>
 ${mode === "login" ? '<div class="bar"><button data-mode="recover">Forgot password?</button><button data-mode="join">Join workspace</button></div>' : mode === "setup" ? "<small>Set up the first owner on this device.</small>" : '<button data-mode="login">Back to sign in</button>'}</div>`;
  for (const button of gate.querySelectorAll("[data-mode]"))
    button.onclick = () => credentials(button.dataset.mode);
  if (mode === "login" && session.expired)
    gate.querySelector("[role=alert]").textContent =
      "Your session ended. Sign in again.";
  const field = gate.querySelector("form").elements;
  if (mode === "join" && invite) {
    field.code.value = invite.code;
    field.username.value = invite.username;
  }
  gate.querySelector("input").focus();
  gate.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    const form = e.currentTarget,
      values = Object.fromEntries(new FormData(form)),
      submit = form.querySelector("button");
    submit.disabled = true;
    try {
      if (values.confirm !== undefined && values.confirm !== values.password)
        throw Error("Passwords do not match.");
      const result = await api(mode, values);
      if (result.accepted && !result.recovery) {
        credentials("login");
        gate
          .querySelector("h1")
          .insertAdjacentHTML(
            "afterend",
            "<p>Invitation accepted. Sign in with your existing password.</p>",
          );
        return;
      }
      if (!result.recovery) return location.reload();
      gate.innerHTML =
        '<div class="gate stack"><h1>Save your recovery key</h1><div class="stack" data-save-key></div></div>';
      saveKeyPage(gate.querySelector("[data-save-key]"), {
        key: result.recovery,
        username: String(values.username).trim(),
        intro: `${result.accepted ? "<p>Invitation accepted. Save your key, then sign in.</p>" : ""}<p>You need this key if you forget your password. It is shown once, and there is no email recovery.</p>${reset ? "<p>Your earlier key no longer works, and your other sessions were signed out.</p>" : ""}`,
        finish: result.accepted ? "Go to sign in" : "Open workspace",
        done: () => location.reload(),
      });
    } catch (error) {
      // The server gives one answer for every code it refuses, so that a guess
      // learns nothing. Cover each cause here.
      form.querySelector("[role=alert]").textContent =
        mode === "join" && /^Invalid or expired invitation/.test(error.message)
          ? `This invitation can’t be used. It may have expired after 24 hours, been used already or been replaced by a newer one.${session.teamInvite ? " Also check that the username matches your invitation. If you already have an account, enter its current password." : ""} Ask the person who invited you for a new link. If you already joined, go back and sign in.`
          : error.message;
      submit.disabled = false;
    }
  };
}
window.addEventListener("hashchange", () => {
  if (!session?.login || session.setup) return;
  const invite = takeInvite();
  if (invite) credentials("join", invite);
});
const acknowledged = new WeakMap();
let planTasks;
function workspace(s) {
  const board = cleanBoardPreferences({
    ...s.shared,
    ...s.prefs,
    people: s.accounts.map((x) => x.name),
    accounts: s.accounts,
    invites: s.invites,
  });
  acknowledged.set(s, structuredClone(board));
  return board;
}
let offlineStatus = "Preparing this board for offline use…";
async function prepareOffline() {
  const unavailable =
    "Leave this tab open to work offline. This browser couldn’t save the app for reopening.";
  function status(text) {
    offlineStatus = text;
    const indicator = document.getElementById("offline-status");
    if (indicator) indicator.textContent = text;
  }
  try {
    const registration = await navigator.serviceWorker.register(
      "/personal-worker.js",
      { scope: "/?personal", updateViaCache: "none" },
    );
    const ready =
      "Ready to reopen offline. Bookmark this personal board in this browser.";
    if (
      registration.active &&
      !registration.installing &&
      !registration.waiting
    )
      await registration.update();
    const worker =
      registration.installing || registration.waiting || registration.active;
    if (!worker) return status(unavailable);
    function update() {
      if (worker.state === "activated") status(ready);
      if (worker.state === "redundant") status(unavailable);
    }
    worker.addEventListener("statechange", update);
    update();
  } catch {
    status(unavailable);
  }
}
async function boot() {
  if (new URLSearchParams(location.search).has("personal")) {
    if (!document.documentElement.hasAttribute("data-personal-offline")) {
      const available = await fetch("/api/personal", { credentials: "omit" });
      if (!available.ok) {
        gate.innerHTML =
          '<div class="gate stack">Open your personal board on your local installation.<a href="/">Return to sign in</a></div>';
        return;
      }
      prepareOffline();
    } else offlineStatus = "Opened from this browser’s offline copy.";
    const { openPersonal } = await import("./personal.js");
    browserBoard = await openPersonal();
  }
  session = await api("state");
  if (session.login) {
    const invite = takeInvite();
    return credentials(session.setup ? "setup" : invite ? "join" : "login", invite);
  }
  // Personal saves fold preferences into the board. Match workspace() before
  // loading the remaining modules so a saved dark board never paints light.
  paintMode(browserBoard ? { ...session.shared, ...session.prefs } : session.prefs);
  me = session.slot;
  if (browserBoard && location.hostname === "personal.veritas.invalid") {
    browserBoard.launch = await browserBoard.launchPreferences(["start", "project"].map(key => homeKey(key)));
  }
  ({ projectIcons, projectPalette } = await import("./project-icons.js"));
  settingsTransfer = await import("./transfer.js");
  gates = await import("./gates.js");
  deliveries = await import("./deliveries.js");
  guideDraft = await import("./guide-draft.js");
  briefEditor = await import("./brief-editor.js");
  await import("./round-panel.js");
  ({starters: skillStarters} = await import("./pilot-skills.js"));
  noteModel = await import("./work-notes.js");
  await import("./notes-panel.js");
  goalModel = await import("./goals.js");
  workflow = await import("./workflow.js");
  ({ starterProcedures, procedureProblem, missingActions, recipeFrom, recipeFields, fillRecipe, recipeStep } = await import("./playbooks.js"));
  catalog = await import("./catalog.js");
  accessPolicy = await import("./access.js");
  assignments = await import("./assignments.js");
  reportMath = await import("./metrics.js");
  recurrence = await import("./recurrence.js");
  archivePolicy = await import("./archive.js");
  taskLinks = await import("./links.js");
  ({ planTasks } = await import("./reconcile.js"));
  historyModel = await import("./history.js");
  ({ reviewEvidence } = await import("./review.js"));
  const script = document.createElement("script");
  script.src = "app.js";
  document.body.append(script);
}
boot().catch(() => {
  gate.innerHTML =
    '<div class="gate stack">Cannot reach the workspace.<a href="/">Try again</a></div>';
});
// Keep submitted transitions in order. Only successive draft keystrokes may coalesce.
const pending = [];
let savingDone = Promise.resolve();
function persist(draft = false, beforeMove, afterSave) {
  if (draft === true && pending.at(-1)?.draft) pending.pop();
  taskLinks.prunePins(db, db);
  queued = structuredClone(db);
  pending.push({
    data: queued,
    draft: draft === true,
    inbox: draft === "inbox" && !browserBoard,
    mutation: crypto.randomUUID(),
    afterSave,
    savedDraft: draft === false ? draftShelf.onSave() : null,
    beforeMove,
  });
  if (!saving && !failed) savingDone = flush();
}
async function flush() {
  saving = true;
  while (queued) {
    const entry = pending.shift();
    const data = entry.data;
    queued = pending.at(-1)?.data;
    try {
      const updated = entry.inbox
        ? await api("save-inbox", {
            workspace: session.workspace,
            version: session.version,
            alerts: data.alerts,
            quiet: data.quiet,
            mutedTasks: data.mutedTasks,
          })
        : await api("save", {
            mutation: entry.mutation,
            revision: session.revision,
            version: session.version,
            name: data.people[me],
            data,
          });
      if (ending) break;
      Object.assign(session, updated);
      acknowledged.set(session, data);
      entry.savedDraft?.();
      if (entry.afterSave) queueMicrotask(entry.afterSave);
    } catch (error) {
      // A session exit has already cleared the page. Never present that draft again.
      if (ending) break;
      let review;
      if (error.status === 409 && !entry.inbox && !entry.draft) {
        try {
          review = await prepareConflict(entry);
          if (ending) break;
          if (review?.automatic) {
            review.accept(review.plan.changes);
            continue;
          }
        } catch (readError) {
          if (ending) break;
          if (review) review = {plan:{blocked:readError.message}};
          else error = readError;
        }
      }
      // A definitive rejection with no dependent edits can be undone locally.
      if (
        !review &&
        entry.beforeMove &&
        !pending.length &&
        error.status >= 400 &&
        error.status < 500 &&
        !ending
      ) {
        const previous = entry.beforeMove;
        const current = db.tasks.findIndex((t) => t.id === previous.id);
        if (current >= 0) db.tasks[current] = previous;
        if (!screens.length && !chatOpen) renderBoardUpdate({ rejectedMove: true });
        toast("Move rejected. " + error.message);
        if (error.status === 409) void syncWorkspace();
        break;
      }
      pending.unshift(entry);
      queued = queued || data;
      failed = true;
      draftShelf.notice("Changes not saved", 0);
      const warning = document.createElement("dialog");
      warning.className = "stack sync-warning";
      warning.dataset.saveFailure = "";
      warning.oncancel = (e) => e.preventDefault();
      warning.onclose = () => warning.remove();
      warning.innerHTML =
        '<h2>Changes not saved</h2><p></p><div class="wrap"><button class="border">Download my copy</button><button>Reload</button></div>';
      const storageClosed = browserBoard?.storageClosed;
      const message = warning.querySelector("p");
      message.textContent = browserBoard && error.name === "QuotaExceededError"
        ? "Browser storage is full. Free space without clearing this site’s data, then retry."
        : error.message;
      const [download, reload] = warning.querySelectorAll("button");
      download.onclick = () => exportCopy(queued);
      reload.onclick = () => {
        queued = null;
        location.reload();
      };
      const explainClosure = () => {
        message.textContent = storageClosed.reason.message + " “Download my copy” saves a partial copy for reference only.";
      };
      if (storageClosed?.aborted) explainClosure();
      else if (!error.status || error.status >= 500) {
        const retry = document.createElement("button");
        retry.textContent = "Retry";
        retry.className = "primary";
        const reconnect=()=>{if(warning.isConnected) retry.click()};
        if (storageClosed) {
          const stopRetry = () => {
            explainClosure();
            if (document.activeElement === retry) download.focus();
            retry.remove();
          };
          storageClosed.addEventListener("abort", stopRetry, { once: true });
          warning.addEventListener("close", () => storageClosed.removeEventListener("abort", stopRetry));
        } else if (!error.status && !entry.inbox) {
          if(!navigator.onLine)warning.querySelector("p").textContent="Offline. Keep this tab open to retry when you reconnect.";
          window.addEventListener("online",reconnect,{once:true});
        }
        retry.onclick = () => {
          window.removeEventListener("online",reconnect);
          failed = false;
          warning.close();
          savingDone = flush();
        };
        warning.lastChild.prepend(retry);
      }
      document.body.append(warning);
      openReview(warning);
      if (storageClosed) {
        message.id = "personal-save-explanation";
        warning.setAttribute("aria-labelledby", "personal-save-heading");
        warning.querySelector("h1").id = "personal-save-heading";
        warning.setAttribute("aria-describedby", message.id);
        if (storageClosed.aborted) download.focus();
      }
      if (review) compareConflict(warning, review);
      break;
    }
  }
  saving = false;
}
window.addEventListener("beforeunload", (e) => {
  if (!ending && (saving || queued)) {
    e.preventDefault();
    e.returnValue = true;
  }
});
function exportCopy(data) {
  const { invites, ...content } = data;
  const manifest = {
    format: "veritas-personal-copy",
    version: 1,
    complete: false,
    includes: [
      "shared workspace",
      "member directory",
      "own preferences and chats",
    ],
    excludes: [
      "other members’ private data",
      "team chat and read positions",
      "credentials",
      "sessions",
      "invitations",
      "access audit",
    ],
    restorable: false,
  };
  downloadJSON(
    { manifest, content },
    "Veritas-" + new Date().toISOString().slice(0, 10) + ".json",
  );
}
function downloadJSON(value, name, spaces = 2) {
  downloadBlob(new Blob([JSON.stringify(value, null, spaces)], {
    type: "application/json",
  }), name);
}
function downloadBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
// Stop background state reads when the document leaves. Writes and explicit
// actions have their own lifecycle. A restored page revalidates via pageshow.
const refreshLifetime = new AbortController();
window.addEventListener("pagehide", () => refreshLifetime.abort(), {
  once: true,
});
async function syncWorkspace({ savedControl } = {}) {
  if (refreshLifetime.signal.aborted) return;
  try {
    await refresh(savedControl);
  } catch {
    if (
      ending ||
      browserBoard?.storageClosed?.aborted ||
      refreshLifetime.signal.aborted ||
      document.querySelector(".refresh-notice")
    )
      return;
    const notice = document.createElement("div");
    notice.className = "wrap refresh-notice";
    notice.setAttribute("role", "status");
    notice.innerHTML =
      'Updates paused. Showing saved work. <button type="button" class="border">Retry</button>';
    const retry = notice.querySelector("button");
    retry.onclick = async () => {
      retry.disabled = true;
      retry.textContent = "Checking…";
      await syncWorkspace({ savedControl });
      retry.textContent = "Retry";
      retry.disabled = false;
    };
    draftShelf.notices.append(notice);
    document.querySelector("vk-diagnostics")?.drawStatus();
  }
}
let refreshSequence = 0,
  latestResponse = 0;
async function refresh(savedControl) {
  // A completed write needs its result even if the window lost focus.
  // Only relax polling rules while the original control is still on screen.
  if (document.hidden && !savedControl?.isConnected) return;
  if ((saving || queued) && !failed) return;
  const rev = session.revision,
    version = session.version;
  const sequence = ++refreshSequence;
  const state = await api("state", undefined, refreshLifetime.signal);
  if (refreshLifetime.signal.aborted || browserBoard?.storageClosed?.aborted || sequence < latestResponse) return;
  latestResponse = sequence;
  document.querySelector(".refresh-notice")?.remove();
  document.querySelector("vk-diagnostics")?.drawStatus();
  active = false;
  if (
    state.login ||
    state.workspace !== session.workspace ||
    state.accounts[state.slot].id !== session.accounts[me].id
  )
    return leaveSession();
  // Provider availability is independent of board edits and can change while Chat is open.
  if (session.team && state.accounts[me].role === session.accounts[me].role &&
    (JSON.stringify(state.engines) !== JSON.stringify(session.engines) ||
     JSON.stringify(state.workspaceChatModels) !== JSON.stringify(session.workspaceChatModels))) {
    session.engines = state.engines;
    session.workspaceChatModels = state.workspaceChatModels;
    session.workspaceChatLimit = state.workspaceChatLimit;
    if (chatOpen && !roomOpen) {
      if (engine && !session.engines.includes(engine) && !selectedChat()?.pending) {
        engine = "";
        drawChat();
        toast("That model is unavailable. Choose a provider before sending.");
      } else drawChat();
    }
  }
  if (state.checklistHolds || session.checklistHolds)
    updateChecklistHolds(state.accounts[me].role === session.accounts[me].role ? state.checklistHolds : undefined);
  if (state.holders && state.accounts[me].role === session.accounts[me].role)
    updateHolders(state.holders);
  if (screens.length && state.revision !== session.revision)
    for (const screen of screens) screen.onBoardChange?.(state.shared, state.accounts);
  // Task comments are already buffered per task. Keep editing through assignment updates.
  const editor = document.activeElement;
  const comment =
    page === "task" && editor.matches("[data-form=comment] input")
      ? {
          id: task().id,
          start: editor.selectionStart,
          end: editor.selectionEnd,
          direction: editor.selectionDirection,
        }
      : null;
  const actorFocus = document.activeElement.matches("vk-activity select");
  const directoryFocus =
    document.activeElement.id === "settings-search"
      ? document.activeElement.selectionStart
      : null;
  const roleControl = document.activeElement.matches(
    'select[data-change^="role:"],input[data-change^="schedule:"]',
  )
    ? document.activeElement.dataset.change
    : null;
  // Revoked permissions take precedence over focus and in-progress editors.
  const changedRole = state.accounts[me].role !== session.accounts[me].role;
  if (changedRole) document.querySelector("dialog[open][data-field-history]")?.close();
  if (changedRole && page === "settings") return settingsAccessChanged();
  if (
    changedRole &&
    (screens.length ||
      chatOpen ||
      saving ||
      queued ||
      bulk ||
      drag ||
      document.querySelector("dialog[open]"))
  )
    return leaveSession();
  if (!browserBoard && state.roomUnread && state.version === session.version) {
    session.roomUnread = state.roomUnread;
    session.taskUnread = state.taskUnread;
    updateBadges();
  }
  if (
    saving ||
    queued ||
    version !== session.version ||
    rev !== session.revision ||
    screens.length ||
    bulk ||
    drag
  )
    return;
  // A vanished task or a move to another project invalidates this room.
  // Close before testing editor focus so the dock cannot block refresh.
  if (chatOpen && chatTask != null && state.revision !== rev) {
    const linked = state.shared.tasks.find((t) => t.id === chatTask);
    if (!taskLinks.visibleTask(state.shared, linked) || linked.p !== chatScope) {
      closeChat();
      toast("This task is no longer available in this project.");
    }
  }
  if (
    (chatOpen && !savedControl?.isConnected) ||
    (!changedRole &&
      (document.querySelector(
        "#actions,.inline-editor,#edit-type,dialog[open],.type-editor,.schedule-editor[open],vk-helpers details[open],vk-notes form",
      ) ||
        (!actorFocus &&
          !editor.matches("vk-policy select") &&
          !comment &&
          !roleControl &&
          directoryFocus === null &&
          document.activeElement.matches("input,select,textarea"))))
  )
    return;
  if (
    state.revision === rev &&
    state.version === version &&
    JSON.stringify(state.agentTokens) === JSON.stringify(session.agentTokens) &&
    JSON.stringify(state.agents) === JSON.stringify(session.agents) &&
    JSON.stringify(state.invites) === JSON.stringify(session.invites) &&
    state.workspaceChatSettings?.revision === session.workspaceChatSettings?.revision
  )
    return;
  const wasVisible = page === "task" && taskLinks.visibleTask(db, task());
  session = state;
  db = workspace(state);
  if (page === "project" || (page === "task" && origin === "project"))
    filter = projectOwnerFilter(filter);
  if (!activeProject(p)) {
    p = firstActive();
    if (page === "project") loadProjectView(p);
  }
  if (page === "task" && (!task() || !activeProject(task().p) ||
    (wasVisible && task().bin === "archive"))) {
    page = "project";
    loadProjectView(p);
    replaceAddress();
  }
  if (page === "project" && p < 0) page = "archive";
  const policySelection = document.querySelector("vk-policy")?.selection();
  const guideOpen = document.querySelector(".role-guide")?.open;
  const restoreBrowsers = document.querySelector("vk-browsers")?.preserveView();
  const restoreAudit = document.querySelector("vk-audit-log")?.preserveView();
  const requests = !changedRole && localProviderOwner() && document.querySelector("vk-callers");
  const restoreFocus = requests && requests.contains(document.activeElement) && document.activeElement;
  renderBoardUpdate();
  if (requests && requests.matches("[data-open]")) {
    const target = document.querySelector("vk-callers");
    if (target && target.hasAttribute("data-inbox") === requests.hasAttribute("data-inbox") && requests.sameScope?.()) {
      target.replaceWith(requests);
      restoreFocus?.focus({ preventScroll: true });
    }
  }
  restoreAudit?.();
  restoreBrowsers?.();
  if (comment && page === "task" && task().id === comment.id) {
    const input = document.querySelector("[data-form=comment] input:enabled");
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(comment.start, comment.end, comment.direction);
  }
  if (actorFocus)
    document
      .querySelector("vk-activity select")
      ?.focus({ preventScroll: true });
  if (directoryFocus !== null) {
    const search = document.querySelector("#settings-search");
    search?.focus({ preventScroll: true });
    search?.setSelectionRange(directoryFocus, directoryFocus);
  }
  if (policySelection)
    document.querySelector("vk-policy")?.restore(policySelection);
  if (guideOpen && document.querySelector(".role-guide"))
    document.querySelector(".role-guide").open = true;
  if (roleControl)
    app
      .querySelector(`[data-change="${CSS.escape(roleControl)}"]`)
      ?.focus({ preventScroll: true });
}
let live;
function trackUpdates() {
  for (const event of ["pointerdown", "keydown"])
    document.addEventListener(event, (e) => {
      if (e.isTrusted) active = true;
    });
  let timer,
    delay = 1000;
  const sync = syncWorkspace;
  function connect() {
    if (ending) return;
    live = new WebSocket(
      (location.protocol === "https:" ? "wss://" : "ws://") +
        location.host +
        "/live/" +
        session.workspace,
    );
    live.onopen = () => {
      delay = 1000;
      presence.open();
    };
    live.onmessage = (event) => {
      const change = JSON.parse(event.data);
      if (change.presence) return presence.receive(change.presence);
      if (change.chat) roomChanged();
      if (
        !change.attempts &&
        change.revision === session.revision &&
        change.version === session.version
      )
        return;
      clearTimeout(timer);
      timer = setTimeout(sync, 120);
    };
    live.onclose = (event) => {
      if (ending) return;
      presence.receive([]);
      if (event.code === 4401) return leaveSession();
      if (event.code === 4403 && page === "settings")
        return settingsAccessChanged();
      if (event.code === 4403 || event.code === 1006) sync();
      setTimeout(connect, delay);
      delay = Math.min(30000, delay * 2);
    };
  }
  if (browserBoard) {
    browserBoard.channel.onmessage = sync;
    const closed = browserBoard.storageClosed;
    const showStorageLoss = () => {
      if (ending) return;
      document.querySelector(".refresh-notice")?.remove();
      const notice = document.createElement("div");
      notice.className = "wrap refresh-notice";
      notice.setAttribute("role", "alert");
      draftShelf.notices.append(notice);
      notice.textContent = closed.reason.message;
    };
    if (closed.aborted) showStorageLoss();
    else closed.addEventListener("abort", showStorageLoss, { once: true });
    const tick = async () => {
      if (
        !db.recurring?.length ||
        saving ||
        queued ||
        failed ||
        document.hidden
      )
        return;
      try {
        const result = await api("tick", { revision: session.revision });
        if (result.changed !== false) await sync();
      } catch (e) {
        if (e.status === 409) return sync();
        toast("Could not check recurring work. Retrying shortly.");
      }
    };
    setInterval(tick, 15000);
    document.addEventListener("visibilitychange", tick);
    void tick();
  } else {
    presence.start();
    connect();
  }
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) leaveSession();
  });

  if (!browserBoard)
    setInterval(() => {
      void syncWorkspace();
      if (chatOpen && roomOpen) roomChanged();
    }, 6000);
  document.addEventListener("visibilitychange", sync);
}
