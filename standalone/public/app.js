const $ = (s) => document.querySelector(s),
  app = $("#app"),
  screens = [];
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => entities[c]);
const I = (n) => icons[n] || "",
  btn = (a, label, icon = "", cls = "") =>
    `<button type="button" class="${cls}" data-a="${a}">${I(icon)}${label}</button>`;
document.documentElement.style.setProperty(
  "--disclosure-icon",
  `url("data:image/svg+xml,${encodeURIComponent(I("ChevronDown"))}")`,
);
const ib = (a, label, icon) =>
  `<button type="button" class="icon" aria-label="${label}" title="${label}" data-a="${a}">${I(icon)}</button>`;
const stages = ["To do", "In progress", "In review", "Done"],
  colors = ["#98a1b0", "#e1a02c", "#6574df", "#279673"];
const stage = (i) =>
  `<span class="stage s${i}" style="--c:${colors[i]}">${i === 3 ? I("Check") : ""}</span>`;
function newBoard() {
  return {
    projects: ["My project"],
    types: ["Content", "Design", "Engineering", "Planning"],
    templates: [
      [
        "Update the pricing page",
        "Update staging\nTest both billing options\nGet approval from finance",
      ],
      [
        "Fix a bug",
        "Reproduce the issue\nApply the fix\nVerify the regression test",
      ],
      [
        "Review a release",
        "Check changes\nConfirm test results\nRecord the decision",
      ],
      [
        "Turn feedback into a fix",
        "Record feedback\nAgree on a change\nVerify with the reporter",
      ],
    ],
    messages: [],
    tasks: [],
    demoIds: [null],
  };
}
let db = { ...(session.shared ? {} : newBoard()), ...workspace(session) },
  p = db.projects.findIndex((_, i) => !db.archived?.includes(i)),
  page = p < 0 ? "archive" : "project",
  view = 0,
  filter = -1,
  id = 121,
  origin = "project",
  menu = false,
  props = false,
  timer,
  drag,
  scrollY0 = 0,
  selected = [],
  bulk = false,
  channel = 0;
const activeProject = (i) =>
  i >= 0 && i < db.projects.length && !db.archived?.includes(i);
const firstActive = () => db.projects.findIndex((_, i) => activeProject(i));
const activeTasks = () => db.tasks.filter((t) => activeProject(t.p));
function unread(snoozed=false) {
  const times=new Set(deviceItems("snooze").filter(([,until])=>until>Date.now()).map(([key])=>key));
  const tasks = new Map(
    db.tasks.filter((t) => taskLinks.visibleTask(db, t)).map((t) => [t.id, t]),
  );
  const notices = new Map(db.notices?.map((n) => [n.task, n.project]));
  return db.alerts
    .map((id) => tasks.get(id))
    .filter((t) => t && times.has(t.id)===snoozed && (!notices.has(t.id) || notices.get(t.id) === t.p));
}
const task = () => db.tasks.find((t) => t.id === id),
  save = persist,
  now = () =>
    new Date().toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
const av = (i, status = false) =>
  !db.people[i]
    ? ""
    : `<span title="${esc(db.people[i])}" class="avatar" ${status ? `data-presence="${i}"` : ""} style="--c:${["#cbdcff", "#f9d6b9", "#bfe7dc", "#e2d5fa"][i % 4]}">${profilePicture(i)}</span>`;
const tag = (t) =>
  `<span class="tag" style="--c:${typeColor(t.type)}">${esc(db.types[t.type])}</span>`;
const select = (a, list, val, label, firstOption = "") =>
  `<select aria-label="${label}" data-change="${a}" name="${a}">${firstOption}${list === db.people ? `<option value="-1" ${val === -1 ? "selected" : ""}>Unassigned</option>` : ""}${(list ===
    db.types && db.order
    ? db.order
    : list.map((_, i) => i)
  )
    .filter((i) => a !== "filter" || i === 0 || projectOwnerFilter(i))
    .filter((i) =>
      list === db.people && db.accounts[i]?.role === "removed"
        ? val === i && !["assignee", "reviewBy"].includes(a)
        : list === db.people &&
            ["owner", "assignee", "reviewer", "reviewBy"].includes(a)
          ? assignments.eligible(db.accounts[i], a) ||
            (["owner", "reviewer"].includes(a) && val === i)
          : list === db.projects
            ? activeProject(i)
            : a !== "channel" || i === 0 || activeProject(i - 1),
    )
    .map(
      (i) =>
        `<option value="${i}" ${val == i ? "selected" : ""}>${esc(list[i])}</option>`,
    )
    .join(
      "",
    )}${list === db.types ? '<option value="add">+ Add type…</option>' : ""}</select>`;
const field = (label, html) => `<label class="field">${label}${html}</label>`;
const inp = (n, v = "", ph = "", req = "") =>
  `<input aria-label="${esc(ph || n)}" name="${n}" placeholder="${esc(ph)}" value="${esc(v)}" ${req}>`;
const area = (v = "", ph = "") =>
  `<textarea name="text" aria-label="${esc(ph || "Details")}" placeholder="${esc(ph)}">${esc(v)}</textarea>`;
const empty = (l) => `<div class="empty">${l}</div>`;
const tabs = (labels, extra = "", order = labels.map((_, i) => i)) =>
  `<div class="tabs">${order.map((i) => btn("tab:" + i, labels[i], "", i === view ? "chosen" : "")).join("")}<div class="grow"></div>${extra}</div>`;
const names = {
  archive: "Project archive",
  mine: "My work",
  inbox: "Inbox",
  chat: "Chat",
  library: "Library",
  reports: "Reports",
  help: "Help",
  settings: "Settings",
  project: "Projects",
};
const nav = (k, i) =>
  btn(
    "go:" + k,
    names[k] +
      (k === "inbox" && db.notify && unread().length
        ? `<span class="grow"></span><span class="count">${unread().length}</span>`
        : ""),
    i,
    page === k ? "active" : "",
  );
const compactScreen = matchMedia("(max-width: 1000px)");
compactScreen.addEventListener("change", () => {
  // A keyboard user can open the drawer before this resize event arrives.
  if (!compactScreen.matches) {
    menu = false;
    app.querySelector(".scrim")?.remove();
  }
  syncSidebar();
});
function toggleDrawer() {
  menu = !menu;
  if (menu)
    app.insertAdjacentHTML(
      "afterbegin",
      '<div class="scrim" data-a="menu"></div>',
    );
  else app.querySelector(".scrim")?.remove();
  syncSidebar();
  app.querySelector(menu ? ".brand-toggle" : 'header [data-a="menu"]')?.focus();
}
function syncSidebar() {
  app.querySelector("main").inert = menu;
  dock.inert = menu;
  for (const button of app.querySelectorAll('header [data-a="menu"]'))
    button.setAttribute("aria-expanded", String(menu));

  const sidebar = app.querySelector("aside");
  const collapsed = !compactScreen.matches && sidebarCollapsed();
  const label = compactScreen.matches
    ? "Close navigation"
    : collapsed
      ? "Expand sidebar"
      : "Collapse sidebar";
  sidebar.classList.toggle("collapsed", collapsed);
  hideRailLabel();
  sidebar.classList.toggle("open", menu);
  const toggle = sidebar.querySelector(".brand-toggle");
  toggle.title = label;
  toggle.setAttribute("aria-label", label);
  toggle.setAttribute("aria-expanded", String(!collapsed));
}
let railButton, railTitle;
function hideRailLabel() {
  if (!railButton) return;
  if (railTitle) railButton.title = railTitle;
  app.querySelector(".rail-label")?.remove();
  railButton = null;
}
function showRailLabel(button) {
  if (!button || button === railButton || !button.getAttribute("aria-label")) return;
  hideRailLabel();
  railButton = button;
  railTitle = button.title;
  if (railTitle) button.removeAttribute("title");
  const label = document.createElement("span");
  label.className = "rail-label";
  label.setAttribute("aria-hidden", "true");
  label.textContent = button.getAttribute("aria-label");
  button.closest("aside").append(label);
  const rect = button.getBoundingClientRect();
  label.style.top =
    Math.max(
      4,
      Math.min(
        innerHeight - label.offsetHeight - 4,
        rect.top + (rect.height - label.offsetHeight) / 2,
      ),
    ) + "px";
}
app.addEventListener("focusin", (event) => {
  showRailLabel(event.target.closest("aside.collapsed button:focus-visible"));
});
app.addEventListener("focusout", (event) => {
  if (event.target === railButton) hideRailLabel();
});
app.addEventListener("pointerover", (event) => {
  if (event.pointerType === "touch") return;
  const button = event.target.closest("aside.collapsed button");
  if (button && !button.contains(event.relatedTarget)) showRailLabel(button);
});
app.addEventListener("pointerout", (event) => {
  if (railButton?.contains(event.target) && !railButton.contains(event.relatedTarget))
    hideRailLabel();
});
app.addEventListener("scroll", (event) => {
  if (railButton && event.target.contains(railButton)) hideRailLabel();
}, true);
window.addEventListener("resize", hideRailLabel);
app.addEventListener("pointerdown", hideRailLabel);
app.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && railButton) {
    event.preventDefault();
    hideRailLabel();
    event.stopPropagation();
  }
});
function shortcut(action, label, icon, hide, cls = "") {
  return `<div class="shortcut">${btn(action, label, icon, cls)}${ib(hide, "Hide " + label + " from sidebar", "X")}</div>`;
}
const sharedActions = new Set(
  "begin quickAdd quickAddForm releaseAgent newSop fromCompleted extractRecipe subtask bulkEdit goal browseTemplates workflow chooseSource requirement removeRequirement deliver editCheck editBlock handoff linkTask unlinkTask demo removeDemo position type archiveProject restoreProject archiveMany sop starter resumeSop suggestSop discardCorrection copyDraft cloneSop retireSop restoreSop publishSop importSop addAction removeAction editSkill editReference removeSkill removeReference startSop new use edit output step template project rename block unblock duplicate archive defer restore review reopen complete approve revise timer chatSop bulk".split(
    " ",
  ),
);
function reviewerOnly() {
  return db.accounts[me].role === "reviewer";
}
function viewer() {
  return db.accounts[me].role === "viewer";
}
function cannotEditBoard() {
  return viewer() || reviewerOnly();
}
function restrictedAction(a) {
  if (!cannotEditBoard() || !sharedActions.has(a)) return false;
  const t = task();
  return !(
    reviewerOnly() &&
    ["approve", "revise"].includes(a) &&
    t?.reviewer === me &&
    !t.bin &&
    activeProject(t.p)
  );
}
function render() {
  if (codingJob?.reviewing && !canDispatchCoding(codingJob.attempt)) dismissCodingReview();
  scheduleSnoozes();
  if (page === "project" && activeProject(p)) homePreference("project", p);
  if (app.contains($("#toast"))) {
    $("#toast").textContent = "";
    document.body.append($("#toast"));
  }
  const focusKey = document.activeElement?.dataset?.change;
  paintMode(db);
  applyHighlight();
  const t = task(),
    is = page === "task",
    title = is
      ? db.projects[t.p]
      : page === "project"
        ? db.projects[p]
        : names[page];
  document.title = (is ? t.title : title) + " · VERITAS";
  const workspaceLabel = session.personal
    ? "Personal board"
    : session.team?.name || "Local workspace";
  const backLabel = notificationOrigin
    ? (db.tasks.find((t) => t.id === notificationOrigin.id)?.title ??
      "previous task")
    : origin === "project"
      ? db.projects[p]
      : names[origin];
  app.innerHTML = `${menu ? '<div class="scrim" data-a="menu"></div>' : ""}<aside class="${menu ? "open" : ""}">
 <div class="brand sidebar-brand"><button type="button" class="brand-toggle" data-a="sidebar">${justice}</button><button type="button" class="brand-link" data-about aria-label="About VERITAS from Digital Meld">${wordmark}</button></div>
 ${btn("search", 'Search<span class="grow"></span><kbd>⌘ K</kbd>', "Search", "search")}
 ${nav("mine", "ListTodo")}${nav("inbox", "Inbox")}${browserBoard ? "" : btn("boardChat", "Team chat", "MessageSquare")}${db.boardOnly ? btn("moreTools", "More", "Ellipsis") : nav("library", "BookOpen") + nav("reports", "ChartColumn")}
 <div class="label bar"><button type="button" class="project-label" data-a="projects" aria-haspopup="dialog" title="Switch project (Alt+P)">Projects</button>${ib("project", "New project", "Plus")}</div>
 ${db.projects.map((x, i) => (!activeProject(i) ? "" : btn("pr:" + i, `${projectSymbol(i)}${esc(x)}`, "", (is ? t.p === i : page === "project" && p === i) ? "active" : ""))).join("")}
 ${db.archived?.length ? nav("archive", "Archive") : ""}
 <div class="grow"></div>
 ${db.hideDemos ? "" : shortcut("demos", "Demo Projects", "BookOpen", "hideDemos")}
 ${db.hideHelp ? "" : shortcut("support", "Help", "HelpCircle", "hideHelp", page === "help" ? "active" : "")}
 ${nav("settings", "Settings2")}
 <div class="profile row">${av(me)}<div class="grow switch-workspace" role="button" tabindex="0" title="Switch workspace" aria-label="Switch workspace · ${esc(db.people[me])} ${esc(workspaceLabel)}" data-a="workspaces"><b>${esc(db.people[me])}</b> <small>${esc(workspaceLabel)}</small></div>${ib("theme", "Switch appearance", isDark(db) ? "Sun" : "Moon")}</div></aside>
 ${is && !screens.length ? drawerContext() : ""}<main class="${is && !screens.length ? "task-drawer" : ""}"><header class="${page === "project" && !db.tasks.length && db.projects.length === 1 ? "welcome" : ""}"><span class="mobile">${ib("menu", "Navigation", "Menu")}</span><button type="button" class="mobile mobile-brand" data-about aria-label="About VERITAS from Digital Meld">${brand}</button>
 ${is ? `<button type="button" class="back" data-a="back" aria-label="Back to ${esc(backLabel)}">${I("ArrowLeft")}<span class="wide">${esc(backLabel)}</span></button>` + I("ChevronRight") + '<span class="muted">VK-' + id + "</span>" : `<h1 class="crumb">${projectTitle(title)}</h1>`}
  <span class="grow"></span>${inboxButton()}${chatButton()}${is ? '<span class="mobile">' + ib("props", "Properties", "SlidersHorizontal") + "</span>" + ib("more", "Task actions", "Ellipsis") : p < 0 ? btn("project", "New project", "Plus", "primary") : btn("new", "New task", "Plus", "primary")}</header>
 <div class="content ${page === "settings" ? "preferences" : ""}">${{ archive: projectArchive, project: board, task: detail, mine: mine, inbox: inbox, library: library, reports: reports, help: helpPage, settings: settings }[page]()}</div></main>`;
  app.querySelector("main > header").after(draftShelf.notices);
  if (is && workflow.stop(t)) {
    for (const el of app.querySelectorAll(
      '[data-change="s"],[data-change^="check:"],[data-a=step],[data-a^="editCheck:"],[data-a=timer],[data-a=approve],[data-a=revise],[data-a=review],[data-a=complete],[data-a=begin]',
    ))
      el.disabled = true;
  }
  if (cannotEditBoard()) {
    for (const el of app.querySelectorAll("[data-a]"))
      if (restrictedAction(el.dataset.a.split(":")[0])) el.disabled = true;
    for (const el of app.querySelectorAll("[draggable]")) el.draggable = false;
    for (const el of app.querySelectorAll(
      "[data-change],form[data-form=comment] :is(button,input,textarea),form[data-form=message] :is(button,input,textarea),.grip",
    ))
      if (
        !(reviewerOnly() && el.closest("form[data-form=comment]")) &&
        !/^(systemTheme|showHelp|showDemos|notify|channel|reportProject|filter|auto|boardOnly|productMode|restoreMode|importSettings|mention|delivery:\w+|muteTask)$/.test(
          el.dataset.change,
        )
      )
        el.disabled = true;
  }
  if (chatOpen && chatScope >= 0 && !activeProject(chatScope)) closeChat();
  boardColumns(true);
  noteAddress();
  syncTaskPanels();
  boardSafety.update();
  if (screens.length) mountScreen();
  syncSidebar();
  presence.draw();
  if (!session.personal) presence.schedule();
  app.querySelector(".tabs .chosen")?.setAttribute("aria-current", "page");
  for (const control of app.querySelectorAll(
    "aside button:not([aria-label])",
  )) {
    const key = control.dataset.a;
    const name = key.startsWith("pr:")
      ? db.projects[Number(key.slice(3))]
      : control.textContent.trim();
    control.title = name;
    control.setAttribute("aria-label", name);
    if (key.startsWith("pr:"))
      control.firstElementChild.dataset.short = name.slice(0, 1).toUpperCase();
  }
  if (focusKey)
    app
      .querySelector('[data-change="' + focusKey + '"]')
      ?.focus({ preventScroll: true });
}
const done = (t) => t.checks.filter((c) => c[1]).length,
  date = (t) =>
    t.date
      ? new Date(t.date + "T12:00").toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
        })
      : "";
const meta = (t, fields = {}) =>
  `<span class="cardfoot">${fields.due === false ? "" : dueLabel(t)}${fields.checks !== false && t.checks.length ? `<span class="row">${I("ListChecks")}${done(t)}/${t.checks.length}</span>` : ""}${fields.activity !== false && t.events.length ? `<span class="row">${I("MessageSquare")}${t.events.length}</span>` : ""}<span class="grow"></span>${fields.owner === false ? "" : av(t.owner)}</span>`;
const row = (t) =>
  btn(
    "open:" + t.id,
    `${stage(t.s)}<span class="grow">${esc(t.title)} <small> · ${page === "project" ? stages[t.s] : esc(db.projects[t.p])}</small></span>${meta(t)}`,
    "",
    "item",
  );
const list = (arr) => arr.map(row).join("") || empty("No tasks here.");
function guide(inHelp = false) {
  if (cannotEditBoard())
    return `<p>Open a project to read its tasks. Search by task name or number.${reviewerOnly() ? " Check My work for reviews assigned to you." : ""}</p>
      ${inHelp ? "" : btn("go:library", "Open Library", "BookOpen", "border")}`;
  return `<ol class="steps">
    <li><b>Name a task.</b> Enter a title and choose Create task or Save to backlog.</li>
    <li><b>Choose who’s responsible.</b> Set the owner and due date when you create the task or later in Properties.</li>
    <li><b>Finish the work.</b> Choose Start, check off each item, then choose Complete. If someone needs to sign off, choose Send to review instead. The next step is always under the title.</li>
  </ol>
  <div class="wrap">${btn("new", "Create a task", "Plus", "primary")}${inHelp ? "" : btn("demos", "Explore demo projects", "BookOpen", "border")}${btn("browseTemplates", "Browse templates", "ListChecks", "blue")}</div>
  <footer class="guide-brand">${aboutButton}</footer>`;
}
function shortcuts() {
  return `<dl class="keys">${[
    ["Search", "⌘ K / Ctrl K"],
    ["Switch project", "Alt P"],
    ["First or second project", "Alt 1 / 2"],
    ["Rename a focused task", "F2"],
    ["Move a focused task", "[ / ]"],
    ["Move a focused card", "Alt ← / →"],
    ["Complete a focused task", "D"],
    ["New task", "N"],
    ["Go back", "Escape"],
  ]
    .map(
      ([label, key]) =>
        `<div><dt>${label}</dt><dd><kbd>${key}</kbd></dd></div>`,
    )
    .join(
      "",
    )}</dl><p>Tab to a card, list row or open task title first. Press Enter to save a rename or Escape to cancel. If your keyboard or browser reserves a shortcut, choose a project in the sidebar or open a task and use its title, Status or Complete button.</p>`;
}
let helpQuery = "",
  helpTargetCode = "";
function helpPage() {
  const jumps = [
    ["help-common", "Common tasks"],
    ["help-troubleshooting", "Troubleshooting"],
    ["help-shortcuts", "Shortcuts"],
    ["help-setup", "Setup & recovery"],
    ["help-reports", "Reports"],
    ["help-library", "Library"],
    ["help-demos", "Demo projects"],
  ];
  const commonTasks = [
    [
      "Search or jump anywhere",
      "Press ⌘ K / Ctrl K to find tasks, projects, settings, or commands from any page.",
    ],
    [
      "Work offline on a personal board",
      "Your personal board saves in this browser or Mac app and reopens without a server. Back it up in Settings → System.",
    ],
    [
      "Reuse templates and SOPs",
      "Open Library to start recurring tasks from a template or copy an ordered procedure into a new task.",
    ],
    [
      "Troubleshoot an error code",
      "Search for a support code above, or jump straight to Troubleshooting below.",
    ],
  ];
  return `<div class="help-page">
    <div class="help-toolbar">
      <div class="help-search-row">
        <label class="help-search-field grow">${I("Search")}<input type="search" id="help-search" name="helpQuery" value="${esc(helpQuery)}" aria-label="Search help" placeholder="Search help or a code, like SETUP-01" autocomplete="off"></label>
        <small id="help-status" class="muted" role="status"></small>
      </div>
      <nav class="help-jumps wrap" aria-label="Help sections">${jumps.map(([target, label]) => `<button type="button" class="border" data-a="helpJump:${target}">${label}</button>`).join("")}</nav>
    </div>
    <div id="help-empty" class="empty" hidden>No help topics match your search. <button type="button" class="border" data-a="clearHelpSearch">Clear search</button></div>
    <div>
      <section id="help-common" data-help-section="common"><h2>Common tasks</h2>${guide(true)}
        <dl class="reports-guide help-tasks">${commonTasks.map(([title, desc]) => `<div data-help-item><dt>${title}</dt><dd>${desc}</dd></div>`).join("")}</dl>
      </section>
      <section id="help-demos" data-help-section="demos"><h2>Demo projects</h2><div class="demo-options">${demoOptions()}</div></section>
      ${setupHelp()}
    </div>
    <div>
      <section id="help-reports" data-help-section="reports"><h2>Reading reports</h2><p>Dashboard shows the share of board tasks marked Done for the selected owner. Backlog and archived tasks are excluded.</p>
        <dl class="reports-guide">${reportNames.map((name, i) => `<div data-help-item><dt>${name}</dt><dd>${reportNotes[i]}</dd></div>`).join("")}</dl>
        ${btn("go:reports", "Open reports", "ChartColumn", "border")}
      </section>
      <section id="help-library" data-help-section="library"><h2>Library</h2><p>Use a template to fill in a recurring task. Start a standard operating procedure (SOP) to copy its purpose and ordered steps into a new task.</p>${btn("go:library", "Open Library", "BookOpen", "border")}</section>
      <section id="help-shortcuts" data-help-section="shortcuts"><h2>Keyboard shortcuts</h2>${shortcuts()}</section>
      ${troubleshootingHelp(helpTargetCode)}
    </div>
  </div>`;
}
function filterHelp(query = helpQuery) {
  helpQuery = query;
  const root = app.querySelector(".help-page");
  if (!root) return;
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  let visibleSections = 0;
  let visibleMatches = 0;
  for (const section of root.querySelectorAll("section[data-help-section]")) {
    const items = section.querySelectorAll(
      "[data-help-code], [data-help-item], .keys > div, .demo-options > *",
    );
    if (!words.length) {
      section.hidden = false;
      for (const item of items) item.hidden = false;
      visibleSections++;
      continue;
    }
    const sectionText = section.textContent.toLowerCase();
    const sectionMatches = words.every((w) => sectionText.includes(w));
    if (!sectionMatches) {
      section.hidden = true;
      continue;
    }
    section.hidden = false;
    visibleSections++;
    let itemHits = 0;
    const headingText = (
      section.querySelector("h2")?.textContent || ""
    ).toLowerCase();
    const headingMatches = words.every((w) => headingText.includes(w));
    for (const item of items) {
      const hit =
        headingMatches ||
        words.every((w) => item.textContent.toLowerCase().includes(w));
      item.hidden = !hit;
      if (hit) {
        itemHits++;
        if (item.matches("details[data-help-code]")) item.open = true;
      }
    }
    if (items.length && !itemHits) {
      for (const item of items) item.hidden = false;
      visibleMatches++;
    } else {
      visibleMatches += itemHits || 1;
    }
  }
  const emptyEl = root.querySelector("#help-empty");
  if (emptyEl) emptyEl.hidden = visibleSections > 0;
  const status = root.querySelector("#help-status");
  if (status)
    status.textContent = words.length
      ? visibleSections
        ? `${visibleMatches} ${visibleMatches === 1 ? "match" : "matches"} in ${visibleSections} ${visibleSections === 1 ? "section" : "sections"}`
        : "No matching help topics"
      : "";
}
function openHelp(code = "") {
  screens.length = 0;
  helpTargetCode = Object.hasOwn(offlineFixes, code) ? code : "";
  helpQuery = "";
  go("help");
  if (helpTargetCode) {
    const entry = app.querySelector(
      `details[data-help-code="${helpTargetCode}"]`,
    );
    if (entry) {
      entry.open = true;
      entry.scrollIntoView({ block: "nearest" });
      entry.querySelector("summary")?.focus();
    }
  }
}
function projectArchive() {
  return (
    (db.archived || [])
      .map((i) => {
        const count = db.tasks.filter((t) => t.p === i).length;
        return `<div class="bar archived-project"><div class="grow"><h2>${esc(db.projects[i])}</h2><small>${count} ${count === 1 ? "task" : "tasks"}</small></div>${btn("restoreProject:" + i, "Restore", "RotateCcw", "border")}</div>`;
      })
      .join("") || empty("No archived projects.")
  );
}
function stopTimer(t) {
  if (!t.started) return;
  t.minutes += Math.max(1, Math.round((Date.now() - t.started) / 60000));
  t.started = null;
}
function archiveProject() {
  if (db.tasks.some((t) => t.p === p && sessionBusy(t)))
    return preventActiveMove();
  if (!activeProject(p)) return;
  db.tasks.filter((t) => t.p === p).forEach(stopTimer);
  const archived = p, pins=db.pins?.slice();
  (db.archived ??= []).unshift(p);
  p = firstActive();
  channel = 0;
  saveWithUndo("Project archived",()=>{
    db.archived=db.archived.filter(i=>i!==archived);
    if(pins) db.pins=pins;
    if(p<0) p=archived;
    if(page==="archive" && !db.archived.length) {p=archived;page="project";view=0;}
  });
  go("archive");
}
function restoreProject(i) {
  if (!db.archived?.includes(i)) return;
  db.archived = db.archived.filter((x) => x !== i);
  p = i;
  save();
  loadProjectView(p);
  go("project", view, filter);
  restoreProjectScroll();
}
function dashboard(tasks) {
  if (!tasks.length)
    return empty(
      filter > 0
        ? "No board tasks for this person."
        : "No tasks on this board.",
    );
  const groups = stages.map((_, i) => tasks.filter((t) => t.s === i));
  const completed = groups[3].length;
  const percent = Math.floor((100 * completed) / tasks.length);
  const blocked = tasks.filter((t) => t.block);
  const review = groups[2].filter((t) => !t.block);
  const queue = (label, items) =>
    items.length
      ? `<section class="report"><h2 class="row">${label} <span class="count">${items.length}</span></h2>${items.map((t) => btn("open:" + t.id, `<span class="grow">${esc(t.title)}${t.block ? `<small class="danger">${esc(t.block)}</small>` : ""}</span>${av(t.owner)}`, "", "item")).join("")}</section>`
      : "";
  const open = tasks.filter((t) => t.s !== 3);
  const owners = [...db.people, "Unassigned"]
    .map((name, i) => ({
      name,
      count: open.filter((t) => t.owner === (i === db.people.length ? -1 : i))
        .length,
    }))
    .filter((o) => o.count)
    .sort((a, b) => b.count - a.count);
  const bar = (label, count, total, color) =>
    `<div><dt>${label}</dt><dd><span aria-hidden="true"><i style="width:${(100 * count) / total}%;background:${color}"></i></span>${count}</dd></div>`;
  return `<div class="dashboard"><div class="charts">
    <section class="completion"><h2>Completion</h2>
    <div class="ring" style="--done:${(100 * completed) / tasks.length}%"><strong>${percent}%</strong><span class="muted">${completed} of ${tasks.length} done</span></div></section>
    <section><h2>Tasks by status</h2><dl class="breakdown">${groups.map((g, i) => bar(stages[i], g.length, tasks.length, colors[i])).join("")}</dl></section>
    <section><h2>Open tasks by owner</h2>${open.length ? `<dl class="workload">${owners.map((o) => bar(esc(o.name), o.count, open.length, "var(--blue)")).join("")}</dl>` : '<p class="muted">All tasks complete.</p>'}</section>
  </div>
  ${queue("Blocked", blocked)}${queue("Ready for review", review)}${queue(
    "In progress",
    groups[1].filter((t) => !t.block),
  )}</div>`;
}
function backlogRow(t) {
  const points =
    t.points == null
      ? "No estimate"
      : t.points + (t.points === 1 ? " point" : " points");
  return `<div class="bar backlog-row">${btn("open:" + t.id, `<span class="grow">${esc(t.title)}</span>${tag(t)}<small>${points}</small>`, "", "grow wrap")}${cannotEditBoard() ? "" : btn("planTask:" + t.id, "Plan", "", "border")}</div>`;
}

function archiveTask(t) {
  if (t.bin === "archive") return;
  t.bin = "archive";
  t.archivedAt = Date.now();
  log(t, "Archived from " + db.projects[t.p]);
}

function archiveRows(tasks) {
  return (
    tasks
      .map(
        (t) =>
          `<div class="bar backlog-row">${btn("open:" + t.id, `<span class="grow">${esc(t.title)}</span><small>${esc(db.projects[t.p])} · ${archivePolicy.recoveryLabel(t)}</small>`, "", "grow wrap")}${cannotEditBoard() || archivePolicy.remaining(t) <= 0 ? "" : btn("recoverTask:" + t.id, "Restore", "RotateCcw", "border")}</div>`,
      )
      .join("") +
    '<section class="sectionhead"><h2>Permanent deletion</h2><p class="muted">This workspace keeps archived tasks and their history. You have 30 days to restore a task. Older entries without a recorded deadline stay recoverable. Expiration does not delete files.</p></section>'
  );
}

function returnToBoard(t) {
  if (!t || !["archive", "backlog"].includes(t.bin) || cannotEditBoard())
    return;
  const restoring = t.bin === "archive";
  const expired = restoring && archivePolicy.remaining(t) <= 0;
  const panel = document.createElement("dialog");
  panel.className = "sync-warning compare";
  panel.setAttribute("aria-labelledby", "plan-title");
  panel.innerHTML = `<form class="stack">
    <h2 id="plan-title">${restoring ? "Restore task" : "Plan task"}</h2>
    <div class="wrap">${tag(t)}${esc(t.title)}</div>
    ${restoring ? `<p>Original project · ${esc(db.projects[t.p])}</p><p>${archivePolicy.recoveryLabel(t)}${t.archivedAt == null ? "" : " · " + esc(new Date(archivePolicy.deadline(t)).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }))}</p>` : `<label class="field">Estimate (points)<input name="points" type="number" min="0" max="9999" step="1" placeholder="Unestimated" value="${esc(String(t.points ?? ""))}"></label>`}
    ${field("Destination project", select("destination", db.projects, t.p, "Destination project").replace('data-change="destination"', ""))}
    <p class="danger" role="alert"></p>
    <div class="wrap"><button class="primary" ${expired ? "disabled" : ""}>${restoring ? "Restore task" : "Move to board"}</button><button type="button">Cancel</button></div>
  </form>`;
  document.body.append(panel);
  const form = panel.querySelector("form");
  const { points, destination } = form.elements;
  const [submit, cancel] = form.querySelectorAll("button");
  let request;
  cancel.onclick = () => panel.close();
  panel.onclose = () => panel.remove();
  panel.oncancel = (e) => {
    if (cancel.disabled) e.preventDefault();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    submit.disabled = cancel.disabled = destination.disabled = true;
    if (points) points.disabled = true;
    const alert = panel.querySelector("[role=alert]");
    alert.textContent = "";
    try {
      await savingDone;
      if (failed || queued || saving)
        throw Error("Finish saving your other changes first.");
      const target = destination.selectedIndex < 0 ? -1 : +destination.value;
      if (!activeProject(target)) throw Error("Choose an active project.");
      // Keep the same mutation and snapshot if a reply is lost.
      if (!request) {
        const data = structuredClone(db);
        const item = data.tasks.find((x) => x.id === t.id);
        if (!item || item.bin !== t.bin)
          throw Error("Reload to see the current task.");
        item.bin = "";
        item.p = target;
        if (restoring) {
          delete item.archivedAt;
          log(
            item,
            "Restored from " +
              data.projects[t.p] +
              " to " +
              data.projects[target],
          );
        } else {
          if (points.value) item.points = +points.value;
          else delete item.points;
          log(
            item,
            "Planned from Backlog in " +
              data.projects[target] +
              (item.points == null ? "" : " · " + item.points + " pts"),
          );
        }
        taskLinks.prunePins(data, data);
        request = {
          mutation: crypto.randomUUID(),
          revision: session.revision,
          version: session.version,
          name: data.people[me],
          data,
        };
      }
      const updated = await api("save", request);
      Object.assign(session, updated);
      db = request.data;
      acknowledged.set(session, structuredClone(db));
      dismissUndo();
      panel.close();
      p = target;
      go("project");
      openTask(t.id);
    } catch (error) {
      if (error.status === 409 && request) {
        try {
          const latest = await latestWorkspace();
          const current = latest.shared?.tasks.find(row => row.id === t.id);
          const destinationId = +destination.value;
          // Never replay a restore if someone already moved the task.
          if (
            current?.bin === t.bin && current.p === t.p &&
            !latest.shared.archived?.includes(destinationId) &&
            latest.shared.projects[destinationId] === db.projects[destinationId] &&
            (latest.revision !== request.revision || latest.version !== request.version) &&
            !saving && !queued && !failed
          ) {
            session = latest;
            db = workspace(latest);
            t = current;
            render();
            request = null;
            submit.disabled = cancel.disabled = destination.disabled = false;
            if (points) points.disabled = false;
            alert.textContent = "The board changed. Review “" + t.title + "” and confirm the destination again." +
              (points ? " Latest estimate: " + (t.points ?? "Unestimated") + "." : "");
            return;
          }
        } catch (readError) {
          error = readError;
        }
      }
      submit.disabled = cancel.disabled = false;
      if (!request || (error.status >= 400 && error.status < 500)) {
        request = null;
        destination.disabled = false;
        if (points) points.disabled = false;
      }
      alert.textContent = request
        ? "Couldn’t confirm the move. Retry to check the same request."
        : error.message;
      if (
        error.status === 409 ||
        (restoring && error.message.includes("expired"))
      ) {
        submit.disabled = true;
        cancel.textContent = "Close";
        cancel.focus();
      } else {
        submit.textContent = "Retry";
        submit.focus();
      }
    }
  };
  openReview(panel);
}

function board() {
  if (view === 0 && !db.tasks.length && db.projects.length === 1)
    return `<div class="wrap end">${ib("options", "Project options", "Ellipsis")}</div><div class="first"><h2>Getting started</h2>${guide()}</div>`;

  let ts = db.tasks.filter(
    (t) =>
      t.p === p &&
      matchesTaskFilter(t) &&
      t.bin === ["", "", "backlog", "archive", "", "", ""][view] &&
      (!filter || filter === -1 || t.owner === filter - 1),
  );
  if (view === 1) ts = listOrder(ts);
  let title = `<div class="bar"><div class="wrap"><span class="muted">${ts.length} ${ts.length === 1 ? "task" : "tasks"}</span>${db.views.map((v, i) => (v.p === p ? btn("apply:" + i, esc(v.title), "Pin", "blue") : "")).join("")}</div><div class="row"><div class="avatars">${db.people
    .slice(0, 6)
    .map((_, i) => av(i, true))
    .join(
      "",
    )}</div>${ib("options", "Project options", "Ellipsis")}</div></div>`;
  return (
    title +
    (projectPrefs().tasks
      ? `<div class="wrap">${taskFilters[projectPrefs().tasks]}${btn("clearTasks", "Clear task filter", "X", "blue")}</div>`
      : "") +
    pinStrip() +
    (db.demoIds?.[p] != null
      ? `<div class="wrap lessonbar"><span class="grow">Demo · ${demos[db.demoIds[p]][2]}</span>${btn("removeDemo", "Remove demo", "", "border")}</div>`
      : "") +
    tabs(
      ["Board", "List", "Backlog", "Archive", "Dashboard", "", "Calendar"],
      select(
        "filter",
        ["Everyone", ...db.people],
        filter < 0 ? 0 : filter,
        "Filter by owner",
      ),
      [0, 1, 6, 4, 2, 3], // Keep existing saved view IDs.
    ) +
    (bulk
      ? `<div class="wrap">${btn("bulk", "Cancel")}${btn("bulkEdit","Edit selected","Pencil","border")}${btn("archiveMany", "Archive selected (" + selected.length + ")", "Archive", "border")}</div>` +
        (view === 1 ? listSortControls() : "") +
        ts
          .map(
            (t) =>
              `<label class="item row"><input type="checkbox" role="switch" data-change="pick:${t.id}" ${selected.includes(t.id) ? "checked" : ""}>${esc(t.title)}</label>`,
          )
          .join("")
      : view === 6 ? monthCalendar(ts) : view === 4
        ? projectSummary() + dashboard(ts)
        : view
          ? view === 1
            ? taskList(ts)
            : view === 2 && ts.length
              ? ts.map(backlogRow).join("")
              : view === 3 && ts.length
                ? archiveRows(ts)
                : list(ts)
          : stageColumns(ts))
  );
}
function detail() {
  let t = task(),
    prop = (n, h) => `<div class="prop">${n}${h}</div>`;
  const plan = taskSection === "Plan";
  const checks = `<section>${t.procedure ? '<div class="wrap">' + btn("taskSop", esc(t.procedure.name) + " · v" + sopVersion(t.procedure), "BookOpen", "blue") + btn("section:Workflow", "Workflow", "", "border") + "</div>" : ""}
 <div class="bar"><h2 class="row">Checklist${t.checks.length ? ` <small>${done(t)} of ${t.checks.length}</small>` : ""}</h2>${t.checks.length ? ib("step", "Add check", "Plus") : ""}</div>
 ${t.checks.map(([x, b, helper], i) => `<div class="row check-line"><label class="grow check ${b ? "checked" : ""}"><input data-change="check:${i}" type="checkbox" ${b ? "checked" : ""}>${esc(x)}</label>${helper ? `<small>${esc(helper)}</small>` : ""}${ib("editCheck:" + i, "Edit check " + (i + 1), "Pencil")}</div>`).join("") || '<div class="wrap">' + btn("step", "Add the first check", "Plus", "border") + "</div>"}</section>
`;
  const results = ` <section><div class="bar"><h2>Work product</h2>${btn("output", t.output ? "Edit" : "Add", t.output ? "Pencil" : "Plus", "blue")}</div>
 ${t.output ? `<div class="note" style="white-space:pre-wrap">${esc(t.output)}</div>${productPreview(t.output, t.versions?.length ?? 0)}` : ""}
 ${t.versions?.length ? `<div class="stack"><h3>Previous versions (${t.versions.length})</h3>${t.versions.map((v, i) => `<div class="note"><small>Version ${i + 1}</small><p>${esc(v)}</p>${productPreview(v, i)}${cannotEditBoard()||t.s===3?"":btn("oldOutput:"+i,"Restore as draft")}</div>`).join("")}</div>` : ""}
 ${t.decision ? `<div class="row">${I("ClipboardCheck")}${esc(t.decision)}</div>` : ""}</section>
`;
  const activity = ` <section><h2><button type="button" class="activity-history" data-a="fieldHistory" title="Compare earlier values" aria-label="Activity and field history">Activity</button></h2>${mentionControl()}${form("comment", inp("title", commentDrafts.get(t.id) || "", "Add a comment…", "required"), "Post")}${events(t.events, t)}${taskSection === "History" ? `<small class="task-metrics">${t.minutes} min recorded · ${t.events.length} ${t.events.length === 1 ? "update" : "updates"}</small>` : ""}</section>`;
  return `<div class="detail"><article><div class="stack"><div class="wrap">${tag(t)}${stage(t.s)}${stages[t.s]} ${t.bin ? btn("restore", t.bin === "backlog" ? "Plan" : "Restore", "RotateCcw", "border") : ""}${listNavigation()}</div>
 <button class="edit" data-a="edit" title="Edit title"><h1 tabindex="-1">${esc(t.title)}</h1></button>
 ${drawerSummary(t)}
 ${nextActions(t)}
 <small data-editors role="status"></small>
 <button class="edit muted" data-a="edit:description">${esc(t.desc || "Add a description…")}</button></div>
 ${drawerNav()}
 ${plan ? (t.briefs?.length ? briefActions(t) : "") + goalPanel(t, false) + taskFamily(t) + checks + results + (t.briefs?.length ? "" : briefActions(t)) + linkedTasks(t) + activity : taskSection === "Results" ? briefEditor.outcomePanel(db,t) + `<vk-attempts data-task="${t.id}"></vk-attempts>` + resultFiles(t) + results + '<div class="wrap">'+btn("demoPlan","Task recordings","Play","border")+'</div>' + verificationPanel(t) + `<vk-notes data-task="${t.id}"></vk-notes>` + decisionHistory(t) + (session.personal || db.accounts[me].role==="viewer" ? "" : `<vk-rounds data-task="${t.id}"></vk-rounds>`) + deliveries.panel(t) : taskSection === "History" ? `<vk-notes data-task="${t.id}" data-history></vk-notes>` + checkHistory(t) + activity : drawerPanel(t)}
 </article>
 <div class="props ${props ? "expanded" : ""}"><h2 class="wide">Properties</h2><div class="fields">
 ${prop("Priority", select("priority",priorityNames,t.priority??2,"Priority"))}${prop("Status", select("s", stages, t.s, "Status"))}${prop("Owner", select("owner", db.people, t.owner, "Owner"))}${prop("Reviewer", select("reviewer", db.people, t.reviewer, "Reviewer"))}${agentControl(t)}${prop("Project", select("p", db.projects, t.p, "Project"))}${prop("Type", select("type", db.types, t.type, "Type"))}${prop("Due date", `<input aria-label="Due date" type="date" data-change="date" value="${esc(t.date)}">`)}
 ${prop("Cost (USD)", `<input aria-label="Cost (USD)" inputmode="decimal" data-change="costCents" placeholder="Unknown" value="${t.costCents == null ? "" : (t.costCents / 100).toFixed(2)}">`)}
 <div class="wrap property-actions">${btn("timer", t.started ? "Stop timer" : t.minutes ? "Start timer · " + t.minutes + " min" : "Start timer", t.started ? "Square" : "Timer", "border")}${!db.boardOnly && (db.automation || db.types[t.type] === "Engineering" || ["agent-ready", "solo-coding"].includes(db.productMode?.selectedMode)) ? btn("run", "Run options", "GitBranch", "border") : ""}</div>
 </div></div></div>`;
}
function linkedTasks(t) {
  const rows = taskLinks.connections(db, t.id);
  if (!rows.length) return "";
  return (
    "<section><h2>Linked tasks</h2>" +
    rows
      .map(
        ({ label, title, other }, i) =>
          '<div class="row"><small>' +
          esc(label) +
          "</small>" +
          btn("open:" + other, esc(title), "", "grow linked-title") +
          (cannotEditBoard()
            ? ""
            : ib("unlinkTask:" + i, "Unlink " + esc(title), "X")) +
          "</div>",
      )
      .join("") +
    "</section>"
  );
}
function editLink(t) {
  const options = db.tasks
    .filter((x) => x.id !== t.id && taskLinks.visibleTask(db, x))
    .map(
      (x) =>
        '<option value="' +
        x.id +
        '">' +
        esc(db.projects[x.p]) +
        " · #" +
        x.id +
        " " +
        esc(x.title) +
        "</option>",
    );
  const kinds = Object.entries(taskLinks.linkKinds)
    .map(
      ([kind, [label]]) =>
        '<option value="' + kind + '">' + label + "</option>",
    )
    .join("");
  const bar = $("#actions");
  bar.innerHTML =
    '<form class="inline-editor" data-form="linkTask"><b>Link task</b><small>Depends on prevents this task from moving forward until the prerequisite is complete. Related to and Verifies let both tasks move independently.</small><label>Relationship<select name="kind">' +
    kinds +
    '</select></label><label>Task<select name="target" required><option value="">Choose a task</option>' +
    options.join("") +
    '</select></label><button class="primary">Link</button>' +
    btn("closeActions", "Cancel") +
    "</form>";
  bar.querySelector("select").focus();
}
function evidenceDetails(proof, checks = "") {
  if (!proof) return "";
  return `<details><summary>Reviewed work</summary><div class="stack"><b>${esc(proof.title)}</b><p>${esc(proof.description)}</p>${proof.procedure ? `<p>${esc(proof.procedure)} · v${proof.version}</p>` : ""}<p style="white-space:pre-wrap">${esc(proof.output || "No work product recorded")}</p>${(proof.commits || []).map((c) => `<p>Commit <code>${esc(c.hash)}</code> · ${esc(c.date)}</p>`).join("")}${(proof.requirements || []).map((r) => `<p>${esc(r.title)} · Version ${r.version ?? "pending"}</p>`).join("")}<ul>${(proof.checks || []).map(([label, done, helper]) => `<li>${done ? "Done" : "Pending"} · ${esc(label)}${helper ? " · " + esc(helper) : ""}</li>`).join("")}</ul>${checks}</div></details>`;
}
function events(arr, target) {
  return arr
    .slice()
    .reverse()
    .map((event) => {
      const [i, x, d, kind, proof] = event;
      if (kind === "decision" && target) return decisionEntry(target, event);
      return `<div class="entry">${av(i)}<div><b>${esc(db.people[i])}</b> <small>${esc(d)}</small><p>${esc(x)}</p>${evidenceDetails(proof)}</div></div>`;
    })
    .join("");
}
function form(a, h, l) {
  return `<form class="row" data-form="${a}">${h}<button class="border">${l}</button></form>`;
}
function emptyMine() {
  if (view === 1) return empty("No tasks are waiting for your review.");
  if (view === 2) return empty("You haven’t completed any tasks yet.");
  const open = activeTasks().filter((t) => !t.bin && t.s !== 3);
  const count = (i) => open.filter((t) => t.p === i && t.owner === -1).length;
  const links = cannotEditBoard() ? [] : db.projects
    .map((name, i) => [name, i, count(i)])
    .filter(([, , n]) => n)
    .sort((a, b) => b[2] - a[2])
    .slice(0, 3);
  const why = open.some((t) => t.owner === me) ? "" : open.length
    ? "No open tasks are assigned to you."
    : "There are no open tasks yet.";
  return `<div class="empty empty-mine"><p>${why}${links.length ? " Choose an unassigned one, or add your own." : ""}</p>
    <div class="wrap">${cannotEditBoard() ? "" : btn("new", "New task", "Plus", "primary")}${links.map(([name, i, n]) => btn("unassigned:" + i, esc(`${n} unassigned in ${name}`), "", "border")).join("")}</div></div>`;
}
// Everything waiting for this person, each task once, most pressing group first.
function myGroups() {
  const today = homeDate();
  const canReview = assignments.eligible(db.accounts[me], "reviewer");
  const groups = new Map(
    ["Needs your review", "Due or overdue", "In progress", "Up next", "Waiting for review"].map((name) => [name, []]),
  );
  for (const t of activeTasks()) {
    if (t.bin || t.s === 3) continue;
    const group = t.s === 2 && t.reviewer === me && canReview ? "Needs your review"
      : t.owner !== me ? null
        : t.date && t.date <= today ? "Due or overdue"
          : t.s === 2 ? "Waiting for review"
            : t.s ? "In progress" : "Up next";
    if (group) groups.get(group).push(t);
  }
  for (const rows of groups.values())
    rows.sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || (a.priority ?? 2) - (b.priority ?? 2));
  return [...groups].filter(([, rows]) => rows.length);
}
function mine() {
  const groups = myGroups();
  const section = ([name, rows]) =>
    `<section><h2>${name} <small>${rows.length}</small></h2>${rows.map(row).join("")}</section>`;
  const reviews = groups.find(([name]) => name === "Needs your review")?.[1] ?? [];
  const count = (name, n) => (n ? `${name} <span class="count">${n}</span>` : name);
  const list = (found) => found.map(row).join("") || emptyMine();
  return (
    tabs(
      [count("For me", groups.reduce((n, [, rows]) => n + rows.length, 0)), count("Review requests", reviews.length), "Completed", "Overview", "Drafts"],
      btn("myReports", "My trends", "ChartColumn", "border"),
    ) +
    [
      () => groups.length ? `<div class="stack">${groups.map(section).join("")}</div>` : emptyMine(),
      () => list(reviews),
      () => list(activeTasks().filter((t) => !t.bin && t.owner === me && t.s === 3)),
      homeOverview,
      () => draftShelf.list(),
    ][view]()
  );
}
function inbox() {
  return (
    "" +
    tabs(["Notifications", "Discussions", "Activity"], "", browserBoard && !db.messages.length ? [0, 2] : undefined) +
    (view === 0
      ? (!session.personal && assignments.eligible(db.accounts[me], 'reviewer') ? '<vk-review-inbox></vk-review-inbox>' : '') +
        (localProviderOwner()?'<vk-callers data-inbox></vk-callers>':'') + deliveries.reportInbox() + inboxContent()
      : view === 1
        ? `<div class="stack">${select("channel", ["Everyone", ...db.projects], channel, "Audience")}${form("message", inp("title", "", "Write a local message…", "required"), "Send")}${events(db.messages.filter((m) => m[3] === channel)) || empty("No messages yet.")}</div>`
        : "<vk-activity></vk-activity>")
  );
}
function procedures() {
  return db.sops ?? starterProcedures();
}
function saveLibraryDefaults() {
  db.sops ??= starterProcedures();
  db.actions ??= toolsCatalog();
}
function briefActions(t) {
  if (t.bin || !activeProject(t.p)) return "";
  const last = t.briefs?.at(-1);
  const guide = btn("briefHelp", "Planning guide", "BookOpen", "blue");
  const edit = cannotEditBoard() ? "" :
    btn("brief:" + t.id, last ? "Edit brief" : "Prepare a brief", "FileText", "border");
  if (!last)
    return `<section class="task-brief" aria-label="Planning"><div class="bar">${edit}${guide}</div></section>`;
  const status = last.workspace!==session.workspace ? "Restored history" : {
    draft: "Draft", submit: "Awaiting review", return: "Changes requested",
    accept: "Accepted", self: "Personal self-check",
  }[last.kind];
  return `<section class="task-brief" aria-label="Brief">
    <div class="bar"><div class="wrap"><h2>Brief</h2><small>Edition ${last.edition} · ${status}</small></div>${guide}</div>
    <div class="wrap">${edit}${btn("briefPreview:" + t.id, "Preview work")}</div>
  </section>`;
}
function library(){return libraryContent()+libraryArchive()}
function libraryContent() {
  const top = tabs(
    ["Tasks", "SOPs", "Actions", "Skills", "References", "Workflows"],
    view === 5 ? (cannotEditBoard() ? "" : btn("openLibraryWorkflow:library", "New workflow", "Plus", "border")) : view >= 3 ? (cannotEditBoard() ? "" : view === 3 ? `<button type="button" class="border" aria-controls="skill-options" aria-expanded="false">${I("Plus")}New skill${I("ChevronDown")}</button>` : btn("editReference","New reference","Plus","border")) : view === 2
      ? cannotEditBoard() ? "" : btn("addAction", "Add action", "Plus", "border")
      : view
        ? cannotEditBoard()
          ? btn("catalog", "Catalog", "BookOpen", "border")
          : btn("newSop", "New SOP", "Plus", "border")
        : cannotEditBoard() ? "" : btn("template", "New template", "Plus", "border"),
  )+libraryFavorites();
  if (view === 5) return top + libraryWorkflowRows("library");
  if (view >= 3) return top + resourceRows(view === 3 ? "Skill" : "Reference");
  if (view === 2) return top + actionRows();
  if (view === 1) {
    return top + sopDrafts() + procedures().map((procedure, index) =>
      libraryRow(procedure.name,
        `<p class="muted">${sopType(procedure)} · v${sopVersion(procedure)} · ${esc(db.people[procedure.owner] || "Unassigned")}</p><p>${esc(procedure.purpose)}</p>`,
        btn("readSop:" + index, "Read SOP", "", "border") + favoriteButton("readSop:" + index) +
        (procedure.retired ? '<span class="muted">Retired</span>' : cannotEditBoard() ? "" :
          btn("sop:" + index, "Edit", "Pencil") +
          btn("startSop:" + index, procedure.agent ? "Prepare task" : "Start SOP", "", "blue"))),
    ).join("");
  }
  return top +
    (cannotEditBoard() ? "" : '<div class="wrap">' + btn("briefLibrary", "Prepare a brief", "FileText", "border") + '</div>') +
    (db.templates.length ? "" : empty("No templates yet. Save repeatable steps as a template or restore one from Archive.")) +
    db.templates.map(([name, checks, defaults], index) =>
      libraryRow(name,
        `<p class="muted library-template-summary">${esc(checks || defaults?.description || defaults?.taskTitle || db.types[defaults?.kind ?? 0])}</p>`,
        (cannotEditBoard() ? btn("readTemplate:" + index, "Read template", "", "border") :
          btn("use:" + index, "Use template", "", "border") + btn("template:" + index, "Edit", "Pencil")) +
        favoriteButton("template:" + encodeURIComponent(name)) +
        (cannotEditBoard() ? "" : ib("archiveTemplate:" + index, "Archive template", "Archive"))),
    ).join("");
}
let reportProject = -1;
const reportNames = ["Overview", "Decisions", "Time", "Trends"];
const reportNotes = [
  "Compare active projects by completion, blocked work and reviews. Backlog and archived tasks are excluded.",
  "Approvals and requests for changes count each time a reviewer records a decision.",
  "Time is added when you stop a task timer in Properties. Running timers are excluded from the total.",
  "Trends shows dated completions and timer intervals for the selected owner and project.",
];
function reports() {
  const projects = db.projects
    .map((name, i) => ({ name, i }))
    .filter(({ i }) => activeProject(i));
  const scope = projects.filter(
    ({ i }) => reportProject === -1 || reportProject === i,
  );
  const tasks = activeTasks().filter(
    (t) => !t.bin && (reportProject === -1 || t.p === reportProject),
  );
  const top = tabs(
    reportNames,
    `<select aria-label="Project" data-change="reportProject"><option value="-1">All projects</option>${projects.map(({ name, i }) => `<option value="${i}" ${reportProject === i ? "selected" : ""}>${esc(name)}</option>`).join("")}</select>`,
  );
  if (view === 3) return top + "<vk-trends></vk-trends>";
  const note = `<p class="muted">${reportNotes[view]}</p>`;
  const history = (t) =>
    t.events.filter(
      (e) =>
        e[3] === "decision" ||
        (e.length === 3 && /^(Approved|Changes requested)( · |$)/.test(e[1])),
    );
  const measures = (ts) => {
    if (!view)
      return [
        ts.length,
        ts.filter((t) => t.s === 3).length,
        ts.filter((t) => t.s !== 3 && t.block).length,
        ts.filter((t) => t.s === 2).length,
      ];
    if (view === 1) {
      const all = ts.flatMap(history);
      const yes = all.filter((e) => e[1].startsWith("Approved")).length;
      return [all.length, yes, all.length - yes];
    }
    return [
      ts.reduce((sum, t) => sum + (t.minutes || 0), 0),
      ts.filter((t) => t.minutes).length,
      ts.filter((t) => t.started).length,
    ];
  };
  const totals = measures(tasks);
  const labels = [
    ["Board tasks", "Done", "Blocked", "In review"],
    ["Decisions", "Approved", "Changes requested"],
    ["Minutes recorded", "Tasks timed", "Running timers"],
  ][view];
  const stats = `<dl class="totals">${labels.map((name, i) => `<div><dt>${name}</dt><dd>${totals[i]}</dd></div>`).join("")}</dl>`;
  if (!tasks.length)
    return (
      top +
      stats +
      empty(
        reportProject < 0
          ? "No board activity to report."
          : "No board activity for this project.",
      )
    );
  const heading = ["Project completion", "Review outcomes", "Time by project"][
    view
  ];
  const comparisons = scope
    .map(({ i, name }) => {
      const [total, count, other] = measures(tasks.filter((t) => t.p === i));
      const segments = view === 2 ? [total] : [count, view === 1 ? other : 0];
      const scale = view === 2 ? totals[0] : total;
      const summary = [
        total ? count + " of " + total + " done" : "No board tasks",
        count + " approved · " + other + " returned",
        total + " min recorded",
      ][view];
      return `<div class="comparison"><span>${esc(name)}</span><div aria-hidden="true">${segments.map((value, j) => `<i style="width:${scale ? (value * 100) / scale : 0}%;background:${view === 2 ? "var(--blue)" : j ? colors[1] : colors[3]}"></i>`).join("")}</div><span>${summary}</span></div>`;
    })
    .join("");
  const body =
    top +
    stats +
    `<section class="report"><h2>${heading}</h2>${comparisons}</section>` +
    note;
  if (view === 0) return body;
  if (view === 1)
    return (
      body +
      tasks
        .filter((t) => history(t).length)
        .map(
          (t) =>
            `<section class="report">${row(t)}${events(history(t), t)}</section>`,
        )
        .join("")
    );
  return (
    body +
    tasks
      .filter((t) => t.started || t.minutes)
      .map((t) =>
        btn(
          "open:" + t.id,
          `<span class="grow">${esc(t.title)}</span><span class="muted">${t.started ? "Running · " : ""}${t.minutes} min</span>`,
          "",
          "item time-row",
        ),
      )
      .join("")
  );
}
const highlights = [
  ["Blue", "#345ae0", "#98b4ff"],
  ["Violet", "#7140c8", "#c5a9ff"],
  ["Rose", "#b32261", "#ff9fc6"],
  ["Orange", "#ad460e", "#ffb386"],
  ["Green", "#187143", "#82dfac"],
  ["Teal", "#006e78", "#75dce0"],
];
// Preserve focus, scroll and unfinished forms during a system theme change.
systemTheme.addEventListener("change", () => {
  if (db.systemTheme) refreshAppearance();
});
function refreshAppearance() {
  paintMode(db);
  applyHighlight();
  const dark = isDark(db);
  document.querySelectorAll('[data-a="theme"]').forEach((button) => {
    button.innerHTML =
      I(dark ? "Sun" : "Moon") +
      (button.classList.contains("icon")
        ? ""
        : dark
          ? "Use light appearance"
          : "Use dark appearance");
  });
  document.querySelectorAll("#highlights button").forEach((button, i) => {
    button.style.setProperty("--tone", highlights[i][dark ? 2 : 1]);
  });
}
function applyHighlight() {
  const [name, solid, light] = highlights[db.highlight] || highlights[0];
  const style = document.body.style;
  style.setProperty("--accent", solid);
  style.setProperty("--blue", isDark(db) ? light : solid);
  style.setProperty(
    "--tint",
    isDark(db)
      ? "color-mix(in srgb, var(--accent) 32%, var(--paper))"
      : "color-mix(in srgb, var(--accent) 9%, var(--paper))",
  );
  const picker = $("#highlights");
  if (picker) {
    picker.querySelector("small").textContent = name;
    picker
      .querySelectorAll("button")
      .forEach((b, i) =>
        b.setAttribute("aria-pressed", i === (db.highlight ?? 0)),
      );
  }
}
function highlightPicker() {
  return `<div id="highlights" class="wrap"><span class="grow">Highlight color</span><small>${highlights[db.highlight ?? 0][0]}</small><div class="wrap tones" role="group" aria-label="Highlight color">${highlights.map(([name, solid, light], i) => `<button type="button" data-a="highlight:${i}" title="${name}" aria-label="${name}" aria-pressed="${i === (db.highlight ?? 0)}" style="--tone:${isDark(db) ? light : solid}"></button>`).join("")}</div></div>`;
}
function settings() {
  if (view === 8) return settingsDirectory();
  return (
    "" +
    tabs(
      [
        "Personal",
        "Task types",
        "People",
        "Automation",
        "System",
        "Help",
        "About",
        "Access",
      ],
      "",
      db.boardOnly ? [0, 1, 2, 7, 4, 6] : [0, 1, 2, 7, 3, 4, 6],
    ) +
    [
      `<div class="stack"><div class="bar"><h2>Profile</h2><div class="wrap">${session.personal ? btn("settingsTab:4", "Backups", "", "border") : ""}${btn("directory", "Find settings", "Search", "border")}</div></div>${profileControls()}<div class="bar sectionhead"><h2>Appearance</h2>${btn("theme", isDark(db) ? "Use light appearance" : "Use dark appearance", isDark(db) ? "Sun" : "Moon", "border")}</div><label class="check"><input type="checkbox" role="switch" data-change="systemTheme" ${db.systemTheme ? "checked" : ""}>Use system appearance</label>${highlightPicker()}<h2 class="sectionhead">Sidebar</h2><label class="check"><input type="checkbox" role="switch" data-change="showDemos" ${db.hideDemos ? "" : "checked"}>Show Demo Projects</label><label class="check"><input type="checkbox" role="switch" data-change="showHelp" ${db.hideHelp ? "" : "checked"}>Show Help</label><label class="check"><input type="checkbox" role="switch" data-change="notify" ${db.notify ? "checked" : ""}>Show unread count in the sidebar</label></div>`,
      typeList(),
      peoplePage(),
      `<div class="stack"><div class="bar"><h2>Workflows</h2>${btn("libraryWorkflows:automation","Library workflows","BookOpen","border")}${btn("automationEditor","Preview a workflow","ListChecks","border")}</div>${session.engines.length&&view===3?"<vk-oversight></vk-oversight>":""}<label class="check"><input type="checkbox" role="switch" data-change="auto" ${db.automation ? "checked" : ""}>Show agent options on all tasks</label><p class="muted">${session.engines.length ? "Available in Chat · " + esc(session.engines.join(", ")) : "You can use board tools in Chat. On a server, ask the administrator about agent access."}</p></div>`,
      `<div class="stack">${session.personal && view === 4 ? "<vk-storage-status></vk-storage-status><vk-backup></vk-backup>" : ""}<h2>Workspace data</h2>${!session.personal&&db.accounts[me].role==="owner"&&view===4?"<vk-backups></vk-backups>":""}<p>${session.personal ? "Download my copy saves a partial export. Use Download personal backup above to restore your board later." : "Download shared work and your private conversations as JSON."} Store the file privately.</p>${btn("export", "Download my copy", "FileText", "border")}${session.personal ? btn("workspaces", "Switch workspace", "", "border") : btn("logout", "Sign out", "", "border")}</div>`,
      view === 5 ? helpPage() : "",
      view === 6 ? about(true) : "",
      view === 7 ? accessSettings() : "",
    ][view]
  );
}
function mountScreen() {
  app.querySelector(".task-context")?.remove();
  const screen = screens.at(-1);
  document.title = screen.title + " · VERITAS";
  if (app.contains($("#toast"))) {
    $("#toast").textContent = "";
    document.body.append($("#toast"));
  }
  app.querySelector("main").replaceChildren(screen.header, draftShelf.notices, screen.content);
  app
    .querySelectorAll("aside .active")
    .forEach((el) => el.classList.remove("active"));
  app
    .querySelector('aside [data-a="' + screen.nav + '"]')
    ?.classList.add("active");
}
function closeActions() {
  const trigger = app.querySelector('button[aria-controls="actions"]');
  if (!trigger) return;
  $("#actions")?.remove();
  trigger.removeAttribute("aria-controls");
  trigger.setAttribute("aria-expanded", "false");
  trigger.focus({ preventScroll: true });
}
// Use the task's existing form, draft and permission handlers for quick edits.
function taskEditor(route, label, fields, submit = "Save", key = route) {
  const trigger = app.querySelector(`.detail [data-a="${CSS.escape(key)}"]`);
  if (!trigger || trigger.disabled) return;
  if ($("#actions form") && touchedForms.has($("#actions form"))) {
    $("#actions :is(input,textarea,select)")?.focus();
    toast("Save or cancel this edit first.");
    return;
  }
  closeActions();
  dismissCodingReview();
  const row = document.createElement("div");
  row.id = "actions";
  row.className = "inline-editor task-editor";
  row.innerHTML = `<form class="stack" aria-label="${esc(label)}" data-form="${route}">${fields}
    <div class="wrap"><button class="primary">${submit}</button>${btn("closeActions", "Cancel")}</div></form>`;
  // Position is part of this draft. Do not dispatch an immediate property change.
  row.querySelectorAll("[data-change]").forEach(el => el.removeAttribute("data-change"));
  trigger.setAttribute("aria-controls", "actions");
  trigger.setAttribute("aria-expanded", "true");
  const anchor = trigger.closest(".check-line,.bar,.wrap") || trigger;
  const disclosure = anchor.closest("details");
  if (disclosure) disclosure.open = true;
  anchor.after(row);
  const input = row.querySelector("input,textarea,select");
  input.focus();
  if (input.tagName === "INPUT") input.select();
  const form = row.querySelector("form");
  form.addEventListener("submit", () => {
    const target = key.startsWith("editCheck:") && form.elements.checkPosition
      ? "editCheck:" + form.elements.checkPosition.value : key;
    queueMicrotask(() => {
      if (!form.isConnected && document.activeElement === document.body)
        app.querySelector(`.detail [data-a="${CSS.escape(target)}"]`)?.focus({ preventScroll: true });
    });
  });
  return form;
}
function actionRow(key, html) {
  const trigger = app.querySelector('[data-a="' + key + '"]');
  if ($("#actions")) return closeActions();
  const bar = document.createElement("div");
  bar.id = "actions";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", trigger.getAttribute("aria-label"));
  bar.innerHTML = html;
  trigger.setAttribute("aria-expanded", "true");
  trigger.setAttribute("aria-controls", "actions");
  trigger.closest("header,.bar,.wrap").after(bar);
  if (cannotEditBoard())
    for (const button of bar.querySelectorAll("[data-a]"))
      if (restrictedAction(button.dataset.a.split(":")[0]))
        button.disabled = true;
  bar.querySelector("button:enabled")?.focus({ preventScroll: true });
}
// Library templates and built-in examples all start as editable copies.
const checklistExamples = [
  [
    "Release review",
    "Confirm the version and rollback plan\nVerify the release checks\nRecord the release decision",
  ],
  [
    "Design review",
    "Confirm the intended behavior\nCheck keyboard and narrow layouts\nRecord the design decision",
  ],
  [
    "Bug report",
    "Write the steps to reproduce\nCompare expected and actual results\nAttach evidence and confirm the fix",
  ],
];
function manualSteps(s) {
  return s.steps
    .filter((line) => !s.agent || !/^\s|^IF\b/i.test(line))
    .join("\n");
}
// Keep the existing draft and template format at the form boundary.
function bindSteps(form) {
  const list = form.querySelector(".step-list");
  const text = form.elements.text;
  const status = form.querySelector(".step-status");
  const rows = () => [...list.children];
  const field = (row) => row.querySelector(".step-value");
  function sync() {
    text.value = rows()
      .map((row) => field(row).value)
      .join("\n");
  }
  function refresh(focus, message) {
    rows().forEach((row, i) => {
      field(row).setAttribute("aria-label", "Checklist item " + (i + 1));
      const grip = row.querySelector(".step-grip");
      grip.disabled = list.childElementCount < 2;
      grip.setAttribute("aria-label", "Move item " + (i + 1));
      row
        .querySelector(".step-remove")
        .setAttribute("aria-label", "Remove item " + (i + 1));
    });
    if (!focus) return;
    sync();
    text.dispatchEvent(new Event("input", { bubbles: true }));
    focus.focus();
    status.textContent = message;
  }
  function move(row, to) {
    const items = rows(),
      from = items.indexOf(row);
    if (from === to || !items[to]) return;
    list.insertBefore(row, from < to ? items[to].nextSibling : items[to]);
    refresh(
      field(row),
      "Moved to position " + (to + 1) + " of " + items.length,
    );
  }
  function positions(row) {
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Move to position");
    const items = rows();
    items.forEach((item, i) =>
      select.add(new Option("Position " + (i + 1), i, false, item === row)),
    );
    row.prepend(select);
    const close = () => {
      select.onblur = null;
      select.remove();
      field(row).focus();
    };
    select.onblur = () => select.remove();
    select.onchange = () => {
      const to = +select.value;
      close();
      move(row, to);
    };
    select.onkeydown = (e) => {
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        close();
      }
    };
    select.focus();
  }
  function insert(after, value = "") {
    const row = document.createElement("li");
    row.innerHTML =
      '<button type="button" class="step-grip" title="Drag to reorder or choose a position">' +
      I("GripVertical") +
      '</button><textarea class="step-value" rows="1" placeholder="Add a checklist item" autocomplete="off" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"></textarea><button type="button" class="step-remove" title="Remove item">' +
      I("X") +
      "</button>";
    const input = field(row);
    input.value = value;
    input.oninput = () => {
      if (input.value.includes("\n")) {
        const [first, ...rest] = input.value.split("\n");
        input.value = first;
        let last = row;
        for (const line of rest) last = insert(last, line);
        refresh(field(last), "Added items");
      } else sync();
    };
    input.onkeydown = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter") {
        e.preventDefault();
        refresh(field(insert(row)), "Added item");
      } else if (e.altKey && ["ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        move(row, rows().indexOf(row) + (e.key === "ArrowUp" ? -1 : 1));
      } else if (
        e.key === "Backspace" &&
        !input.value &&
        row.previousElementSibling
      ) {
        e.preventDefault();
        remove();
      }
    };
    input.onpaste = (e) => {
      const parts = e.clipboardData.getData("text/plain").split(/\r\n?|\n/);
      if (parts.length < 2) return;
      e.preventDefault();
      const end = input.value.slice(input.selectionEnd);
      input.value = input.value.slice(0, input.selectionStart) + parts.shift();
      let last = row;
      for (const part of parts) if (part.trim()) last = insert(last, part);
      field(last).value += end;
      refresh(field(last), "Pasted checklist items");
    };
    function remove() {
      const next = row.previousElementSibling || row.nextElementSibling;
      row.remove();
      refresh(field(next || insert(null)), "Removed item");
    }
    row.querySelector(".step-remove").onclick = remove;
    const grip = row.querySelector(".step-grip");
    let dragged = false;
    grip.onclick = (e) => {
      if (!dragged || !e.detail) positions(row);
    };
    grip.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      const id = e.pointerId;
      dragged = false;
      grip.setPointerCapture(id);
      let to;
      function clear() {
        row.classList.remove("lifting");
        for (const item of rows())
          item.classList.remove("drop-before", "drop-after");
      }
      grip.onpointermove = (ev) => {
        if (
          ev.pointerId !== id ||
          (!dragged && Math.abs(ev.clientY - e.clientY) < 4)
        )
          return;
        dragged = true;
        clear();
        row.classList.add("lifting");
        const items = rows(),
          from = items.indexOf(row);
        to = items.filter((item) => {
          const r = item.getBoundingClientRect();
          return item !== row && ev.clientY > r.top + r.height / 2;
        }).length;
        if (to !== from)
          items[to].classList.add(to < from ? "drop-before" : "drop-after");
        if (ev.clientY < 80 || ev.clientY > innerHeight - 40)
          window.scrollBy(0, ev.clientY < 80 ? -14 : 14);
      };
      grip.onlostpointercapture = () => {
        clear();
        grip.onpointermove = grip.onpointerup = null;
      };
      grip.onpointerup = (ev) => {
        if (ev.pointerId !== id || !dragged) return;
        clear();
        grip.onpointermove = grip.onpointerup = null;
        move(row, to);
      };
    };
    if (after) after.after(row);
    else list.append(row);
    return row;
  }
  list.replaceChildren();
  for (const line of text.value.split("\n")) insert(null, line);
  refresh();
  form.querySelector(".add-step").onclick = () =>
    refresh(field(insert(null)), "Added item");
}
function checklistTools(s, index) {
  const warning = s && catalog.starterWarning(s);
  return `${s ? `<input type="hidden" name="procedure" value="${esc(index)}"><input type="hidden" name="edition" value="${sopVersion(s)}">${warning ? `<p class="danger">${esc(warning)}</p>` : ""}<p class="muted">Version ${sopVersion(s)} · Manual checklist. No actions will run.</p><details><summary>Procedure and policy</summary>${sopDocument(s)}</details>` : ""}
 <details data-adapt><summary>Save as template</summary>
 <div class="stack">
 <p class="muted">Copies keep the title, description, checks and assignments. Dates, procedure links and automation stay out of the copy.</p>
 <div class="wrap"><button type="button" class="border" data-private>Save private copy</button><button type="button" class="border" data-share hidden>${session.personal ? "Add copy to Library" : "Share copy with workspace"}</button></div>
 <span role="status" data-feedback></span></div></details>`;
}
function bindChecklist(form, copy) {
  const panel = form.querySelector("[data-adapt]");
  bindSteps(form);
  const share = panel.querySelector("[data-share]");
  const feedback = panel.querySelector("[data-feedback]");
  const text = form.elements.text;
  const lines = () =>
    text.value
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean);
  if (copy) share.hidden = false;
  form.oninput = () => {
    copy = undefined;
    share.hidden = true;
    feedback.textContent = "";
  };
  panel.querySelector("[data-private]").onclick = () => {
    if (!form.reportValidity() || cannotEditBoard()) return;
    const d = Object.fromEntries(new FormData(form)),
      name = d.title.trim();
    if (!name) return form.elements.title.focus();
    copy = [
      name,
      lines().join("\n"),
      {
        taskTitle: name,
        description: d.description.trim(),
        kind: +d.kind,
        projectId: +d.projectId,
        assignee: +d.assignee,
        reviewBy: +d.reviewBy,
        days: "",
      },
    ];
    const saved = copy;
    const index = (db.checklistDrafts ??= []).push(copy) - 1;
    const picker = form.querySelector("[data-templates]");
    picker
      .querySelector("[data-copies]")
      .append(new Option(name, "copy:" + index));
    save(false, undefined, () => {
      if (copy !== saved) return;
      feedback.textContent = "Saved privately.";
      share.hidden = false;
    });
  };
  share.onclick = () => {
    if (!copy || share.hidden || cannotEditBoard()) return;
    share.hidden = true;
    const i = db.templates.push(structuredClone(copy)) - 1;
    const picker = form.querySelector("[data-templates]");
    for (const opt of picker.querySelectorAll('[label="Examples"] option'))
      opt.value = String(+opt.value + 1);
    picker
      .querySelector('[label="Library"]')
      .append(new Option(copy[0], String(i)));
    save(false, undefined, () => {
      feedback.textContent = session.personal
        ? "Added to Library."
        : "Shared in Library.";
    });
  };
}
function checklistPicker(stage, chosen) {
  const items = [...db.templates, ...checklistExamples];
  const options = items.map(
    ([label], i) =>
      `<option value="${i}" ${i === chosen ? "selected" : ""}>${esc(label)}</option>`,
  );
  const option = (key, title) =>
    `<option value="${key}" ${key === chosen ? "selected" : ""}>${esc(title)}</option>`;
  const copies = (db.checklistDrafts || [])
    .map(([name], i) => option("copy:" + i, name))
    .join("");
  const published = procedures()
    .map((s, i) =>
      s.retired ? "" : option("sop:" + i, s.name + " · v" + sopVersion(s)),
    )
    .join("");
  return `<label class="field">Start from<select data-templates><option value="-1">Blank task</option><optgroup label="Library">${options.slice(0, db.templates.length).join("")}</optgroup><optgroup label="Examples">${options.slice(db.templates.length).join("")}</optgroup><optgroup label="Private copies" data-copies>${copies}</optgroup><optgroup label="Procedures">${published}</optgroup></select></label>
 <label class="field">Column<select name="column">${stages.map((label, i) => `<option value="${i}" ${stage === i ? "selected" : ""}>${label}</option>`).join("")}</select></label>`;
}
function chooseChecklist(form, chosen) {
  const [source, rawIndex] = String(chosen).split(":");
  const index = Number(rawIndex);
  if (source === "sop" || source === "copy") {
    if (!Number.isSafeInteger(index) || index < 0 || chosen !== source + ":" + index) return;
    if (source === "sop" ? !procedures()[index] : !db.checklistDrafts[index]) return;
  } else if (String(chosen) !== "-1" && !/^\d+$/.test(String(chosen))) return;
  const s = source === "sop" ? procedures()[index] : null;
  if (s) {
    const problem = procedureProblem(s, toolsCatalog(), db.removedActions);
    if (problem) {
      const picker = form.querySelector("[data-templates]");
      if (picker) picker.value = form.dataset.template ?? "-1";
      return toast(problem);
    }
  }
  const item = s
    ? [
        s.name,
        manualSteps(s),
        { kind: s.kind, description: s.purpose },
      ]
    : source === "copy"
      ? db.checklistDrafts[index]
      : [...db.templates, ...checklistExamples][chosen];
  const stage = Number(
    form.elements.column?.value ?? form.dataset.form.split(":")[1],
  );
  const template = item ? structuredClone(item) : ["", ""];
  if (chosen >= db.templates.length) {
    const kind = db.types.indexOf(
      ["Planning", "Design", "Engineering"][chosen - db.templates.length],
    );
    if (kind >= 0) template[2] = { kind };
  }
  const destination = template[2]?.projectId;
  form.dataset.template = String(chosen);
  form.innerHTML =
    taskFields(template, false, stage, chosen, s, index) + taskActions();
  bindChecklist(form, source === "copy" ? item : null);
  bindRecipe(form,s);
  if (destination >= 0 && !activeProject(destination)) {
    const select = form.elements.projectId;
    select.prepend(new Option("Choose an active project", "", true, true));
    select.required = true;
    select.focus();
    toast("The template project is unavailable. Choose another project.");
  } else {
    form.elements.title.focus();
    form.elements.title.select();
  }
}
// A personal board has one person. In a team, someone adding from My work
// expects to see the task there.
function newTaskOwner() {
  return (session.personal || page === "mine") && assignments.eligible(db.accounts[me], "owner") ? me : -1;
}
function assignToMe() {
  const owner = document.querySelector('.compose-properties select[name="assignee"]');
  owner.value = String(me);
  owner.dispatchEvent(new Event("input", { bubbles: true }));
  owner.focus();
}
function taskFields(
  template,
  editing = false,
  stage = 0,
  chosen = -1,
  procedure,
  index,
) {
  const [name, checks, defaults = {}] = template || ["", "", {}];
  const draft = editing || template ? {} : db.taskDraft || {};
  const values = { ...defaults, ...draft };
  const taskTitle = editing
    ? values.taskTitle
    : template
      ? values.taskTitle || name
      : db.draft;
  const project = activeProject(values.projectId)
    ? values.projectId
    : editing
      ? -1
      : p;
  const projectSelect = select("projectId", db.projects, project, "Project",
    editing ? `<option value="-1" ${project === -1 ? "selected" : ""}>Any project</option>` : "");
  const days = values.days ?? "";
  let date = values.due || "";
  if (!editing && days !== "") {
    const due = new Date();
    due.setDate(due.getDate() + Number(days));
    date = [
      due.getFullYear(),
      String(due.getMonth() + 1).padStart(2, "0"),
      String(due.getDate()).padStart(2, "0"),
    ].join("-");
  }
  const properties = `
 ${field(editing ? "Project (optional)" : "Project", projectSelect)}
 ${field("Type", select("kind", db.types, values.kind ?? (name === "Fix a bug" ? 2 : 0), "Type"))}
 ${field("Owner", select("assignee", db.people, values.assignee ?? (editing ? -1 : newTaskOwner()), "Owner"))}
 ${editing || session.personal || !assignments.eligible(db.accounts[me], "owner") ? "" : btn("assignToMe", "Assign to me", "", "blue assign-me")}
 ${field("Reviewer", select("reviewBy", db.people, values.reviewBy ?? -1, "Reviewer"))}
 ${editing ? field("Due after (days)", inp("days", days, "No deadline", 'type="number" min="0" max="3650" step="1"')) : field("Due date", '<input type="date" name="due" value="' + esc(date) + '">')}
`;
  if (editing)
    return `<div class="task-fields">
    ${field("Template name", inp("title", name, "Template name", "required"))}
    ${field("Task title", inp("taskTitle", taskTitle || "", "Use template name"))}
  </div><div class="task-options">${properties}</div>
  <div class="task-fields">
    ${field("Description", `<textarea name="description" rows="4">${esc(values.description || "")}</textarea>`)}
    ${field("Checklist", area(checks, "One check per line"))}
  </div>`;
  return `<div class="task-compose">
    <div class="compose-body">
      <div class="compose-heading">
        ${inp("title", taskTitle || "", "Task title", 'class="compose-title" required')}
        <vk-task-voice></vk-task-voice>
      </div>
      <label class="field">Description<textarea name="description" rows="4" placeholder="What needs to be done?">${esc(values.description || "")}</textarea></label>
    </div>
    <section class="compose-properties"><h2>Properties</h2>
      ${field("Priority",select("priority",priorityNames,values.priority??2,"Priority"))}
      ${checklistPicker(stage, chosen)}
      ${properties}
    </section>
    <div class="compose-checks">
      <h2>Checklist</h2>
      <textarea hidden name="text">${esc(template ? checks : db.draftSteps || "")}</textarea>
      <ol class="step-list" aria-label="Checklist items"></ol>
      <button type="button" class="blue add-step">${I("Plus")}Add item</button>
      <span role="status" class="step-status"></span>
      ${checklistTools(procedure, index)}
    </div>
  </div>`;
}
function taskActions() {
  const backlog = page === "project" && view === 2;
  const submit = (target, label, primary) =>
    `<button type="submit" value="${target}" class="${primary ? "primary" : "border"}">${label}</button>`;
  const boardButton = submit("board", "Create task", !backlog);
  const backlogButton = submit("backlog", "Save to backlog", backlog);
  return `<div class="wrap task-actions">${backlog ? backlogButton + boardButton : boardButton + backlogButton}${btn("close", "Cancel")}</div>`;
}
function show(title, html, a, label = "Save", reviewBeforeSave = false) {
  dismissCodingReview();
  if ($("#actions") && ["saveview", "block", "edit"].includes(a)) {
    $("#actions").innerHTML =
      `<form class="inline-editor" data-form="${a}"><b>${esc(title)}</b>${html}<button class="primary">${label}</button>${btn("closeActions", "Cancel")}</form>`;
    $("#actions input")?.focus();
    return;
  }
  const header = screenHeader(title, null, chatButton());
  header.insertAdjacentHTML("afterbegin", `<span class="mobile">${ib("menu", "Navigation", "Menu")}</span>${ib("close", "Back", "ArrowLeft")}`);
  const content = document.createElement("div");
  content.className = "content screen";
  content.innerHTML = a
    ? `<form class="stack" data-form="${a}">${html}${a.startsWith("create:") ? taskActions() : `<div class="wrap"><button class="primary">${label}</button>${a.split(":")[0] === "sop" && !reviewBeforeSave ? '<button class="border" value="draft" formnovalidate>Save private draft</button>' : ""}${btn("close", "Cancel")}</div>`}</form>`
    : `<div class="stack">${html}</div>`;
  if (a && ["sop", "publishSop"].includes(a.split(":")[0])) {
    const form = content.querySelector("form");
    form.addEventListener("change", event => {
      if (event.target.name === "tools") sopAccessReview(form);
    });
    queueMicrotask(() => { if (form.isConnected) sopAccessReview(form); });
  }
  if (reviewBeforeSave)
    content.querySelector("form").append(sopSaveDialog());
  const nav =
    title === "Search"
      ? "search"
      : title === "Explore demo projects"
        ? "demos"
        : [
              "Help",
              "Getting started",
              "Reading reports",
              "Keyboard shortcuts",
            ].includes(title)
          ? "support"
          : "";
  saveProjectScroll();
  screens.push({
    title,
    header,
    content,
    nav,
    scroll: scrollY,
    focus: document.activeElement?.dataset?.a,
  });
  if (page === "task" && presence.editsTask(a)) {
    const hint = document.createElement("small");
    hint.dataset.editors = "";
    hint.setAttribute("role", "status");
    content.firstElementChild.prepend(hint);
  }
  mountScreen();
  presence.draw();
  scrollTo(0, 0);
  (
    content.querySelector(".sop-doc:not([hidden]) [name=title]") ||
    Array.from(content.querySelectorAll("input:not([type=hidden]),textarea"))
      .find(field => !field.matches(":disabled") && field.getClientRects().length) ||
    header.querySelector("h1")
  ).focus({ preventScroll: true });
}
function returnFromScreen() {
  const screen = screens.pop();
  if (!screen) return;
  render();
  const trigger = Array.from(app.querySelectorAll("[data-a]")).find(
    (el) => el.dataset.a === screen.focus && el.offsetWidth,
  );
  (
    trigger ||
    app.querySelector("header button.icon") ||
    app.querySelector("header button")
  ).focus({ preventScroll: true });
  scrollTo(0, screen.scroll);
  if (screen.refreshMembers) void syncWorkspace();
}
function toast(s) {
  clearTimeout(timer);
  app.querySelector("header").after($("#toast"));
  $("#toast").textContent = s;
  timer = setTimeout(() => ($("#toast").textContent = ""), 3000);
}
function commit(msg) {
  save();
  render();
  if (msg) toast(msg);
}
function go(k, tab = 0, ownerFilter = 0) {
  if (k !== "chat") notificationOrigin = null;
  if (k === "chat") return openChat();
  if (chatOpen) minimizeChat();
  if (k === "settings" && tab === 5) return openHelp();
  if (k === "project" && tab === 5) {
    go("project");
    return openChat();
  }
  if (k !== "project") saveProjectScroll();
  if (k === "reports") reportProject = -1;
  page = k === "project" && p < 0 ? "archive" : k;
  view = tab;
  menu = bulk = false;
  filter = ownerFilter;
  selected = [];
  render();
  scrollTo(0, 0);
}
function openTask(n) {
  rememberItem("open:"+n);
  const followChat =
    chatOpen && chatTask != null && chatTask !== n;
  if (page !== "task") {
    saveProjectScroll();
    taskOrigin = {
      id: n,
      homeChange: document.activeElement?.closest("vk-home-activity button")
        ?.dataset.seq,
      pinned: !!document.activeElement?.closest(".pinned-tasks"),
      stage: app.querySelector(".stage-picker")?.getClientRects().length
        ? (projectPrefs().stage ?? -1)
        : -1,
    };
    drawerExpanded = db.boardDefaults?.expanded === true;
    origin = page;
    scrollY0 = scrollY;
  }
  taskSection = "Plan";
  id = n;
  page = "task";
  props = menu = false;
  if (db.alerts.includes(n)) {
    db.alerts = db.alerts.filter((i) => i !== n);
    save("inbox");
  }
  render();
  scrollTo(0, 0);
  focusTask();
  if (followChat) {
    if (taskLinks.visibleTask(db, task())) openChat(roomOpen);
    else closeChat();
  }
}
function log(t, x, kind = "activity") {
  t.events.push([me, x, now(), kind]);
}
function move(t, n) {
  if (!t || cannotEditBoard() || n === t.s) return false;
  if (workflow.stop(t)) {
    render();
    toast("Resume the workflow first.");
    return false;
  }
  const issue=taskLinks.advanceIssue(db,t,n); if(issue){render();toast(issue);return false;}
  const gateIssue = gates.stageIssue(db, t, n, db.accounts);
  if (gateIssue) {
    render();
    toast(gateIssue);
    return false;
  }
  const prior = structuredClone(t);
  if (n === 3 && t.requirements?.some((r) => !r.version)) {
    render();
    toast("Deliver the pending items in Results first.");
    return false;
  }
  if (n === 3 && t.block) {
    render();
    toast("Resolve the blocker first.");
    return false;
  }
  if (n === 3 && t.reviewer >= 0 && t.s !== 3 && t.s !== 2) {
    render();
    return toast("Send this task to the assigned reviewer first.");
  }
  if (n === 3 && t.s === 2) {
    openTask(t.id);
    toast("Review the work before completing it.");
    return false;
  }
  if (n !== 3 && t.s === 3 && t.decision)
    t.decision = "Earlier decision · review updated work";
  if (n === 3 && done(t) < t.checks.length) {
    render();
    toast("Finish the remaining checks first.");
    return false;
  }
  if (n !== t.s) {
    t.s = n;
    log(t, "Moved to " + stages[n]);
  }
  save(false, prior);
  render();
  return true;
}
function changeWork(t) {
  if (t.s === 3) t.s = 1;
  if (t.decision) t.decision = "Earlier decision · review updated work";
}
function action(str) {
  if (str === "checkPersonalPi") return checkPersonalPi();
  if (str === "cloudKey:configure" || str === "cloudKey:disconnect")
    return manageCloud(str.split(":")[1]);
  let [a, b] = str.split(":"),
    n = Number(b),
    t = task();
  if (
    a === "room" ||
    a === "privateChat" ||
    a === "retryMessage" ||
    a === "olderMessages" ||
    a === "linkedChatTask" ||
    a === "clearChatTask"
  )
    return roomAction(a, n);
  if (a === "reviewDecisions") return go("reports", 1);
  if (a === "myReports") {
    useMyReports();
    return go("reports", 3);
  }
  if(a==="snooze")return snoozeAlert(n);
  if(a==="favorite")return toggleFavorite(str.slice(9));
  if(a==="oldOutput"&&t?.s!==3&&!cannotEditBoard()&&t?.versions?.[n])return show("Work product",area(t.versions[n]),"output");
  if(a==="archiveTemplate"||a==="restoreLibrary")return changeArchive(a,n);
  if(a==="restoreSkill"){
    const [,key,num]=str.split(":");
    const row=resourcesOf("Skill").find(r=>r.id===key);
    const earlier=row?.versions?.[+num];
    if(!earlier||cannotEditBoard())return;
    screens.length=0;
    return openResource("editSkill",key,{...row,...earlier});
  }
  if (a === "projects") return showProjects();
  if (a === "importSop") {
    if (!cannotEditBoard()) $("#import-sop")?.click();
    return;
  }
  if (a === "sopActions")
    return actionRow(
      str,
      btn("exportSop:" + n, "Export SOP", "FileText") +
        (cannotEditBoard()
          ? ""
          : btn("cloneSop:" + n, "Copy SOP", "Copy") + (!procedures()[n].retired && procedures()[n].owner===me
              ?btn("suggestSop:"+n,"Propose a change","Pencil"):"")+btn(
              "retireSop:" + n,
              procedures()[n].retired ? "Restore SOP" : "Retire SOP",
              "Archive",
            )),
    );
  if (a === "exportSop" || a === "cloneSop") {
    closeActions();
    const version = str.split(":")[2];
    const current = procedures()[n];
    const selected = version === undefined ? current : current?.history?.[Number(version)];
    if (!selected) return toast("Reopen the SOP to see its versions.");
    if (a === "exportSop") return exportSop(selected);
    if (!cannotEditBoard()) return reviewSopPackage(sopPackage(selected), true);
    return;
  }
  if (a === "pr") return switchProject(n);
  if (a === "pinTask") return togglePin(t);
  if (a === "fieldHistory") return fieldHistory();
  if (a === "workspaces") return switchWorkspace();
  if (restrictedAction(a)) return toast("Your role cannot edit shared work.");
  if (a === "goal" && page === "task")
    return goalEditor(t, ...str.split(":").slice(1));
  if (
    page === "task" &&
    [
      "chooseSource",
      "section",
      "neighbor",
      "expandTask",
      "taskSections",
      "editCheck",
      "editBlock",
      "copyBrief",
      "handoff",
      "source",
      "requirement",
      "deliver",
      "removeRequirement",
    ].includes(a)
  )
    return drawerAction(a, b, t);
  if (a === "squad" || (a === "go" && b === "squad")) {
    if (screens.at(-1)?.nav === "search") returnFromScreen();
    return showAgentEvents();
  }
  if (a === "boardChat" || a === "askAI" || (a === "go" && b === "chat")) {
    if (menu) {
      menu = false;
      render();
    }
    const boardSearch =
      screens.at(-1)?.nav === "search" &&
      !browserBoard &&
      Boolean($("[name=query]")?.value.trim());
    if (screens.at(-1)?.nav === "search") returnFromScreen();
    return openChat(a === "askAI" ? false : a === "boardChat" || boardSearch || undefined);
  }
  if (
    [
      "cancelTurn",
      "checkTurn",
      "detachTurn",
      "newChat",
      "thread",
      "chatArchive",
      "toggleChat",
      "chatSop",
      "chatTaskDraft",
      "chatCoding",
      "chatConnection",
      "chatProviderSetup",
      "chatRename",
      "chatResult",
      "chatProcedure",
      "chatClose",
      "chatMini",
      "chatResume",
      "chatPrompt",
    ].includes(a)
  )
    return chatAction(a, b);
  if (a === "closeActions") return closeActions();
  if (a === "close") return returnFromScreen();
  // This changes the open form, so it must not reset the screens behind it.
  if (a === "assignToMe") return assignToMe();
  const chrome = ["menu", "sidebar", "theme", "hideDemos", "hideHelp"].includes(
    a,
  );
  const nested = [
    "revision",
    "guide",
    "help",
    "demos",
    "block",
    "edit",
    "saveview",
    "rename",
    "new",
    "use",
  ].includes(a);
  if (
    !chrome &&
    (!nested ||
      document.activeElement?.closest("aside") ||
      screens.at(-1)?.nav === "search")
  )
    screens.length = 0;
  if (menu && !["menu", "go", "pr", "hideDemos", "hideHelp"].includes(a)) {
    menu = false;
    render();
  }
  switch (a) {
    case "resumeLocal": return draftShelf.resume(b);
    case "discardLocal": return draftShelf.discardLocal(b);
    case "exportSettings":
      return downloadJSON(
        settingsTransfer.snapshot(db),
        "Veritas-settings.json",
      );
    case "resetSettings":
      return previewSettings("reset");
    case "cancelSchedule": {
      const editor = $(".schedule-editor");
      editor.open = false;
      editor.querySelector("summary").focus();
      return;
    }
    case "schedulePosts":
      channel = n + 1;
      return go("inbox", 1);
    case "removeSchedule":
      return changeSchedule(
        { action: "remove", id: b },
        $('[data-a="removeSchedule:' + CSS.escape(b) + '"]'),
      );
    case "revokeToken":
      return changeSetting(
        a,
        $('[data-a="revokeToken:' + CSS.escape(b) + '"]'),
        { id: b },
      );
    case "releaseAgent":
      return askAgent("release", b, str.split(":")[2], $(`[data-a="${CSS.escape(str)}"]`));
    case "removeAgent":
      return changeSetting(
        a,
        $('[data-a="removeAgent:' + CSS.escape(b) + '"]'),
        { action: "remove", agent: b },
      );
    case "moreTools":
      return show(
        "More",
        btn(
          "go:library",
          "Library · Templates and SOPs",
          "BookOpen",
          "border",
        ) +
          btn(
            "go:reports",
            "Reports · Time and trends",
            "ChartColumn",
            "border",
          ) +
          btn("directory:general", "Product mode", "Settings2", "border"),
      );
    case "settingsTab":
      return go("settings", n);
    case "policySettings":
      if (!tokenManager()) return;
      visitSettings("multi-user", "");
      return $(
        b === "issueToken" ? "[data-form=issueToken] input" : "[data-a=invite]",
      )?.focus();
    case "directory":
      return visitSettings(
        b,
        $("#settings-search")?.value ?? $('[name="query"]')?.value ?? "",
      );
    case "probe":
      return probeWorkspace();
    case "demos":
      return demoPicker();
    case "demo":
      return loadDemo(n);
    case "removeDemo":
      return show(
        "Archive this demo?",
        "Move this demo to the project archive. Restore it later to see its tasks and messages.",
        "removeDemo",
        "Archive demo",
      );
    case "position":
    case "type":
      return editType(b === undefined ? db.types.length : n, a === "position");
    case "menu":
      return toggleDrawer();
    case "props":
      props = !props;
      return render();
    case "sidebar":
      if (compactScreen.matches) {
        if (menu) toggleDrawer();
        return;
      } else {
        toggleRail();
      }
      return;
    case "hideHelp":
    case "hideDemos":
      db[a] = true;
      commit("Restore in Settings → Personal");
      app
        .querySelector(
          menu || innerWidth > 1000
            ? '[data-a="go:settings"]'
            : '[data-a="menu"]',
        )
        ?.focus();
      return;
    case "highlight":
      db.highlight = n;
      save();
      return applyHighlight();
    case "theme":
      db.dark = !isDark(db);
      db.systemTheme = false;
      return commit();
    case "reportTab":
      if (n === 1 || n === 2) return go("reports", n);
      return;
    case "allActivity":
      return go("inbox", 2);
    case "go":
      return b === "project" ? showProjects() : go(b);
    case "archiveProject":
      return archiveProject();
    case "restoreProject":
      return restoreProject(n);
    case "tab": {
      const keyboardFocus = document.activeElement.matches(
        ".tabs button:focus-visible",
      );
      const keepSelection = page === "project" && view <= 1 && n <= 1;
      saveProjectScroll();
      view = n;
      if (page === "project") {
        rememberProjectLayout();
        save();
      }
      if (!keepSelection) {
        bulk = false;
        selected = [];
      }
      render();
      if (page === "project") restoreProjectScroll();
      if (keyboardFocus)
        app.querySelector(".tabs .chosen")?.focus({ preventScroll: true });
      return;
    }
    case "homePlaybooks":
      return go("library", 1);
    case "homeTask": {
      const target = db.tasks.find((x) => x.id === n);
      if (!target || target.bin || !taskLinks.visibleTask(db, target)) return toast("Task unavailable.");
      openTask(n);
      return switchSection(str.split(":")[2]);
    }
    case "open":
      return openTask(n);
    case "back":
      if (notificationOrigin) return returnFromNotice();
      if (
        origin === "inbox" &&
        history.state?.vkActivityTask === session.workspace
      )
        return history.back();
      page = origin;
      render();
      if (page === "mine" && view === 3 && taskOrigin?.homeChange) {
        app.querySelector("vk-home-activity").returnTo = taskOrigin.homeChange;
        app.querySelector(".tabs .chosen")?.focus({ preventScroll: true });
        return scrollTo(0, scrollY0);
      }
      const key = taskOrigin?.id ?? id;
      const selector = '[data-a="open:' + key + '"]';
      const choices = [...app.querySelectorAll(selector)].filter(
        (el) => el.getClientRects().length,
      );
      (
        choices.find(
          (el) => !!el.closest(".pinned-tasks") === taskOrigin?.pinned,
        ) ||
        choices[0] ||
        app.querySelector(".project-title") ||
        app.querySelector(".tabs .chosen")
      )?.focus({ preventScroll: true });
      return scrollTo(0, scrollY0);
    case "projectTab":
    case "showList":
      if (!activeProject(p)) return;
      if (a === "projectTab" && ![0, 2, 3].includes(n)) return;
      go("project", a === "showList" ? 1 : n, projectOwnerFilter(projectPrefs().filter));
      rememberProjectLayout();
      if (n === 5 || n === 6) return sortTasks(n);
      save();
      return app.querySelector(".tabs .chosen")?.focus();
    case "search":
      if (chatOpen) minimizeChat();
      show(
        "Search",
        inp("query", "", "Tasks, projects and commands…") +
          '<div id="hits"></div>',
      );
      return search();
    case "support":
      return openHelp();
    case "helpCode":
      return openHelp(b);
    case "helpJump": {
      if (helpQuery) {
        const input = $("#help-search");
        if (input) input.value = "";
        filterHelp("");
      }
      const section = app.querySelector("#" + b);
      if (section) {
        section.scrollIntoView({ block: "start" });
        const target = section.querySelector("summary, h2, button, input");
        if (target) {
          if (!target.hasAttribute("tabindex") && target.tagName === "H2")
            target.tabIndex = -1;
          target.focus({ preventScroll: true });
        }
      }
      return;
    }
    case "clearHelpSearch": {
      const input = $("#help-search");
      if (input) input.value = "";
      filterHelp("");
      input?.focus();
      return;
    }
    case "guide":
      return show("Getting started", guide());
    case "about":
      return go("settings", 6);
    case "help":
      return show("Keyboard shortcuts", shortcuts());
    case "apply": {
      let v = db.views[n];
      saveProjectScroll();
      view = v.view;
      filter = projectOwnerFilter(v.filter);
      (db.projectViews??={})[p]={...projectPrefs(),tasks:v.tasks??0};
      rememberProjectLayout();
      save();
      bulk = false;
      selected = [];
      render();
      return restoreProjectScroll();
    }
    case "saveview":
      return show(
        "Save current view",
        inp("title", "", "View name", "required"),
        "saveview",
      );
    case "forget": {
      const [removed]=db.views.splice(n,1);
      saveWithUndo("View removed",()=>{db.views.splice(n,0,removed);});
      return render();
    }
    case "sortTasks":
      return sortTasks(n);
    case "adjacent":
      return adjacentTask(n);
    case "density":
      return changeBoardPreference("compact", !compactCards());
    case "column":
      return changeBoardPreference("stage", n);
    case "resetProjectView":
      if (db.projectViews) delete db.projectViews[p];
      loadProjectView(p);
      bulk = false;
      selected = [];
      return commit("Project view reset.");
    case "clearTasks":
      selected = [];
      return changeBoardPreference("tasks", 0);
    case "clearOwner":
      selected = [];
      if (db.projectViews?.[p]) delete db.projectViews[p].tasks;
      filter = 0;
      rememberProjectLayout();
      return commit();
    case "briefLibrary":
    case "brief":
    case "briefPreview":
    case "briefHelp": {
      return briefEditor.openBrief(a,n);
    }
    case "gallery": {
      const start = app.querySelector("main");
      return import("./project-gallery.js").then(module => {
        if (start?.isConnected) module.openGallery(p);
      }).catch(() => toast("Could not open the gallery. Reload and try again."));
    }
    case "demoPlan": {
      const start = app.querySelector("main");
      return import("./demo-editor.js").then(planner => {
        if (start?.isConnected) planner.openPlanner();
      }).catch(() => toast("Could not open the demo planner. Reload and try again."));
    }
    case "inventorySkill":
      if (!cannotEditBoard()) projectInventory.skill();
      return;
    case "checkDocs":
      return projectInventory.open(true);
    case "inventory":
      return projectInventory.open();
    case "options":
      return actionRow(a, menuHTML(projectMenu()));
    case "bulkEdit": return editSelected();
    case "subtask": return childForm(t);
    case "month": calendarOffset=n===0?0:calendarOffset+n;return render();
    case "bulk":
      bulk = !bulk;
      selected = [];
      return render();
    case "archiveMany":
      if (selected.length)
        return show(
          "Archive selected tasks?",
          selected.length + " tasks can be restored from Archive for 30 days.",
          "archiveMany",
          "Archive",
        );
      return toast("Select tasks first.");
    case "readTemplate": {
      const template = db.templates[n];
      if (!template) return toast("This template is no longer available.");
      const [title, steps, defaults] = template;
      const body = steps || defaults?.description || defaults?.taskTitle || db.types[defaults?.kind ?? 0];
      return show("Task template", `<h2>${esc(title)}</h2><p class="muted" style="white-space:pre-wrap">${esc(body)}</p>`);
    }
    case "libraryWorkflows":
      if (b === "chat") minimizeChat();
      return show("Workflows", libraryWorkflowRows(b));
    case "openLibraryWorkflow": {
      const [, , workflowId, edition] = str.split(":");
      return openLibraryWorkflow(b, workflowId, edition);
    }
    case "toggleLibraryWorkflow": {
      if (cannotEditBoard()) return;
      const record = db.workflows?.find(item => item.id === b);
      if (!record) return;
      db.workflows = db.workflows.map(item => item === record ? { ...item, archived: !item.archived } : item);
      return commit();
    }
    case "automationEditor":
      return import("./automation-editor.js").then(module=>module.openAutomation());
    case "fromCompleted":
      return fromCompletedTask();
    case "newSop":
      return chooseSopSource();
    case "catalog":
      return openCatalog();
    case "starter":
      return useStarter(n);
    case "retireSop":
      return sopPublishAction(n);
    case "restoreSop":
      return prepareRevision(n, Number(str.split(":")[2]));
    case "suggestSop":
      return proposeSteps(n);
    case "discardCorrection":
      if(db.procedureDrafts[n]?.correction){
        db.procedureDrafts.splice(n,1);
        commit("Suggestion rejected");
      }
      return;
    case "resumeSop":
    case "copyDraft": {
      const draft = db.procedureDrafts[n];
      show("Edit private draft", sopForm(draft, true), "sop", "Publish SOP");
      if (a === "resumeSop") $(".screen form").dataset.draft = n;
      return;
    }
    case "sop":
      return show(
        b ? "Edit SOP" : "New SOP",
        `<div class="library-form">${sopForm(procedures()[n])}</div>`,
        str,
        "Save SOP",
        true,
      );
    case "readSop": {
      const s = procedures()[n];
      return show(
        s.name,
        sopDocument(s, n) + referenceLinks(n) +
          (s.history || [])
            .map((v, i) =>
              btn(
                "revision:" + n + ":" + i,
                "Version " + sopVersion(v) + " · " + esc(v.change || v.name),
                "",
                "border",
              ),
            )
            .join(""),
      );
    }
    case "revision": {
      const s = procedures()[n].history[+str.split(":")[2]];
      return show(
        s.name,
        compareSopEditions(s, procedures()[n]) +
          sopDocument(s) +
          '<div class="wrap">' +
          btn("exportSop:" + b + ":" + str.split(":")[2], "Export version", "FileText") +
          (cannotEditBoard() ? "" :
            btn("cloneSop:" + b + ":" + str.split(":")[2], "Copy SOP", "Copy") +
            (procedures()[n].retired ? "" :
              btn("restoreSop:" + b + ":" + str.split(":")[2], "Restore as draft", "RotateCcw", "border"))) +
          '</div>',
      );
    }
    case "copyCommit": {
      const hash = t.commits[n].hash;
      if (!navigator.clipboard?.writeText) return toast(hash);
      return navigator.clipboard.writeText(hash).then(
        () => toast("Commit ID copied."),
        () => toast(hash),
      );
    }
    case "unlinkCommit":
      return changeCommit(t, "unlink", t.commits[n].hash);
    case "taskSop":
      return show(t.procedure.name, sopDocument(t.procedure));
    case "editSkill":
    case "editReference":
    case "removeSkill":
    case "removeReference":
    case "readSkill":
    case "readReference":
    case "exportSkill":
      return openResource(a,b);
    case "openDeliverySource": {
      const source = deliveries.source(resourcesOf("Reference").find((r) => r.id === b));
      if (!source) return toast("The source is unavailable.");
      screens.length = 0;
      openTask(source.task);
      switchSection("Results");
      const detail = document.querySelector(`details[data-delivery="${source.delivery}"]`);
      if (detail) {
        detail.open = true;
        detail.querySelector("summary").focus();
      }
      return;
    }
    case "readAction":{
      const row=toolsCatalog()[n];
      if(row&&!db.removedActions?.includes(n))return show(row.name,"<p>"+esc(row.usage)+"</p>"+actionInfo(row));
      return;
    }
    case "addAction":
    case "removeAction":
      return actionEditor(n, a === "removeAction");
    case "startSop": {
      if (p < 0) return action("project");
      const s = procedures()[n];
      if (s.retired) return toast("This SOP is retired.");
      const problem = procedureProblem(s, toolsCatalog(), db.removedActions);
      if (problem) return toast(problem);
      show("New task", "", "create:0");
      chooseChecklist(screens.at(-1).content.querySelector("form"), "sop:" + n);
      return;
    }
    case "unassigned":
      p = n;
      db.projectViews = { ...db.projectViews, [p]: { ...projectPrefs(), tasks: taskFilters.indexOf("Unassigned") } };
      save();
      return go("project", 0);
    case "browseTemplates":
    case "boardScroll":
      return scrollBoard(n);
    case "quickAdd":
      return openQuickAdd(n);
    case "quickAddForm":
      return quickAddDetails();
    case "quickAddClose":
      return closeQuickAdd();
    case "new":
    case "use": {
      if (p < 0) return action("project");
      const stage = a === "new" && b ? n : Number(db.taskDraft?.column ?? 0);
      show("New task", a === "new" ? taskFields(null, false, stage) : "", "create:" + stage);
      const form = screens.at(-1).content.querySelector("form");
      if (a === "new") bindChecklist(form);
      else {
        chooseChecklist(form, a === "use" ? n : -1);
        if (a === "browseTemplates") form.querySelector("[data-templates]").focus();
      }
      return;
    }
    case "edit":
      if (b === "description")
        return taskEditor(str, "Edit description", area(t.desc, "Task description"));
      if (b !== "both")
        return taskEditor("edit:title", "Edit title", inp("title", t.title, "Task title", "required"), "Save", "edit");
      return show(
        "Edit task",
        field("Title", inp("title", t.title, "Task title", "required")) +
          field("Description", area(t.desc)),
        "edit",
      );
    case "output": {
      const proof = gates.softwareEvidence(t);
      return show(
        "Work product",
        proof
          ? field("Build ID", inp("build", proof.build, "Build ID")) +
            field("Actual assertions", inp("assertions", proof.assertions, "Actual assertions")) +
            '<small>Record what you checked and what happened. Both fields are required before review or completion.</small>' +
            field("Test notes", area(proof.notes, "Test notes"))
          : area(t.output, "Write or paste your work here…"),
        "output",
      );
    }
    case "step":
      return taskEditor("step",
        "Add check",
        inp("title", "", "What needs to be verified?", "required"),
        "Add",
      );
    case "template":
      return show(
        b ? "Edit template" : "New template",
        `<div class="library-form">${taskFields(db.templates[n], true)}</div>`,
        str,
      );
    case "invite":
      return show(
        "New invitation",
        inp("title", "", "Member name", "required maxlength=100") +
          (session.team ? `<p>Verify the person directly before reserving their username in ${esc(session.team.name)}. For an existing account, use its current role.</p>
          <label class="field">Username<input required name="username" minlength="2" maxlength="48" autocapitalize="off" autocomplete="off"></label>
          <label class="field">Role<select name="role"><option value="member">Member</option><option value="reviewer">Reviewer</option><option value="viewer">Read-only</option></select></label>
          <label class="field">Identity verification<select name="verified" required><option value="">Choose…</option><option value="yes">I verified this recipient</option></select></label>` : "<small>New accounts start as Members.</small>") +
          roleGuide(),
        "invite",
        "Create invitation",
      );
    case "resendInvite":
    case "revoke": {
      const invitation = db.invites.find(x => x.id === b);
      if (!invitation || invitation.accepted) {
        void syncWorkspace();
        return toast("This invitation is no longer available.");
      }
      return a === "revoke"
        ? teamAction("revoke", { id: b })
        : teamAction("invite", { resend: b, label: invitation.label });
    }
    case "password":
      return show(
        "Change password",
        `<label class="field">Current password<input required type="password" name="current" autocomplete="current-password"></label>
      <label class="field">New password<input required type="password" minlength="12" maxlength="256" name="password" autocomplete="new-password"></label>
      <label class="field">Confirm password<input required type="password" name="confirm" autocomplete="new-password"></label>
      <small>Use at least 12 characters. Other sessions will be signed out.</small>`,
        "password",
        "Change password",
      );
    case "removeMember":
      return confirmAccess(n, "removed");
    case "resetMember":
      return show(
        "Reset access for " + db.people[n] + "?",
        "This signs them out and replaces their recovery key.",
        "resetMember:" + n,
        "Reset access",
      );
    case "logout":
      return confirmBrowserExit();
    case "network":
    case "export":
      return teamAction(a);
    case "project":
    case "rename":
      return projectForm(a === "rename");
    case "block":
      return show(
        "Mark as blocked",
        inp("title", "", "What is blocking this task?", "required"),
        "block",
        "Mark blocked",
      );
    case "unblock":
      t.block = "";
      log(t, "Blocker resolved");
      return commit();
    case "linkTask":
      return editLink(t);
    case "unlinkTask": {
      const row = taskLinks.connections(db, t.id)[n];
      if (!row) return;
      const error = taskLinks.updateLink(
        db,
        row.source,
        { v: 1, kind: row.kind, target: row.target },
        false,
      );
      if(error) return toast(error);
      saveWithUndo("Link removed",()=>taskLinks.updateLink(db,row.source,{v:1,kind:row.kind,target:row.target},true));
      return render();
    }
    case "workflow":
      if (!workflow.transitions(t).includes(b))
        return toast("Check the current workflow step.");
      if (b === "step-failed" || b === "work-cancelled")
        return taskEditor(str, workflowLabels[b],
          inp("title", "", "Reason", "required"),
          workflowLabels[b],
        );
      return recordWorkflow(t, b, "");
    case "more":
      return actionRow(a, menuHTML(taskMenu(t)));
    case "duplicate": {
      let copy = structuredClone(t);
      if (workflow.stop(t)) copy.block = "";
      // Keep the checklist, but never start a retired or superseded edition.
      if (copy.procedure?.libraryIndex != null) {
        const current = procedures()[copy.procedure.libraryIndex];
        if (
          !current ||
          current.retired ||
          sopVersion(current) !== sopVersion(copy.procedure)
        )
          delete copy.procedure;
      }
      delete copy.archivedAt;
      delete copy.parent;
      delete copy.links;
      delete copy.commits;
      delete copy.importRef;
      delete copy.executor;
      delete copy.gate;
      delete copy.watchers;
      for (const field of ["owner", "reviewer"])
        if (!assignments.eligible(db.accounts[copy[field]], field))
          copy[field] = -1;
      delete copy.legacyId;
      delete copy.briefs;
      delete copy.planReceipts;
      delete copy.planUndos;
      delete copy.sources;
      delete copy.versions;
      copy.output = "";
      copy.requirements?.forEach((r) => (r.version = null));
      copy.id = Math.max(0, ...db.tasks.map((x) => x.id)) + 1;
      Object.assign(copy, {
        title: t.title + " (copy)",
        s: 0,
        events: [],
        minutes: 0,
        started: null,
        decision: "",
        bin: "",
        run: "",
      });
      copy.checks = copy.checks.map(([label]) => [label, false]);
      db.tasks.unshift(copy);
      save();
      return openTask(copy.id);
    }
    case "recoverTask":
    case "planTask":
      return returnToBoard(db.tasks.find((x) => x.id === n));
    case "restore":
      return returnToBoard(t);
    case "archive":
    case "defer":
      if (sessionBusy(t)) return preventActiveMove();
      moveWithUndo([t], a==="archive");
      return action("back");
    case "begin":
    case "review":
    case "reopen":
    case "complete": {
      const moved = move(t, { begin: 1, review: 2, reopen: 1, complete: 3 }[a]);
      // The button that was pressed is gone. Keep the keyboard beside the next one.
      if (moved && page === "task") (app.querySelector(".next-actions button:enabled") || app.querySelector(".detail h1"))?.focus({ preventScroll: true });
      return moved;
    }
    case "approve":
    case "revise":
      if (a === "approve") {
        const issue = gates.stageIssue(db, t, 3, db.accounts);
        if (issue) return toast(issue);
      }
      if (t.s !== 2 || !accessPolicy.assignedReviewer(t, me, db.accounts))
        return toast("Only the assigned reviewer can decide.");
      if (a === "approve" && t.requirements?.some((r) => !r.version))
        return toast("Deliver the pending items in Results first.");
      if (a === "approve" && t.block)
        return toast("Resolve the blocker first.");
      if (a === "approve" && done(t) < t.checks.length)
        return toast("Finish the remaining checks first.");
      return show(
        a === "approve" ? "Approve and complete" : "Request changes",
        '<div data-review-checks>' + reviewExceptions(t) + '</div>' +
          '<div role="alert" tabindex="-1" data-review-error></div>' +
          area(
            "",
            a === "approve" ? "Optional decision note" : "What needs to change?",
          ) +
          `<label class="field" ${a === "revise" ? "hidden" : ""}>Alternatives considered (optional)<input name="alternatives" maxlength="2000"></label>`,
        a,
        a === "approve" ? "Approve" : "Send back",
      );
    case "shift":
      return showShift();
    case "bell":
      return showInbox();
    case "dismissInbox":
      return $(".alert-panel").close();
    case "notice":
      return followNotice(n);
    case "readNotice":
      return updateRead(n, true);
    case "unreadNotice":
      return updateRead(n, false);
    case "read":
      return updateRead(null, true);
    case "timer":
      if (t.started) {
        stopTimer(t);
      } else t.started = Date.now();
      return commit();
    case "run":
      return switchSection(db.boardOnly ? "Overview" : "Run");
    case "deliveryLesson":
      return deliveries.lesson(t,b);
    case "delivery":
      return deliveries.open(t,b,str.split(":")[2]);
    case "checkCoding":
      return checkCoding(t);
    case "assignCoding":
      return assignCoding(t);
    case "cancelCoding":
      if (codingJob && codingJob.id===t?.id && codingJob.workspace===session.workspace) {
        return cancelCoding(codingJob);
      }
      return;
    case "askTask": {
      render();
      openChat(false);
      chatAction("newChat");
      if (macAgent()) {
        engine = chatProviders()[0];
        drawChat();
      } else if (t.executor) {
        const selected = assignments
          .helperChoices(
            db,
            t,
            db.accounts,
            session.local ? session.engines : [],
          )
          .find((c) => c.agent && c.key === t.executor);
        engine = selected && !selected.limits.length ? t.executor : "";
        drawChat();
      }
      const field = dock.querySelector("textarea");
      if (field.value.trim()) return;
      field.value =
        "Review this task and suggest the next steps.\n" +
        t.title +
        "\n" +
        t.desc;
      field.oninput();
      field.focus();
      return;
    }
  }
}
// Keep choices in the layout so they cannot cover adjacent controls.
function toggleChoices(id, restore = true) {
  const panel = document.getElementById(id);
  const trigger = document.querySelector(`button[aria-controls="${id}"]`);
  if (!panel || !trigger) return;
  panel.hidden = !panel.hidden;
  trigger.setAttribute("aria-expanded", String(!panel.hidden));
  if (!panel.hidden) panel.querySelector("button")?.focus();
  else if (restore) trigger.focus({ preventScroll: true });
}
document.addEventListener("click", (e) => {
  const trigger = e.target.closest('button[aria-controls="history"],button[aria-controls="skill-options"]');
  for (const panel of document.querySelectorAll("#history:not([hidden]),#skill-options:not([hidden])")) {
    if (!panel.contains(e.target) && trigger?.getAttribute("aria-controls") !== panel.id)
      toggleChoices(panel.id, false);
  }
  if (trigger) toggleChoices(trigger.getAttribute("aria-controls"));
});
document.addEventListener("click", (e) => {
  let x = e.target.closest("[data-a]");
  if (
    $("#actions") &&
    !e.target.closest("#actions,[aria-controls=actions]") &&
    !$("#actions form")
  )
    closeActions();
  if (x?.closest("#hits")) return selectCommand(x);
  if (!x) return;
  // WebKit can leave focus on the previous control after a pointer click.
  // Remember the actual opener without moving focus during the click.
  const depth = screens.length;
  action(x.dataset.a);
  if (screens.length > depth) screens[depth].focus = x.dataset.a;
});
function addTypeInline(control) {
  const box = document.createElement("div");
  box.className = "type-editor";
  box.innerHTML =
    '<input aria-label="New type" placeholder="New type" required><button type="button" class="border">Add</button><button type="button" aria-label="Cancel new type">Cancel</button>';
  control.hidden = true;
  control.after(box);
  const [input, add, cancel] = box.children;
  const finish = () => {
    box.remove();
    control.hidden = false;
    control.focus();
  };
  cancel.onclick = finish;
  add.onclick = () => {
    const name = input.value.trim();
    if (!name) {
      input.focus();
      return;
    }
    let index = db.types.findIndex(
      (t) => t.toLowerCase() === name.toLowerCase(),
    );
    if (index < 0) {
      index = db.types.push(name) - 1;
      db.order?.push(index);
      for (const menu of app.querySelectorAll(
        "select[name=kind],select[name=type]",
      )) {
        menu.add(new Option(name, String(index)), menu.options.length - 1);
      }
      save();
    }
    control.value = String(index);
    finish();
    for (const event of ["input", "change"])
      control.dispatchEvent(new Event(event, { bubbles: true }));
  };
  input.onkeydown = (e) => {
    if (["Escape", "Enter"].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      (e.key === "Enter" ? add : cancel).click();
    }
  };
  input.focus();
}

document.addEventListener("input", (e) => {
  let el = e.target;
  if (el.form?.dataset.form === "revise" && el.name === "text") {
    const alternatives = el.form.elements.alternatives;
    alternatives.closest("label").hidden =
      !el.value.trim() && !alternatives.value;
  }
  if (page === "task" && el.form?.dataset.form === "comment")
    commentDrafts.set(id, el.value);
  if (el.matches("select[name=kind],select[name=type]")) {
    if (el.value === "add") return;
    el.dataset.previous = el.value;
  }
  if (el.closest(".type-editor")) return;
  if (el.closest(".sop-doc")) el.setCustomValidity("");
  if (el.name === "query") search(el.value);
  if (
    el.form?.dataset.form?.startsWith("create:") &&
    !el.form.elements.procedure &&
    !el.matches("[data-templates]") &&
    el.form.dataset.template === undefined
  ) {
    const fields = Object.fromEntries(new FormData(el.form));
    db.taskDraft = { ...fields, projectId: +fields.projectId };
    db.draft = el.form.elements.title.value;
    db.draftSteps = el.form.elements.text.value;
    save(true);
  }
});
document.addEventListener("change", (e) => {
  let el = e.target;
  if (el.matches("[data-templates]"))
    return chooseChecklist(
      el.form,
      el.value.includes(":") ? el.value : Number(el.value),
    );
  if (el.matches("select[name=kind],select[name=type]") && el.value === "add") {
    el.value =
      el.dataset.previous ?? el.querySelector("[selected]")?.value ?? "0";
    return addTypeInline(el);
  }
  if (el.name === "chatScope") {
    engine = "";
    chatScope = +el.value;
    chatTask = null;
    archivedChats = false;
    threadId = null;
    return drawChat();
  }
  if (el.name === "format") return switchFormat(el.form, el.value);
  if (
    !el.dataset.change ||
    screens.length ||
    el.form?.dataset.form === "rename"
  )
    return;
  let [k, b] = el.dataset.change.split(":"),
    v = +el.value,
    t = task();
  if (k === "schedule")
    return changeSchedule(
      { action: el.checked ? "resume" : "pause", id: b },
      el,
    );
  if (k === "mention") return insertMention(el);
  if (k === "askAgent")
    return askAgent("assign", ...el.value.split(":"), el);
  if (k === "delivery" || k === "muteTask") {
    const mute = k === "muteTask",
      key = mute ? "mutedTasks" : "quiet";
    const options = new Set(db[key]);
    const target = mute ? t.id : b;
    if (mute ? el.checked : !el.checked) options.add(target);
    else options.delete(target);
    db[key] = [...options];
    return save("inbox");
  }
  if (k === "importSettings") return previewSettings("import", el);
  if (k === "restoreMode") return restoreProductMode(el);
  if (k === "productMode") return chooseProductMode(el.value);
  if (k === "boardOnly")
    return chooseProductMode(el.checked ? "board-only" : db.previousMode);
  if (k === "role") {
    el.value = String(roles.indexOf(db.accounts[+b].role));
    return confirmAccess(+b, roles[v]);
  }
  if (k === "taskFilter") {
    selected = [];
    return changeBoardPreference("tasks", v);
  }
  if (k === "landing") {
    if (homePreference("start", el.value) !== el.value)
      toast("Allow local storage to remember this choice.");
    return;
  }
  if (k === "systemTheme") {
    db.dark = isDark(db);
    db.systemTheme = el.checked;
    save();
    refreshAppearance();
    return;
  }
  if (k === "showHelp") {
    db.hideHelp = !el.checked;
  } else if (k === "showDemos") {
    db.hideDemos = !el.checked;
  } else if (k === "notify") {
    db.notify = el.checked;
  } else if (k === "pick") {
    selected = el.checked
      ? [...selected, +b]
      : selected.filter((i) => i !== +b);
  } else if (k === "channel") channel = v;
  else if (k === "reportProject") reportProject = v;
  else if (k === "filter") {
    saveProjectScroll();
    filter = v;
    rememberProjectLayout();
    selected = [];
    commit();
    return restoreProjectScroll();
  } else if (k === "auto") db.automation = el.checked;
  else if (k === "check") {
    changeWork(t);
    t.checks[b][1] = el.checked;
  } else if (k === "costCents") {
    const amount = el.value.trim();
    if (amount && !/^\d{1,9}([.,]\d{1,2})?$/.test(amount)) {
      el.value = t.costCents == null ? "" : (t.costCents / 100).toFixed(2);
      return toast("Use up to nine digits and two decimal places. Leave blank for unknown.");
    }
    const [whole, cents = ""] = amount.split(/[.,]/);
    t.costCents = amount ? Number(whole) * 100 + Number(cents.padEnd(2, "0")) : null;
  } else if (k === "watcher") {
    const ids = new Set(t.watchers);
    const member = db.accounts[+b].id;
    if (el.checked) ids.add(member);
    else ids.delete(member);
    t.watchers = [...ids];
  } else if (k === "s") return move(t, v);
  else {
    if (k === "p" && sessionBusy(t)) {
      el.value = t.p;
      return preventActiveMove();
    }
    if (["owner", "reviewer", "type", "p"].includes(k) && t.decision)
      changeWork(t);
    t[k] = k === "date" ? el.value : v;
  }
  commit();
});
document.addEventListener("submit", (e) => {
  if (e.defaultPrevented) return;
  e.preventDefault();
  if (e.target.querySelector(".type-editor"))
    return e.target.querySelector(".type-editor button").click();
  let f = e.target,
    [a, b] = f.dataset.form.split(":"),
    data = Object.fromEntries(new FormData(f)),
    x = data.title?.trim(),
    y = data.text?.trim(),
    t = task();
  if ((a === "approve" || a === "revise") &&
      (t.s !== 2 || !accessPolicy.assignedReviewer(t, me, db.accounts)))
    return toast("Only the assigned reviewer can decide.");
  if (a === "approve") {
    // A grant may expire while the reviewer writes the decision.
    const issue = taskLinks.advanceIssue(db, t, 3) || gates.stageIssue(db, t, 3, db.accounts);
    if (issue) {
      f.querySelector("[data-review-checks]").innerHTML = reviewExceptions(t);
      const message = f.querySelector("[data-review-error]");
      message.textContent = issue;
      message.focus();
      return;
    }
  }
  if (a === "rules") return saveRules(f, data, t);
  if (a === "goal") return saveGoal(f, data, t);
  if (a === "linkCommit") return changeCommit(t, "link", data.ref.trim());
  if (a === "boardDefaults") {
    if (e.submitter?.value === "reset") delete db.boardDefaults;
    else
      db.boardDefaults = {
        layout: data.layout,
        ...Object.fromEntries(
          ["compact", "expanded", "due", "owner", "checks", "activity"].map(
            (key) => [key, data[key] === "on"],
          ),
        ),
      };
    save(false, undefined, () => toast("Board defaults saved."));
    render();
    return;
  }
  if (a === "recurring")
    return changeSchedule(
      {
        action: "add",
        title: x,
        project: +data.project,
        kind: data.kind,
        ...(data.kind === "update" ? {
          audience: data.audience, days: Number(data.days),
          include: new FormData(f).getAll("include").map(Number),
        } : {}),
        ...(data.kind === "task" && data.executor ? { executor: data.executor } : {}),
        frequency: data.frequency,
        ...(data.kind === "queue" ? {} : recurrence.options(data)),
        threshold: +data.threshold,
        stage: +data.stage,
      },
      f,
    );
  if (a === "issueToken")
    return changeSetting(a, f, data.project ? {
      label: data.label, project: +data.project, days: +data.days,
      permissions: new FormData(f).getAll("permissions"),
    } : { label: data.label });
  if (a === "defaultAgent")
    return changeSetting(a, f, data);
  if (a === "room") return sendRoom();
  if (a === "chat") return y && sendChat(y);
  if (a === "linkTask") {
    if (cannotEditBoard()) return toast("Your role cannot edit shared work.");
    const target = Number(data.target);
    if (
      taskLinks
        .connections(db, t.id)
        .some(
          (x) =>
            x.other === target &&
            x.kind === data.kind &&
            (x.source === t.id || x.kind === "related"),
        )
    )
      return toast("These tasks are already linked.");
    const error = taskLinks.updateLink(
      db,
      t.id,
      { v: 1, kind: data.kind, target },
      true,
    );
    return error ? toast(error) : commit("Task linked");
  }
  if (a === "password") {
    if (data.confirm !== data.password) return toast("Passwords do not match.");
    return teamAction("password", {
      current: data.current,
      password: data.password,
    });
  }
  if (data.title !== undefined && !x) {
    f.elements.title.focus();
    return;
  }
  if (a === "extractRecipe") return editRecipe(data.source);
  if (a === "suggestSop") return prepareRevision(+b, Number(f.dataset.form.split(":")[2]),data);
  if (a === "publishSop" && !confirmSopAccess(f)) return;
  if (a === "publishSop" && publishPrior(+b, f.dataset.form.split(":")[2], x) === false) return;
  if (a === "sop") {
    const review = f.querySelector("dialog.sop-save");
    if (review && !review.open) return reviewSop(f, review);
    if (review && !review.contains(e.submitter)) return;
    if (review) closeSopReview(review);
    if (!saveProcedure(f, data, b, e.submitter?.value === "draft")) return;
  }
  if (["editSkill","editReference","removeSkill","removeReference"].includes(a)) return saveResource(a,b,f,data);
  if (a === "addAction" && !y) {
    f.elements.text.focus();
    return;
  }
  if (a === "addAction" || a === "removeAction")
    return saveAction(b, a === "removeAction", data);
  if (a === "revise" && !y) {
    f.elements.text.required = true;
    f.elements.text.value = "";
    f.reportValidity();
    return;
  }
  if (a === "create") {
    if (!f.isConnected || cannotEditBoard()) return;
    if (f.documentationRequest) {
      try {
        data.description += f.documentationRequest();
      } catch (error) {
        return toast(error.message);
      }
    }
    if (f.recipeReady && (!f.recipeReady() || f.elements.text.value.trim()!==y)) return toast("Check the recipe inputs and preview the checklist.");
    if (
      data.edition &&
      (!procedures()[data.procedure] ||
        procedures()[data.procedure].retired ||
        String(sopVersion(procedures()[data.procedure] || {})) !== data.edition)
    )
      return toast("Choose the current procedure again.");
    const destination = Number(data.projectId);
    const stage = Number(data.column ?? b);
    if (
      data.projectId === "" ||
      !Number.isInteger(destination) ||
      !activeProject(destination)
    )
      return toast("Choose an active project.");
    if (!Number.isInteger(stage) || !stages[stage])
      return toast("Choose an available column.");
    if (
      data.column !== undefined &&
      stage === 3 &&
      e.submitter?.value !== "backlog" &&
      (y || +data.reviewBy >= 0)
    )
      return toast("Choose an open column for pending checks or review.");
    b = String(stage);
  }
  if (a === "invite" || a === "resetMember") {
    const submit = f.querySelector("button.primary");
    if (submit.disabled) return;
    submit.disabled = true;
    return teamAction(a, a === "invite"
        ? { label: x, ...(session.team ? { username: data.username, role: data.role, verified: data.verified === "yes" } : {}) }
        : { id: db.accounts[+b].id }).finally(() => { submit.disabled = false; });
  }
  screens.length = 0;
  switch (a) {
    case "workflow":
      return recordWorkflow(t, b, x);
    case "removeDemo":
      return removeDemo();
    case "create": {
      if (data.procedure != null) {
        const problem = procedureProblem(procedures()[+data.procedure], toolsCatalog(), db.removedActions);
        if (problem) return toast(problem);
        saveLibraryDefaults();
      }
      const backlog = e.submitter?.value === "backlog";
      id = Math.max(0, ...db.tasks.map((x) => x.id)) + 1;
      let checks = y
        .split("\n")
        .filter((x) => x.trim())
        .map((x) => [x.trim(), false]);
      db.tasks.unshift({
        title: x, priority: Number(data.priority??2),
        procedure:
          data.procedure != null
            ? sopSnapshot(procedures()[+data.procedure], +data.procedure)
            : undefined,
        id,
        s:
          backlog || (+b === 3 && (checks.length || +data.reviewBy >= 0))
            ? 0
            : +b,
        type: +data.kind,
        owner: +data.assignee,
        p: +data.projectId,
        bin: backlog ? "backlog" : "",
        checks,
        events: [],
        reviewer: +data.reviewBy,
        minutes: 0,
        desc: data.description.trim(),
        date: data.due,
        output: "",
      });
      if (f.dataset.template === undefined && !f.elements.procedure) {
        db.draft = db.draftSteps = "";
        delete db.taskDraft;
      }
      if (backlog) {
        p = +data.projectId;
        save();
        go("project", 2);
        app
          .querySelector('[data-a="open:' + id + '"]')
          ?.focus({ preventScroll: true });
        return;
      }
      if (
        page === "project" &&
        (view === 2 || view === 3 || p !== +data.projectId)
      ) {
        p = +data.projectId;
        view = 0;
      }
      save();
      return openTask(id);
    }
    case "block":
      t.block = x;
      log(t, "Blocked · " + x);
      changeWork(t);
      break;
    case "editCheck": {
      const [check] = t.checks.splice(+b, 1);
      const updated = [x, x === check[0] && check[1]];
      if (data.stepHelper) updated.push(data.stepHelper);
      t.checks.splice(Number(data.checkPosition ?? b), 0, updated);
      changeWork(t);
      log(t, "Edited checklist");
      break;
    }
    case "handoff":
      t.handoff = y;
      log(t, "Updated handoff");
      break;
    case "requirement":
      (t.requirements ??= []).push({ title: x, version: null });
      changeWork(t);
      log(t, "Requested " + x);
      break;
    case "step":
      changeWork(t);
      t.checks.push([x, false]);
      break;
    case "edit":
      if (b === "title") y = t.desc;
      if (b === "description") x = t.title;
      if (t.title !== x || t.desc !== y) {
        const values = {};
        if (t.title !== x) values.title = x;
        if (t.desc !== y) values.desc = y;
        changeWork(t);
        log(t, "Edited task");
        Object.assign(t, values);
        save();
        return render();
      }
      break;
    case "output":
      if (gates.softwareEvidence(t)) {
        const build = data.build?.trim(), assertions = data.assertions?.trim();
        if (build || assertions)
          y = "Build ID · " + (build || "") + "\nActual assertions · " + (assertions || "") + (y ? "\n" + y : "");
      }
      if (t.output !== y) {
        if (t.output) (t.versions ??= []).push(t.output);
        changeWork(t);
        log(t, "Edited work product");
        t.output = y;
      }
      break;
    case "approve":
    case "revise":
      t.decision = a === "approve" ? "Approved" : "Changes requested";
      log(t, t.decision + (y ? " · " + y : ""), "decision");
      t.events
        .at(-1)
        .push(reviewEvidence(t), {
          at: Date.now(),
          alternatives: (data.alternatives || "").trim(),
          goalCount: db.goalEvents?.length ?? 0,
          product: goalModel.productVersion(t),
        });
      t.s = a === "approve" ? 3 : 1;
      break;
    case "comment":
      commentDrafts.delete(id);
      log(t, x, "comment");
      break;
    case "message":
      db.messages.push([me, x, now(), channel]);
      break;
    case "template":
      db.templates[b ?? db.templates.length] = [
        x,
        y,
        {
          taskTitle: data.taskTitle.trim(),
          projectId: +data.projectId,
          kind: +data.kind,
          assignee: +data.assignee,
          reviewBy: +data.reviewBy,
          description: data.description.trim(),
          days: data.days,
        },
      ];
      break;
    case "saveview":
      db.views.push({ title: x, p, view, filter, tasks:projectPrefs().tasks??0 });
      break;
    case "name":
      db.people[me] = x;
      break;
    case "project":
    case "rename":
      if (a === "project") p = db.projects.length;
      db.projects[p] = x;
      (db.projectInfo ??= [])[p] = {
        manager: +data.manager,
        owner: +data.projectOwner,
        ...Object.fromEntries(guideDetails.map(([key]) => [key, data[key].trim()])),
        guide: data.guide.trim(),
        goal: data.goal.trim(),
        description: y,
        start: data.start,
        end: data.end,
        landing: +data.landing,
        icon: projectIcon(data.projectIcon),
        color: data.projectTone,
      };
      if (a === "project") {
        save();
        loadProjectView(p);
        return go("project", view, filter);
      }
      break;
    case "bulkEdit": return applyBulk(data);
    case "subtask": return addChild(t,data);
    case "archiveMany":
      if (db.tasks.some((t) => selected.includes(t.id) && sessionBusy(t)))
        return preventActiveMove();
      moveWithUndo(db.tasks.filter((t) => selected.includes(t.id) && !t.bin),true);
      bulk = false;
      selected = [];
      return render();
  }
  commit();
});
document.addEventListener("keydown", (e) => {
  if (
    e.defaultPrevented ||
    e.isComposing ||
    e.keyCode === 229 ||
    e.target.isContentEditable ||
    document.querySelector("dialog[open]")
  )
    return;
  if (
    e.altKey &&
    e.code === "KeyP" &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.target.closest("input,textarea,select,[role=textbox]")
  ) {
    e.preventDefault();
    if (!chatOpen) showProjects();
    return;
  }
  if (
    e.key === "Escape" &&
    app.querySelector(".task-extra:not([hidden])") &&
    !chatOpen &&
    !menu
  ) {
    e.preventDefault();
    return drawerAction("taskSections");
  }
  if (menu && e.key === "Escape") {
    e.preventDefault();
    return toggleDrawer();
  }
  if (e.target.matches(".switch-workspace") && ["Enter", " "].includes(e.key)) {
    e.preventDefault();
    return switchWorkspace();
  }
  if (e.key === "Escape" && $("#skill-options:not([hidden]),#history:not([hidden])")) {
    e.preventDefault();
    toggleChoices($("#history:not([hidden]),#skill-options:not([hidden])").id);
    return;
  }
  if (chatOpen && e.key === "Escape" && !menu) {
    e.preventDefault();
    return minimizeChat();
  }
  if ($("#actions") && e.key === "Escape") {
    e.preventDefault();
    return closeActions();
  }
  if (chatOpen && fullChat.matches) {
    if ((e.metaKey || e.ctrlKey) && e.key === "k") minimizeChat();
    else return;
  }
  if (screens.length && e.key === "Escape") {
    e.preventDefault();
    action(menu ? "menu" : "close");
    return;
  }
  if (screens.at(-1)?.nav === "search") {
    if ((e.metaKey || e.ctrlKey) && e.key === "k") {
      e.preventDefault();
      return $("[name=query]").select();
    }
    return searchKey(e);
  }
  if (screens.length && screens.at(-1).nav !== "support") return;
  if ((e.metaKey || e.ctrlKey) && e.key === "k") {
    e.preventDefault();
    action("search");
    return;
  }
  if (e.target.matches("input,select,textarea")) return;
  if (e.key === "Escape") {
    if (menu) action("menu");
    else if (page === "task") action("back");
  }
  if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key === "n") {
    e.preventDefault();
    action("new");
  }
});
document.addEventListener("dragstart", (e) => {
  drag = e.target.closest(".card");
  if (drag) {
    e.dataTransfer.setData("text/plain", drag.dataset.a);
    drag.closest(".board")?.classList.add("is-dragging");
  }
});
document.addEventListener("dragover", (e) => {
  let c = e.target.closest(".column");
  const board = drag && e.target.closest(".board");
  if (board) {
    // Near an edge, bring the next column into view. The event repeats while the pointer rests.
    const { left, right } = board.getBoundingClientRect();
    if (e.clientX > right - 56) board.scrollLeft += 24;
    else if (e.clientX < left + 56) board.scrollLeft -= 24;
  }
  if (c && drag) {
    e.preventDefault();
    c.classList.add("over");
  }
});
document.addEventListener("dragleave", (e) =>
  e.target.closest(".column")?.classList.remove("over"),
);
document.addEventListener("drop", (e) => {
  let c = e.target.closest(".column");
  if (c && drag) {
    e.preventDefault();
    const source = drag;
    finishCardDrag();
    move(
      db.tasks.find((t) => t.id === +source.dataset.a.split(":")[1]),
      +c.dataset.stage,
    );
  }
});
function finishCardDrag() {
  drag?.closest(".board")?.classList.remove("is-dragging");
  drag = null;
  document.querySelectorAll(".column.over").forEach((c) => c.classList.remove("over"));
}
document.addEventListener("dragend", finishCardDrag);
// Existing boards may predate the library. Reading defaults must leave
// their shared revision unchanged when saving personal preferences.
if (!session.shared) {
  saveLibraryDefaults();
}
restoreLanding();
if (page === "project") loadProjectView(p);
restoreReload();
if (!session.shared) save();
render();
if (page === "project") restoreProjectScroll();
trackUpdates();

function projectInfo(i) {
  return (
    db.projectInfo?.[i] ?? {
      goal: demos[db.demoIds?.[i]]?.[2] || "",
      landing: 0,
      manager: -1,
    }
  );
}
function projectTone(i) {
  const tone = projectInfo(i).color;
  const names = Object.keys(projectPalette);
  return Object.hasOwn(projectPalette, tone) ? tone : names[i % names.length];
}
function projectColor(i) {
  return projectPalette[projectTone(i)];
}
function projectSummary() {
  const d = projectInfo(p);
  return `<section class="project-summary"><div class="wrap"><strong>Project manager</strong>${esc(db.people[d.manager] || "Unassigned")}${d.start ? `<span>Starts ${esc(d.start)}</span>` : ""}${d.end ? `<span>Target ${esc(d.end)}</span>` : ""}</div>${d.goal ? `<p>${esc(d.goal)}</p>` : ""}${d.description ? `<p class="muted">${esc(d.description)}</p>` : ""}${projectGuide(p)}</section>`;
}
function projectForm(editing) {
  const i = editing ? p : db.projects.length,
    d = projectInfo(i),
    name = editing ? db.projects[p] : "";
  const color = projectColor(i);
  const html = `<div class="task-fields">${projectNameField(name, d.icon, color)}${field("Project manager", select("manager", db.people, d.manager, "Project manager"))}</div>
 ${projectAppearance(d.icon, color)}
 <div class="task-options">${field("Start date", inp("start", d.start, "Start date", 'type="date"'))}${field("Target date", inp("end", d.end, "Target date", 'type="date"'))}${field("Default view", select("landing", ["Board", "List", "Backlog", "Archive", "Dashboard"], d.landing === 5 ? 0 : d.landing, "Default view"))}</div>
 <div class="task-fields">${field("Objective", inp("goal", d.goal, "Objective"))}${field("Description", area(d.description, "Description"))}</div>
 ${guideFields(d)}`;
  if (editing) {
    if (!$("#actions")) actionRow("options", "<button></button>");
    $("#actions").innerHTML =
      `<form class="stack" data-form="rename"><h2>Edit project</h2>${html}<div class="row"><button class="primary">Save</button>${btn("closeActions", "Cancel")}</div></form>`;
  } else show("New project", html, "project", "Create project");
  const form = $(editing ? '[data-form="rename"]' : '[data-form="project"]');
  bindProjectAppearance(form);
  const el = form.elements;
  el.start.oninput = () => (el.end.min = el.start.value);
  el.start.oninput();
  el.title.focus();
}
window.addEventListener("pagehide", saveProjectScroll);

function openLibraryWorkflow(source, workflowId, edition) {
  const record = db.workflows?.find(item => item.id === workflowId);
  const historical = edition ? record?.editions.find(item => item.edition === Number(edition)) : undefined;
  if ((!record && (workflowId || source !== "library" || cannotEditBoard())) ||
      (record?.archived && source !== "library") || (edition && !historical)) return toast("Workflow unavailable.");
  const context = {
    source,
    record,
    edition: historical,
    task: source === "chat" ? chatContext().linkedTask?.id : source === "task" ? task()?.id : undefined,
    project: source === "chat" ? chatProject() : source === "project" ? p : undefined,
  };
  return import("./automation-editor.js").then(module => module.openAutomation(false, context));
}

function openWorkspaceLink(event) {
  // Back and Forward restore their own screen.
  if (event && history.state?.entry) return;
  followWorkspaceLink();
  // The link is already an entry in the browser history. Keep one address for it.
  replaceAddress();
}
function followWorkspaceLink() {
  if (takeInvite())
    return show("You’re already signed in", "<p>This link invites someone to a workspace. To use it yourself, sign out and open it again.</p>" + btn("close", "Return to workspace", "", "border"));
  if (["#provider-connected", "#provider-error"].includes(location.hash)) {
    const connected = location.hash === "#provider-connected";
    history.replaceState(history.state, "", location.pathname + location.search);
    if (connected && session.engines.includes("My Gemini")) {
      openChat();
      toast("Google connected for this session. Choose My Gemini in Ask AI.");
    } else toast("Google sign-in could not finish. Reopen My provider and try again.");
    return;
  }

  const workflowId = /^#library\/workflows\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(location.hash)?.[1];
  if (workflowId) {
    if (screens.length || document.querySelector("dialog[open]"))
      return toast("Finish your edit before opening a workspace link.");
    go("library", 5);
    return openLibraryWorkflow("link", workflowId);
  }

  const destinations = {
    "#reports": ["reports", 3],
    "#legacy/activity": ["inbox", 2],
    "#legacy/squad": "squad",
    "#legacy/backlog": ["project", 2],
    "#legacy/archive": ["project", 3],
    "#legacy/templates": ["library", 0],
    "#legacy/workflows": ["library", 1],
    "#legacy/workflow": ["library", 1, true],
    "#legacy/time": ["reports", 2],
    "#legacy/decisions": ["reports", 1],
    "#legacy/operations": "Operations",
    "#legacy/evidence": "Evidence",
    "#legacy/drift": "Drift Monitor",
    "#legacy/scoring": "Scoring",
    "#legacy/policies": "Policies",
  };
  const destination = destinations[location.hash];
  if (!destination) {
    if (settingsRoute()) return restoreSettings();
    return /^#(?:$|\/?tasks?[\/=])/i.test(location.hash || "#") || !openAddress() ? openTaskLink() : undefined;
  }
  if (screens.length || document.querySelector("dialog[open]"))
    return toast("Finish your edit before opening a workspace link.");
  history.replaceState(history.state, "", location.pathname + location.search);
  if (destination === "squad") return showAgentEvents();
  if (typeof destination === "string")
    return show(destination, "<p>" + esc(commandHelp(destination)) + "</p>" + btn("close", "Return to workspace"));
  const [section, tab, workflow] = destination;
  if (section === "project" && !activeProject(p)) {
    go("archive");
    return toast("Choose an active project to see its tasks.");
  }
  if (section === "reports" && tab === 3) useMyReports();
  go(section, tab);
  if (workflow)
    return show(
      "6.4 workflow",
      "<p>VERITAS 7 doesn’t import workflows. Open the original in your 6.4 workspace and use its steps to create an SOP in the Library.</p>" +
        btn("close", "View SOPs", "", "border"),
    );
  if (section === "library" && tab === 1)
    toast("Review your procedures here. Legacy workflows will not run.");
}
window.addEventListener("hashchange", openWorkspaceLink);
if (!reloadedAddress) openWorkspaceLink();
draftShelf.place(app.querySelector("main"),reloadPosition);
restoreDrafts();
if (sessionStorage.getItem("vk-access-change")) {
  sessionStorage.removeItem("vk-access-change");
  const notice = document.createElement("div");
  notice.className = "wrap access-notice";
  notice.setAttribute("role", "status");
  notice.innerHTML =
    'Your access changed. Ask your workspace owner to restore permissions. <button class="border">Dismiss</button>';
  notice.querySelector("button").onclick = () => notice.remove();
  draftShelf.notices.append(notice);
}

document.addEventListener('change',event=>{
  if(!['coding-provider','coding-test'].includes(event.target.id)||codingJob||!codingSelection)return;
  codingSelection.profile=document.querySelector('#coding-provider').value;
  codingSelection.test=document.querySelector('#coding-test').value;
  codingSelection.report='';
  codingSelection.code=undefined;
  codingSelection.checks=undefined;
  document.querySelector('[data-setup-checklist]')?.remove();
  document.querySelector('#coding-progress + details[data-fix-code]')?.remove();
  document.querySelector('#coding-progress').textContent='Check setup for your new selection.';
});
document.addEventListener("input", (event) => {
  if (event.target.id === "help-search") filterHelp(event.target.value);
});
