// Both the editor and the read-only procedure use the same ordered fields.
const businessSections = [
  ["Document control", ["identity", "approver", "effective", "reviewDate"]],
  ["Purpose and scope", ["purpose", "scope", "trigger"]],
  ["Roles and responsibilities", ["roles"]],
  ["Requirements", ["inputs", "definitions", "references"]],
  ["Procedure", ["text"]],
  ["Quality and exceptions", ["success", "proof", "exceptions", "escalation"]],
  ["Records and revision history", ["records", "change"]],
];
const agentSections = [
  [
    "Metadata and scope",
    ["identity", "trigger", "scope", "roles", "approver", "reviewDate"],
  ],
  ["Mission and objective", ["purpose", "success"]],
  ["Expected inputs", ["inputs"]],
  ["Allowed tools", ["tools"]],
  ["Workflow and branching", ["text"]],
  ["Guardrails and fault tolerance", ["limits", "exceptions", "escalation"]],
  ["Execution memory and output", ["records", "proof", "schema", "change"]],
];
const fieldNames = {
  proof: "Required proof",
  approver: "Approver",
  effective: "Effective date",
  reviewDate: "Next review",
  purpose: "Purpose",
  scope: "Scope and exclusions",
  roles: "Responsibilities by role",
  inputs: "Required inputs and prerequisites",
  definitions: "Definitions",
  references: "References and equipment",
  text: "Steps",
  success: "Acceptance criteria",
  exceptions: "Exceptions and corrective action",
  escalation: "When to stop and who to contact",
  records: "Records and retention",
  change: "Revision notes",
  trigger: "Start conditions",
  limits: "Prohibited actions and limits",
  schema: "Final response schema (JSON)",
  tools: "Allowed actions",
};
const agentNames = {
  scope: "Permitted actions and boundaries",
  purpose: "Objective",
  inputs: "Required parameters, data and context",
  text: "Steps and IF / THEN branches",
  exceptions: "Errors, retry limits and fallback",
  records: "Action → observation → feedback log and retention",
};
const toolsCatalog = () =>
  db.actions ?? [
    {
      name: "Project records",
      usage: "Read the chosen project’s task titles and status.",
    },
    {
      name: "Knowledge base",
      usage: "Look up a policy by reference when a requirement is unclear.",
    },
    {
      name: "Checklist validator",
      usage: "Check required fields before returning the report.",
    },
  ];
const sopType = (s) => (s.agent ? "Agentic" : "Business");
const sopVersion = (s) =>
  Number.isSafeInteger(s.version) && s.version > 0 ? s.version : 1;
function sopInput(k, s, agent) {
  const label = (agent && agentNames[k]) || fieldNames[k];
  if (k === "identity")
    return `<div class="task-fields">${field("Procedure name", inp("title", s.name, "Procedure name", "required"))}${field("Owner", select("assignee", db.people, s.owner ?? -1, "Owner"))}${field("Task type", select("kind", db.types, s.kind ?? 0, "Task type"))}</div>`;
  if (k === "tools")
    return `<div class="stack"><p class="muted">Select the only actions this procedure may use. An empty selection permits none.</p>${toolsCatalog()
      .map(
        (tool, i) => db.removedActions?.includes(i)
          ? (s.tools?.includes(i) ? `<p class="muted">Removed from the Library · ${esc(tool.name)}. Choose an available action for this edition.</p>` : "")
          : `<label class="check"><input type="checkbox" role="switch" name="tools" value="${i}" ${s.tools?.includes(i) ? "checked" : ""}><span>${esc(tool.name)}<small>${esc(tool.usage)}</small>${actionInfo(tool)}</span></label>`,
      )
      .join("")}</div>`;
  if (k === "effective" || k === "reviewDate")
    return field(
      label,
      `<input type="date" name="${k}" value="${esc(s[k] || "")}">`,
    );
  const val = k === "text" ? s.steps?.join("\n") : s[k];
  const hint =
    k === "text"
      ? agent
        ? "One step per line. Indent IF / THEN branches under their parent step."
        : "One step per line, in order."
      : k === "schema"
        ? "Enter a JSON Schema object."
        : "";
  return field(
    label,
    `<textarea name="${k}" rows="${k === "text" || k === "schema" ? 6 : 2}" ${k === "text" ? "required" : ""} placeholder="${hint}">${esc(val || "")}</textarea>`,
  );
}
function chooseSopSource() {
  const panel = document.createElement("dialog");
  panel.className = "alert-panel sop-source";
  panel.setAttribute("aria-label", "New SOP");
  panel.innerHTML = `<div class="stack"><div class="bar"><h2>New SOP</h2><button type="button" class="icon" aria-label="Cancel">${I("X")}</button></div>
    <p class="muted">Write your own procedure or adapt one from the catalog.</p>
    <div class="wrap">${btn("sop", "Start from scratch", "Plus", "primary")}
    ${procedureCases().some(t=>recipeFrom(t))?btn("fromCompleted","Reuse completed work","ListChecks","border"):""}
    ${btn("catalog", "Browse catalog or import", "BookOpen", "border")}</div></div>`;
  panel.querySelector('[data-a="sop"]').autofocus = true;
  panel.onclick = (event) => {
    if (event.target.closest("button")) panel.close();
  };
  panel.onclose = () => panel.remove();
  document.body.append(panel);
  openReview(panel);
}
function sopSaveDialog() {
  const panel = document.createElement("dialog");
  panel.className = "alert-panel sop-save";
  panel.setAttribute("aria-label", "Save SOP");
  panel.innerHTML = `<div class="stack">
    <h2>Review details</h2>
    <p class="muted">Publish to the library or keep a private draft. Review details are optional.</p>
    <div class="wrap"><button class="primary" value="publish">Publish SOP</button><button class="border" value="draft" formnovalidate>Save private draft</button><button type="button">Back to editing</button></div>
  </div>`;
  for (const button of panel.querySelectorAll('[type="button"]'))
    button.onclick = () => closeSopReview(panel);
  panel.oncancel = (event) => {
    event.preventDefault();
    closeSopReview(panel);
  };
  return panel;
}
function reviewSop(form, panel) {
  const fields = form.querySelector("fieldset:not([disabled]) .sop-review");
  panel.querySelector(".wrap").before(fields);
  fields.hidden = false;
  fields.querySelector("textarea").autofocus = true;
  openReview(panel);
  fields.querySelector("textarea").focus();
}
function closeSopReview(panel) {
  // Restore the active fields synchronously so an immediate format change copies them.
  const fields = panel.querySelector(".sop-review");
  fields.hidden = true;
  panel
    .closest("form")
    .querySelector("fieldset:not([disabled])")
    .prepend(fields);
  panel.close();
  panel.closest("form").querySelector("button.primary")?.focus();
}
function sopForm(s, draft = false) {
  // Drafts already in review can expose their extra fields inline.
  const extras = (agent) =>
    agent ? ["roles", "approver", "reviewDate", "proof"] : ["trigger", "proof"];
  const expanded = draft && extras(s?.agent).some((key) => s?.[key]);
  const sections = (agent) => {
    const extra = extras(agent);
    const review = `<div class="sop-fields sop-review" ${expanded ? "" : "hidden"}>${extra.map((k) => sopInput(k, s || {}, agent)).join("")}</div>`;
    return (
      review +
      (agent ? '<vk-agent-comparison></vk-agent-comparison>' : '') +
      (agent ? agentSections : businessSections)
        .map(
          ([title, keys], i) =>
            `<section><h2>${i + 1}. ${title}</h2><div class="sop-fields">${keys
              .filter((k) => !extra.includes(k))
              .map((k) => sopInput(k, s || {}, agent))
              .join("")}</div></section>`,
        )
        .join("")
    );
  };
  return (
    (missingActions(s).length ? `<p role="alert">Missing actions · ${esc(missingActions(s).join(", "))}</p>
      <label class="check"><input type="checkbox" name="resolvedActions"><span>I selected replacements or removed the need for these actions.</span></label>` : "") +
    (s?.base && procedures()[s.base.index] ? `<details><summary>Compare with version ${sopVersion(procedures()[s.base.index])}</summary>${sopDocument(procedures()[s.base.index])}</details>`:"")+
    (s && catalog.starterWarning(s)
      ? '<p role="status" class="danger">' +
        esc(catalog.starterWarning(s)) +
        "</p>"
      : "") +
    `<div class="bar">${s ? `<b>${sopType(s)} · ${draft ? "Draft" : "Version " + (sopVersion(s) + 1)}</b><input type="hidden" name="format" value="${s.agent ? "agent" : "business"}">` : '<label class="row">Format <select name="format"><option value="business">Business</option><option value="agent">Agentic</option></select></label>'}${draft ? `<button type="button" class="blue review-fields" aria-expanded="${expanded}">Review details${I("ChevronDown")}</button>` : ""}</div>` +
    (s ? [!!s.agent] : [false, true])
      .map(
        (agent) =>
          `<fieldset class="sop-doc" data-format="${agent ? "agent" : "business"}" ${agent !== !!s?.agent ? "hidden disabled" : ""}>${sections(agent)}</fieldset>`,
      )
      .join("")
  );
}
document.addEventListener("click", (event) => {
  const button = event.target.closest(".review-fields");
  if (!button) return;
  const expanded = button.getAttribute("aria-expanded") === "true";
  button.setAttribute("aria-expanded", String(!expanded));
  for (const panel of button.form.querySelectorAll(".sop-review"))
    panel.hidden = expanded;
});
function switchFormat(form, value) {
  const old = form.querySelector("fieldset:not([hidden])");
  const next = form.querySelector('[data-format="' + value + '"]');
  for (const input of old.elements) {
    const target = next.elements.namedItem(input.name);
    if (target && target.value !== undefined) target.value = input.value;
  }
  old.hidden = old.disabled = true;
  next.hidden = next.disabled = false;
  sopAccessReview(form);
}
// Recompute from the live catalog at publication. Never restore consent from a draft.
function sopAccessReview(form) {
  const [route, index, version] = form.dataset.form.split(":");
  const base = db.procedureDrafts?.[form.dataset.draft]?.base;
  const current = procedures()[base?.index ?? index];
  const prior = current?.retired ? [] : current?.tools ?? [];
  const restoring = route === "publishSop";
  const restored = version === "current" ? current : current?.history?.[version];
  const selected = restoring
    ? (version === "current" && !current?.retired ? [] : restored?.tools ?? [])
    : new FormData(form).getAll("tools").map(Number);
  const extra = selected.filter(i => !prior.includes(i));
  const existing = form.querySelector("[data-sop-access]");
  if (!extra.length) {
    existing?.remove();
    return null;
  }
  const catalog = toolsCatalog();
  const actions = extra.map(i => catalog[i]);
  const scope = JSON.stringify([base?.index ?? index, current?.version, selected, actions]);
  if (existing?.reviewScope === scope) return existing.querySelector("input");
  const section = document.createElement("section");
  section.className = "section stack";
  section.dataset.sopAccess = "";
  section.reviewScope = scope;
  section.innerHTML = '<h2>Added actions</h2>' + actions.map(tool =>
    tool ? '<div><b>' + esc(tool.name) + '</b><p>' + esc(tool.usage) + '</p>' +
      actionInfo(tool) + '</div>' : '<p>Action unavailable</p>'
  ).join("") + '<label class="check"><input type="checkbox" autocomplete="off"><span>Allow these actions in this edition</span></label>';
  const confirmation = section.querySelector("input");
  confirmation.disabled = extra.some(i => !catalog[i] || db.removedActions?.includes(i));
  if (existing) existing.replaceWith(section);
  else form.querySelector(":scope > .wrap:last-of-type").before(section);
  return confirmation;
}
function confirmSopAccess(form) {
  const box = sopAccessReview(form);
  if (!box || box.checked && !box.disabled) return true;
  if (box.disabled) toast("Choose available actions before publishing.");
  else {
    box.focus();
    toast("Review the added actions before publishing.");
  }
  return false;
}
function saveProcedure(f, data, b, privateDraft) {
  const agent = data.format === "agent";
  const fields = f.querySelector("fieldset:not([hidden])");
  for (const el of fields.elements)
    if (el.required && !el.value.trim()) {
      el.setCustomValidity("Enter a value.");
      el.reportValidity();
      return false;
    }
  if (agent && !privateDraft) {
    try {
      const schema = JSON.parse(data.schema);
      if (
        !schema ||
        Array.isArray(schema) ||
        schema.type !== "object" ||
        !schema.properties ||
        typeof schema.properties !== "object" ||
        Array.isArray(schema.properties)
      )
        throw Error();
    } catch {
      const el = fields.querySelector("[name=schema]");
      el.setCustomValidity(
        'Use a JSON object with "type": "object" and a "properties" object.',
      );
      el.reportValidity();
      return false;
    }
  } else if (
    data.reviewDate &&
    data.effective &&
    data.reviewDate < data.effective
  ) {
    const el = fields.querySelector("[name=reviewDate]");
    el.setCustomValidity(
      "Choose a review date on or after the effective date.",
    );
    el.reportValidity();
    return false;
  }
  const list = procedures();
  const drafts = (db.procedureDrafts ??= []);
  const draftIndex = f.dataset.draft;
  const priorDraft = drafts[draftIndex];
  const base =
    priorDraft?.base ??
    (b === undefined
      ? null
      : { index: Number(b), version: sopVersion(list[b]) });
  const prev = base ? list[base.index] : null;
  if (
    !privateDraft &&
    base &&
    (!prev || prev.retired || sopVersion(prev) !== base.version)
  ) {
    toast(
      "This SOP changed. Save privately and compare with the latest version.",
    );
    return false;
  }
  if(priorDraft?.correction && prev?.owner!==me){
    toast("Only the current SOP owner can review this suggestion.");
    return false;
  }
  const { history = [], ...prior } = prev || {};
  const entry = {
    agent,
    name: data.title.trim(),
    owner: +data.assignee,
    kind: +data.kind,
    steps: data.text
      .trim()
      .split("\n")
      .map((line) => line.trimEnd())
      .filter(Boolean),
    version: prev ? sopVersion(prev) + 1 : 1,
    history: prev ? [...history, prior] : [],
    updated: now(),
  };
  for (const k of Object.keys(fieldNames))
    if (k !== "text" && k !== "tools" && data[k] != null)
      entry[k] = data[k].trim();
  if(!agent && !privateDraft && entry.steps.some(recipeStep)){
    try{recipeFields(entry.steps);}catch(error){toast(error.message);return false;}
  }
  const source = f.starterSource || priorDraft || prev;
  const missing = missingActions(source);
  if (missing.length) {
    if (!data.resolvedActions) entry.missingActions = missing;
    else if (entry.limits) entry.limits = entry.limits.split("\n")
      .filter(line => !line.startsWith("Unavailable actions omitted · ")).join("\n");
  }
  if (source?.starterId) {
    entry.starterId = source.starterId;
    entry.starterVersion = source.starterVersion;
  }
  entry.tools = new FormData(f).getAll("tools").map(Number);
  if (privateDraft) {
    const { history, version, ...copy } = entry;
    drafts[draftIndex ?? drafts.length] = { ...copy, base, ...(priorDraft?.correction?{correction:true}:{}) };
    toast("Private draft saved");
    return true;
  }
  if (!confirmSopAccess(f)) return false;
  entry.change ||= prev ? "Updated " + entry.name : "First publication";
  entry.author = db.accounts[me].id;
  entry.allowed = entry.tools.map((i) => toolsCatalog()[i]);
  db.actions ??= toolsCatalog();
  db.sops = list;
  list[base?.index ?? list.length] = entry;
  if (priorDraft) drafts.splice(Number(draftIndex), 1);
  return true;
}
function sopDocument(s, index) {
  function heading(title, i) {
    const label = `<h2>${i + 1}. ${title}</h2>`;
    if (i !== 0 || index === undefined) return label;
    return `<div class="bar sop-heading">${label}${ib("sopActions:" + index, "SOP actions", "Ellipsis")}</div>`;
  }
  const sections = s.agent ? agentSections : businessSections;
  const renderField = (k) => {
    if (k === "identity")
      return `<p>${sopType(s)} · Version ${sopVersion(s)} · Owner ${esc(s.ownerName || db.people[s.owner] || "Unassigned")}</p>`;
    if (k === "text")
      return s.agent
        ? `<pre>${esc(s.steps.join("\n"))}</pre>`
        : `<ol class="steps">${s.steps.map((t) => `<li>${esc(t)}</li>`).join("")}</ol>`;
    if (k === "tools")
      return (
        (s.allowed || s.tools?.map((i) => toolsCatalog()[i]) || [])
          .map((t) => `<p><b>${esc(t.name)}</b> · ${esc(t.usage)}</p>${actionInfo(t)}`)
          .join("") || "<p>No tools permitted.</p>"
      );
    return s[k]
      ? `<div><b>${(s.agent && agentNames[k]) || fieldNames[k]}</b><p>${esc(s[k])}</p></div>`
      : "";
  };
  const author = db.accounts.find((a) => a.id === s.author);
  const credit = author
    ? `<p class="muted">Published by ${esc(author.name)} · ${esc(s.updated)}</p>`
    : "";
  return (
    (catalog.starterWarning(s)
      ? '<p class="danger">' + esc(catalog.starterWarning(s)) + "</p>"
      : "") +
    credit +
    `<div class="sop-doc">${sections.map(([title, keys], i) => `<section>${heading(title, i)}${keys.map(renderField).join("") || '<p class="muted">Not specified</p>'}</section>`).join("")}</div>`
  );
}
function sopSnapshot(s, libraryIndex) {
  const { history, ...document } = s;
  return {
    ...document,
    libraryIndex,
    ownerName: db.people[s.owner],
    allowed: s.allowed ?? (s.tools || []).map((i) => toolsCatalog()[i]),
  };
}

function sopDrafts() {
  return (db.procedureDrafts || [])
    .map(
      (s, i) =>
        `<section><h2>${esc(s.name)}</h2><p class="muted">Private draft${s.base ? " · Based on version " + esc(s.base.version) : ""}</p><div class="wrap">${btn("resumeSop:" + i, "Resume draft", "Pencil", "border")}${s.correction ? btn("discardCorrection:"+i,"Reject suggestion") : s.base ? btn("copyDraft:" + i, "Open as new SOP") : ""}</div></section>`,
    )
    .join("");
}
function sopPublishAction(i, version) {
  const current = procedures()[i];
  const selected = version === undefined ? current : current.history[version];
  const retired = version === undefined && !current.retired;
  const label = retired
    ? "Retire SOP"
    : "Publish version " + (sopVersion(current) + 1);
  const message = retired
    ? "Retired " + current.name
    : "Restored version " + sopVersion(selected);
  show(
    label,
    `<p>${esc(current.name)} · Current version ${sopVersion(current)}</p><p>${retired ? "This hides the start action. Existing tasks keep their instructions." : "This creates a new version. Existing tasks stay on the version they started with."}</p>` +
      field(
        "Change summary",
        inp("title", message, "Change summary", "required"),
      ),
    "publishSop:" + i + ":" + (version ?? "current"),
    label,
  );
}
function publishPrior(index, version, summary) {
  const current = procedures()[index];
  const { history = [], ...prior } = current;
  const selected = version === "current" ? prior : history[Number(version)];
  if (version !== "current" || current.retired) {
    const problem = procedureProblem({ ...selected, retired: false }, toolsCatalog(), db.removedActions);
    if (problem) { toast(problem); return false; }
  }
  saveLibraryDefaults();
  db.sops[index] = {
    ...selected,
    allowed: selected.allowed ?? (selected.tools || []).map((i) => toolsCatalog()[i]),
    retired: version === "current" && !current.retired,
    version: sopVersion(current) + 1,
    history: [...history, prior],
    author: db.accounts[me].id,
    updated: now(),
    change: summary,
  };
}
function sopPackage(s) {
  return {
    format: "veritas-playbook",
    version: 1,
    procedure: sopSnapshot(s),
    type: db.types[s.kind],
  };
}
function exportSop(s) {
  const data = sopPackage(s);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  a.download = "Veritas-SOP-v" + sopVersion(s) + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importSop(input) {
  const file = input.files[0];
  if (!file) return;
  input.value = "";
  try {
    if (file.size > 1024 * 1024) throw Error();
    const data = JSON.parse(await file.text());
    if (input.isConnected && !cannotEditBoard()) reviewSopPackage(data);
  } catch {
    toast("Choose a valid Veritas playbook JSON file up to 1 MB.");
  }
}
function reviewSopPackage({format, version, procedure: s, type}, copy = false) {
    if (
      format !== "veritas-playbook" ||
      version !== 1 ||
      typeof s.name !== "string" ||
      !s.name.trim() ||
      !Array.isArray(s.steps) ||
      !s.steps.length ||
      !s.steps.every((step) => typeof step === "string" && step.trim())
    )
      throw Error();
    const entry = {
      name: copy ? "Copy of " + s.name : s.name,
      agent: s.agent === true,
      steps: s.steps,
      kind: Math.max(0, db.types.indexOf(type)),
      owner: -1,
      tools: [],
    };
    if (
      typeof s.starterId === "string" &&
      Number.isSafeInteger(s.starterVersion)
    ) {
      entry.starterId = s.starterId;
      entry.starterVersion = s.starterVersion;
    }
    for (const key of Object.keys(fieldNames))
      if (!["tools", "text"].includes(key) && typeof s[key] === "string")
        entry[key] = s[key];
    if (s.missingActions !== undefined && !Array.isArray(s.missingActions)) throw Error();
    const missing = [...missingActions(s)], available = [];
    for (const tool of s.allowed || []) {
      if (typeof tool.name !== "string" || typeof tool.usage !== "string")
        throw Error();
      const i = toolsCatalog().findIndex(
        (t,slot) => !db.removedActions?.includes(slot) && Object.keys(t).length===Object.keys(tool).length && Object.keys(t).every(key=>t[key]===tool[key]),
      );
      if (i < 0) missing.push(tool.name);
      else available.push(tool.name);
    }
    if (missing.length) {
      entry.missingActions = [...new Set(missing)];
      if (entry.missingActions.length > 100 || !missing.every(x => typeof x === "string" && x.trim())) throw Error();
      entry.limits = entry.limits?.split("\n").filter(line => !line.startsWith("Unavailable actions omitted · ")).join("\n");
      entry.limits = [
        entry.limits,
        "Unavailable actions omitted · " + entry.missingActions.join(", "),
      ]
        .filter(Boolean)
        .join("\n");
    }
    if (copy) entry.change = "";
    show(
      copy ? "Copy SOP" : "Review imported SOP",
      `<p>Choose a local owner and check the task type before publishing. No workflow will start.</p>${available.length ? `<p>Choose the local actions to allow. The original used ${esc(available.join(", "))}.</p>` : ""}` +
        sopForm(entry, true),
      "sop",
      "Publish SOP",
    );
    $(".screen form").starterSource = entry;
}
function compareSopEditions(before, after) {
  const values = (s) => ({
    Name: s.name,
    Format: sopType(s),
    Owner: db.people[s.owner] || "Unassigned",
    "Task type": db.types[s.kind],
    ...Object.fromEntries(Object.entries(fieldNames)
      .filter(([k]) => k !== "text" && k !== "tools")
      .map(([k, label]) => [label, s[k] || ""])),
    Steps: s.steps.join("\n"),
    Actions: sopSnapshot(s).allowed.map(t => [
      t.name, t.usage, t.effect, t.approval,
      ...actionFields.map(([key, label]) => t[key] && label + " · " + t[key]),
    ].filter(Boolean).join("\n")).join("\n"),
    "Missing actions": missingActions(s).join("\n"),
  });
  const a = values(before), b = values(after);
  const changes = Object.keys(a).filter(k => a[k] !== b[k]);
  const edition = (s, value) => '<b>Version ' + sopVersion(s) + '</b><p>' +
    esc(value || "None").replaceAll("\n", "<br>") + '</p>';
  return '<details><summary>Compare with version ' + sopVersion(after) +
    '</summary><div class="sop-doc">' + (changes.map(k => '<section><h2>' +
    esc(k) + '</h2>' + edition(before, a[k]) + edition(after, b[k]) +
    '</section>').join("") || "<p>No content changes.</p>") + '</div></details>';
}
document.addEventListener("change", ({ target }) => {
  if (target.id === "import-sop") void importSop(target);
});

function openCatalog() {
  const { choices: starters, guidance, sourceRevision, checkedOn, referenceStatus } =
    catalog;
  const templates = starters
    .map((s, i) => {
      const draft = catalog.starterDraft(s, db.types);
      return `<section class="section" data-entry data-tags="${esc(s.type)}"><h3>${esc(s.name)}</h3><p>${esc(s.purpose)}</p>
       <details class="project-guide"><summary>Steps and example</summary>
       <ol class="steps">${s.steps.map((step) => "<li>" + esc(step) + "</li>").join("")}</ol>
       ${s.references ? "<p>Suggested skills · " + esc(s.references.split("\n").join(", ")) + "</p>" : ""}<p>Example · ${esc(s.example)}</p><p>Expected result · ${esc(s.success)}</p>
       <details><summary>Developer view</summary><pre>${esc(JSON.stringify(draft, null, 2))}</pre></details></details>
       ${cannotEditBoard() ? "" : btn("starter:" + i, "Use starter", "Plus", "border")}</section>`;
    })
    .join("");
  const links = guidance
    .map((r) => {
      const flag = referenceStatus(r),
        starter = starters.find((s) => s.id === r.starter);
      return `<section class="section" data-entry data-tags="${esc(r.topics + " " + r.file)}">
    <h3><a class="blue" target="_blank" rel="noopener noreferrer" href="https://github.com/BradGroux/veritas-kanban/blob/${sourceRevision}/docs/${r.file}">${esc(r.title)} ${I("ArrowUpRight")}</a></h3>
    <p>${esc(r.owner)} · Review every ${r.days} days</p>
    <small>${starter ? "Starter · " + esc(starter.name) : "Reference only"}</small>
    ${flag ? '<p class="danger">' + esc(flag) + "</p>" : ""}</section>`;
    })
    .join("");
  show(
    "SOP catalog",
    `<div class="sop-catalog"><div class="wrap catalog-search"><label class="field grow">Search the catalog<input type="search" placeholder="Title, topic or owner"></label>${cannotEditBoard() ? "" : btn("importSop", "Import SOP", "FolderOpen", "border") + '<input id="import-sop" aria-label="Import SOP file" type="file" hidden accept=".json">'}</div><p role="status"></p>
    <div data-group><h2>Starters</h2>${templates}</div><div data-group><h2>Source documents</h2>
    <p class="muted">Links open the original guidance on GitHub. References checked ${checkedOn}. Owners and review intervals are suggested defaults.</p>${links}</div></div>`,
  );
  const root = $(".sop-catalog"),
    input = root.querySelector("input");
  input.oninput = () => {
    const terms = input.value.trim().toLowerCase().split(/\s+/);
    let count = 0;
    for (const el of root.querySelectorAll("[data-entry]")) {
      const text = (
        el.textContent +
        " " +
        (el.dataset.tags || "")
      ).toLowerCase();
      el.hidden = !terms.every((term) => text.includes(term));
      if (!el.hidden) count++;
    }
    for (const group of root.querySelectorAll("[data-group]"))
      group.hidden = !group.querySelector("[data-entry]:not([hidden])");
    root.querySelector("[role=status]").textContent = count
      ? count + (count === 1 ? " result" : " results")
      : "No matches. Try another topic or owner.";
  };
  input.oninput();
}
function useStarter(i) {
  if (cannotEditBoard()) return;
  const s = catalog.starterDraft(catalog.choices[i], db.types);
  show(
    "Review starter",
    "<p>Choose an owner and task type. Review the example and replace it with your own details.</p>" +
      sopForm(s, true),
    "sop",
    "Publish SOP",
  );
  $(".screen form").starterSource = s;
  $(".screen form").dataset.starter = i;
}

// Only references and the owner's wording enter the draft. Never copy task bodies.
function procedureCases() {
  return db.tasks.filter(t => !t.bin && activeProject(t.p));
}
function proposeSteps(index) {
  const current=procedures()[index];
  if(current.retired || current.owner!==me || cannotEditBoard())return;
  const cases=procedureCases();
  if(cases.length<2)return toast("Choose two different tasks after the correction happens again.");
  const options='<option value="">Choose a task</option>'+cases.map(t=>
    `<option value="${t.id}">VK-${t.id} · ${esc(t.title)}</option>`).join("");
  show("Propose a change",
    `<h2>${esc(current.name)} · Version ${sopVersion(current)}</h2>
    <p>Choose two tasks that needed the same correction. Only the task numbers go into the revision notes.</p>
    <label class="field">First example<select name="first" required>${options}</select></label>
    <label class="field">Second example<select name="second" required>${options}</select></label>
    <h2>Current steps</h2><ol class="steps">${current.steps.map(s=>"<li>"+esc(s)+"</li>").join("")}</ol>
    <label class="field">Proposed steps<textarea name="text" required rows="5">${esc(current.steps.join("\n"))}</textarea></label>
    <label class="field">When this applies<textarea name="scope" required>${esc(current.scope||"")}</textarea></label>
    <label class="field">Exceptions<textarea name="exceptions" required>${esc(current.exceptions||"")}</textarea></label>
    <p class="muted">Only this SOP will change after you review and publish the draft. Existing tasks keep their instructions.</p>`,
    "suggestSop:"+index+":"+sopVersion(current),"Save private draft");
}
function prepareRevision(index, version, data) {
  const current=procedures()[index];
  if(!current || current.retired || cannotEditBoard())return toast("Choose an active SOP.");
  const selected=data?current:current.history[version];
  const {history,version:prior,author,allowed,retired,...draft}=structuredClone(selected);
  draft.base={index,version:sopVersion(current)};
  draft.updated=now();
  if(data){
    if(current.owner!==me || draft.base.version!==version)return toast("Reopen the latest version to compare your changes.");
    const ids=[data.first,data.second];
    if(new Set(ids).size!==2 || !ids.every(id=>procedureCases().some(t=>String(t.id)===id)))
      return toast("Choose two different tasks.");
    draft.steps=data.text.trim().split("\n").map(s=>s.trimEnd()).filter(s=>s.trim());
    if(!draft.steps.length || JSON.stringify(draft.steps)===JSON.stringify(current.steps))
      return toast("Change the steps to include the correction.");
    draft.scope=data.scope.trim();
    draft.exceptions=data.exceptions.trim();
    if(!draft.scope || !draft.exceptions)return toast("Describe the scope and exceptions.");
    draft.change="Correction from VK-"+data.first+" and VK-"+data.second;
    draft.correction=true;
  }else draft.change="Restored version "+sopVersion(selected);
  (db.procedureDrafts??=[]).push(draft);
  save();
  go("library",1);
  toast("Private draft saved");
}

function fromCompletedTask() {
  const choices=procedureCases().filter(t=>recipeFrom(t));
  if(!choices.length)return toast("Finish a task with a completed checklist first.");
  show("Reuse completed work",
    `<label class="field">Completed task<select name="source">${choices.map(t=>`<option value="${t.id}">VK-${t.id} · ${esc(t.title)}</option>`).join("")}</select></label>
     <p>Only the order and common actions carry over. Names, values, files and permissions stay on the original task.</p>
     <h2>Steps to copy</h2><ol class="steps"></ol>`,"extractRecipe","Edit recipe");
  const form=screens.at(-1).content.querySelector("form");
  function preview(){
    const selected=choices.find(t=>String(t.id)===form.elements.source.value);
    form.querySelector("ol").innerHTML=recipeFrom(selected).map(line=>"<li>"+esc(line)+"</li>").join("");
  }
  form.elements.source.onchange=preview;
  preview();
}
function editRecipe(id){
  const steps=recipeFrom(procedureCases().find(t=>String(t.id)===id));
  if(!steps)return toast("Choose completed work again.");
  show("Edit recipe",'<p>Name each input in the steps. For example, use {{text:Product}}, {{number:Units}} or {{date:Deadline}}. Reuse a name to ask once. Keep private values out of the instructions.</p>'+
    sopForm({name:"",steps,owner:me,kind:0,agent:false,tools:[]},true),"sop","Publish SOP");
}
function bindRecipe(form,s){
  delete form.recipeReady;
  if(!s||s.agent||!s.steps.some(recipeStep))return;
  const box=form.querySelector(".compose-checks");
  const section=document.createElement("section");
  section.className="stack";
  const list=document.createElement("ol");
  list.className="steps";
  const fields=new Map();
  try{
    for(const [name,type] of recipeFields(s.steps)){
      const label=document.createElement("label");
      label.className="field";
      label.textContent=name;
      const input=document.createElement("input");
      input.type=type;
      input.autocomplete="off";
      input.required=true;
      input.maxLength=180;
      if(type==="number")input.step="any";
      label.append(input);
      section.append(label);
      fields.set(name,input);
    }
  }catch(error){
    section.textContent=error.message;
  }
  section.append(list);
  if (!db.boardOnly) section.append(document.createElement("vk-agent-comparison"));
  box.querySelector("h2").after(section);
  for(const el of box.querySelectorAll(".step-list,.add-step,[data-adapt]"))el.hidden=true;
  const message=document.createElement("small");
  message.textContent="These values will appear on the task. Leave out passwords and access codes.";
  section.prepend(message);
  function update(){
    const text=form.elements.text;
    let lines=s.steps;
    text.value="";
    try{
      lines=fillRecipe(s.steps,new Map([...fields].map(([k,input])=>[k,input.value])));
      text.value=lines.join("\n");
    }catch{}
    list.replaceChildren(...lines.map(line=>{
      const row=document.createElement("li");
      row.textContent=line;
      return row;
    }));
    return !!text.value;
  }
  section.oninput=update;
  form.recipeReady=update;
  update();
}
