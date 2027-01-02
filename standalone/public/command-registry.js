// The task and project menus. Search offers the same actions, so both read these lists.
// Each group is [heading, [action, label, icon, markup in place of a button]].
function taskMenu(t) {
  const visible = taskLinks.visibleTask(db, t);
  const canLink = visible && !cannotEditBoard() &&
    db.tasks.some((x) => x.id !== t.id && taskLinks.visibleTask(db, x));
  return [
    ["", [
      ["edit:both", "Edit task", "Pencil"],
      ...(workflow.stop(t)
        ? [["section:Workflow", "Workflow"]]
        : t.block
          ? [["editBlock", "Edit blocker", "Pencil"], ["unblock", "Resolve blocker", "Check"]]
          : [["block", "Mark as blocked", "CircleAlert"]]),
      canLink && ["linkTask", "Link task", "GitBranch"],
      ["duplicate", "Duplicate", "Copy"],
      visible && ["pinTask", pinnedTask(t) ? "Unpin task" : "Pin task", "Pin"],
    ]],
    ["Tools", [
      ["libraryWorkflows:task", "Workflows", "GitBranch"],
      ["demoPlan", "Record demo", "Play"],
      visible && ["", "", "", `<vk-task-voice data-task="${t.id}"></vk-task-voice>`],
    ]],
    ["Move", t.bin
      ? [["restore", t.bin === "backlog" ? "Plan task" : "Restore to board", "RotateCcw"]]
      : [["defer", "Move to backlog", "List"], ["archive", "Archive", "Archive"]]],
  ];
}
function projectMenu(shown = view) {
  return [
    ["", [
      ["rename", "Edit project", "Pencil"],
      ![3, 5].includes(shown) && ["bulk", "Select tasks", "ListChecks"],
      shown === 0 && ["density", compactCards() ? "Use Cards" : "Use Compact", "ListChecks"],
      ["saveview", "Save current view", "Pin"],
      ["", "", "", select("taskFilter", taskFilters, projectPrefs().tasks || 0, "Filter tasks")],
    ]],
    ["Views", [
      ["resetProjectView", "Reset my project view", "RotateCcw"],
      ...db.views.map((v, i) => v.p === p && ["forget:" + i, "Remove " + v.title, "X"]),
    ]],
    ["Tools", [
      ["libraryWorkflows:project", "Workflows", "GitBranch"],
      ["go:library", "Use a template", "BookOpen"],
      ["inventory", "Document this project", "FileText"],
      ["checkDocs", "Check documentation", "Check"],
      ["demoPlan", "Record demo", "Play"],
      ["gallery", "Project gallery", "BookOpen"],
    ]],
    ["Archive", [["archiveProject", "Archive project", "Archive"]]],
  ];
}
function menuHTML(groups) {
  return groups
    .map(([heading, items]) => {
      const html = items.filter(Boolean)
        .map(([name, label, icon, markup]) => markup || btn(name, esc(label), icon)).join("");
      return heading
        ? `<div class="menu-group" role="group" aria-label="${heading}"><small aria-hidden="true">${heading}</small>${html}</div>`
        : `<div class="menu-group">${html}</div>`;
    })
    .join("");
}
// Search runs a menu action from its own menu, where it can ask for details.
function menuCommand(command) {
  const [, menu, name] = /^menu:(more|options):(.+)$/.exec(command);
  if (screens.at(-1)?.nav === "search") returnFromScreen();
  if (menu === "options" && page !== "project") action("projectTab:0");
  if (!$("#actions")) action(menu);
  $("#actions")?.querySelector(`[data-a="${CSS.escape(name)}"]`)?.click();
}

// "invite", "invited" and "invitations" share one stem, so each finds the others.
function wordStem(word) {
  const stem = word.replace(/(?:ations?|ions?|ings?|ed|es|s)$/, "");
  return (stem.length < 3 ? word : stem)
    .replace(/([^aeiouls])\1$/, "$1")
    .replace(/(?!^)e$/, "")
    .replace(/y$/, "i");
}
// 2 when the text has every word as typed, 1 when it has another form of one, or 0.
function wordMatch(query, text) {
  const words = query.toLowerCase().trim().split(/\s+/);
  const value = text.toLowerCase();
  if (words.every((word) => value.includes(word))) return 2;
  const stems = new Set(value.match(/[\p{L}\p{N}]+/gu)?.map(wordStem));
  return words.every((word) => value.includes(word) || (word.length > 2 && stems.has(wordStem(word)))) ? 1 : 0;
}

// Project and task permissions come from the same providers as the board.
function commandResults(query) {
  const rows = [];
  function add(group, action, label, terms = [], detail = "") {
    const match = wordMatch(query, [label, detail, ...terms].flat().join(" "));
    if (match) rows.push({ group, action, label, detail, match });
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
    chat: ["go to Board Chat", "go to Chat private helper assistant message"],
    mine: ["go to Home attention upcoming deadlines recent pinned"],
    project: ["go to projects switch pins project guide"],
    settings: ["go to open settings preferences configuration"],
    library: ["go to templates apply template repeatable task templates"],
    reports: ["go to reports overview completed pending checks"],
    help: ["go to help troubleshooting support codes search guide report a problem bug"],
  };
  for (const [key, name] of Object.entries(names))
    add(
      "Pages",
      "go:" + key,
      key === "chat" && browserBoard ? "Ask AI" : key === "chat" && query.trim() ? "Team chat" : name,
      pageAliases[key] || [],
    );
  if (activeProject(p) && !restrictedAction("new"))
    add("Commands", "new", "New task", ["create task add task"]);
  add("Commands", "theme", "Switch appearance", [
    "toggle change theme dark light mode switch to",
  ]);
  add("Commands", "guide", "Getting started", ["go to"]);
  add("Commands", "about", "About VERITAS");
  add("Commands", "help", "Keyboard shortcuts", ["go to"]);
  if (query.trim()) {
    add("Pages", "reportTab:1", "Reports · Decisions", ["go to decisions approvals audit reasoning assumptions"]);
    add("Pages", "reportTab:2", "Reports · Time", ["go to time breakdown hours export billing"]);
    add("Pages", "homePlaybooks", "Library · SOPs", ["go to Playbooks", "run runs workflows start automation checklists execute"]);
    add("Pages", "allActivity", "Activity", ["go to Inbox feed log history"]);
    add("Commands", "workspaces", "Switch workspace", ["go to Team workspaces members invitations invite people add person join devices server"]);
    if (!session.personal) add("Commands", "logout", "Sign out", ["log out logout sign off"]);
    for (const item of libraryEntries())
      add("Library", item.action, item.name, item.terms, item.kind);
    add("Pages", "go:squad", "Activity · Agents and system", ["go to Squad Chat agent system events"]);
    if (!browserBoard) add("Pages", "askAI", "Ask AI", ["go to Private chat helper assistant"]);
    const menu = (group, key, groups, detail) => {
      for (const [heading, items] of groups)
        for (const [name, label] of items.filter(Boolean))
          if (name && !restrictedAction(name.split(":")[0]))
            add(group, `menu:${key}:${name}`, label, [heading, group], detail);
    };
    if (page === "task" && task()) menu("This task", "more", taskMenu(task()), "VK-" + id + " · " + task().title);
    if (activeProject(p)) {
      menu("This project", "options", projectMenu(page === "project" ? view : 0), db.projects[p]);
      add("Commands", "projectTab:0", "Board", ["go to board kanban main", query.trim().toLowerCase() === "home" ? "home" : ""]);
      add("Commands", "projectTab:2", "Backlog", ["go to backlog someday maybe later"]);
      add("Commands", "projectTab:3", "Task archive", ["go to archive completed old done restore deleted tasks"]);
      add("Commands", "showList", "List", ["open switch project view show table board ranking rank tasks"]);
      add("Commands", "showList:5", "List · Blocked first");
      add("Commands", "showList:6", "List · Due soon");
    }
    for (const item of matchingSettings(query))
      rows.push({
        group: "Settings",
        action: "directory:" + item.id,
        label: "Settings · " + item.title,
        match: 2,
      });
  }
  // Keep first-match order within a group, even when several providers add hits.
  // Exact words come before other forms of them.
  const groups = new Map();
  for (const row of rows.sort((a, b) => b.match - a.match)) {
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group).push(row);
  }
  return Array.from(groups.values()).flat();
}

// Former commands that cannot safely act on a selection from Search.
function commandHelp(query) {
  const key = query.toLowerCase().trim().replace(/\s+/g, " ").replace(/^go to /, "");
  switch (key) {
    case "move task to to do":
    case "move task to in progress":
    case "move task to blocked":
    case "move task to done":
      return "Open the task to change its status. On the board, focus a card and press [ or ] to move it.";
    case "select previous task":
    case "select next task":
    case "open selected task":
    case "open work view":
    case "task work":
      return "Search for the task title or ID. Use the arrow keys to select a result and Enter to open it.";
    case "apply template to selected task":
      return "Use a template in Library to create a new task. It won’t change the selected task.";
    case "copy completion packet":
    case "completion packet":
    case "copy packet":
      return "Open the task and use Handoff to review the brief before copying it.";
    case "restart local server":
    case "restart server":
      return "The Mac app runs its personal board offline. Ask the server owner to restart a separate workspace.";
    case "updates":
    case "check updates":
    case "check for updates":
      return "Check the App Store or GitHub Releases, depending on where you installed VERITAS.";
    case "operations":
    case "evidence":
    case "drift monitor":
    case "scoring":
    case "policies":
      return "This older view is unavailable in VERITAS 7. Keep the original workspace for its records.";
    case "advanced search":
    case "universal search":
    case "command search":
    case "find":
    case "search":
    case "jump to":
      return "Enter a task title, ID, project, setting or command here.";
  }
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
      .join("");
  const hint = commandHelp(q);
  if (hint || !results.length) hits.insertAdjacentHTML("beforeend", empty(esc(hint || "No matches")));
  // Outside the results, so Enter never starts one by accident.
  $(".search-next")?.remove();
  if (!results.length)
    hits.insertAdjacentHTML(
      "afterend",
      `<div class="wrap search-next">${activeProject(p) && !restrictedAction("new") ? btn("new", "New task", "Plus", "border") : ""}${btn("support", "Help", "HelpCircle", "border")}</div>`,
    );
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
        replaceAddress();
        page = p < 0 ? "archive" : "project";
        if (p >= 0) loadProjectView(p);
      }
      render();
      search(query);
      input.focus();
      if (
        originalProject !== p &&
        (command.startsWith("menu:") || ["new", "projectTab:0", "projectTab:2", "projectTab:3", "showList", "showList:5", "showList:6", "go:chat", "go:squad"].includes(command))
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
    if (command.startsWith("menu:")) menuCommand(command);
    else action(command);
  } finally {
    hits.removeAttribute("aria-busy");
  }
}
