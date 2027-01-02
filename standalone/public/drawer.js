// The section aliases are a link contract, independent of the displayed labels.
const taskSections = {
  plan: "Plan",
  details: "Plan",
  progress: "Plan",
  observations: "Plan",
  dependencies: "Plan",
  overview: "Overview",
  work: "Overview",
  changes: "Results",
  attachments: "Results",
  results: "Results",
  "work-products": "Results",
  review: "Results",
  verification: "Results",
  evidence: "Results",
  history: "History",
  timeline: "History",
  edits: "History",
  metrics: "History",
  run: "Run",
  workflow: "Run",
  access: "Run",
  agent: "Run",
  git: "Git",
  handoff: "Handoff",
  goals: "Goals",
  chat: "Chat",
};
let taskSection = "Plan",
  drawerExpanded = false,
  taskOrigin = null;
const commentDrafts = new Map();
function orderedTasks() {
  if (origin !== "project" || ![0, 1, 2, 3].includes(view)) return [];
  const tasks = db.tasks.filter(
    (t) =>
      t.p === p &&
      matchesTaskFilter(t) &&
      t.bin === ["", "", "backlog", "archive"][view] &&
      (!(filter > 0) || t.owner === filter - 1),
  );
  if (view === 1) return listOrder(tasks);
  if (view !== 0) return tasks;
  const chosen = projectPrefs().stage ?? -1;
  const single = chosen >= 0 && taskOrigin?.stage === chosen;
  return tasks
    .filter((t) => !single || t.s === chosen)
    .sort((a, b) => a.s - b.s);
}
function drawerContext() {
  if (drawerExpanded || origin !== "project") return "";
  const rows = orderedTasks();
  if (!rows.length) return "";
  return `<nav class="task-context" aria-label="Tasks in view"><h2>${esc(db.projects[p])}</h2>${rows.map((t) => `<button type="button" data-a="neighbor:${t.id}" ${t.id === id ? 'aria-current="page"' : ""}><small>VK-${t.id} · ${esc(stages[t.s])}</small><span>${esc(t.title)}</span></button>`).join("")}</nav>`;
}
function drawerNav() {
  const groups = ["Plan", "Chat", "Results", "History"];
  const extra = db.boardOnly
    ? ["Overview", "Handoff"]
    : ["Overview", "Run", "Handoff", "Git"];
  extra.push("Goals");
  if (task().procedure) extra.unshift("Workflow");
  const secondary = !groups.includes(taskSection);
  return `<div class="task-tools"><nav class="wrap" aria-label="Task sections">${groups.map((name) => `<button type="button" data-a="section:${name}" ${name === taskSection ? 'aria-current="page"' : ""}>${name === "Chat" ? (browserBoard ? "Ask AI" : "Task chat") : name}</button>`).join("")}
 <button type="button" data-a="taskSections" aria-expanded="false" ${secondary ? 'aria-current="page"' : ""}>More ${I("ChevronDown")}</button></nav>
 ${origin === "project" ? ib("expandTask", drawerExpanded ? "Show task list" : "Expand task", drawerExpanded ? "PanelLeft" : "PanelLeftClose") : ""}</div>
 <div class="wrap task-extra" hidden>${extra.map((name) => btn("section:" + name, name)).join("")}</div>`;
}
function taskStep(t) {
  const status = teamStatus(t);
  if (status) return status;
  return (
    (t.s !== 3 && t.block
      ? "Blocked · "
      : t.s !== 3 && done(t) < t.checks.length
        ? "Next · "
        : "") + nextAction(t)
  );
}
function drawerSummary(t) {
  const blocked = t.s !== 3 && t.block;
  // The type is already visible above the title. Only repeat actionable detail.
  if (!blocked && !t.checks.length && t.s !== 3 && !teamStatus(t) && !dueLabel(t) && !workflow.stop(t))
    return taskResponsibilities(t, "drawer");
  return `<div class="wrap task-summary"><span class="grow ${blocked ? "danger" : "muted"}">${esc(taskStep(t))}</span>${workflow.stop(t) ? (taskSection === "Workflow" ? "" : btn("section:Workflow", "Workflow", "", "border")) : blocked ? btn("unblock", "Resolve", "Check", cannotEditBoard() ? "border" : "primary") : ""}${dueLabel(t)}</div>${taskResponsibilities(t, "drawer")}`;
}
// What this person can do next, directly under the title. One main action per state.
function nextActions(t) {
  if (t.bin || workflow.stop(t)) return "";
  // Resolve is the main action while a task is blocked.
  const blocked = t.s !== 3 && t.block;
  const bar = (...items) => `<div class="wrap next-actions" role="group" aria-label="Next step">${items.join("")}</div>`;
  const note = (text) => `<small class="muted">${esc(text)}</small>`;
  const left = t.checks.length - done(t);
  const pending = left ? note(`Finish ${left} ${left === 1 ? "check" : "checks"} before this task can be completed.`) : "";
  if (t.s === 2) {
    if (!accessPolicy.assignedReviewer(t, me, db.accounts))
      return assignments.eligible(db.accounts[t.reviewer], "reviewer") ? "" : bar(note("Assign an eligible reviewer"));
    return bar(
      blocked ? "" : btn("approve", "Approve and complete", "Check", "primary"),
      btn("revise", "Request changes", "", "border"),
      taskSection === "Results" ? "" : btn("section:Results", "See work product"),
      pending,
    );
  }
  if (cannotEditBoard()) return bar(note("Your role can read this task. Ask its owner to move it forward."));
  if (t.s === 3) return bar(btn("reopen", "Reopen task", "RotateCcw", "border"));
  const review = (style) => btn("review", "Send to review", "ArrowUpRight", style);
  const complete = (style) => btn("complete", "Complete", "Check", style);
  const reviewed = t.reviewer >= 0;
  if (blocked) return bar(review("border"));
  if (!t.s) return bar(btn("begin", "Start", "", "primary"), reviewed ? "" : complete("border"), review("border"), pending);
  return bar(reviewed ? review("primary") : complete("primary"), reviewed ? "" : review("border"), pending);
}
function switchSection(name) {
  if (db.boardOnly && (name === "Run" || name === "Git")) {
    switchSection("Overview");
    return toast(name + " is hidden in Board only. Change your mode in Settings to open it.");
  }
  if (name === "Chat") {
    if (!taskLinks.visibleTask(db, task()))
      return toast("Restore this task to start a chat.");
    const trigger = document.activeElement;
    openChat(!browserBoard);
    if (trigger?.closest(".task-tools")) chatTrigger = trigger;
    return;
  }
  taskSection = name;
  render();
  app.querySelector(".task-tools [aria-current]")?.focus();
  scrollTo(0, 0);
}
document.addEventListener("keydown", (event) => {
  const nav = event.target.closest(".task-tools nav,.task-extra");
  if (!nav || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
    return;
  event.preventDefault();
  const items = Array.from(nav.querySelectorAll("button"));
  const index = items.indexOf(event.target);
  const offset = event.key === "ArrowRight" ? 1 : -1;
  items[
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : (index + offset + items.length) % items.length
  ].focus();
});
// While Chat is open the task list and properties fold away, so the task stays
// readable. Styles hide them. Nothing is drawn again, so open forms keep their text.
const listFolds = matchMedia("(1251px <= width < 1900px)");
let listShown = false;
function syncTaskPanels() {
  const folded = chatOpen && listFolds.matches;
  document.body.classList.toggle("list-shown", folded && listShown);
  const button = app.querySelector("[data-a=expandTask]");
  if (!button) return;
  const hidden = drawerExpanded || (folded && !listShown);
  const label = hidden ? "Show task list" : folded ? "Hide task list" : "Expand task";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = I(hidden ? "PanelLeft" : "PanelLeftClose");
}
listFolds.addEventListener("change", syncTaskPanels);
function drawerAction(a, b, t) {
  switch (a) {
    case "neighbor":
      listShown = false;
      if (orderedTasks().some((row) => row.id === +b)) openTask(+b);
      return;
    case "expandTask":
      if (chatOpen && listFolds.matches) {
        listShown = !listShown;
        if (listShown && drawerExpanded) {
          drawerExpanded = false;
          render();
        }
        syncTaskPanels();
        if (listShown) return app.querySelector(".task-context [aria-current]")?.focus();
      } else {
        drawerExpanded = !drawerExpanded;
        render();
      }
      app.querySelector("[data-a=expandTask]")?.focus();
      return;
    case "taskSections": {
      const panel = app.querySelector(".task-extra");
      panel.hidden = !panel.hidden;
      const trigger = app.querySelector("[data-a=taskSections]");
      trigger.setAttribute("aria-expanded", String(!panel.hidden));
      (panel.hidden ? trigger : panel.querySelector("button")).focus();
      return;
    }
    case "section":
      return switchSection(b);
    case "editCheck": {
      if (!t.checks[b]) return;
      const current = t.checks[b][2];
      const routes =
        session.local && me === 0 && !db.boardOnly ? session.engines : [];
      const options = assignments
        .helperChoices(db, t, db.accounts, routes)
        .filter((c) => c.agent && !c.limits.length)
        .map((c) => c.key);
      if (current && !options.includes(current)) options.push(current);

      const position = t.checks.length > 1
        ? field("Position", select("checkPosition", t.checks.map((_, i) => String(i + 1)), +b, "Position"))
        : "";
      const helper = options.length
        ? `<label class="field">Step helper<select name="stepHelper"><option value="">Manual</option>${options.map((key) => `<option ${key === current ? "selected" : ""}>${esc(key)}</option>`).join("")}</select></label><p class="muted">Save assigns this step only. No message will be sent and no tools will run.</p>`
        : "";
      const settings = position || helper
        ? `<details class="project-guide"><summary>Check options</summary><div class="stack">${position}${helper}</div></details>`
        : "";
      return taskEditor("editCheck:" + b, "Edit check",
        inp("title", t.checks[b][0], "Check", "required") + settings);
    }
    case "copyBrief":
      return copyBrief(t);
    case "handoff":
      return taskEditor("handoff",
        "Handoff",
        area(t.handoff, "What should the next person know?"),
      );
    case "editBlock":
      return show(
        "Edit blocker",
        inp("title", t.block, "Blocker", "required"),
        "block",
      );
    case "requirement":
      return taskEditor("requirement",
        "Expected deliverable",
        inp("title", "", "What must be delivered?", "required"),
        "Add",
      );
    case "deliver":
      return deliverVersion(t, +b);
    case "removeRequirement":
      return removeRequirement(t, +b);
    case "chooseSource":
      return chooseSource(t);
    case "source":
      return downloadSource(t.sources[b]);
  }
}
function drawerPanel(t) {
  switch (taskSection) {
    case "Workflow":
      return workflowPanel(t);
    case "Goals":
      return goalPanel(t, true);
    case "Overview":
      return `<section><h2>Overview</h2><p>${esc(db.people[t.owner] || "Unassigned")} · ${esc(stages[t.s])} · ${done(t)} of ${t.checks.length} checks</p>${t.importRef ? `<p>Imported from ${esc(t.importRef.origin)} · ${esc(t.importRef.repo)} ${esc(t.importRef.externalId)}</p>` : ""}${db.boardOnly ? "<vk-helpers></vk-helpers>" : ""}${taskPeople(t)}${linkedTasks(t)}${projectGuide(t.p)}</section>`;
    case "Handoff":
      return handoffPanel(t);
    case "Git":
      return gitPanel(t);
    case "Run":
      return `<section><h2>Run</h2>${holderLine(t, true)}${session.checklistHolds ? `<vk-checklist-hold data-task="${t.id}"></vk-checklist-hold>` : ""}<div data-preview>${runPreview(t)}</div><vk-attempts data-task="${t.id}"></vk-attempts><vk-transfer data-task="${t.id}"></vk-transfer><vk-helpers></vk-helpers><div class="wrap">${t.procedure ? btn("taskSop", esc(t.procedure.name), "BookOpen") : ""}</div></section>`;
    default:
      return "";
  }
}
function focusTask() {
  const current = app.querySelector(".task-context [aria-current]");
  if (current)
    current.parentElement.scrollTop =
      current.offsetTop - current.parentElement.clientHeight / 2;
  app.querySelector(".detail h1")?.focus({ preventScroll: true });
}
function openTaskLink() {
  const hash = location.hash.slice(1).replace(/^\/?tasks?[\/=]/i, "");
  const [key, params] = hash.split("?");
  const query = new URLSearchParams(location.search);
  const target = key || query.get("task") || query.get("taskId");
  if (!target || (!/^#\/?tasks?[\/=]/i.test(location.hash) && key)) return;
  if (screens.length || document.querySelector("dialog[open]"))
    return toast("Finish your edit before opening a task link.");
  const item = db.tasks.find(
    (t) =>
      (String(t.id) === target.replace(/^VK-/i, "") || t.legacyId === target) &&
      activeProject(t.p),
  );
  if (!item) return unavailableAddress("This task is unavailable in this workspace. It may have been removed, or the link may belong to another workspace.");
  const targetParams = key ? new URLSearchParams(params) : query;
  const tab = (
    targetParams.get("tab") ||
    query.get("tab") ||
    targetParams.get("mode") ||
    query.get("mode") ||
    "plan"
  ).toLowerCase();
  p = item.p;
  loadProjectView(p);
  go("project", view, filter);
  openTask(item.id);
  // 6.4 timeline identifiers belong to the archived source. Never match them
  // against a new attempt with the same ID.
  if (targetParams.has("event") || (tab === "timeline" && targetParams.has("attempt"))) {
    switchSection("History");
    return toast("Showing current history. Check your 6.4 backup for the original entry.");
  }
  if (Object.hasOwn(taskSections, tab)) {
    if (taskSections[tab] === "Results" && targetParams.has("attempt")) {
      const id = targetParams.get("attempt");
      const entry = goalModel
        .evidenceTrail(db, item.id)
        .find(({ result }) => result.id === id);
      if (!entry) return toast("Evidence unavailable.");
      inspectedRun = { task: item.id, ref: entry.result.run ?? null };
    }
    switchSection(
      tab === "workflow" && item.procedure ? "Workflow" : taskSections[tab],
    );
    if (tab === "history" && targetParams.has("note")) {
      const entry = [...app.querySelectorAll("vk-notes [data-note-id]")].find(
        el => el.dataset.noteId === targetParams.get("note"),
      );
      if (!entry || !taskLinks.visibleTask(db, item)) return toast("Note unavailable.");
      entry.closest("details").open = true;
      entry.focus();
      entry.scrollIntoView({block:"center"});
      return;
    }
    if (targetParams.has("attempt") || targetParams.has("check")) {
      const attempt = targetParams.has("attempt");
      const key = targetParams.get(attempt ? "attempt" : "check");
      const node = [
        ...app.querySelectorAll(
          attempt ? "[data-result]" : "[data-goal-check]",
        ),
      ].find((el) => el.dataset[attempt ? "result" : "goalCheck"] === key);
      if (!node || !taskLinks.visibleTask(db, item))
        return toast("Evidence unavailable.");
      node.focus();
      node.scrollIntoView({ block: "center" });
      return;
    }
    if (targetParams.has("decision")) {
      const number = targetParams.get("decision");
      const node =
        /^[1-9]\d*$/.test(number) &&
        app.querySelector('[data-decision="' + number + '"]');
      if (!node || !taskLinks.visibleTask(db, item))
        return toast("Decision unavailable.");
      if (targetParams.has("proof"))
        node.querySelector("details")?.setAttribute("open", "");
      node.focus();
      node.scrollIntoView({ block: "center" });
      return;
    }
    const section = {
      progress: ".check-line",
      changes: ".source-files",
      attachments: ".source-files",
      dependencies: ".linked-title",
      observations: "[data-form=comment] input",
      review: "[data-a=approve]",
      verification: "[data-a=output]",
      edits: "[data-a=fieldHistory]",
      metrics: ".task-metrics",
    }[tab];
    if (section)
      app.querySelector(section)?.scrollIntoView({ block: "nearest" });
  } else toast("This section is unavailable. Opened Plan.");
}

// The immutable log prefix excludes checks recorded after this decision.
function decisionChecks(t, info) {
  if (!info?.goalCount) return "";
  if (info.goalCount > (db.goalEvents?.length || 0))
    return "<small>Check history unavailable</small>";
  const rows = [];
  for (const goal of goalModel
    .projectGoals(db.goalEvents.slice(0, info.goalCount))
    .values()) {
    if (!goal.tasks.has(t.id)) continue;
    for (const check of goal.checks.values()) {
      const permission = goalModel.checkPermission(goal, check, t.id);
      if (permission?.grant && permission.product === info.product) {
        const grant = permission.grant;
        rows.push(
          `<p>${esc(check.title)} · Exception recorded for v${info.product}</p><small>${esc(grant.note)} · Until ${esc(new Date(grant.expires).toLocaleString())}</small>`,
        );
      }
      const r = check.results.findLast((result) => result.task === t.id);
      if (!r || r.edition !== check.edition || r.revision !== goal.revision) {
        rows.push(
          `<p>${esc(check.title)} · ${r ? "Needs recheck" : "Missing result"}</p>`,
        );
        continue;
      }
      rows.push(
        `<p>${esc(r.title)} · ${attemptLink(t, r)} · ${(r.product ?? 0) !== info.product ? "Stale · " : ""}${esc(r.outcome)}${r.product ? " · Work product v" + r.product : ""}</p><small>${esc(r.note)}</small>`,
      );
    }
  }
  return rows.length ? "<h3>Checks at review</h3>" + rows.join("") : "";
}
function decisionEntry(t, event) {
  const [i, text, date, , proof, info] = event;
  const index = t.events.indexOf(event);
  const next = t.events.findIndex((e, n) => n > index && e[3] === "decision");
  const url = "#task/" + t.id + "?tab=results&decision=";
  const approved = text === "Approved" || text.startsWith("Approved · ");
  const label = approved ? "Approved" : "Changes requested";
  const rationale = text.slice(label.length).replace(/^ · /, "").trim();
  const available = index >= 0 && taskLinks.visibleTask(db, t);
  return `<div class="entry decision" tabindex="-1" data-decision="${index + 1}" data-outcome="${approved ? "approved" : "returned"}">${av(i)}<div>
  <b>${esc(db.people[i] || "Former reviewer")}</b> <small${info ? ' title="' + esc(new Date(info.at).toLocaleString()) + '"' : ""}>${esc(date)}</small>
  <p><strong>${label}</strong>${rationale ? " · " + esc(rationale) : " · No rationale recorded"}</p>
  ${info?.alternatives ? `<p>Alternatives considered · ${esc(info.alternatives)}</p>` : ""}
  ${
    available
      ? `<div class="wrap"><a href="${url}${index + 1}">VK-${t.id} · Decision</a>
  ${proof ? `<a href="${url}${index + 1}&proof=1">View evidence</a>` : ""}
  ${next >= 0 ? `<a href="${url}${next + 1}">Superseded by ${esc(db.people[t.events[next][0]] || "later reviewer")}</a>` : ""}</div>`
      : ""
  }
  ${available && proof ? evidenceDetails(proof, decisionChecks(t, info)) : "<small>Review evidence unavailable</small>"}
  </div></div>`;
}
function decisionHistory(t) {
  const history = t.events.filter((e) => e[3] === "decision");
  return `<section><h2>Approval evidence</h2>${history.length ? `<vk-decisions>${history.length > 1 ? '<select aria-label="Filter decisions"><option value="">All decisions</option><option value="approved">Approved</option><option value="returned">Changes requested</option></select>' : ""}${events(history, t)}<small hidden>No matching decisions.</small></vk-decisions>` : "<p>No review decisions yet.</p>"}</section>`;
}
customElements.define(
  "vk-decisions",
  class extends HTMLElement {
    connectedCallback() {
      this.onchange = ({ target }) => {
        for (const row of this.querySelectorAll("[data-outcome]"))
          row.hidden = !!target.value && target.value !== row.dataset.outcome;
        this.lastElementChild.hidden = !!this.querySelector(
          "[data-outcome]:not([hidden])",
        );
      };
    }
  },
);
// A static reading view. Never adopt parsed nodes or copy their attributes.
function artifactDocument(source) {
  const template = document.createElement("template");
  template.innerHTML = source;
  const tags = new Set(
    "article section header footer main div span h1 h2 h3 h4 h5 h6 p ul ol li b strong i em u s small sub sup pre code blockquote table caption thead tbody tfoot tr th td dl dt dd figure figcaption".split(
      " ",
    ),
  );
  const omit = new Set(
    "script style noscript template iframe object svg math title".split(" "),
  );
  function renderNode(node) {
    if (node.nodeType === Node.TEXT_NODE) return esc(node.data);
    if (node.nodeType !== Node.ELEMENT_NODE || omit.has(node.localName))
      return "";
    const tag = node.localName;
    if (tag === "hr" || tag === "br") return "<" + tag + ">";
    const text = Array.from(node.childNodes, renderNode).join("");
    return tags.has(tag) ? `<${tag}>${text}</${tag}>` : text;
  }
  return `<!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <style>
      :root { color-scheme: ${isDark(db) ? "dark" : "light"} }
      body { font: 15px/1.55 system-ui; margin: 16px; overflow-wrap:anywhere }
      pre { white-space:pre-wrap }
      table { border-collapse:collapse; max-width:100% }
      th,td { text-align:start; padding:4px 8px; border:1px solid GrayText }
    </style>${Array.from(template.content.childNodes, renderNode).join("")}`;
}

function artifactPreview(index, label, file = false) {
  return `<vk-artifact data-${file ? "file" : "version"}="${index}"><details>
    <summary>Preview HTML · ${esc(label)}</summary>
    <small>Reading view only. External content and interactions are disabled.</small>
  </details></vk-artifact>`;
}

function productPreview(value, index) {
  return /<(?:!doctype html|[a-z][a-z0-9]*[\s>])/i.test(value)
    ? artifactPreview(index, "Version " + (index + 1))
    : "";
}

customElements.define(
  "vk-artifact",
  class extends HTMLElement {
    connectedCallback() {
      const details = this.querySelector("details");
      details.ontoggle = () => {
        details.querySelector("iframe")?.remove();
        if (!this.isConnected || !details.open) return;
        const t = task();
        const { file, version } = this.dataset;
        const source =
          file === undefined
            ? (t.versions?.[version] ?? t.output)
            : new TextDecoder().decode(
                Uint8Array.from(atob(t.sources[file].bytes), (c) =>
                  c.charCodeAt(0),
                ),
              );
        const frame = document.createElement("iframe");
        frame.title = details.querySelector("summary").textContent;
        frame.setAttribute("sandbox", "");
        frame.srcdoc = artifactDocument(source);
        details.append(frame);
      };
    }
  },
);

function resultFiles(t) {
  const version = (t.versions?.length ?? 0) + 1;
  return `<section class="source-files">
 <div class="wrap"><h2 class="grow">Source files</h2>${cannotEditBoard() ? "" : btn("chooseSource", "Attach", "Paperclip", "blue")}</div>
 ${(t.sources || []).map((file, i) => btn("source:" + i, esc(file.name), "Paperclip", "item") + (/\.html?$/i.test(file.name) ? artifactPreview(i, file.name, true) : "")).join("") || "<small>Reference files are separate from delivered work.</small>"}
 </section><section>
 <div class="wrap"><h2 class="grow">Expected deliverables</h2>${btn("requirement", "Add", "Plus", "blue")}</div>
 ${(t.requirements || []).map((r, i) => `<div class="wrap"><span class="grow">${esc(r.title)}<br><small>${r.version ? "Delivered · Version " + r.version : "Pending"}</small></span>${t.output?.trim() && r.version !== version ? btn("deliver:" + i, "Use version " + version, "Check", "border") : ""}${ib("removeRequirement:" + i, "Remove requirement " + (i + 1), "X")}</div>`).join("") || "<small class=requirements-empty>No deliverables requested.</small>"}
 </section>${t.output ? `<small>Current work product · Version ${version}</small>` : ""}`;
}
function deliverVersion(t, i) {
  if (!t.output?.trim() || !t.requirements?.[i]) return;
  changeWork(t);
  const r = t.requirements[i];
  r.version = (t.versions?.length ?? 0) + 1;
  log(t, `Delivered ${r.title} · Version ${r.version}`);
  commit();
}
function removeRequirement(t, i) {
  if (!t.requirements?.[i]) return;
  changeWork(t);
  log(t, "Removed requirement · " + t.requirements[i].title);
  const [removed]=t.requirements.splice(i,1);
  saveWithUndo("Deliverable removed",()=>{
    t.requirements.splice(i,0,removed);
    log(t,"Restored "+removed.title);
  });
  render();
}
function chooseSource(t) {
  const input = document.createElement("input");
  input.type = "file";
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    if (!file.size || file.size > 256 * 1024)
      return toast("Choose a nonempty file up to 256 KiB.");
    const reader = new FileReader();
    reader.onerror = () => toast("Unable to read this file.");
    reader.onload = () => {
      if (
        page !== "task" ||
        task() !== t ||
        screens.length ||
        cannotEditBoard()
      )
        return toast("Task changed. Choose the file again.");
      const bytes = reader.result.split(",")[1];
      const size = db.tasks.reduce(
        (sum, x) =>
          sum + (x.sources || []).reduce((a, f) => a + f.bytes.length, 0),
        0,
      );
      if (size + bytes.length > 2796204)
        return toast("This workspace has reached its 2 MiB source file limit.");
      (t.sources ??= []).push({ name: file.name, bytes });
      log(t, "Attached source · " + file.name);
      commit();
    };
    reader.readAsDataURL(file);
  };
  input.click();
}
function downloadSource(file) {
  const bytes = Uint8Array.from(atob(file.bytes), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "application/octet-stream" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// Build the same review text for the current view and the last saved revision.
function handoffBrief(board, t) {
  if (!taskLinks.visibleTask(board, t)) return "";
  const person = (i) =>
    board.accounts[i] && board.accounts[i].role !== "removed"
      ? board.accounts[i].name
      : "Unassigned";
  const lines = [
    "VK-" + t.id + " · " + t.title,
    "Project · " + board.projects[t.p],
    "Status · " + (t.bin === "backlog" ? "Backlog" : stages[t.s]),
    "Owner · " + person(t.owner),
    "Reviewer · " + person(t.reviewer),
  ];
  if (t.s !== 3) {
    if (t.date) lines.push((taskOverdue(t) ? "Overdue · " : "Due · ") + t.date);
    if (t.block) lines.push("Blocked · " + t.block);
    const remaining = t.checks.filter(([, done]) => !done);
    if (remaining.length)
      lines.push(
        "Remaining checks",
        ...remaining.map(([title]) => "• " + title),
      );
    else lines.push("No unfinished checks.");
  }
  const version = (task) => (task.versions?.length || 0) + 1;
  // Keep an offline handoff in the same service worker scope.
  let boardPath = session.personal ? "/?personal" : "/";
  if (session.personal && location.pathname === "/personal/") {
    // Preserve the legacy entry flag for same-document navigation only.
    boardPath = location.search === "?personal" ? "/personal/?personal" : "/personal/";
  }
  const result = (label, task) => {
    const path =
      boardPath +
      "#task/" +
      task.id +
      "?tab=results";
    lines.push({ label: label + " · Version " + version(task), path });
  };
  const path = boardPath + "#task/" + t.id + "?tab=";
  const history = (label, key, value) => lines.push({
    label, path: path + "history&" + key + "=" + encodeURIComponent(value),
  });
  if (t.minutes) lines.push("Time logged · " + t.minutes + " min");
  const decision = board.workNotes?.findLast(n => n.task === t.id && n.kind === "decision");
  if (decision) {
    history("Last decision · " + person(board.accounts.findIndex(a => a.id === decision.actor)),
      "note", decision.id);
    if (decision.edition !== goalModel.productVersion(t))
      lines.push("The work changed after this decision. Check whether it still applies.");
  }
  const open = noteModel.threads(board.workNotes, t.id)
    .map(group => group.at(-1)).filter(n => !["decision", "resolve"].includes(n.kind));
  const checks = goalModel.evidenceTrail(board, t.id)
    .filter(entry => ["Stale", "Failed"].includes(entry.status));
  for (const {result, status, reason} of checks) {
    history(status + " · " + result.title, "attempt", result.id);
    if (reason) lines.push(reason);
  }
  if (open.length) lines.push("Open feedback · " + open.length);
  if (open.length || checks.length || (decision && t.s !== 3)) {
    const reply = open.find(n => n.kind === "reply");
    const next = reply || open[0];
    const who = person(reply || (!next && !checks.length && t.s === 2) ? t.reviewer : t.owner);
    if (next) history((reply ? "Check the response" : "Respond to feedback") + " · " + who, "note", next.id);
    else if (checks.length) history("Recheck the result · " + who, "attempt", checks[0].result.id);
    else lines.push({label: (t.s === 2 ? "Review results" : "Review remaining work") + " · " + who,
      path: path + (t.s === 2 ? "results" : "plan")});
  }
  if (t.output?.trim()) result("Work product", t);
  for (const r of t.requirements ?? []) {
    if (r.version)
      lines.push("Delivered · " + r.title + " · Version " + r.version);
    else if (t.s !== 3) lines.push("Expected · " + r.title);
  }
  const tasks = new Map(board.tasks.map((task) => [task.id, task]));
  for (const { label, other, title } of taskLinks.connections(board, t.id)) {
    const linked = tasks.get(other);
    const name = label + " · VK-" + other + " · " + title;
    if (linked.output?.trim()) result(name, linked);
    else lines.push(name);
  }
  return {
    text: lines
      .map((line) =>
        typeof line === "string"
          ? line
          : line.label + " · " + location.origin + line.path,
      )
      .join("\n"),
    html: lines
      .map((line) =>
        typeof line === "string"
          ? esc(line)
          : `<a href="${line.path}">${esc(line.label)}</a>`,
      )
      .join("\n"),
  };
}

function handoffPanel(t) {
  const brief = handoffBrief(db, t);
  if (!brief)
    return "<section>Restore the task to prepare a handoff.</section>";
  return `<section class="stack"><div class="bar"><h2>Handoff</h2>${btn("copyBrief", "Copy brief", "Copy", "border")}</div>
  <p class="handoff-text" tabindex="0" data-copy-text="${esc(brief.text)}">${brief.html}</p>
  <div role="status" class="muted" data-brief-status></div>
  <div class="bar"><h2>Notes</h2>${btn("handoff", t.handoff ? "Edit" : "Add", "Pencil", "blue")}</div>
  <p class="handoff-notes">${esc(t.handoff || "No handoff notes yet.")}</p><small>Notes are separate from the generated brief.</small></section>`;
}
async function copyBrief(t) {
  const text = $(".handoff-text"),
    status = $("[data-brief-status]");
  if (!text || !status || !t) return;
  const current = () =>
    text.isConnected &&
    page === "task" &&
    taskSection === "Handoff" &&
    id === t.id &&
    !ending;
  try {
    await savingDone;
    if (!current()) return;
    const state = await latestWorkspace();
    if (!current()) return;
    const board = workspace(state),
      saved = board.tasks.find((item) => item.id === t.id);
    const brief = handoffBrief(board, saved)?.text;
    if (
      !brief ||
      brief !== text.dataset.copyText ||
      saving ||
      failed ||
      queued
    ) {
      await syncWorkspace();
      if (!ending) toast("Check the updated brief before copying.");
      return;
    }
    try {
      await navigator.clipboard.writeText(brief);
      if (current()) status.textContent = "Brief copied.";
    } catch {
      if (!current()) return;
      const fallback = document.createElement("textarea");
      fallback.readOnly = true;
      fallback.setAttribute("aria-label", "Brief with result links");
      fallback.value = brief;
      status.replaceChildren(fallback);
      fallback.focus();
      fallback.select();
      status.prepend("Clipboard unavailable. Use Copy on the selected text.");
    }
  } catch {
    if (current())
      status.textContent =
        "Couldn’t verify the current task. Reconnect and try again.";
  }
}

function taskPeople(t) {
  if (db.accounts.length < 2) return "";
  const rows = db.accounts.map((a, i) => {
    const checked = t.watchers?.includes(a.id);
    if (!checked && !assignments.eligible(a, "watchers")) return "";
    return `<label class="check"><input type="checkbox" role="switch" data-change="watcher:${i}" ${checked ? "checked" : ""}>${esc(a.name)} <small>@${esc(a.username)}${a.role === "removed" ? " · Removed" : ""}</small></label>`;
  });
  return `<section class="stack"><h2>My notifications</h2><label class="check"><input type="checkbox" role="switch" data-change="muteTask" ${db.mutedTasks?.includes(t.id) ? "checked" : ""}>Mute this task in my Inbox</label></section><section class="stack"><h2>Watchers</h2><p class="muted">Send task updates to their Inbox.</p>${rows.join("")}</section>`;
}

const workflowLabels = {
  "step-failed": "Mark step failed",
  "step-retried": "Retry step",
  "work-cancelled": "Cancel workflow",
  "work-resumed": "Resume workflow",
};
function recordWorkflow(t, kind, reason) {
  const prior = structuredClone(t);
  if (cannotEditBoard() || !workflow.transition(t, kind, reason, me, now()))
    return toast("Check the current workflow step.");
  if (workflow.stop(t)) stopTimer(t);
  save(false, prior);
  render();
  app.querySelector(".workflow h2")?.focus();
}
function workflowPanel(t) {
  if (!t.procedure) return "";
  const { steps, gate, halted, custom } = workflow.progress(t);
  const actions = cannotEditBoard() ? [] : workflow.transitions(t);
  const decide =
    t.s === 2 &&
    !t.bin &&
    !halted &&
    !restrictedAction("approve") &&
    accessPolicy.assignedReviewer(t, me, db.accounts);
  const reviewer =
    t.reviewer < 0
      ? "No reviewer assigned"
      : db.people[t.reviewer] || "Former reviewer";
  return `<section class="workflow stack"><div class="bar"><h2 tabindex="-1">Workflow</h2>${btn("taskSop", esc(t.procedure.name) + " · v" + sopVersion(t.procedure), "BookOpen", "blue")}</div>
 <small>Owner · ${esc(db.people[t.owner] || "Unassigned")}${custom ? " · Steps edited for this task" : ""}</small>
 <ol>${steps.map(({ title, status }, i) => `<li><small>${i + 1}</small><span>${esc(title)}${t.checks[i][2] ? " · " + esc(t.checks[i][2]) : ""}</span><strong class="${status === "Failed" ? "danger" : status === "Running" ? "blue" : "muted"}">${status}</strong></li>`).join("")}</ol>
 <div class="bar"><h3>Review</h3><strong>${gate}</strong></div>
 <div>${esc(reviewer)}</div>
 ${t.procedure.proof ? `<p>${esc(t.procedure.proof)}</p>` : ""}
 <div class="wrap">${btn("section:Plan", "VK-" + t.id + " · Plan", "", "border")}${btn("section:Results", "View evidence", "", "border")}${btn("section:History", "History", "", "border")}</div>
 <div class="wrap">${decide ? btn("approve", "Approve and complete", "Check", "primary") + btn("revise", "Request changes", "", "border") : !cannotEditBoard() && !t.bin && !t.block && t.s === 1 && done(t) === steps.length ? btn("review", "Send to review", "ArrowUpRight", "border") : ""}</div>
 ${actions.length ? `<details class="project-guide"><summary>Workflow controls</summary><div class="wrap">${t.s === 0 && !halted ? btn("reopen", "Start work", "", "border") : ""}${actions.map((k) => btn("workflow:" + k, workflowLabels[k], "", "border")).join("")}</div><small>Updates this task only. No automation runs.</small></details>` : ""}
 </section>`;
}

function gitPanel(t) {
  const guide = projectInfo(t.p);
  const repository = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(
    guide.repository,
  )
    ? guide.repository
    : "";
  const summary = [repository, guide.environment]
    .filter(Boolean)
    .map(esc)
    .join(" · ");
  const canLink = !!session.local && me === 0 && !t.bin;
  const entries = (t.commits || [])
    .map((c, i) => {
      const href = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(c.repo)
        ? "https://github.com/" + c.repo + "/commit/" + c.hash
        : "";
      return `<div class="wrap"><code title="${esc(c.hash)}">${esc(c.hash.slice(0, 12))}</code><time>${esc(c.date)}</time>${btn("copyCommit:" + i, "Copy full ID", "Copy", "border")}${href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">Open on GitHub</a>` : ""}${canLink ? btn("unlinkCommit:" + i, "Unlink", "", "border") : ""}</div>`;
    })
    .join("");
  return `<section class="stack"><h2>Git</h2>${summary ? `<p>${summary}</p>` : ""}${entries || "<p>No commits linked.</p>"}
 ${canLink ? `<form data-form="linkCommit" class="stack"><label class="field">Commit ID<input name="ref" required pattern="[a-fA-F0-9]{4,64}" placeholder="Short or full hash" autocomplete="off" spellcheck="false"></label><div><button class="border">Link commit</button></div></form><small>Checks the project repository configured on this host. Linking a commit leaves task status unchanged.</small>` : "<small>Linking requires the local workspace owner and an active task.</small>"}
 <p role="status" data-git-status></p></section>`;
}
async function changeCommit(t, action, ref) {
  if (saving || queued || failed)
    return toast("Save changes before editing commits.");
  const status = app.querySelector("[data-git-status]");
  if (!status) return;
  const controls = status.closest("section").querySelectorAll("input,button");
  controls.forEach((el) => (el.disabled = true));
  status.textContent = "Updating commit evidence…";
  try {
    await api("git", {
      task: t.id,
      action,
      ref,
      revision: session.revision,
      version: session.version,
    });
    await syncWorkspace();
    if (status.isConnected)
      status.textContent = "Saved. Refresh to see the latest evidence.";
  } catch (error) {
    if (status.isConnected) status.textContent = error.message;
  } finally {
    controls.forEach((el) => (el.disabled = false));
  }
}

customElements.define(
  "vk-transfer",
  class extends HTMLElement {
    connectedCallback() {
      this.onclick = async (event) => {
        const button = event.target.closest("[data-transfer]");
        if (!button || this.busy) return;
        const { transfer: action, id } = button.dataset;
        this.busy = true;
        try {
          const result = await api("agent/handoff", {
            task: Number(this.dataset.task),
            session: this.current,
            action,
            id,
          });
          updateHolders(result);
        } catch (error) {
          toast(error.message);
          await syncWorkspace();
        } finally {
          this.busy = false;
        }
      };
      this.draw();
    }
    disconnectedCallback() {
      clearTimeout(this.timer);
    }
    preserveFocus() {
      const button = document.activeElement;
      if (!this.contains(button) || !button.matches("button[data-transfer]")) return;
      const taskId = this.dataset.task;
      const sessionId = this.current;
      const { transfer, id } = button.dataset;
      return () => {
        const panel = document.querySelector("vk-transfer");
        if (!panel || panel.hidden || panel.dataset.task !== taskId) return;
        // Never move focus to a different request or a replacement attempt.
        const same = panel.current === sessionId &&
          [...panel.querySelectorAll("button[data-transfer]")].find(
            b => b.dataset.transfer === transfer && b.dataset.id === id,
          );
        if (same) same.closest("details")?.setAttribute("open", "");
        (same || panel.firstElementChild)?.focus({ preventScroll: true });
      };
    }
    draw() {
      const h = session.holders?.[this.dataset.task];
      const active = sessionBusy({ id: this.dataset.task });
      const rows = h?.transfers || [];
      const pending = rows.filter((r) => r.status === "Pending");
      const own = pending.find((r) => r.mine);
      const recover = own && own.created + 30000 <= Date.now();
      const signature = JSON.stringify([h, recover]);
      if (this.signature === signature) return;
      this.signature = signature;
      clearTimeout(this.timer);
      if (own && !recover)
        this.timer = setTimeout(
          () => this.draw(),
          own.created + 30001 - Date.now(),
        );
      const restoreFocus = this.preserveFocus();
      const focused = this.contains(document.activeElement);
      const expanded = this.querySelector("details")?.open;
      this.current = h?.session;
      this.hidden = !active && !rows.length;
      if (this.hidden) {
        this.replaceChildren();
        return;
      }
      const button = (action, label, r) =>
        `<button type="button" class="border" data-transfer="${action}" ${r ? 'data-id="' + esc(r.id) + '"' : ""}>${label}</button>`;
      this.innerHTML = `<div class="stack" tabindex="-1">
    ${active ? `<p>Current holder · ${h.mine ? "This browser" : "Browser"} ${esc(h.browser)}</p>` : ""}
    ${pending
      .map(
        (
          r,
        ) => `<div class="stack"><p>Pending · ${r.mine ? "This browser" : "Browser"} ${esc(r.requester)} requested control. Expires at ${esc(new Date(r.created + 60000).toLocaleTimeString())}.</p>
      ${h.mine ? `<small>Accepting stops this attempt and resends its saved message to ${esc(h.agent)}. The provider may still process the original message.</small><div class="wrap">${button("accept", "Accept and restart", r)}${button("deny", "Deny", r)}</div>` : ""}
      ${r.mine ? `<div>${button("cancel", "Cancel request", r)}</div>${recover ? `<details><summary>Holder disconnected?</summary><p>Release stops this attempt and records the recovery. No message will be resent.</p>${button("recover", "Stop and release", r)}</details>` : ""}` : ""}</div>`,
      )
      .join("")}
    ${active && !h.mine && !own ? `<small>Acceptance restarts the saved message in this browser with the same agent.</small><div>${button("request", "Request control")}</div>` : ""}
    ${
      rows.length > pending.length
        ? `<details ${expanded ? "open" : ""}><summary>Transfer history</summary>${rows
            .filter((r) => r.status !== "Pending")
            .map(
              (r) =>
                `<p>${esc(r.status)} · ${esc(new Date(r.resolved).toLocaleString())}</p><small>Holder ${esc(r.holder)} · Requester ${esc(r.requester)} · Session ${esc(r.session)}${r.successor ? " → " + esc(r.successor) : ""}</small>`,
            )
            .join("")}</details>`
        : ""
    }
    </div>`;
      if (restoreFocus) restoreFocus();
      else if (focused) this.firstElementChild.focus({ preventScroll: true });
    }
  },
);
