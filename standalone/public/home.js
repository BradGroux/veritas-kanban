// Device-local navigation follows the same workspace and account scope as scroll.
function homeKey(key) {
  return ["vk.home", session.workspace, session.accounts[me].id, key].join(".");
}
function homePreference(key, value) {
  try {
    const launch = browserBoard?.launch;
    const name = homeKey(key);
    if (launch?.values.has(name)) {
      if (value !== undefined)
        launch.set(name, String(value))?.then(saved => {
          if (!saved) toast("Couldn’t save your startup preference.");
        });
      return launch.values.get(name) ?? localStorage.getItem(name);
    }
    if (value !== undefined) localStorage.setItem(name, String(value));
    return localStorage.getItem(name);
  } catch {
    return null;
  }
}
function restoreLanding() {
  const landing = homePreference("start");
  if (landing === "home" || landing === "mine") {
    page = "mine";
    view = landing === "home" ? 3 : 0;
  } else if (landing !== "first") {
    const saved = homePreference("project");
    if (!/^(0|[1-9]\d*)$/.test(saved)) return;
    const last = Number(saved);
    if (Number.isInteger(last) && activeProject(last)) {
      p = last;
      page = "project";
    }
  }
}
function homeDate(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}
// Stored deadlines are local calendar dates, independent of UTC offsets.
function taskOverdue(t, today = homeDate()) {
  return t.s !== 3 && !!t.date && t.date < today;
}
function homeQueueRow(t, reason, goals) {
  const step = t.checks.find((c) => !c[1]);
  const reviewer = t.s === 2 && t.reviewer >= 0 ? db.people[t.reviewer] : "";
  const delivery = t.requirements?.find((r) => !r.version);
  const stopped = workflow.stop(t);
  let missing = "";
  for (const g of goals) {
    if (!g.tasks.has(t.id)) continue;
    const check = [...g.checks.values()].find(
      (c) =>
        !["Passed", "Excepted"].includes(
          gates.evidenceState(t, g, c, db.accounts),
        ),
    );
    if (check) {
      missing = check.title;
      break;
    }
  }
  if (!missing && t.gate?.proof && gates.proofIssue(db, t, db.accounts))
    missing = "Add a goal and checks";
  const notes = [
    reason,
    reviewer && "Reviewer · " + reviewer,
    step?.[2] && "Step · " + step[2],
    t.procedure?.name !== t.title && t.procedure?.name,
  ].filter(Boolean);
  const detail = [
    missing && "Check needed · " + missing,
    delivery && "Missing · " + delivery.title,
  ]
    .filter(Boolean)
    .join(" · ");
  const action = stopped
    ? ["Workflow", "Review stopped work"]
    : t.block
      ? ["Plan", "View blocker"]
      : missing
        ? ["Goals", "View check"]
        : t.s === 2 || delivery
          ? ["Results", "View results"]
          : t.procedure
            ? ["Workflow", "View steps"]
            : null;
  const next = stopped || nextAction(t);
  return (
    homeRow(t, notes.join(" · "), next, detail) +
    (action
      ? btn(
          "homeTask:" + t.id + ":" + action[0],
          action[1],
          "ArrowUpRight",
          "blue",
        )
      : "")
  );
}
function homeResources(tasks) {
  const projects = db.projects.map((_, i) => i).filter(activeProject);
  const guides = projects
    .map((i) => {
      const guide = projectGuide(i);
      return guide
        ? `<div><strong>${esc(db.projects[i])}</strong>${guide}</div>`
        : "";
    })
    .join("");
  const deliveries = tasks
    .filter(
      (t) =>
        t.requirements?.length || t.output || t.commits?.length || t.s === 2,
    )
    .map((t) =>
      btn(
        "homeTask:" + t.id + ":Results",
        "Delivery details · " + esc(t.title),
        "ArrowUpRight",
        "blue",
      ),
    )
    .join("");
  return `<details class="project-guide"><summary>Playbooks and project details</summary><div class="stack">${btn("homePlaybooks", "Browse playbooks", "BookOpen", "blue")}${guides}${deliveries}</div></details>`;
}
function homeRow(t, reason, next = nextAction(t), detail = "") {
  const notes = [
    db.projects[t.p],
    db.people[t.owner] || "Unassigned",
    reason,
  ].filter(Boolean);
  return btn(
    "open:" + t.id,
    stage(t.s) +
      '<span class="grow">' +
      esc(t.title) +
      "<small> · " +
      esc(notes.join(" · ")) +
      '</small><br><span class="muted">' +
      esc(next) +
      (detail ? "<br>" + esc(detail) : "") +
      "</span></span>" +
      dueLabel(t),
    "",
    "item",
  );
}
function attentionGroups(board, plans) {
  const today = homeDate(),
    horizon = new Date();
  horizon.setDate(horizon.getDate() + 7);
  const through = homeDate(horizon);
  const byId = new Map(board.tasks.map((t) => [t.id, t]));
  const active = board.tasks.filter(
    (t) => taskLinks.visibleTask(board, t) && !t.bin && t.s !== 3,
  );
  const pinned = (t) =>
    board.pins?.some((pin) => pin.p === t.p && pin.id === t.id);
  const groups = new Map([
    ["Needs attention", []],
    ["Upcoming", []],
    ["Pinned", []],
    ["In progress", []],
    ...(plans ? [["Ready to start", []]] : []),
  ]);
  for (const t of active.sort((a, b) =>
    (a.date || "9999-12-31").localeCompare(b.date || "9999-12-31"),
  )) {
    const reasons = [];
    if (taskOverdue(t, today)) reasons.push("Overdue");
    if (t.block) reasons.push("Blocked");
    const waiting = taskLinks.waitingOn(t, byId, board);
    if (waiting.length)
      reasons.push("Waiting on " + waiting.map((r) => "VK-" + r.id).join(", "));
    if (t.s === 2)
      reasons.push(t.reviewer === me && assignments.eligible(db.accounts[me], "reviewer") ? "Your review" : "In review");
    const group = reasons.length
      ? "Needs attention"
      : t.date && t.date <= through
        ? "Upcoming"
        : pinned(t)
          ? "Pinned"
          : t.s === 1 || t.started
            ? "In progress"
            : plans &&
                (plans.has(t.id) ||
                  t.procedure ||
                  t.requirements?.some((r) => !r.version) ||
                  t.gate?.proof)
              ? "Ready to start"
              : null;
    if (!group) continue;
    if (pinned(t) && group !== "Pinned") reasons.push("Pinned");
    if (t.started) reasons.push("Timer running");
    if (t.executor) reasons.push("Assigned agent · " + t.executor);
    groups.get(group).push({
      task: t,
      reason: reasons.filter((r) => r !== "Overdue").join(" · "),
    });
  }
  return groups;
}
function homeOverview() {
  const goals = [...goalModel.projectGoals(db.goalEvents).values()];
  const plans = new Set(goals.flatMap((g) => [...g.tasks]));
  const groups = [...attentionGroups(db, plans)];
  const sections = groups
    .filter(([, rows]) => rows.length)
    .map(
      ([label, rows]) =>
        "<section><h2>" +
        label +
        " <small>" +
        rows.length +
        "</small></h2>" +
        rows
          .map(({ task, reason }) => homeQueueRow(task, reason, goals))
          .join("") +
        "</section>",
    )
    .join("");
  return (
    '<div class="stack"><p class="muted">Work that needs attention in every project, whoever owns it.</p><label class="wrap">Open on this device<select data-change="landing">' +
    [
      ["last", "Last project"],
      ["first", "First project"],
      ["mine", "My work"],
      ["home", "Overview"],
    ]
      .map(
        ([key, label]) =>
          '<option value="' +
          key +
          '" ' +
          (homePreference("start") === key ? "selected" : "") +
          ">" +
          label +
          "</option>",
      )
      .join("") +
    "</select></label>" +
    (browserBoard ? "" : btn("shift", "Team handoff", "Copy", "border")) +
    (!db.boardOnly && session.engines.length
      ? "<vk-home-agents></vk-home-agents>"
      : "") +
    (sections ||
      empty(
        "No work needs attention right now. Open a project to plan your next task.",
      )) +
    recentItems() +
    "<div data-completed></div>" +
    homeResources(groups.flatMap(([, rows]) => rows.map((r) => r.task))) +
    '<section><div class="bar"><h2>Recent changes</h2>' +
    btn("allActivity", "All activity", "ArrowUpRight", "blue") +
    "</div><vk-home-activity></vk-home-activity></section></div>"
  );
}

// Activity records status changes with server time. Later comments never move a completion into a new shift.
async function shiftSummary(from, to) {
  await savingDone;
  if (failed) throw Error("Save your changes before preparing a handoff.");
  const state = await latestWorkspace();
  const board = workspace(state);
  const completed = new Set();
  const pending = new Set(
    board.tasks
      .filter((t) => t.s === 3 && !t.bin && taskLinks.visibleTask(board, t))
      .map((t) => t.id),
  );
  let before = null;
  while (pending.size) {
    const { rows, more } = await api("activity", { before });
    for (const row of rows) {
      if (
        row.fields.includes("s") &&
        pending.delete(row.task) &&
        row.at >= from &&
        row.at < to
      )
        completed.add(row.task);
    }
    const last = rows.at(-1);
    if (!more || !last || last.at < from) break;
    before = { at: last.at, seq: last.seq };
  }
  const latest = await latestWorkspace();
  if (
    latest.revision !== state.revision ||
    latest.version !== state.version ||
    saving ||
    queued ||
    failed
  )
    throw Error("Work changed. Refresh the handoff.");
  const groups = [
    ["Outstanding decisions", []],
    ["Active work", []],
    ["Completed during shift", []],
  ];
  for (const rows of attentionGroups(board).values()) {
    for (const { task } of rows)
      groups[task.block || task.s === 2 ? 0 : 1][1].push(task);
  }
  groups[2][1] = board.tasks.filter((t) => completed.has(t.id));
  const label =
    (session.team?.name || "Local workspace") +
    " · " +
    new Date(from).toLocaleString(undefined, {
      dateStyle: "short",
      timeStyle: "short",
    }) +
    " – " +
    new Date(to).toLocaleString(undefined, {
      dateStyle: "short",
      timeStyle: "short",
    });
  const lines = [label];
  let html = "";
  for (const [title, tasks] of groups) {
    const heading = title + " (" + tasks.length + ")";
    lines.push("", heading);
    html += "<section><h3>" + esc(heading) + "</h3>";
    for (const task of tasks) {
      const brief = handoffBrief(board, task);
      const link = location.origin + "/#task/" + task.id + "?tab=handoff";
      lines.push("", brief.text, link);
      html +=
        "<details><summary>" +
        esc("VK-" + task.id + " · " + task.title) +
        "<small>Owner · " +
        esc(
          (board.accounts[task.owner]?.role !== "removed" &&
            board.people[task.owner]) ||
            "Unassigned",
        ) +
        '</small></summary><p class="handoff-text">' +
        brief.html +
        '</p><a href="' +
        link +
        '">Open task handoff</a></details>';
    }
    html += "</section>";
  }
  return { html, text: lines.join("\n") };
}

function showShift() {
  const panel = document.createElement("dialog");
  panel.className = "alert-panel shift";
  panel.setAttribute("aria-labelledby", "shift-title");
  const localTime = (ms) => {
    const d = new Date(ms);
    return new Date(ms - d.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
  };
  const end = Math.floor(Date.now() / 60000) * 60000 + 60000;
  panel.innerHTML =
    '<div class="bar"><h2 id="shift-title" class="grow">Team handoff</h2><button class="icon" aria-label="Close handoff">' +
    I("X") +
    "</button></div>" +
    "<p>" +
    esc(session.team?.name || "Local workspace") +
    " · Current Overview queue and completions during this shift.</p>" +
    '<form class="wrap"><label>From<input required type="datetime-local" value="' +
    localTime(end - 8 * 3600000) +
    '"></label><label>Until<input required type="datetime-local" value="' +
    localTime(end) +
    '"></label><button class="border">Refresh</button></form>' +
    '<div role="status"></div><div class="shift-preview stack"></div><div class="wrap"><button class="primary" disabled>Copy handoff</button><button class="border" data-board-chat>Open Board Chat</button></div>';
  const [close, refresh, copy, chat] = panel.querySelectorAll("button");
  const form = panel.querySelector("form"),
    preview = panel.querySelector(".shift-preview"),
    status = panel.querySelector("[role=status]");
  let token = 0,
    shown;
  close.onclick = () => panel.close();
  chat.onclick = () => {
    panel.close();
    openChat(true);
  };
  panel.onclose = () => panel.remove();
  panel.addEventListener("click", (e) => {
    if (e.target.closest("a")) panel.close();
  });
  form.oninput = () => {
    token++;
    preview.replaceChildren();
    copy.disabled = true;
    refresh.disabled = false;
    status.textContent = "Refresh to apply this time range.";
  };
  async function load(copying) {
    const request = ++token;
    const current = () => panel.open && request === token && !ending;
    const [from, to] = Array.from(form.querySelectorAll("input"), (el) =>
      Date.parse(el.value),
    );
    if (!(to > from)) {
      status.textContent = "Choose an end after the start.";
      return;
    }
    copy.disabled = refresh.disabled = true;
    status.textContent = "Checking current work…";
    try {
      const next = await shiftSummary(from, to);
      if (!current()) return;
      const changed = next.text !== shown;
      preview.innerHTML = next.html;
      shown = next.text;
      status.textContent =
        copying && changed
          ? "Work changed. Review the updated handoff before copying."
          : "";
      if (copying && !changed) {
        await navigator.clipboard.writeText(shown);
        if (current()) status.textContent = "Handoff copied.";
      }
      copy.disabled = false;
    } catch {
      if (!current()) return;
      preview.replaceChildren();
      status.textContent =
        "Could not verify or copy the handoff. Refresh and try again.";
    } finally {
      if (current()) refresh.disabled = false;
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    void load(false);
  };
  copy.onclick = () => load(true);
  document.body.append(panel);
  openReview(panel);
  void load(false);
}

// Keep a reload local to this tab. Never serialize editor contents or replay actions.
const reloadViews = {
  project: 6,
  mine: 4,
  inbox: 2,
  library: 5,
  reports: 3,
  settings: 7,
  archive: 0,
};
window.addEventListener("pagehide", () => {
  try {
    const key = homeKey("reload");
    sessionStorage.removeItem(key);
    if (ending) return;
    sessionStorage.setItem(
      key,
      JSON.stringify({
        address: location.hash === screenAddress() ? location.hash : "",
        page: page === "task" ? origin : page,
        view,
        p,
        reportProject,
        calendarOffset,
        task:
          page === "task"
            ? { id, section: taskSection, expanded: drawerExpanded }
            : null,
        position: !screens.length
          ? draftShelf.position(app.querySelector("main"))
          : null,
      }),
    );
  } catch {
    // Storage may be unavailable. The normal landing preference still applies.
  }
});

let reloadPosition, reloadedAddress = false;
function restoreReload() {
  let route;
  try {
    const key = homeKey("reload");
    const saved = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    const query = new URLSearchParams(location.search);
    if (
      !saved ||
      performance.getEntriesByType("navigation")[0]?.type !== "reload" ||
      query.has("task") ||
      query.has("taskId")
    )
      return;
    route = JSON.parse(saved);
    if (location.hash && route.address !== location.hash) return;
  } catch {
    return;
  }
  if (
    !route ||
    typeof route.page !== "string" ||
    !Object.hasOwn(reloadViews, route.page) ||
    !Number.isInteger(route.view) ||
    route.view < 0 ||
    route.view > reloadViews[route.page] ||
    (route.page === "archive" && !db.archived?.length) ||
    (db.boardOnly && route.page === "settings" && route.view === 3)
  )
    return;
  if (Number.isInteger(route.p) && activeProject(route.p)) p = route.p;
  else if (route.page === "project") return;
  reloadPosition = route.position;
  reloadedAddress = true;
  page = route.page;
  if (page === "project") loadProjectView(p);
  view = route.view;
  if (
    view === 6 &&
    Number.isInteger(route.calendarOffset) &&
    Math.abs(route.calendarOffset) < 12000
  )
    calendarOffset = route.calendarOffset;
  if (
    page === "reports" &&
    Number.isInteger(route.reportProject) &&
    activeProject(route.reportProject)
  )
    reportProject = route.reportProject;
  const item = db.tasks.find((t) => t.id === route.task?.id);
  if (
    !item ||
    !activeProject(item.p) ||
    (item.bin === "archive" && !(page === "project" && view === 3))
  )
    return;
  origin = page;
  page = "task";
  id = item.id;
  drawerExpanded = route.task.expanded ?? db.boardDefaults?.expanded === true;
  const section = route.task.section;
  if (
    (Object.values(taskSections).includes(section) &&
      section !== "Chat" &&
      !(db.boardOnly && ["Run", "Git"].includes(section))) ||
    (section === "Workflow" && item.procedure)
  )
    taskSection = section;
}

function deviceItems(key) {
  try {
    const values = JSON.parse(homePreference(key));
    if (!Array.isArray(values)) return [];
    return values.filter((row) =>
      key === "snooze"
        ? Array.isArray(row) &&
          Number.isSafeInteger(row[0]) &&
          Number.isSafeInteger(row[1])
        : typeof row === "string",
    );
  } catch {
    return [];
  }
}
function rememberItem(command) {
  homePreference(
    "recent",
    JSON.stringify(
      [command, ...deviceItems("recent").filter((x) => x !== command)].slice(
        0,
        8,
      ),
    ),
  );
}
function recentItems() {
  const links = deviceItems("recent")
    .map((command) => {
      const [kind, key] = String(command).split(":");
      const t = db.tasks.find((t) => t.id === +key);
      if (kind === "open" && t && taskLinks.visibleTask(db, t))
        return btn("open:" + t.id, esc(t.title), "ListChecks", "border");
      if (kind === "pr" && activeProject(+key))
        return btn(
          "pr:" + Number(key),
          esc(db.projects[+key]),
          "Folder",
          "border",
        );
      return "";
    })
    .join("");
  return links
    ? '<details><summary>Recently opened</summary><div class="wrap">' +
        links +
        "</div></details>"
    : "";
}
function snoozeAlert(id) {
  const active = deviceItems("snooze").filter(
    ([, until]) => until > Date.now(),
  );
  const next = active.some(([key]) => key === id)
    ? active.filter(([key]) => key !== id)
    : [...active, [id, Date.now() + 3600000]];
  if (!homePreference("snooze", JSON.stringify(next)))
    return toast("Browser storage unavailable.");
  render();
  const panel = $(".alert-panel[open] .alert-list");
  if (panel) panel.innerHTML = inboxContent();
}
customElements.define(
  "vk-home-agents",
  class extends HTMLElement {
    connectedCallback() {
      this.load();
      this.timer = setInterval(() => this.load(), 15000);
    }
    disconnectedCallback() {
      clearInterval(this.timer);
    }
    async load() {
      if (this.busy || document.hidden) return;
      this.busy = true;
      try {
        const { waiting, approve, history, paused, limit, used } = await api(
          "agent/controls",
          { action: "read" },
        );
        const count = approve
          ? waiting.filter((row) => !row.approved).length
          : 0;
        const running = history.filter((row) => row.status === "running");
        if (!this.isConnected) return;
        const warning =
          limit && used >= limit * 0.8
            ? used + " of " + limit + " monthly runs used. "
            : "";
        this.innerHTML =
          paused || count || running.length || warning
            ? '<section><div class="bar"><h2>Agents</h2>' +
              btn("settingsTab:3", "Manage agents", "", "border") +
              "</div>" +
              warning +
              (paused ? "Agents paused. " : "") +
              (count ? count + " awaiting approval" : "") +
              running
                .map(
                  (row) =>
                    '<div class="wrap">' +
                    esc(row.engine) +
                    " running " +
                    (row.task != null
                      ? btn("open:" + row.task, "VK-" + row.task)
                      : "") +
                    "</div>",
                )
                .join("") +
              "</section>"
            : "";
      } catch {
        this.textContent = "Agent status unavailable.";
      } finally {
        this.busy = false;
      }
    }
  },
);

let snoozeTimer;
function scheduleSnoozes() {
  clearTimeout(snoozeTimer);
  const now = Date.now();
  const next = deviceItems("snooze").reduce(
    (min, [, until]) => (until > now ? Math.min(min, until) : min),
    Infinity,
  );
  if (!Number.isFinite(next)) return;
  snoozeTimer = setTimeout(
    () => {
      if (ending) return;
      // Update only notification surfaces so an open editor keeps its fields.
      const badge = $('aside [data-a="go:inbox"]');
      if (badge) badge.outerHTML = nav("inbox", "Inbox");
      const bell = $(".bell");
      if (bell) bell.outerHTML = inboxButton();
      const panel = $(".alert-panel[open] .alert-list");
      if (panel) panel.innerHTML = inboxContent();
      if (page === "inbox" && view === 0 && !screens.length && !chatOpen)
        render();
      else scheduleSnoozes();
    },
    Math.min(next - now + 10, 3600010),
  );
}
