
// Keep the native Library on the same labeled field and screen controls as the board.
function libraryTitle(label, control) {
  return `<label class="field library-name">${label}${control}</label>`;
}

function readLibraryTemplate(index) {
  const template = db.templates[index];
  if (!template) return toast("This template is no longer available.");
  const [name, checks, defaults = {}] = template;
  const project = defaults.projectId >= 0
    ? (activeProject(defaults.projectId) ? db.projects[defaults.projectId] : "Unavailable project")
    : "Any project";
  const fields = [
    ["Task title", defaults.taskTitle || name],
    ["Project", project],
    ["Type", db.types[defaults.kind ?? (name === "Fix a bug" ? 2 : 0)]],
    ["Owner", db.people[defaults.assignee]],
    ["Reviewer", db.people[defaults.reviewBy]],
    ["Due after (days)", defaults.days],
  ];
  const details = fields.filter(([, value]) => value != null && value !== "")
    .map(([label, value]) => `<div><b>${label}</b><p>${esc(String(value))}</p></div>`).join("");
  const steps = checks?.split("\n").filter(step => step.trim()) ?? [];
  return show("Task template", `<div class="library-read">
    <h2>${esc(name)}</h2>
    ${defaults.description ? `<p>${esc(defaults.description)}</p>` : ""}
    <div class="library-pair">${details}</div>
    ${steps.length ? `<div><h3>Checklist</h3><ul>${steps.map(step => `<li>${esc(step)}</li>`).join("")}</ul></div>` : ""}
    ${cannotEditBoard() ? "" : `<div>${btn("use:" + index, "Use template", "", "border")}</div>`}
  </div>`);
}

function readLibraryAction(index) {
  const item = toolsCatalog()[index];
  if (!item || db.removedActions?.includes(index)) return toast("Action unavailable.");
  const note = item.runner === "checklist.open"
    ? "An owner can connect this read-only action in Settings → Access. A run reads the checklist you preview and returns its unchecked items."
    : "This action provides instructions for an SOP. It has no built-in runner.";
  return show(item.name, `<div class="library-read"><p>${esc(item.usage)}</p>
    <div>${actionInfo(item)}</div><p class="muted">${note}</p></div>`);
}
