// Give every main screen an address, so Back, Forward, reload and bookmarks work.
// Screens change as before. After each change this writes the address once.
const pageAddresses = {
  mine: ["my-work", ["assigned", "reviews", "completed", "home", "drafts"]],
  inbox: ["inbox", ["notifications", "discussions", "activity"]],
  library: ["library", ["tasks", "sops", "actions", "skills", "references", "workflows"]],
  reports: ["reports", ["overview", "decisions", "time", "trends"]],
};
const projectAddresses = ["board", "list", "backlog", "archive", "dashboard", , "calendar"];
const taskLinkKeys = ["task", "taskId", "tab", "mode", "check", "decision", "proof", "attempt", "event"];

function screenAddress() {
  if (page === "task")
    return "#task/VK-" + id + (taskSection === "Plan" ? "" : "?tab=" + taskSection.toLowerCase());
  if (page === "project")
    return "#project/" + (p + 1) + (view ? "/" + projectAddresses[view] : "");
  if (page === "settings") return settingsRoute() ? location.hash : "#settings";
  if (page === "help") return "#help" + (helpTargetCode ? "/" + helpTargetCode : "");
  const known = pageAddresses[page];
  if (!known) return "#" + page;
  // "#reports" alone is an earlier link to a person's own reports.
  return "#" + known[0] + (view || page === "reports" ? "/" + known[1][view] : "");
}
// The task a link names, from the address or from an earlier ?task= link.
function linkedTaskAddress() {
  const named = /^#\/?tasks?[\/=]([^?]*)(?:\?(.*))?$/i.exec(location.hash);
  const query = new URLSearchParams(location.search);
  const key = named ? named[1] : location.hash ? null : query.get("task") || query.get("taskId");
  if (!key) return;
  const params = new URLSearchParams(named?.[2] ?? (named ? "" : location.search));
  const tab = (params.get("tab") || params.get("mode") || "plan").toLowerCase();
  const item = db.tasks.find((t) => String(t.id) === key.replace(/^VK-/i, "") || t.legacyId === key);
  return { id: item?.id, section: tab === "workflow" && item?.procedure ? "Workflow" : taskSections[tab] };
}

let addressEntry, addressURL, addressQueued = false, replaceNext = true;
const addressScroll = new Map();
history.scrollRestoration = "manual";
addEventListener("scroll", () => {
  if (addressEntry && !screens.length) addressScroll.set(addressEntry, scrollY);
}, { passive: true });

// For a change the person didn't make, such as a removed task, or a link that
// is already its own entry in the browser history.
function replaceAddress() {
  replaceNext = true;
  noteAddress();
}
// Several renders can make up one change. Write the address after the last.
function noteAddress() {
  if (addressQueued) return;
  addressQueued = true;
  queueMicrotask(writeAddress);
}
function writeAddress() {
  addressQueued = false;
  const replace = replaceNext;
  replaceNext = false;
  const url = new URL(location.href);
  const named = linkedTaskAddress();
  const sameTask = page === "task" && named?.id === id;
  // Keep a link that points inside this task, such as one decision.
  if (!sameTask || named.section !== taskSection) {
    for (const key of taskLinkKeys) url.searchParams.delete(key);
    if (url.search === "?personal=") url.search = "?personal";
    url.hash = screenAddress();
  }
  // Keep where a task was opened from, so its own Back button still works.
  const from = page === "task" ? { page: origin, view, p } : undefined;
  const same = url.href === location.href;
  const entry = history.state?.entry;
  try {
    if (same && entry && JSON.stringify(history.state.from) === JSON.stringify(from)) {
      // Most renders stay on one screen. WebKit limits how often a page may write here.
    } else if (same || replace || sameTask)
      history.replaceState({ ...history.state, entry: entry ?? crypto.randomUUID(), from }, "", url);
    else history.pushState({ entry: crypto.randomUUID(), from }, "", url);
  } catch {
    // Past that limit the address waits for the next change of screen.
    replaceNext = replace;
    return;
  }
  addressEntry = history.state.entry;
  addressURL = location.href;
}

function unavailableAddress(text) {
  // Something open before a reload may have been archived since. Stay on the board and say so.
  if (!addressEntry && performance.getEntriesByType("navigation")[0]?.type === "reload") return toast(text);
  show("Page unavailable", `<p>${text}</p>` + btn("close", "Return to workspace", "", "border"));
}
// Open the screen in the address bar. Returns false for an address that isn't ours.
function openAddress() {
  const [, name, tab = "", more] = /^#([a-z-]+)(?:\/([^\/?]+))?(?:\/([a-z-]+))?$/.exec(location.hash) || [];
  if (name === "project") {
    const target = Number(tab) - 1;
    const wanted = more ? projectAddresses.indexOf(more) : 0;
    if (!Number.isInteger(target) || !activeProject(target) || wanted < 0) {
      unavailableAddress("This project isn’t available. It may be archived, or the link may belong to another workspace.");
      return true;
    }
    p = target;
    loadProjectView(p);
    go("project", wanted, filter);
    return true;
  }
  const code = /^#help(?:\/([A-Z]+-\d+))?$/.exec(location.hash);
  if (code) {
    openHelp(code[1]);
    return true;
  }
  if (name === "preferences") {
    // The address of the earlier Settings tabs.
    const old = ["personal", "task-types", "people", "automation", "system", "help", "about", "access"].indexOf(tab);
    history.replaceState(history.state, "", old === 5 ? "#help" : settingsURL(settingsTabs[old]));
    if (old === 5) openHelp();
    else restoreSettings();
    return true;
  }
  if (name === "archive" && !tab) {
    go("archive");
    return true;
  }
  const found = Object.entries(pageAddresses).find(([, [address]]) => address === name);
  if (!found || more) return false;
  const wanted = tab ? found[1][1].indexOf(tab) : 0;
  if (wanted < 0) {
    unavailableAddress("This page isn’t available. Check the link, or choose a page from the menu.");
    return true;
  }
  go(found[0], wanted);
  return true;
}

addEventListener("popstate", ({ state }) => {
  // A pasted address or a clicked link has no entry yet. hashchange opens it.
  if (!state?.entry) return;
  const dialog = document.querySelector("dialog[open]");
  if (dialog || screens.length) {
    // Back leaves an open form first, as its own Back button does. Drafts are kept.
    history.pushState({ ...state, entry: addressEntry, from: undefined }, "", addressURL);
    if (!dialog) return returnFromScreen();
    if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
    return;
  }
  // Activity restores its own filter and position.
  if (state.vkActivity === session.workspace && state.user === session.accounts[me].id)
    return replaceAddress();
  const left = page === "task" ? id : null;
  replaceNext = true;
  addressEntry = state.entry;
  const task = linkedTaskAddress();
  const item = task && db.tasks.find((t) => t.id === task.id);
  if (task && item && activeProject(item.p) && state.from && Object.hasOwn(names, state.from.page)) {
    page = state.from.page;
    view = state.from.view;
    p = activeProject(state.from.p) ? state.from.p : item.p;
    openTask(item.id);
    if (task.section && task.section !== "Plan" && task.section !== "Chat") switchSection(task.section);
  } else if (task) openTaskLink();
  else if (settingsRoute()) restoreSettings();
  else openAddress();
  replaceAddress();
  const top = addressScroll.get(state.entry) ?? 0;
  if (left !== null && page !== "task")
    app.querySelector(`[data-a="open:${left}"]`)?.focus({ preventScroll: true });
  scrollTo(0, top);
  // Some lists load after the page is drawn.
  requestAnimationFrame(() => {
    if (history.state?.entry === state.entry && scrollY !== top) scrollTo(0, top);
  });
});
