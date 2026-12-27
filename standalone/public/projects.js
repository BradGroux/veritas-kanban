// Project slots are append-only. Archived slots are never reassigned.
function projectPrefs(i = p) {
  return db.projectViews?.[i] || {};
}
// Owner filters use account slots plus one. Zero means Everyone.
function projectOwnerFilter(value, accounts = db.accounts) {
  const account = accounts[value - 1];
  return Number.isInteger(value) && account && account.role !== "removed"
    ? value
    : 0;
}
function loadProjectView(i) {
  const stored = projectPrefs(i);
  const initial = db.boardDefaults?.layout;
  view =
    stored.layout ??
    (initial === "list" ? 1 : initial === "cards" ? 0 : projectInfo(i).landing);
  if (!Number.isInteger(view) || view < 0 || view > 6 || view === 5) view = 0;
  filter = projectOwnerFilter(stored.filter);
}
function rememberProjectLayout() {
  if (page !== "project" || !activeProject(p)) return;
  (db.projectViews ??= {})[p] = {
    ...projectPrefs(),
    layout: view,
    filter: Math.max(0, filter),
  };
}
function sidebarCollapsed() {
  return projectPrefs().collapsed ?? db.collapsed ?? false;
}
function toggleRail() {
  if (activeProject(p))
    (db.projectViews ??= {})[p] = {
      ...projectPrefs(),
      collapsed: !sidebarCollapsed(),
    };
  else db.collapsed = !db.collapsed;
  save();
  syncSidebar();
}

// Scroll coordinates are local to the device. No task or account names are stored.
function scrollKey() {
  return [
    "vk.scroll",
    session.workspace,
    session.accounts[me].id,
    p,
    view,
    Math.max(0, filter),
  ].join(".");
}
function saveProjectScroll() {
  if (page !== "project" || !activeProject(p) || screens.length || bulk) return;
  try {
    localStorage.setItem(scrollKey(), String(scrollY));
  } catch {}
}
function restoreProjectScroll() {
  let top = 0;
  try {
    top = Number(localStorage.getItem(scrollKey())) || 0;
  } catch {}
  scrollTo(0, top);
}

function pinsFor(i) {
  const tasks = new Map(
    db.tasks
      .filter((t) => t.p === i && taskLinks.visibleTask(db, t))
      .map((t) => [t.id, t]),
  );
  return (db.pins || [])
    .filter((pin) => pin.p === i)
    .map((pin) => tasks.get(pin.id))
    .filter(Boolean);
}
function pinnedTask(t) {
  return db.pins?.some((pin) => pin.p === t.p && pin.id === t.id);
}
function togglePin(t) {
  if (!taskLinks.visibleTask(db, t))
    return toast("This task is no longer available.");
  const remove = pinnedTask(t);
  if (remove) db.pins = db.pins.filter((pin) => pin.id !== t.id);
  else (db.pins ??= []).unshift({ id: t.id, p: t.p });
  save();
  closeActions();
  toast(remove ? "Task unpinned" : "Task pinned to " + db.projects[t.p]);
}
function pinStrip() {
  const pins = pinsFor(p);
  return pins.length
    ? `<nav class="wrap pinned-tasks" aria-label="Pinned tasks">${pins.map((t) => btn("open:" + t.id, esc(t.title) + " · " + esc(nextAction(t)), "Pin", "blue")).join("")}</nav>`
    : "";
}

const guideDetails = [
  ["repository", "Repository"],
  ["environment", "Environment"],
  ["components", "Components"],
  ["dependencies", "Dependencies"],
  ["runbooks", "Runbooks"],
  ["dataHandling", "Data handling"],
];
function guideFields(d) {
  return `<details class="project-guide"><summary>Project guide (optional) ${I("ChevronDown")}</summary>
 <div class="stack">
 ${field("Guide", `<textarea name="guide" placeholder="How to work on this project">${esc(d.guide)}</textarea>`)}
 <small>Everyone in this workspace can read the guide. Leave out credentials and private file paths.</small>
 ${field("Project owner", select("projectOwner", db.people, d.owner ?? -1, "Project owner"))}
 <div class="task-fields">${guideDetails.map(([key, label]) => field(label, inp(key, d[key], label))).join("")}</div>
 </div></details>`;
}
function projectGuide(i) {
  const d = projectInfo(i);
  const entries = [
    ["Project owner", db.people[d.owner]],
    ...guideDetails.map(([key, label]) => [label, d[key]]),
  ];
  const rows = entries
    .filter(([, v]) => v)
    .map(([k, v]) => `<p><b>${k}</b> ${esc(v)}</p>`)
    .join("");
  return rows || d.guide
    ? `<details class="project-guide"><summary>Project guide ${I("ChevronDown")}</summary>${rows}${d.guide ? `<p>${esc(d.guide)}</p>` : ""}</details>`
    : "";
}
function projectIcon(name) {
  return typeof name === "string" && Object.hasOwn(projectIcons, name) ? name : "FolderKanban";
}
function projectBadge(icon, color) {
  const key = projectIcon(icon);
  return `<span aria-hidden="true" class="project-symbol" data-symbol="${key}" style="--c:${color}">${I(key)}</span>`;
}
function projectSymbol(i) {
  return projectBadge(projectInfo(i).icon, projectColor(i));
}
function projectTitle(title) {
  if (page !== "project") return esc(title);
  return `<button class="project-title" type="button" data-a="projects" aria-haspopup="dialog" aria-label="${esc(title)} · Switch project" title="Switch project (Alt+P)">${projectSymbol(p)}<span>${esc(title)}</span>${I("ChevronDown")}</button>`;
}
function projectEditOpen() {
  return (
    screens.some((s) => s.content.querySelector("form")) ||
    !!document.querySelector(
      "#actions form,.inline-editor,#edit-type,.type-editor",
    )
  );
}
function showProjects() {
  if (document.querySelector("dialog[open]")) return;
  // A rapid reopen can precede the previous picker's queued close event.
  document.querySelectorAll("dialog.project-picker:not([open])").forEach(el => el.remove());
  const dialog = document.createElement("dialog");
  dialog.className = "sync-warning project-picker";
  dialog.setAttribute("aria-labelledby", "project-heading");
  dialog.innerHTML = `<div class="bar"><h2 id="project-heading">Projects</h2><button type="button" class="icon" aria-label="Close projects">${I("X")}</button></div>
 <input type="search" placeholder="Find a project" aria-label="Find a project" autofocus>
 <p role="alert"></p><div class="project-results"></div>
 <div class="wrap project-tools">
 ${cannotEditBoard() || firstActive() < 0 ? "" : '<button type="button" class="border import-start">Import issues</button>'}
 ${db.accounts[me]?.role === "owner" ? '<button type="button" class="border portable-start">Transfer work</button><button type="button" class="border migrate-start">Migrate from 6.4</button>' : ""}</div>`;
  const input = dialog.querySelector("input"),
    results = dialog.querySelector(".project-results");
  function paint() {
    const q = input.value.trim().toLowerCase();
    results.innerHTML =
      db.projects
        .map((name, i) => {
          if (!activeProject(i) || !name.toLowerCase().includes(q)) return "";
          const pins = pinsFor(i);
          return `<section><button type="button" class="item" data-project="${i}" ${i === p ? 'aria-current="true"' : ""}>${projectSymbol(i)}<span class="grow">${esc(name)}</span>${i === p ? I("Check") : ""}</button>
 ${pins.map((t) => `<button type="button" class="blue item" data-project="${i}" data-task="${t.id}">${I("Pin")}${esc(t.title)}</button>`).join("")}
 ${projectGuide(i)}</section>`;
        })
        .join("") || empty("No matching projects.");
  }
  paint();
  input.oninput = paint;
  dialog.addEventListener("keydown", (e) => {
    const buttons = [...results.querySelectorAll("button")];
    if (e.key === "Enter" && e.target === input) {
      e.preventDefault();
      buttons[0]?.click();
    }
    if (["ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      const next = buttons.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1);
      (buttons[next] || input).focus();
    }
  });
  dialog.addEventListener("click", (e) => {
    const button = e.target.closest("[data-project]");
    if (button)
      void switchProject(
        Number(button.dataset.project),
        dialog,
        Number(button.dataset.task),
      );
  });
  async function startImport(migrate) {
    if (screens.length || bulk || projectEditOpen()) {
      dialog.querySelector("[role=alert]").textContent =
        "Finish or cancel your current edit first.";
      return;
    }
    if(migrate==="transfer"){
      const {openTransfer}=await import("./portable.js");
      if(dialog.open){dialog.close();openTransfer()}
      return;
    }
    const { openImport } = await import("./import-dialog.js");
    if (!dialog.open) return;
    dialog.close();
    openImport(activeProject(p) ? p : firstActive(), migrate);
  }
  dialog.querySelector(".import-start")?.addEventListener("click", () => startImport(false));
  dialog.querySelector(".portable-start")?.addEventListener("click", () => startImport("transfer"));
  dialog.querySelector(".migrate-start")?.addEventListener("click", () => startImport(true));
  dialog.querySelector(".icon").onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

let switchRequest = 0;
async function switchProject(target, dialog, taskId) {
  const request = ++switchRequest;
  const header = app.querySelector("header");
  const valid = () =>
    request === switchRequest && header.isConnected && (!dialog || dialog.open);
  function explain(message) {
    if (dialog) dialog.querySelector("[role=alert]").textContent = message;
    else {
      if (menu) toggleDrawer();
      toast(message);
      document.getElementById("toast").scrollIntoView({ block: "nearest" });
    }
  }
  const finishEdit =
    "Finish or cancel the current edit before switching projects.";
  if (projectEditOpen()) return explain(finishEdit);
  if (saving) await savingDone;
  if (!valid()) return;
  if (failed || saving || queued)
    return explain("Save your changes before switching projects.");
  const revision = session.revision,
    version = session.version;
  let state;
  try {
    state = await api("state");
  } catch {
    if (valid())
      explain(
        "Couldn’t open this project. Check the connection and try again.",
      );
    return;
  }
  if (!valid()) return;
  if (
    state.login ||
    state.workspace !== session.workspace ||
    state.accounts[state.slot].id !== session.accounts[me].id
  )
    return leaveSession();
  // An inline rename can start while the previous save or state read is pending.
  if (projectEditOpen()) return explain(finishEdit);
  if (
    saving ||
    queued ||
    session.version !== version ||
    session.revision !== revision
  )
    return explain("Your work changed. Choose the project again.");
  const next = workspace(state);
  if (
    !Number.isInteger(target) ||
    !next.projects?.[target] ||
    next.archived?.includes(target)
  ) {
    if (dialog) {
      dialog
        .querySelector(`[data-project="${target}"]`)
        ?.closest("section")
        ?.remove();
      dialog.querySelector("input").focus();
    }
    return explain("This project is no longer available.");
  }
  const linked = next.tasks.find((t) => t.id === taskId);
  if (
    Number.isInteger(taskId) &&
    (!taskLinks.visibleTask(next, linked) ||
      linked.p !== target ||
      !next.pins?.some((pin) => pin.p === target && pin.id === taskId))
  ) {
    if (dialog) {
      dialog.querySelector(`[data-task="${taskId}"]`)?.remove();
      dialog.querySelector("input").focus();
    }
    return explain("This pinned task is no longer available.");
  }
  saveProjectScroll();
  dialog?.close();
  screens.length = 0;
  session = state;
  db = next;
  p = target;
  rememberItem("pr:"+target);
  loadProjectView(p);
  const storedFilter = filter;
  go("project", view, storedFilter);
  restoreProjectScroll();
  if (linked) openTask(linked.id);
  else app.querySelector(".project-title")?.focus({ preventScroll: true });
}

const taskFilters = ["All tasks", "Unfinished", "Blocked", "Unassigned"];
function matchesTaskFilter(t) {
  switch (projectPrefs().tasks) {
    case 1:
      return t.s !== 3;
    case 2:
      return t.s !== 3 && !!t.block;
    case 3:
      return t.owner === -1;
    default:
      return true;
  }
}
// Ignore unknown fields and invalid values before a restored view can affect navigation.
function cleanBoardPreferences(data) {
  const defaults = data.boardDefaults;
  if (defaults !== undefined) {
    data.boardDefaults = {};
    if (defaults && typeof defaults === "object") {
      if (["project", "cards", "list"].includes(defaults.layout))
        data.boardDefaults.layout = defaults.layout;
      for (const flag of [
        "compact",
        "expanded",
        "due",
        "owner",
        "checks",
        "activity",
      ])
        if (typeof defaults[flag] === "boolean")
          data.boardDefaults[flag] = defaults[flag];
    }
  }
  if (data.projectViews === undefined) return data;
  const views = {};
  for (const [key, pref] of Object.entries(data.projectViews || {})) {
    if (!/^(0|[1-9]\d*)$/.test(key) || !data.projects?.[key] || !pref) continue;
    const value = {};
    for (const [k, max] of Object.entries({
      layout: 6,
      sortBy: 6,
      stage: 3,
      tasks: taskFilters.length - 1,
      filter: data.accounts.length,
    })) {
      if (
        Number.isInteger(pref[k]) &&
        pref[k] >= (k === "stage" ? -1 : 0) &&
        pref[k] <= max
      )
        value[k] = pref[k];
    }
    if (value.filter && !projectOwnerFilter(value.filter, data.accounts))
      delete value.filter;
    for (const flag of ["compact", "descending", "collapsed"])
      if (typeof pref[flag] === "boolean") value[flag] = pref[flag];
    views[key] = value;
  }
  data.projectViews = views;
  return data;
}
function compactCards() {
  return projectPrefs().compact ?? db.boardDefaults?.compact ?? false;
}

function projectNameField(name, icon, color) {
  return `<div class="field"><label for="project-name">Project name</label>
    <div class="row project-name">
      <button type="button" class="project-trigger" aria-label="Choose project icon and color" title="Choose project icon and color" aria-expanded="false" aria-controls="project-appearance">
        ${projectBadge(icon, color)}${I("ChevronDown")}
      </button>
      ${inp("title", name, "Project name", 'id="project-name" required')}
    </div></div>`;
}

function projectAppearance(icon, color) {
  const symbols = Object.entries(projectIcons);
  const choices = symbols.map(([key, label]) =>
    `<button type="button" data-symbol-choice="${key}" title="${label}" aria-label="${label}">${I(key)}</button>`);
  const tones = Object.entries(typePalette).map(([label, tone]) =>
    `<button type="button" style="--tone:${tone}" title="${label}" aria-label="${label}"><span>${I("Check")}</span></button>`);
  return `<section id="project-appearance" class="project-appearance" aria-label="Project appearance" hidden>
    <div class="appearance-panel">
      <div class="stack">
        <div class="bar"><h2>Icon</h2><button type="button" class="reset-symbol">Reset icon</button></div>
        <select name="projectIcon" hidden>${symbols.map(([key, label]) =>
          `<option value="${key}" ${projectIcon(icon) === key ? "selected" : ""}>${label}</option>`).join("")}</select>
        <div class="symbol-choices" role="group" aria-label="Project icon">${choices.join("")}</div>
      </div>
      <div class="stack color-fields">
        <h2>Color</h2>
        <div class="project-tones" role="group" aria-label="Project color">${tones.join("")}</div>
        <button type="button" class="custom-toggle" aria-expanded="false" aria-controls="project-custom">Custom color ${I("ChevronDown")}</button>
        <div class="row" id="project-custom" hidden>
          <input type="color" aria-label="Custom project color" name="custom" value="${color}">
          <input aria-label="Hex color" name="hex" required pattern="#[A-Fa-f0-9]{6}" title="Enter a color like #3063b2" value="${color}">
        </div>
      </div>
    </div>
  </section>`;
}

function bindProjectAppearance(form) {
  const { title, projectIcon: icon, custom, hex } = form.elements;
  const trigger = form.querySelector(".project-trigger");
  const panel = form.querySelector(".project-appearance");
  const more = panel.querySelector(".custom-toggle");
  const symbols = [...panel.querySelectorAll(".symbol-choices button")];
  const colors = [...panel.querySelectorAll(".project-tones button")];
  const reveal = (button, region, open) => {
    region.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  const showCustom = open => reveal(more, custom.parentElement, open);
  const show = (open, keyboard = false) => {
    reveal(trigger, panel, open);
    if (!open) trigger.focus();
    else if (keyboard) panel.querySelector('.symbol-choices [aria-pressed="true"]').focus();
  };
  trigger.onclick = event => show(panel.hidden, event.detail === 0);
  more.onclick = () => {
    showCustom(custom.parentElement.hidden);
    if (!custom.parentElement.hidden) hex.focus();
  };
  hex.oninvalid = () => {
    reveal(trigger, panel, true);
    showCustom(true);
  };
  function update() {
    const color = custom.value.toLowerCase();
    panel.style.setProperty("--c", color);
    trigger.querySelector(".project-symbol").outerHTML = projectBadge(icon.value, color);
    trigger.setAttribute("aria-description", projectIcons[icon.value] + ", " +
      (Object.keys(typePalette)[typeColors.indexOf(color)] || color));
    for (const [buttons, index] of [
      [symbols, icon.selectedIndex], [colors, typeColors.indexOf(color)]
    ]) {
      buttons.forEach((button, i) => {
        button.setAttribute("aria-pressed", String(i === index));
        button.tabIndex = i === Math.max(0, index) ? 0 : -1;
      });
    }
  }
  function pick(field, value) {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  for (const button of symbols)
    button.onclick = () => pick(icon, button.dataset.symbolChoice);
  colors.forEach((button, i) => button.onclick = () => pick(custom, typeColors[i]));
  panel.querySelector(".reset-symbol").onclick = () => pick(icon, "FolderKanban");
  icon.oninput = update;
  title.oninput = () => title.setCustomValidity("");
  custom.oninput = () => {
    hex.value = custom.value;
    update();
  };
  hex.oninput = () => {
    if (isHex(hex.value)) custom.value = hex.value;
    update();
    if (!typeColors.includes(custom.value) || !hex.validity.valid) showCustom(true);
  };
  form.addEventListener("keydown", event => {
    if (panel.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      show(false);
      return;
    }
    const group = event.target.closest(".symbol-choices,.project-tones");
    if (!group) return;
    const buttons = [...group.children];
    const cols = getComputedStyle(group).gridTemplateColumns.split(" ").length;
    const index = buttons.indexOf(event.target);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1,
      ArrowDown: index + cols, ArrowUp: index - cols, Home: 0, End: buttons.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    buttons[(next + buttons.length) % buttons.length].focus();
  });
  hex.oninput();
}
