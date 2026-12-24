// Project and task permissions come from the same providers as the board.
function commandResults(query) {
  const words = query.toLowerCase().trim().split(/\s+/);
  const rows = [];
  function add(group, action, label, terms = [], detail = "") {
    const text = [label, detail, ...terms].flat().join(" ").toLowerCase();
    if (words.every((word) => text.includes(word)))
      rows.push({ group, action, label, detail });
  }
  for (const t of activeTasks()) {
    if (!taskLinks.visibleTask(db, t)) continue;
    const project = db.projects[t.p];
    add(
      "Tasks",
      "open:" + t.id,
      t.title + " · VK-" + t.id,
      [
        "#" + t.id,
        t.legacyId,
        t.desc,
        t.notes,
        t.output,
        t.checks.map((c) => c[0]),
        t.events.filter((e) => e[3] === "comment").map((e) => e[1]),
        t.sources?.map((s) => s.name),
        db.types[t.type],
        t.labels,
        t.module,
        t.modules,
        stages[t.s],
        t.bin,
      ],
      project + " · " + taskStep(t),
    );
  }
  db.projects.forEach((name, i) => {
    if (activeProject(i)) add("Projects", "pr:" + i, name);
  });
  const pageAliases = {
    mine: ["Home"],
    settings: ["open settings preferences configuration"],
    library: ["apply template task templates"],
    reports: ["reports overview"],
  };
  for (const [key, name] of Object.entries(names))
    add(
      "Pages",
      "go:" + key,
      key === "chat" && !browserBoard && query.trim() ? "Board Chat" : name,
      pageAliases[key] || [],
    );
  if (activeProject(p) && !restrictedAction("new"))
    add("Commands", "new", "New task", ["create task add task"]);
  add("Commands", "theme", "Switch appearance", [
    "toggle change theme dark light mode",
  ]);
  add("Commands", "support", "Help");
  add("Commands", "guide", "Getting started");
  add("Commands", "about", "About VERITAS");
  add("Commands", "help", "Keyboard shortcuts");
  if (query.trim()) {
    add("Pages", "homePlaybooks", "Library · SOPs", ["Playbooks", "run workflows start"]);
    add("Pages", "allActivity", "Activity", ["Inbox"]);
    add("Commands", "workspaces", "Switch workspace", ["Team workspaces"]);
    for (const item of libraryEntries())
      add("Library", item.action, item.name, item.terms, item.kind);
    add("Pages", "go:squad", "Squad Chat", ["agent system events"]);
    if (activeProject(p)) {
      add("Commands", "showList", "List", ["open switch project view show table board ranking rank tasks"]);
      add("Commands", "showList:5", "List · Blocked first");
      add("Commands", "showList:6", "List · Due soon");
    }
    for (const item of matchingSettings(query))
      if (settingsAccess(item.id) !== "Unavailable")
        rows.push({
          group: "Settings",
          action: "directory:" + item.id,
          label: "Settings · " + item.title,
        });
  }
  return rows;
}

function search(q = "") {
  let group;
  const results = commandResults(q);
  const hits = $("#hits");
  hits.innerHTML =
    results
      .map((row) => {
        const heading =
          q.trim() && group !== row.group ? `<h2>${row.group}</h2>` : "";
        group = row.group;
        const detail =
          q.trim() && row.detail ? `<small>${esc(row.detail)}</small>` : "";
        return (
          heading +
          btn(
            row.action,
            detail ? `<span>${esc(row.label)}${detail}</span>` : esc(row.label),
            "ArrowUpRight",
            "item",
          )
        );
      })
      .join("") || empty("No matches");
}

function searchKey(e) {
  if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
  const input = $("[name=query]");
  if (e.target !== input && !e.target.closest("#hits button")) return;
  const buttons = Array.from($("#hits").querySelectorAll("button"));
  if (e.key === "Enter") {
    e.preventDefault();
    if (!e.repeat) (e.target === input ? buttons[0] : e.target)?.click();
  } else if (["ArrowDown", "ArrowUp"].includes(e.key)) {
    e.preventDefault();
    const controls = [input, ...buttons];
    controls[
      (controls.indexOf(e.target) +
        (e.key === "ArrowDown" ? 1 : -1) +
        controls.length) %
        controls.length
    ].focus();
  }
}

async function selectCommand(button) {
  const hits = button.closest("#hits");
  if (hits.hasAttribute("aria-busy")) return;
  const input = $("[name=query]"),
    query = input.value,
    command = button.dataset.a;
  const current = () => button.isConnected && input.value === query && !ending;
  hits.setAttribute("aria-busy", "true");
  try {
    await savingDone;
    if (!current()) return;
    if (failed || saving || queued)
      return toast("Save your changes before choosing a result.");
    const { revision, version } = session;
    let state;
    try {
      state = await api("state");
    } catch {
      if (current())
        toast(
          "Couldn’t verify this result. Check your connection and try again.",
        );
      return;
    }
    if (!current()) return;
    if (
      state.login ||
      state.workspace !== session.workspace ||
      state.accounts[state.slot].id !== session.accounts[me].id ||
      state.accounts[state.slot].role !== session.accounts[me].role
    )
      return leaveSession();
    if (saving || queued || failed)
      return toast("Wait for your changes to save.");
    if (session.revision !== revision || session.version !== version)
      return toast("Your changes were saved. Choose the result again.");
    if (state.revision !== revision || state.version !== version) {
      const originalProject = p;
      session = state;
      db = workspace(state);
      if (!activeProject(p)) {
        p = firstActive();
        if (p >= 0) loadProjectView(p);
        if (page === "project" && p < 0) page = "archive";
      }
      if (page === "task" && !taskLinks.visibleTask(db, task())) {
        clearTaskLink();
        page = p < 0 ? "archive" : "project";
        if (p >= 0) loadProjectView(p);
      }
      render();
      search(query);
      input.focus();
      if (
        originalProject !== p &&
        ["new", "showList", "showList:5", "showList:6", "go:chat", "go:squad"].includes(command)
      )
        return toast("The project changed. Choose a result again.");
    }
    if (!commandResults(query).some((row) => row.action === command)) {
      search(query);
      input.focus();
      return toast("This result is no longer available.");
    }
    if (command === "workspaces" && screens.at(-1)?.nav === "search")
      returnFromScreen();
    action(command);
  } finally {
    hits.removeAttribute("aria-busy");
  }
}
