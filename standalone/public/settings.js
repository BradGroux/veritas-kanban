// Navigation metadata from the approved VK 7 settings map. No sample values.
const settingsMap = [
  {
    group: "Workspace",
    id: "general",
    title: "General",
    desc: "Set the workspace appearance and choose which tools to show.",
    fields: [
      "Appearance",
      "Product mode",
      "Display name",
      "Avatar photo",
      "Default agent",
    ],
    old: ["Core", "General"],
    optional: false,
  },
  {
    group: "Workspace",
    id: "board",
    title: "Board layout",
    desc: "Control what you see when you open the Board.",
    fields: [
      "Default view",
      "Card fields",
      "Compact",
      "Task editor",
      "Show dashboard",
      "Archive suggestions",
      "Columns",
    ],
    old: ["Core", "Board"],
    optional: false,
  },
  {
    group: "Workspace",
    id: "tasks",
    title: "Task behavior",
    desc: "Choose how writing, dependencies and completion work together.",
    fields: [
      "Markdown editor",
      "Time tracking",
      "Complete when subtasks finish",
      "Dependencies",
      "Attachments",
    ],
    old: ["Core", "Tasks"],
    optional: false,
  },
  {
    group: "Workspace",
    id: "notifications",
    title: "Notifications",
    desc: "Pick the events you want to hear about and check delivery.",
    fields: [
      "In-app alerts",
      "Approval requests",
      "Team chat",
      "Email delivery",
      "Buzz",
    ],
    old: ["Collaboration", "Notifications"],
    optional: false,
  },
  {
    group: "People & access",
    id: "multi-user",
    title: "Members & API access",
    desc: "Manage workspace members, invitations and API tokens.",
    fields: ["Members", "Invitations", "API tokens"],
    old: ["Collaboration", "Multi-user"],
    optional: false,
  },
  {
    group: "People & access",
    id: "security",
    title: "Sign-in & recovery",
    desc: "Check account recovery options without exposing credentials.",
    fields: ["Password", "Recovery key", "ChatGPT sign-in", "Active sessions"],
    old: ["Governance", "Security"],
    optional: false,
  },
  {
    group: "People & access",
    id: "workspace-capabilities",
    title: "Workspace connections",
    desc: "Inspect what a connected workspace offers before requesting work.",
    fields: [
      "Source workspace",
      "Capability",
      "Approval",
      "Available capacity",
    ],
    old: ["Collaboration", "Workspaces"],
    optional: false,
  },
  {
    group: "People & access",
    id: "shared-resources",
    title: "Shared resources",
    desc: "Choose how the team shares references across tasks.",
    fields: [
      "Resource sharing",
      "Maximum resources",
      "Shared references",
      "Scope",
    ],
    old: ["Governance", "Shared Resources"],
    optional: false,
  },
  {
    group: "Agents & automation",
    id: "agents",
    title: "Providers & routing",
    desc: "Check provider readiness before assigning a task.",
    fields: [
      "Codex",
      "Ollama",
      "Routing profile",
      "Compatibility",
      "Pi helper",
      "Rex (optional)",
    ],
    old: ["Core", "Agents"],
    optional: true,
  },
  {
    group: "Agents & automation",
    id: "delegation",
    title: "Delegation",
    desc: "Keep temporary approval authority narrow and time limited.",
    fields: ["Delegate", "Duration", "Scope", "Expires"],
    old: ["Collaboration", "Delegation"],
    optional: true,
  },
  {
    group: "Agents & automation",
    id: "scheduler",
    title: "Schedules",
    desc: "Inspect recurring work before it enters the queue.",
    fields: ["Objective", "Schedule", "Time zone", "Automatic start"],
    old: ["Automation", "Scheduler"],
    optional: true,
  },
  {
    group: "Agents & automation",
    id: "queue-monitors",
    title: "Queue monitors",
    desc: "See how incoming work is selected and when it is due.",
    fields: ["Queue", "Monitor", "Check interval", "Waiting"],
    old: ["Automation", "Queues"],
    optional: true,
  },
  {
    group: "Agents & automation",
    id: "reflections",
    title: "Lessons & reflections",
    desc: "Check suggested lessons before reusing them in another run.",
    fields: ["Promotion queue", "Source", "Correction", "Approval"],
    old: ["Automation", "Reflections"],
    optional: true,
  },
  {
    group: "Agents & automation",
    id: "trackers",
    title: "Issue trackers",
    desc: "Inspect the project mapping and direction of a tracker connection.",
    fields: ["Provider", "Project", "Direction", "Last check"],
    old: ["Automation", "Trackers"],
    optional: false,
  },
  {
    group: "Rules & quality",
    id: "tool-policies",
    title: "Tool permissions",
    desc: "Distinguish read access, requests for approval and denied tools.",
    fields: ["Role", "Read project files", "Write files", "Publish a release"],
    old: ["Governance", "Tool Policies"],
    optional: true,
  },
  {
    group: "Rules & quality",
    id: "enforcement",
    title: "Completion gates",
    desc: "Specify the evidence needed before a task can close.",
    fields: [
      "Review gate",
      "Closing comment",
      "Design review",
      "Verification evidence",
    ],
    old: ["Governance", "Enforcement"],
    optional: true,
  },
  {
    group: "Rules & quality",
    id: "doc-freshness",
    title: "Document freshness",
    desc: "Set the review interval and decide who hears about stale guides.",
    fields: [
      "Check freshness",
      "Maximum age",
      "Alert on stale",
      "Auto-create task",
    ],
    old: ["Governance", "Doc Freshness"],
    optional: false,
  },
  {
    group: "Storage & recovery",
    id: "data",
    title: "Retention & budgets",
    desc: "Separate recent usage, spend limits and archive behavior.",
    fields: [
      "Telemetry collection",
      "Retention period",
      "Budget warning",
      "Archive suggestions after",
    ],
    old: ["Core", "Data"],
    optional: false,
  },
  {
    group: "Storage & recovery",
    id: "maintenance",
    title: "Backups & maintenance",
    desc: "Inspect storage and recovery options before touching workspace data.",
    fields: [
      "SQLite integrity",
      "Backup and restore",
      "Storage used",
      "Logs",
      "Debug bundle",
    ],
    old: ["System", "Maintenance"],
    optional: false,
  },
  {
    group: "Storage & recovery",
    id: "manage",
    title: "Projects & cleanup",
    desc: "Find the lists behind task forms and review the scope of cleanup.",
    fields: ["Task types", "Projects", "Sprints", "Task templates", "Cleanup"],
    old: ["System", "Manage"],
    optional: false,
  },
];
const settingsAliases = {
  "multi-user": "Compare permissions effective policy reviewer approval roles",
  "workspace-capabilities": "Switch workspace",
  board:
    "Use compact cards Due date Checklist progress Activity count Owner Hide the project task list when opening a task Save defaults Reset defaults Open board layout controls",
  tasks: "Task editor settings My work",
  general:
    "Restore a saved mode Settings JSON Saved modes preferences board only Personal highlight color sidebar show help show demo projects use system appearance",
  notifications:
    "Show unread count in the sidebar Inbox Mentions Assignments handoffs and review requests Comments task chat board chat squad chat and other updates muted tasks",
  security:
    "Troubleshooting logs health connections Tailscale offline access change password connection diagnostics last seen position change cursor feed pause resume updates connector Apply cursor Copy position Read from beginning Retry connection Resume after cursor",
  maintenance:
    "System download my copy export import reset preferences recovery backups restore personal backup check",
  manage: "Workspace administration library",
  data: "Workspace data",
  agents: "Automation show agent options on all tasks",
  scheduler:
    "Recurring work Scheduled work Scheduled reports Project update draft Open checklist report Queue monitors pause next action trigger",
};
// Keep role-specific actions out of search when their controls are unavailable.
function settingActions(id) {
  switch (id) {
    case "multi-user":
      if (!tokenManager()) return "";
      return (
        "Add member New invitation Agent name Create token Revoke token" +
        (me === 0 ? " Reset access Remove access" : "")
      );
    case "security":
      if (session.personal) return "Personal board Download my copy";
      return (
        "Check workspace Sign out Forgot your password Member ID Username" +
        (tokenManager() ? " Audit log events" : "") +
        (session.local && me === 0 ? " Check Tailscale" : "")
      );
    case "agents":
      return localProviderOwner() ? "Check Pi" : "";
    case "scheduler":
      return session.personal || tokenManager()
        ? "Add recurring work Add schedule Repeat First run UTC Alert at this many tasks"
        : "";
    case "maintenance":
      return settingsTransfer.canWrite(db.accounts[me])
        ? "Personal settings Export settings Import settings Reset settings"
        : "";
    default:
      return "";
  }
}
function matchingSettings(query = "") {
  const words = query.toLowerCase().trim().split(/\s+/);
  return settingsMap.map(visibleSetting).filter((item) => {
    if (db.boardOnly && item.optional) return false;
    const terms = [
      item.group.replaceAll("&", "and"),
      item.group,
      item.id,
      item.title,
      ...item.old,
      ...item.fields,
      settingsAliases[item.id] || "",
    ]
      .join(" ")
      .toLowerCase();
    // Match actions separately so “Check workspace” cannot combine with
    // the Tailscale help topic to suggest an owner-only control.
    const aliases = item.id === "security" ? ["health check", "open logs and diagnostics"] : [];
    return [terms, settingActions(item.id).toLowerCase(), ...aliases].some((text) =>
      words.every((word) => text.includes(word)),
    );
  });
}
// 6.4 support links point at individual controls. Resolve only within
// the visible section so a link cannot expose hidden settings.
const supportControls = new Map([
  ["general/general-appearance", '[data-a="settingsTab:0"]'],
  ["general/general-product-mode", '[data-change="productMode"]'],
  ["general/general-default-agent", '[name="engine"]'],
  ["maintenance/maintenance-backup", "vk-backups, vk-backup"],
  ["multi-user/multi-user-api-access", '[data-form="issueToken"] input'],
  ["data/data-archive", '[data-a="settingsTab:4"]'],
  ["tasks/task-markdown", '[data-a="directory:board"]'],
]);
function settingsRoute() {
  const [path, params] = location.hash.split("?");
  const selector = supportControls.get(path.slice("#settings/".length));
  if (path.startsWith("#settings/") && selector)
    return { id: path.split("/")[1], selector, q: "" };
  const match = /^#settings(?:\/([a-z-]+))?$/.exec(path);
  if (match)
    return { id: match[1], q: new URLSearchParams(params).get("q") || "" };
}
function settingsURL(id, q) {
  return (
    "#settings" +
    (id ? "/" + id : "") +
    (q ? "?" + new URLSearchParams({ q }) : "")
  );
}
function visitSettings(id, q) {
  history.pushState(null, "", settingsURL(id, q));
  restoreSettings();
}
function restoreSettings() {
  const route = settingsRoute();
  if (!route || screens.length || document.querySelector("dialog[open]")) return;
  go("settings", 8);
  const target = route.selector && $("#setting-results")?.querySelector(route.selector);
  if (!target) return $("#settings-search")?.focus();
  if (target.tabIndex < 0) target.tabIndex = -1;
  target.focus();
}
function settingsResults(q) {
  const results = matchingSettings(q);
  const groups = [...new Set(results.map((x) => x.group))];
  return (
    groups
      .map(
        (group) =>
          `<section><h2>${esc(group)}</h2>${results
            .filter((x) => x.group === group)
            .map((x) =>
              btn("directory:" + x.id, esc(x.title), "ChevronRight", "item"),
            )
            .join("")}</section>`,
      )
      .join("") || '<p role="status">No matching settings</p>'
  );
}
function settingsDirectory() {
  const { id, q } = settingsRoute() || { q: "" };
  const item = matchingSettings().find((x) => x.id === id);
  const header = `<div class="bar">${btn(id ? "directory" : "go:settings", id ? "All settings" : "Personal", "ArrowLeft", "border")}<label class="check"><input type="checkbox" role="switch" data-change="boardOnly" ${db.boardOnly ? "checked" : ""}>Board only</label></div>
 <input type="search" id="settings-search" aria-label="Find settings" placeholder="Find settings" value="${esc(q)}">`;
  const detail = item
    ? `<small>${esc(item.group)} · ${settingsAccess(id)}</small><h2>${["scheduler", "queue-monitors"].includes(id) ? "Recurring work" : esc(item.title)}</h2>${settingsDetail(item.id)}`
    : '<p role="status">Section unavailable. Check Board only or ask your workspace owner about access.</p>';
  return `<div class="stack setting-index">${header}<div id="setting-results" class="${id ? "stack" : "setting-grid"}">${id ? detail : settingsResults(q)}</div></div>`;
}
document.addEventListener("input", ({ target }) => {
  if (target.id !== "settings-search") return;
  const q = target.value;
  const url = settingsURL(null, q);
  if (settingsRoute()?.id) history.pushState(null, "", url);
  else history.replaceState(null, "", url);
  const results = $("#setting-results");
  results.className = "setting-grid";
  results.innerHTML = settingsResults(q);
});
function settingsDetail(id) {
  const tab = (i, name) =>
    btn("settingsTab:" + i, name, "ArrowUpRight", "border");
  const personal = tab(0, "Personal");
  switch (id) {
    case "general":
      return (
        personal + modeControls() + (db.boardOnly ? "" : agentPreference())
      );
    case "notifications":
      return (
        personal +
        notificationPreferences() +
        btn("go:inbox", "Inbox", "Inbox", "border")
      );
    case "multi-user":
      return (
        peoplePage(true) +
        tokenSettings() +
        (tokenManager() || session.personal
          ? ""
          : "<p>Ask the workspace owner for permission to manage members.</p>")
      );
    case "security":
      return `<h2>Troubleshooting</h2>${session.personal ? "" : btn("probe", "Check workspace", "Laptop", "border") + '<p id="probe-status" role="status"></p>'}<vk-diagnostics></vk-diagnostics>${accessSettings()}`;
    case "maintenance":
      return (
        transferControls() +
        "<vk-storage-status></vk-storage-status>" +
        (session.personal ? "<vk-backup></vk-backup>" :
          db.accounts[me].role === "owner" ? "<vk-backups></vk-backups><vk-history></vk-history>" :
          "<p>Only the owner can check server backup and restore history.</p>") +
        "<h3>Workspace data</h3><p>This copy includes tasks and your private conversations. Keep it private.</p>" +
        btn("export", "Download my copy", "FileText", "border") +
        (session.personal
          ? "<p>This partial copy cannot restore a board. Use the personal backup above for recovery.</p>"
          : me !== 0
            ? "<p>Ask your workspace owner for a full backup or restore.</p>"
            : `<p>For a complete backup, ask the host operator to run these commands from the application directory with the workspace data path configured. Restore into a new directory and verify it before switching.</p><code>node workspace.js backup ~/veritas-backup.json</code><code>node workspace.js verify ~/veritas-backup.json</code><code>node workspace.js restore ~/veritas-backup.json ~/veritas-recovered</code>`)
      );
    case "manage":
      return (
        btn("projects", "Projects", "Folder", "border") +
        tab(1, "Task types") +
        btn("go:library", "Library", "BookOpen", "border")
      );
    case "agents":
      if (!localProviderOwner())
        return "<p>Only the signed-in owner on the local host can check Pi or choose a provider.</p>";
      return agentPreference() + "<vk-pi></vk-pi>" + tab(3, "Automation");
    case "board":
      return (
        boardDefaults() +
        (firstActive() >= 0
          ? btn(
              "pr:" + firstActive(),
              "Open board layout controls",
              "ArrowUpRight",
              "border",
            )
          : btn("projects", "Projects", "Folder", "border"))
      );
    case "tasks":
      return (
        btn("directory:board", "Task editor settings", "", "border") +
        "<p>Open a task to manage dependencies, subtasks and time tracking.</p>" +
        btn("go:mine", "My work", "ArrowUpRight", "border")
      );
    case "data":
      return (
        "<p>Restore archived tasks within 30 days. Older tasks without a recorded deadline stay recoverable.</p>" +
        tab(4, "Workspace data")
      );
    case "workspace-capabilities":
      return btn("workspaces", "Switch workspace", "", "border");
    case "scheduler":
    case "queue-monitors":
      return recurringWork(id === "queue-monitors");
    default:
      return '<p class="muted">This feature is unavailable in this version.</p>';
  }
}
async function probeWorkspace() {
  const el = $("#probe-status");
  el.textContent = "Checking…";
  try {
    const result = await api("state");
    el.textContent = result.login
      ? "Sign in again to check this workspace."
      : "Workspace responded. " +
        (live?.readyState === 1
          ? "Live updates connected."
          : "Live updates disconnected.");
  } catch {
    el.textContent =
      "Could not reach the workspace. Check your connection and try again.";
  }
}

function tokenManager() {
  return !session.personal && ["owner", "admin"].includes(db.accounts[me].role);
}
function localProviderOwner() {
  return (
    session.local &&
    !session.personal &&
    me === 0 &&
    db.accounts[me].role === "owner"
  );
}
function canChooseAgent() {
  return session.local && me === 0 && session.engines.length > 0;
}
function settingsAccess(id) {
  if (
    session.personal &&
    ["multi-user", "security", "workspace-capabilities"].includes(id)
  )
    return "View only";
  switch (id) {
    case "general":
    case "board":
    case "notifications":
    case "security":
      return "Can edit";
    case "tasks":
      return "Can edit";
    case "manage":
      return cannotEditBoard() ? "View only" : "Can edit";
    case "multi-user":
      return tokenManager() ? "Can edit" : "View only";
    case "maintenance":
      return settingsTransfer.canWrite(db.accounts[me])
        ? "Can edit personal settings"
        : "View only";
    case "workspace-capabilities":
    case "data":
      return "View only";
    case "scheduler":
    case "queue-monitors":
      return session.personal || tokenManager() ? "Can edit" : "View only";
    case "agents":
      return canChooseAgent()
        ? "Can edit"
        : localProviderOwner()
          ? "View only"
          : "Unavailable";
    default:
      return "Unavailable";
  }
}
function visibleSetting(item) {
  if (item.id === "multi-user" && !tokenManager())
    return { ...item, title: "Members", fields: ["Members"] };
  if (item.id === "general" && (db.boardOnly || !canChooseAgent()))
    return {
      ...item,
      fields: item.fields.filter((x) => x !== "Default agent"),
    };
  return item;
}
function agentPreference() {
  if (!canChooseAgent()) return "";
  return `<form class="stack" data-form="defaultAgent"><label class="field">Default agent<select name="engine"><option value="">Board tools</option>${session.engines.map((x) => `<option ${db.defaultAgent === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></label><p class="muted">Choose Board tools for local help. If you select an agent, sending a message shares the conversation and selected context with that agent. Check your choice before sending.</p><div><button class="border">Save default</button></div></form>`;
}
function tokenSettings() {
  if (!tokenManager()) return "";
  return `<section class="stack sectionhead"><h2>API tokens</h2><p>A token lets one agent work under its own name. You stay responsible for what it does. Revoking a token ends access immediately.</p>
 <form data-form="issueToken" class="wrap"><input class="grow" required aria-label="Agent name" placeholder="Agent name" name="label" maxlength="60" autocomplete="off">
 <select name="project" aria-label="Agent access"><option value="">Board totals only</option>${db.projects.map((name, i) => activeProject(i) ? `<option value="${i}">Work in ${esc(name)}</option>` : "").join("")}</select>
 <fieldset data-agent-scope class="wrap" style="border:0;padding:0;margin:0" hidden disabled><legend class="sr">What this agent can do</legend>${[["read", "Find and read tasks"], ["create", "Create tasks"], ["comment", "Comment"]].map(([value, label]) => `<label class="check"><input type="checkbox" name="permissions" value="${value}" checked>${label}</label>`).join("")}<select name="days" aria-label="Token lasts"><option value="7">7 days</option><option value="30" selected>30 days</option><option value="90">90 days</option></select></fieldset><button class="border">Create token</button></form>
 ${session.agentTokens.map((t) => `<div class="wrap"><span class="grow">${esc(t.label)} · ${t.permissions ? esc((db.projects[t.project] || "Project " + (t.project + 1)) + ": " + t.permissions.join(", ")) : "board totals"} · expires ${esc(new Date(t.expires).toLocaleDateString())}</span>${btn("revokeToken:" + t.id, "Revoke token", "", "border")}</div>`).join("")}
 ${session.agents ? `<h2>Agents</h2><p>Each agent belongs to the person who created it. It stops when you remove it or when that person loses access. Its name stays on past work. Ask an agent for help from a task, under Properties.</p><p>New work can start your agent while <code>vk agent wake</code> runs on your computer. Workers must also be allowed in Board Chat, under Coding work.</p>${session.agents.map((a) => `<div class="wrap" data-agent="${a.id}"><span class="grow">${esc(a.name)}${a.handle ? ` <small>@${esc(a.handle)}</small>` : ""} · ${esc(db.people[a.owner])}<br><small>${a.projects.length ? "Works in " + esc(a.projects.map((p) => db.projects[p] || "Project " + (p + 1)).join(", ")) : "No active token"}${a.wake ? ` · ${wakeStatus(a.wake)}` : ""}</small></span>${a.owner === me || a.wake ? `<select data-wake="${a.id}" aria-label="Let new work start ${esc(a.name)}"><option value="0">Don’t start it</option>${[4, 12, 24].filter(() => a.owner === me).map((n) => `<option value="${n}" ${a.wake?.daily === n ? "selected" : ""}>Up to ${n} starts a day</option>`).join("")}${a.wake && (a.owner !== me || ![4, 12, 24].includes(a.wake.daily)) ? `<option value="${a.wake.daily}" selected>Up to ${a.wake.daily} starts a day</option>` : ""}</select>` : ""}${btn("removeAgent:" + a.id, "Remove agent", "", "danger")}</div>`).join("")}` : ""}</section>`;
}
function wakeStatus({ last }) {
  if (!last) return "not started yet";
  const how = { running: "running now", done: "finished", failed: "failed", timed_out: "ran out of time", stopped: "stopped" };
  return `last start ${esc(new Date(last.at).toLocaleString())}, ${how[last.outcome]}`;
}
document.addEventListener("change", ({ target }) => {
  if (target.matches?.("[data-wake]"))
    return changeSetting("wakeAgent", target, { action: "wake", agent: target.dataset.wake, daily: +target.value });
  if (!target.matches?.('[data-form="issueToken"] [name=project]')) return;
  const scope = target.form.querySelector("[data-agent-scope]");
  scope.hidden = scope.disabled = target.value === "";
});
async function changeSetting(action, control, values) {
  if (saving || queued) return toast("Wait for changes to save.");
  if (action === "defaultAgent" ? !canChooseAgent() : !tokenManager())
    return toast("Ask the workspace owner for access.");
  const button = control.matches("button,select")
    ? control
    : control.querySelector("button");
  button.disabled = true;
  try {
    const result = await api(["removeAgent", "wakeAgent"].includes(action) ? "agents" : action, {
      ...values,
      revision: session.revision,
      version: session.version,
    });
    if (ending || !control.isConnected) return;
    if (action === "issueToken") {
      const dialog = document.createElement("dialog");
      dialog.className = "sync-warning stack compare";
      dialog.setAttribute("aria-labelledby", "token-heading");
      dialog.innerHTML = `<h2 id="token-heading">Save your agent token</h2><p>Copy it now. You won’t see it again. To connect an agent, save it in a private file and follow the agent guide.</p><code style="overflow-wrap:anywhere"></code><button class="primary">Done</button>`;
      dialog.querySelector("code").textContent = result.code;
      dialog.querySelector("button").onclick = () => dialog.close();
      dialog.onclose = () => {
        dialog.replaceChildren();
        dialog.remove();
        if (control.contains(document.activeElement))
          document.activeElement.blur();
        void syncWorkspace();
      };
      document.body.append(dialog);
      openReview(dialog, control.querySelector("button"));
      control.reset();
      return;
    }
    if (control.contains(document.activeElement)) document.activeElement.blur();
    await syncWorkspace();
    if (action === "defaultAgent") draftShelf.discard(control);
    toast({ defaultAgent: "Default saved", removeAgent: "Agent removed", wakeAgent: "Saved" }[action] || "Token revoked");
  } catch (e) {
    if (control.matches("select"))
      control.value = [...control.options].find((o) => o.defaultSelected)?.value ?? "0";
    if (e.status === 409 && control.contains(document.activeElement)) {
      document.activeElement.blur();
      await syncWorkspace();
    }
    if (!ending)
      toast(
        e.status === 403
          ? "Access changed. Ask your workspace owner for access."
          : e.message,
      );
  } finally {
    button.disabled = false;
  }
}

function recurringWork(queue) {
  const canEdit = session.personal || tokenManager();
  const projects = db.projects
    .map((name, i) =>
      activeProject(i)
        ? `<option value="${i}" ${p === i ? "selected" : ""}>${esc(name)}</option>`
        : "",
    )
    .join("");
  const editor =
    canEdit && projects
      ? `<details class="schedule-editor"><summary>Add recurring work</summary>
 <form data-form="recurring" class="stack">
 <div class="schedule-fields">
 <label class="field">Trigger<select name="kind">${Object.entries(
   recurrence.kinds,
 )
   .map(
     ([k, v]) =>
       `<option value="${k}" ${queue && k === "queue" ? "selected" : ""}>${v}</option>`,
   )
   .join("")}</select></label>
 <label class="field">Project<select name="project">${projects}</select></label></div>
 <label class="field">Name<input name="title" placeholder="Weekly review" maxlength="120" required></label>
 <div class="schedule-fields" data-timed ${queue ? "hidden" : ""}>
 <label class="field">Repeat<select name="frequency"><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="hourly">Hourly</option></select></label>
 <label class="field">First run<input type="datetime-local" name="first"></label>
 <label class="field">Time zone<select name="zone"><option>UTC</option>${Intl.supportedValuesOf("timeZone").map(zone=>`<option>${esc(zone)}</option>`).join("")}</select></label>
 <label class="field">Last day<input type="date" name="end"></label>
 <label class="field">Missed runs<select name="missed"><option value="once">Run once when available</option><option value="skip">Skip after one minute</option></select></label>
 ${canChooseAgent() && !db.boardOnly ? `<label class="field" data-task-agent>Task agent<select name="executor"><option value="">Unassigned</option>${session.engines.map(x => `<option>${esc(x)}</option>`).join("")}</select><small>Open the task to start the agent. Scheduling never sends a request.</small></label>` : ""}
 <details class="project-guide" data-report-projects hidden>
 <summary>Include other projects ${I("ChevronDown")}</summary>
 <div class="stack"><p>The draft combines totals and links to tasks across the selected projects. Anyone who can read the draft can see those totals.</p>
 ${db.projects.map((name,i)=>activeProject(i)?'<label class="check"><input type="checkbox" name="include" value="'+i+'" disabled>'+esc(name)+'</label>':"").join("")}</div></details>
 <label class="field" data-report-option hidden>Audience<select name="audience" disabled>${recurrence.reportAudiences.map(label=>"<option>"+esc(label)+"</option>").join("")}</select></label>
 <label class="field" data-report-option hidden>Activity period<select name="days" disabled>${recurrence.reportWindows.map(n=>'<option value="'+n+'" '+(n===7?"selected":"")+'>'+(n===1?"Last 24 hours":"Last "+n+" days")+"</option>").join("")}</select></label>
 <label class="field" data-overlap>Previous task still open<select name="overlap"><option value="allow">Create another task</option><option value="skip">Skip this run</option></select></label>
 <label class="field">Maximum runs<input type="number" name="budget" min="1" max="10000" placeholder="No limit"></label>
 <output class="muted" data-upcoming></output>
 </div>
 <div class="schedule-fields" data-queue ${queue ? "" : "hidden"}>
 <label class="field">Queue<select name="stage">${stages
   .slice(0, 3)
   .map((s, i) => `<option value="${i}">${esc(s)}</option>`)
   .join("")}</select></label>
 <label class="field">Alert at this many tasks<input type="number" name="threshold" min="1" max="999" required value="1"></label>
 </div>
 <p class="muted" data-outcome>${scheduleHelp(queue ? "queue" : "task")}</p>
 <div class="wrap"><button class="primary">Add schedule</button><button type="button" data-a="cancelSchedule">Cancel</button></div>
 </form></details>`
      : "";
  const time = (n, timeZone = "UTC") =>
    esc(
      new Date(n).toLocaleString(undefined, {
        timeZone,
        dateStyle: "medium",
        timeStyle: "short",
      }),
    );
  const rows = (db.recurring || [])
    .map((r) => {
      const queue = r.kind === "queue";
      const trigger = queue
        ? stages[r.stage] + " ≥ " + r.threshold
        : r.frequency +
          " · " +
          esc(r.zone || "UTC") + (r.budget === undefined ? "" : " · Runs left " + r.budget);
      const action = queue
        ? r.triggered
          ? "Waiting for the queue to drop below the threshold"
          : "Post when the threshold is reached"
        : (r.kind === "update" ? "Prepare draft" : r.kind === "task" ? "Create task" : "Post report") +
          " · " +
          time(r.next, r.zone);
      return `<section class="stack sectionhead"><div class="bar"><h2>${esc(r.title)}</h2>${canEdit ? `<label class="check"><input type="checkbox" role="switch" aria-label="Run ${esc(r.title)}" data-change="schedule:${r.id}" ${r.paused ? "" : "checked"}>${r.paused ? "Paused" : "Active"}</label>` : ""}</div>
   <p>${esc([r.project,...(r.include || [])].map(i=>db.projects[i]).join(", "))} · ${recurrence.kinds[r.kind]}${r.kind === "update" ? " · " + esc(r.audience) + " · " + (r.days === 1 ? "Last 24 hours" : "Last " + r.days + " days") : ""}${r.executor ? " · " + esc(r.executor) : ""} · ${trigger}</p>
   <p class="muted">${r.paused ? "No upcoming run" : action}${r.last ? " · Last run " + time(r.last, r.zone) : ""}</p>
   ${r.receipt ? `<p class="muted">${time(r.receipt.due, r.zone)} · ${esc(r.receipt.result)}</p>` : ""}
   ${r.history?.length ? `<details><summary>Earlier results</summary><ol>${r.history.map(row => `<li>${time(row.due, r.zone)} · ${esc(row.result)}</li>`).join("")}</ol></details>` : ""}
   <div class="wrap">${["task", "update"].includes(r.kind) ? (activeProject(r.project) ? btn("pr:" + r.project, "Open board", "ArrowUpRight", "border") : "") : btn("schedulePosts:" + r.project, "Project discussions", "MessageSquare", "border")}
   ${canEdit && r.paused ? btn("removeSchedule:" + r.id, "Remove schedule", "", "danger") : ""}</div></section>`;
    })
    .join("");
  return `<p class="muted">${session.personal ? "Checks run every 15 seconds while this board is visible." : "The host checks every 15 seconds."} Missed runs produce at most one update. ${canEdit ? "Switch off a schedule to pause it." : "Ask an owner or admin to change the schedule."}</p>
 ${editor || (canEdit ? "<p>Choose an active project to schedule work.</p>" : "")}
 ${rows || '<p class="muted">No recurring work yet.</p>'}`;
}
function scheduleHelp(kind, agent) {
  if (kind === "update")
    return "Create a task for you with the current totals and a draft for the selected audience. Everyone on the board can see the draft. Nothing is sent.";
  if (kind === "task" && agent)
    return "Create a task for " + agent + " in To do. Runs skip unavailable agents and projects at their workload limit.";
  if (kind === "checks")
    return "Post task numbers and counts of unfinished checklist items in project discussions. Task titles and checklist text stay out of the report.";
  if (kind === "queue")
    return "Post in project discussions when the queue reaches the threshold. Another alert requires the queue to drop below it first.";
  return (
    (kind === "task"
      ? "Create an unassigned task in To do."
      : "Post a count for each stage in project discussions.") +
    " Leave the first run blank to start on the next check."
  );
}
function previewSchedule(form) {
  if (!form?.matches('[data-form="recurring"]')) return;
  const data=Object.fromEntries(new FormData(form));
  const queue=data.kind==="queue";
  form.querySelector("[data-overlap]").hidden=!["task","update"].includes(data.kind);
  for (const control of form.querySelectorAll("[data-timed] input, [data-timed] select"))
    control.disabled=queue;
  const extras = form.querySelector("[data-report-projects]");
  const choices = extras.querySelectorAll("input");
  extras.hidden = data.kind !== "update" || choices.length < 2;
  for (const control of choices) {
    const destination = control.value === data.project;
    control.closest("label").hidden = destination;
    control.disabled = extras.hidden || destination;
    if (destination) control.checked = false;
  }
  for (const label of form.querySelectorAll("[data-report-option]")) {
    label.hidden = data.kind !== "update";
    label.querySelector("select").disabled = label.hidden;
  }
  if (form.elements.executor) {
    form.querySelector("[data-task-agent]").hidden = data.kind !== "task";
    form.elements.executor.disabled = data.kind !== "task";
  }
  form.querySelector("[data-outcome]").textContent = scheduleHelp(data.kind, form.elements.executor?.value);
  if (queue) return;
  const times=recurrence.upcoming({...recurrence.options(data),frequency:data.frequency});
  form.querySelector("[data-upcoming]").textContent=times.length ? "Next runs · "+times.join(" · ") : "Check the first run, last day and run limit.";
}
document.addEventListener("input", ({target})=>previewSchedule(target.form));
document.addEventListener("toggle", ({target})=>{
  if(target.matches?.(".schedule-editor[open]"))previewSchedule(target.querySelector("form"));
},true);
document.addEventListener("change", ({ target }) => {
  if (!target.matches('[data-form="recurring"] [name="kind"]')) return;
  const form = target.form;
  const queue = target.value === "queue";
  form.querySelector("[data-timed]").hidden = queue;
  form.querySelector("[data-queue]").hidden = !queue;
  form.elements.threshold.disabled = !queue;
  previewSchedule(form);

});
async function changeSchedule(command, control) {
  if (control.matches("input")) control.checked = !control.checked;
  if (saving || queued || failed)
    return toast("Wait for your changes to save.");
  const button = control.matches("form")
    ? control.querySelector("button")
    : control;
  if (button.disabled) return;
  button.disabled = true;
  try {
    await api("recurring", { ...command, revision: session.revision });
    if (command.action === "add") draftShelf.discard(control);
    if (!control.isConnected) return;
    app.querySelector(".schedule-editor")?.removeAttribute("open");
    document.activeElement.blur();
    await syncWorkspace({ savedControl: control });
    if (command.id)
      app
        .querySelector(
          '[data-change="schedule:' + CSS.escape(command.id) + '"]',
        )
        ?.focus();
    toast(
      command.action === "add"
        ? "Schedule added"
        : command.action === "remove"
          ? "Schedule removed"
          : command.action === "pause"
            ? "Schedule paused"
            : "Schedule resumed",
    );
  } catch (e) {
    if (e.status === 409) {
      app.querySelector(".schedule-editor")?.removeAttribute("open");
      document.activeElement.blur();
      await syncWorkspace();
      return toast("The board changed. Check recurring work and try again.");
    }
    toast(e.message);
  } finally {
    button.disabled = false;
  }
}

customElements.define(
  "vk-pi",
  class extends HTMLElement {
    connectedCallback() {
      if (session.piReview) {
        this.innerHTML = `<section class="stack"><h3>Pi helper · Local review</h3>
          <p>Open a task and choose Pi · ${esc(session.piReview)} in Ask AI. Review the message before sending it to the local model.</p>
          <p>Pi can read the configured checkout. Tools and checkout writes are disabled. To change models, update VERITAS_PI_REVIEW on the host and restart it.</p></section>`;
        return;
      }
      this.innerHTML = `<section class="stack"><h3>Pi helper · Disabled</h3>
  <p>Check the local installation in a temporary folder. The check skips your login, project files, extensions and tools. It sends no prompt.</p>
  <div><button class="border" type="button">Check Pi</button></div>
  <div role="status"></div></section>`;
      const button = this.querySelector("button"),
        status = this.querySelector("[role=status]");
      button.onclick = async () => {
        button.disabled = true;
        status.textContent = "Checking Pi…";
        try {
          const report = await api("pi/check", {});
          if (!this.isConnected || ending) return;
          const protocol = {
            compatible: "Compatible",
            incompatible: "Incompatible response",
            unsupported: "Unsupported version",
            timeout: "Timed out",
            unchecked: "Not checked",
          };
          const policy = {
            "probe-only": "Offline checks only",
            changed:
              "Installation changed. Restart the host after reviewing the change.",
            disabled: "Disabled",
          };
          const model = {
            missing: "No model in the temporary profile",
            available: report.selection?.join(" / ") + " · Login unverified",
            unchecked: "Not checked",
          };
          const next =
            report.executable !== "found"
              ? "Ask the host operator to check the Pi installation and VERITAS_PI_CLI path."
              : report.policy === "changed"
                ? ""
                : report.protocol !== "compatible"
                  ? "Check the host runtime and Pi version. The offline check supports 1.8.0, 1.10.0 and 1.12.0."
                  : report.model === "missing"
                    ? "Run /model in your usual Pi session to check your selection. This temporary profile cannot see your login."
                    : "Use your current provider for tasks. This check leaves your default unchanged.";
          status.innerHTML = `<dl class="reports-guide">${[
            [
              "Executable",
              {
                found: "Found",
                missing: "Pi not installed",
                invalid: "Invalid installation",
              }[report.executable],
            ],
            ["Version", report.version || "Not checked"],
            ["RPC", protocol[report.protocol]],
            ["Model", model[report.model]],
            ["Policy", policy[report.policy]],
          ]
            .map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`)
            .join("")}</dl>${next ? `<p>${esc(next)}</p>` : ""}`;
        } catch {
          status.textContent = "Couldn’t check Pi. Try again in a minute.";
        } finally {
          button.disabled = false;
        }
      };
    }
  },
);

// Preserve the saved identifiers independently of workspace roles and provider access.
const productModes = {
  "board-only": [
    "Board only",
    "Library and Reports move to More. The Run and Git tabs and automation settings are hidden.",
  ],
  "agent-ready": [
    "Agent ready",
    "Show run options on tasks. Connecting a provider is a separate step.",
  ],
  "solo-coding": [
    "Solo coding",
    "Show run options on tasks and keep the bug fix template close at hand.",
    "go:library",
    "Task templates",
  ],
  "pm-orchestration": [
    "PM orchestration",
    "Review progress across projects.",
    "go:reports",
    "Project reports",
  ],
  "qa-review": [
    "QA review",
    "Check work waiting for review.",
    "go:inbox",
    "Inbox",
  ],
  research: [
    "Research",
    "Organize repeatable procedures and reference material.",
    "go:library",
    "Library",
  ],
  operations: [
    "Operations",
    "Review recurring work and upcoming runs.",
    "directory:scheduler",
    "Recurring work",
  ],
  advanced: [
    "Advanced / Operator",
    "Review connections and workspace health.",
    "directory:security",
    "Diagnostics",
  ],
  custom: ["Custom", "Keep your individual tool preferences."],
};
function modeControls() {
  const current = db.boardOnly ? "board-only" : db.productMode?.selectedMode;
  const [, hint, action, label] = productModes[current] || [];
  return `<label class="field">Product mode<select data-change="productMode">
  ${current ? "" : '<option disabled selected value="">Choose a preset</option>'}
  ${Object.entries(productModes)
    .map(
      ([id, [name]]) =>
        `<option value="${id}" ${current === id ? "selected" : ""}>${name}</option>`,
    )
    .join("")}</select></label>
  ${hint ? `<p class="muted">${hint}</p>` : ""}
  ${action ? btn(action, label, "ArrowUpRight", "border") : ""}
  <details class="mode-restore"><summary>Restore a saved mode</summary>
  <p class="muted">Restore the mode and dismissed hints from a settings file. Tasks and access stay the same.</p>
  <label class="field">Settings JSON (up to 2 MB)<input type="file" accept=".json" data-change="restoreMode"></label></details>`;
}
function chooseProductMode(selectedMode, imported) {
  if (selectedMode && !Object.hasOwn(productModes, selectedMode)) return;
  if (selectedMode === "board-only" && !db.boardOnly)
    db.previousMode = db.productMode?.selectedMode;
  db.boardOnly = selectedMode === "board-only";
  if (!db.boardOnly) delete db.previousMode;
  if (selectedMode)
    db.productMode = imported || {
      selectedMode,
      dismissedHints: db.productMode?.dismissedHints || [],
      lastSelectedAt: new Date().toISOString(),
    };
  else delete db.productMode;
  commit(imported ? "Saved mode restored" : undefined);
}
async function restoreProductMode(input) {
  const file = input.files[0];
  if (!file) return;
  input.value = "";
  try {
    if (file.size > 2 * 1024 * 1024) throw Error();
    const data = JSON.parse(await file.text());
    if (!input.isConnected) return;
    const {
      selectedMode,
      dismissedHints = [],
      lastSelectedAt,
    } = data.productMode ??
    data.settings?.productMode ??
    data.content?.productMode ??
    data;
    if (
      typeof selectedMode !== "string" ||
      !Object.hasOwn(productModes, selectedMode) ||
      !Array.isArray(dismissedHints) ||
      dismissedHints.length > 256 ||
      dismissedHints.some((x) => typeof x !== "string" || x.length > 256) ||
      (lastSelectedAt !== undefined &&
        (typeof lastSelectedAt !== "string" || lastSelectedAt.length > 64))
    )
      throw Error();
    const current = db.boardOnly ? "board-only" : db.productMode?.selectedMode;
    reviewSettings(
      "Restore saved mode",
      [
        [
          "Mode",
          productModes[current]?.[0] || "Default",
          productModes[selectedMode][0],
        ],
        [
          "Dismissed hints",
          String(db.productMode?.dismissedHints.length || 0),
          String(dismissedHints.length),
        ],
      ],
      "Restore mode",
      () =>
        chooseProductMode(selectedMode, {
          selectedMode,
          dismissedHints,
          lastSelectedAt,
        }),
    );
  } catch {
    toast(
      "Choose a settings JSON file with a valid product mode (up to 2 MB).",
    );
  }
}

function boardDefaults() {
  const pref = db.boardDefaults || {};
  const toggle = (name, label, on = true) =>
    `<label class="check"><input type="checkbox" role="switch" name="${name}" ${(pref[name] ?? on) ? "checked" : ""}>${label}</label>`;
  return `<form class="stack" data-form="boardDefaults">
 <p>Only you see these settings. A view or density saved for a project takes priority. Editing a project’s default view changes it for the team.</p>
 <label class="field">Default view<select name="layout">${[
   ["project", "Use project default"],
   ["cards", "Board"],
   ["list", "List"],
 ]
   .map(
     ([key, name]) =>
       `<option value="${key}" ${key === pref.layout ? "selected" : ""}>${name}</option>`,
   )
   .join("")}</select></label>
 ${toggle("compact", "Use compact cards", false)}
 <h3>Card fields</h3>${toggle("due", "Due date")}${toggle("checks", "Checklist progress")}${toggle("activity", "Activity count")}${toggle("owner", "Owner")}
 <h3>Task editor</h3>${toggle("expanded", "Hide the project task list when opening a task", false)}
 <div class="wrap"><button class="primary">Save defaults</button><button type="reset" class="border">Cancel</button><button value="reset">Reset defaults</button></div></form>`;
}

function transferControls() {
  if (!settingsTransfer.canWrite(db.accounts[me])) return "";
  return `<section class="stack transfer"><h3>Personal settings</h3>
  <p>Move appearance, sidebar choices and board defaults between accounts. Export first to keep a copy you can import later.</p>
  <div class="wrap">${btn("exportSettings", "Export settings", "FileText", "border")}${btn("resetSettings", "Reset settings", "", "border")}</div>
  <label class="field">Import settings<input type="file" data-change="importSettings" accept=".json,application/json"></label>
  <small>Veritas settings JSON, up to 16 KB. You’ll review changes before saving.</small>
  <p role="alert"></p></section>`;
}
function settingsDifferences(next) {
  const current = settingsTransfer.snapshot(db).settings;
  const rows = [];
  function compare(label, a, b, display = (v) => (v ? "On" : "Off")) {
    if (a !== b) rows.push([label, display(a), display(b)]);
  }
  compare("Follow system appearance", current.systemTheme, next.systemTheme);
  compare("Manual appearance", current.dark, next.dark, (v) =>
    v ? "Dark" : "Light",
  );
  compare(
    "Highlight",
    current.highlight,
    next.highlight,
    (v) => highlights[v][0],
  );
  compare("Unread count", current.notify, next.notify);
  compare("Demo projects", !current.hideDemos, !next.hideDemos);
  compare("Help", !current.hideHelp, !next.hideHelp);
  const a = current.boardDefaults,
    b = next.boardDefaults;
  compare(
    "Default view",
    a.layout,
    b.layout,
    (v) => ({ project: "Project default", cards: "Board", list: "List" })[v],
  );
  for (const [key, label] of Object.entries({
    compact: "Compact cards",
    expanded: "Hide task list",
    due: "Due date",
    owner: "Owner on cards",
    checks: "Checklist progress",
    activity: "Activity count",
  }))
    compare(label, a[key], b[key]);
  return rows;
}
function reviewSettings(title, rows, label, apply) {
  const dialog = document.createElement("dialog");
  dialog.className = "stack sync-warning compare";
  dialog.setAttribute("aria-labelledby", "transfer-title");
  dialog.innerHTML = `<h2 id="transfer-title">${esc(title)}</h2>
    <p>Only your preferences change. Tasks, history, restore points and sign-in details stay the same.</p>
    <dl class="setting-changes">${rows.map(([name, a, b]) => `<div><dt>${esc(name)}</dt><dd>${esc(a)} → <strong>${esc(b)}</strong></dd></div>`).join("")}</dl>
    <p role="alert"></p><div class="wrap"><button class="primary">${esc(label)}</button><button autofocus>Cancel</button></div>`;
  const [confirm, cancel] = dialog.querySelectorAll("button");
  dialog.onclose = () => dialog.remove();
  cancel.onclick = () => dialog.close();
  dialog.oncancel = (e) => {
    if (confirm.disabled) e.preventDefault();
  };
  confirm.onclick = async () => {
    cancel.disabled = confirm.disabled = true;
    dialog.querySelector("[role=alert]").textContent = "";
    try {
      await apply(dialog);
      dialog.close();
    } catch (error) {
      dialog.querySelector("[role=alert]").textContent = error.message;
      cancel.disabled = confirm.disabled = false;
      cancel.focus();
    }
  };
  document.body.append(dialog);
  openReview(dialog);
}
async function previewSettings(operation, input) {
  const section = document.querySelector(".transfer");
  if (!section) return;
  const alert = section.querySelector("[role=alert]");
  alert.textContent = "";
  const account = db.accounts[me];
  const request = {
    operation,
    actor: account.id,
    role: account.role,
    version: session.version,
    revision: session.revision,
  };
  try {
    let next;
    if (operation === "import") {
      const file = input.files[0];
      if (!file) return;
      input.value = "";
      if (file.size > 16384) throw Error("Choose a settings file up to 16 KB.");
      request.file = JSON.parse(await file.text());
      next = settingsTransfer.validate(request.file);
    } else next = settingsTransfer.snapshot().settings;
    const state = await api("state");
    if (!section.isConnected || document.querySelector("dialog[open]")) return;
    const current = state.accounts?.[state.slot];
    if (
      !settingsTransfer.canWrite(current) ||
      current.id !== account.id ||
      current.role !== account.role ||
      state.workspace !== session.workspace
    )
      return settingsAccessChanged();
    if (
      saving ||
      queued ||
      state.version !== request.version ||
      (session.personal && state.revision !== request.revision)
    )
      throw Error("Preferences changed. Refresh Settings and try again.");
    const rows = settingsDifferences(next);
    if (!rows.length) return toast("Your settings already match.");
    const label = operation === "reset" ? "Reset settings" : "Import settings";
    reviewSettings(label, rows, label, async (dialog) => {
      const { settings, ...updated } = await api("transfer-settings", {
        ...request,
        confirmed: true,
      });
      Object.assign(session, updated);
      Object.assign(db, settings);
      acknowledged.set(session, structuredClone(db));
      render();
      toast(
        operation === "reset"
          ? "Personal settings reset."
          : "Personal settings imported.",
      );
      dialog.addEventListener(
        "close",
        () => document.querySelector("[data-a=exportSettings]")?.focus(),
        { once: true },
      );
    });
  } catch (error) {
    alert.textContent =
      error instanceof SyntaxError
        ? "Choose a valid JSON settings file."
        : error.message;
  }
}

function profilePicture(slot) {
  const photo = slot === me ? db.avatar : session.photos?.[slot];
  if (
    typeof photo === "string" &&
    photo.length <= 49152 &&
    /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(photo)
  )
    return `<img alt="" src="${photo}">`;
  return esc(
    db.people[slot]
      .trim()
      .split(/\s+/)
      .map((word) => word[0])
      .join("")
      .slice(0, 2),
  );
}

function profileControls() {
  return `<div class="profile-settings">
    ${av(me)}
    <div class="stack">
      <form class="row" data-form="name">
        <label class="field grow">Display name<input name="title" value="${esc(db.people[me])}" placeholder="Your name" required maxlength="100"></label>
        <button class="border">Save</button>
      </form>
      <div class="wrap">
        <input type="file" hidden id="profile-file" accept="image/jpeg,image/png,image/webp" aria-label="Avatar photo">
        <button type="button" class="border" id="choose-photo">${db.avatar ? "Change photo" : "Add photo"}</button>
        ${db.avatar ? '<button type="button" id="remove-photo">Remove photo</button>' : ""}
        <small>JPG, PNG or WebP · Up to 5 MB${session.personal ? "" : " · Visible to workspace members"}</small>
      </div>
    </div>
  </div>
  ${macAgent() ? `<h2 class="sectionhead">OpenAI</h2><div class="wrap">
    ${btn("cloudKey:configure", "Set or replace API key", "", "border")}
    ${btn("cloudKey:disconnect", "Disconnect and forget key")}
    <small>Only used for OpenAI chat. Provider charges may apply. Not checked with a live account in 7.0.</small>
  </div>
  <h2 class="sectionhead">Pi task reviews</h2>
  <div class="stack">
    <small>The optional veritas-pi action runs on your Mac. Pi can read its dedicated checkout. Tools and checkout writes are disabled.</small>
    <div>${btn("checkPersonalPi", "Check Pi", "", "border")}</div>
    <small role="status" id="pi-result">${personalPiModel ? "Available in task chat · " + esc(personalPiModel) : "Install the action, then check Pi to enable it for this session."}</small>
  </div>` : ""}`;
}
function applyPhoto(value) {
  const draft = $('.profile-settings input[name="title"]').value;
  db.avatar = value;
  commit();
  $('.profile-settings input[name="title"]').value = draft;
  $("#choose-photo").focus({ preventScroll: true });
}
document.addEventListener("click", (event) => {
  if (event.target.id === "choose-photo") $("#profile-file").click();
  if (event.target.id === "remove-photo") applyPhoto(null);
});
document.addEventListener("change", async (event) => {
  const input = event.target;
  if (input.id !== "profile-file") return;
  const file = input.files[0];
  input.value = "";
  if (!file) return;
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 5 * 1024 * 1024
  )
    return toast("Choose a JPG, PNG or WebP up to 5 MB.");
  const board = db;
  input.disabled = true;
  let image, photo;
  try {
    image = await createImageBitmap(file);
    const side = Math.min(image.width, image.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 160;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 160, 160);
    ctx.drawImage(
      image,
      (image.width - side) / 2,
      (image.height - side) / 2,
      side,
      side,
      0,
      0,
      160,
      160,
    );
    photo = canvas.toDataURL("image/jpeg", 0.85);
    if (photo.length > 49152) throw Error();
  } catch {
    if (input.isConnected)
      toast("Couldn’t read this photo. Try another image.");
    return;
  } finally {
    image?.close();
    input.disabled = false;
  }
  if (input.isConnected && db === board) applyPhoto(photo);
});

customElements.define(
  "vk-backup",
  class extends HTMLElement {
    connectedCallback() {
      if (!browserBoard) return;
      this.innerHTML = `<section class="stack"><h3>Personal backup</h3>
 <p>Save your board, linked recordings, files, Library, conversations, settings and task history. Keep this unencrypted file private. It can include a task draft even if you never chose Create task. Save other edits before downloading.</p>
 <div><button type="button" class="border">Download personal backup</button></div>
 <label class="field">Check a backup<input type="file" accept=".json,.vkbackup"></label>
 <p role="status"></p><div><button class="primary" type="button" hidden>Restore on this fresh board</button></div></section>`;
      const [download, restore] = this.querySelectorAll("button"),
        input = this.querySelector("input"),
        note = this.querySelector("[role=status]");
      let plan;
      const run = async (action) => {
        input.disabled = download.disabled = restore.disabled = true;
        note.textContent = "Checking saved data…";
        try {
          await savingDone;
          if (saving || queued || failed || !this.isConnected)
            throw Error("Finish saving changes first.");
          await action();
        } catch (e) {
          note.textContent = e.message + " RESTORE-01 · " + recoveryTopic("RESTORE-01")[2];
          note.insertAdjacentHTML("beforeend", " " + helpCodeLink("RESTORE-01"));
          restore.hidden = true;
        } finally {
          input.disabled = download.disabled = restore.disabled = false;
        }
      };
      download.onclick = () =>
        run(async () => {
          restore.hidden = true;
          input.value = "";
          const file = await browserBoard.backup(session);
          const name = "VERITAS-personal-" + file.created.slice(0, 10);
          if (file.blob) downloadBlob(file.blob, name + ".vkbackup");
          else downloadJSON(file, name + ".json", 0);
          boardSafety.saved();
          note.textContent =
            "Download requested. Choose the saved file under Check a backup to verify it.";
        });
      input.onchange = () =>
        run(async () => {
          restore.hidden = true;
          plan = null;
          plan = await browserBoard.preview(input.files[0], session);
          if (plan.sourceWorkspace === session.workspace)
            this.parentElement.querySelector("vk-storage-status")?.checked(plan.created);
          const count = (n, one, many = one + "s") =>
            n + " " + (n === 1 ? one : many);
          note.textContent = [
            "Backup checked",
            new Date(plan.created).toLocaleString(),
            count(plan.projects, "project"),
            count(plan.tasks, "task"),
            count(plan.changes, "history entry", "history entries"),
            count(plan.recordings, "recording"),
          ].join(" · ") + ". ";
          if (session.revision !== 1 || session.restoredAt)
            note.textContent += window.veritasBuild
              ? "This board already has saved data. Restore the backup on a fresh personal board."
              : "Use a new browser profile to restore the backup on a fresh personal board.";
          else {
            note.textContent +=
              "Restore only a file you trust. This replaces the starter board and reloads the app.";
            restore.hidden = false;
          }
        });
      restore.onclick = () =>
        run(async () => {
          await plan.restore();
          leaveSession();
        });
    }
  },
);

customElements.define("vk-storage-status", class extends HTMLElement {
  connectedCallback() {
    this.innerHTML = '<section class="stack"><h3>Storage and recovery</h3><div class="stack" data-safety></div><p data-size></p><p data-copy></p><p data-restore></p></section>';
    const size = this.querySelector("[data-size]");
    const report = (label, used, limit) => {
      const warning = used >= limit * 0.8;
      const line = document.createElement("span");
      if (warning) line.setAttribute("role", "alert");
      line.textContent = (warning ? "Close to the limit. Back up before adding files. " : "") +
        label + " · " + Math.ceil(100 * used / limit) + "% of " +
        (limit / 1048576).toFixed(1) + " MiB. ";
      size.append(line);
    };
    if (!session.personal) {
      const data = { workspace: session.workspace, revision: session.revision,
        version: session.version, mutation: crypto.randomUUID(), name: db.people[me], data: db };
      report("Estimated save size", new Blob([JSON.stringify(data)]).size, session.saveBytes ?? 8388608);
      return;
    }
    this.safety();
    this.key = "vk.checkedBackup." + session.workspace;
    this.checked();
    this.querySelector("[data-restore]").textContent = session.restoredAt
      ? "Restored on " + new Date(session.restoredAt).toLocaleString()
      : "No restore recorded in this profile.";
    browserBoard.estimatedBackupBytes(session).then(bytes => {
      report("Estimated personal backup", bytes, 128 * 1048576);
    }).catch(e => size.append(e.message + " "));
    const unknown = () => size.append("Browser storage estimate unavailable.");
    if (!navigator.storage?.estimate) return unknown();
    navigator.storage.estimate().then(({usage, quota}) => {
      if (quota && Number.isFinite(usage)) report("Estimated site storage", usage, quota);
      else unknown();
    }).catch(unknown);
  }
  // Where the board is, whether the browser agreed to keep it, and the last copy.
  async safety() {
    const box = this.querySelector("[data-safety]");
    const { saved } = boardSafety.read();
    box.innerHTML = `<p>${boardSafety.place()}</p><p data-saved>${saved
      ? "Last backup downloaded " + esc(new Date(saved).toLocaleString())
      : "No backup downloaded from this device yet."}</p><p role="status" data-kept></p>`;
    const kept = box.querySelector("[data-kept]");
    if (boardSafety.inMacApp()) return kept.remove();
    const state = await boardSafety.isProtected();
    if (!kept.isConnected) return;
    if (state) return (kept.textContent = "Storage protected. This browser won’t clear the board to free up space.");
    kept.textContent = "Storage not protected. This browser may clear the board when space runs low. ";
    if (!navigator.storage?.persist) return;
    const ask = document.createElement("button");
    ask.type = "button";
    ask.className = "border";
    ask.textContent = "Ask browser to protect it";
    ask.onclick = async () => {
      ask.disabled = true;
      if (await boardSafety.protect()) return this.safety();
      kept.textContent = "Your browser declined. You can keep working. Bookmark this board, and download a backup often.";
    };
    kept.append(ask);
  }
  checked(created) {
    try {
      if (created) localStorage.setItem(this.key, created);
      else created = localStorage.getItem(this.key);
    } catch {}
    this.querySelector("[data-copy]").textContent = created
      ? "Last checked backup for this board was created " + new Date(created).toLocaleString()
      : "No checked backup recorded for this board. Select a saved file below to verify it.";
  }
});

async function checkPersonalPi() {
  const result = document.getElementById("pi-result");
  const button = document.querySelector('[data-a="checkPersonalPi"]');
  if (!result || !button || button.disabled || !macAgent()) return;
  button.disabled = true;
  result.textContent = "Checking Pi…";
  try {
    const model = await cloudControl("checkPi");
    if (!result.isConnected || typeof model !== "string" || !model) return;
    personalPiModel = model;
    result.textContent = "Available in task chat · " + model;
  } catch (error) {
    personalPiModel = "";
    result.textContent = error.message || "Install the veritas-pi action and check again.";
  } finally {
    button.disabled = false;
  }
}
