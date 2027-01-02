function libraryRow(name, details, controls) {
  return `<section class="library-row"><div><h2>${esc(name)}</h2>${details}</div><div class="wrap">${controls}</div></section>`;
}
// The action catalog is append-only. Published SOPs and task copies keep their slots.
const actionFields = [
  ["inputs", "Inputs", "Which records or parameters are needed?"],
  ["output", "Expected result", "What should the caller receive or verify?"],
  ["limits", "Limits", "Which projects, records or operations are off limits?"],
  ["failure", "On failure", "When should the agent stop and ask for help?"],
];
const actionEffects = [
  "Read only",
  "Create or update",
  "Send or publish",
  "Delete",
];
const approvalModes = ["Ask before each use", "No approval for reads"];
function actionInfo(t) {
  return [
    ["Effect", t.effect],
    ["Approval", t.approval],
    ["Runner", t.runner === "checklist.open" ? "Checklist worker" : ""],
    ...actionFields.map(([key, label]) => [label, t[key]]),
  ]
    .filter(([, value]) => value)
    .map(
      ([label, value]) =>
        '<small class="action-detail"><b>' +
        label +
        "</b> · " +
        esc(value) +
        "</small>",
    )
    .join("");
}
function actionRows() {
  const hidden = db.removedActions || [];
  const rows = toolsCatalog()
    .map((t, i) => {
      if (hidden.includes(i)) return "";
      const info = actionInfo(t);
      return libraryRow(t.name,
        `<p>${esc(t.usage)}</p>${info ? `<details><summary>Action details</summary>${info}</details>` : ""}`,
        favoriteButton("readAction:" + i) + (cannotEditBoard() ? "" :
          btn("addAction:" + i, "Edit", "Pencil") + btn("removeAction:" + i, "Remove", "", "muted")));
    })
    .join("");
  return (
    '<p class="muted">Actions describe what an agent may do in an SOP. Connect a supported runner in Access before using an action.</p>' +
    (db.boardOnly ? "" : btn("directory:automation", "Automation settings", "ArrowUpRight", "border")) +
    (rows || empty("No actions yet."))
  );
}
function actionEditor(i, remove) {
  const t = toolsCatalog()[i];
  if (remove)
    return show(
      "Remove action",
      `<p>Remove <b>${esc(t.name)}</b> from future selections?</p><p>Published SOPs and existing tasks keep their original instructions.</p>`,
      "removeAction:" + i,
      "Remove action",
    );
  const choice = (label, name, items) =>
    field(
      label,
      `<select name="${name}">${items.map((item) => `<option ${item === t?.[name] ? "selected" : ""}>${item}</option>`).join("")}</select>`,
    );
  show(
    t ? "Edit action" : "Add action",
    `<div class="library-form">
    ${field("Action name", inp("title", t?.name, "Action name", "required"))}
    ${field("When to use it", area(t?.usage, "When to use it"))}
    <div class="library-pair">${choice("Effect", "effect", actionEffects)}${choice("Approval", "approval", approvalModes)}</div>
    ${field("Runner", `<select name="runner"><option value="">Instructions only</option><option value="checklist.open" ${t?.runner === "checklist.open" ? "selected" : ""}>Checklist worker</option></select>`)}
    <div class="library-pair">${actionFields.map(([key, label, placeholder]) => field(label, `<textarea name="${key}" maxlength="4000" placeholder="${placeholder}">${esc(t?.[key])}</textarea>`)).join("")}</div>
    <small>${t ? "Published SOPs keep the original action. Select the replacement when revising an SOP." : "A checklist worker reads open items from a checklist you preview. Only the host owner can connect a worker."}</small></div>`,
    t ? "addAction:" + i : "addAction",
    t ? "Save changes" : "Add action",
  );
  const f = screens.at(-1).content.querySelector("form");
  const restrict = () => {
    const write = f.elements.effect.value !== actionEffects[0];
    f.elements.approval.options[1].disabled = write;
    f.elements.runner.options[1].disabled = write;
    if (write) {
      f.elements.approval.selectedIndex = 0;
      f.elements.runner.selectedIndex = 0;
    }
  };
  f.elements.effect.onchange = restrict;
  restrict();
}
function saveAction(i, remove, d) {
  if (cannotEditBoard()) return;
  const items = toolsCatalog();
  if (i !== undefined && (!items[i] || db.removedActions?.includes(+i)))
    return toast("Action unavailable.");
  if (
    !remove &&
    items.some(
      (t, j) =>
        j !== Number(i) &&
        !db.removedActions?.includes(j) &&
        t.name.toLowerCase() === d.title.trim().toLowerCase(),
    )
  )
    return toast("Choose a different action name.");
  const next = remove
    ? null
    : {
        name: d.title.trim(),
        usage: d.text.trim(),
        effect: d.effect,
        approval: d.approval,
        ...(d.effect === "Read only" && d.runner === "checklist.open" ? { runner: d.runner } : {}),
        ...Object.fromEntries(actionFields.map(([k]) => [k, d[k].trim()])),
      };
  if (
    next &&
    i !== undefined &&
    next.runner === items[i].runner &&
    Object.keys(next).every((key) => next[key] === items[i][key])
  )
    return action("close");
  db.actions = items;
  if (i !== undefined) (db.removedActions ??= []).push(+i);
  if (next) items.push(next);
  screens.length = 0;
  if (!remove) return commit("Action saved");
  saveWithUndo("Action removed", () => {
    db.removedActions = db.removedActions.filter((id) => id !== +i);
  });
  render();
}

const skillExample = {
  name: "reviewing-release-notes",
  summary:
    "Checks a release draft against supplied task records when a reviewer asks for a release accuracy check.",
  body: "Match each claim to a completed task. List supported claims with task IDs and flag discrepancies. If records are missing, ask the reviewer for them. Never publish the draft.",
  examples:
    "Draft says CSV export shipped. VK-4 is in review. Flag the claim and cite VK-4.",
  tests:
    "Verify that a completed task is cited. With no records, expect a request for evidence. Skip unrelated writing requests.",
};
const resourcesOf = (kind) =>
  (db.resources || []).filter((r) => r.kind === kind);
function resourceRows(kind) {
  const skill = kind === "Skill";
  const help = skill
    ? "Reusable instructions for agents. Review and download a skill as SKILL.md."
    : "Share briefs, glossaries and guidelines across skills and SOPs.";
  const rows = resourcesOf(kind)
    .map(
      (r) =>
        libraryRow(r.name, `<p>${esc(r.summary)}</p>`,
          btn("read" + kind + ":" + r.id, "Read " + kind.toLowerCase(), "", "border") +
          favoriteButton("read" + kind + ":" + r.id) +
          (cannotEditBoard() ? "" : btn("edit" + kind + ":" + r.id, "Edit", "Pencil") +
            btn("remove" + kind + ":" + r.id, "Remove", "", "muted"))),
    )
    .join("");
  const options =
    skill && !cannotEditBoard()
      ? `<div id="skill-options" class="wrap" hidden role="group" aria-label="New skill">
      <button type="button" data-a="editSkill" class="border">Blank skill</button>
      <select aria-label="Skill example"><option value="example">Review release notes</option>${skillStarters.map(s=>`<option value="${s.code}">${esc(s.title)}</option>`).join("")}</select>
      ${btn("editSkill:example", "Start with an example")}</div>`
      : "";
  return (
    options +
    (skill ? '<div class="wrap">' + btn("inventory", "Document this project", "FileText", "border") + btn("demoPlan", "Record demo", "Play", "border") + "</div>" : "") +
    '<p class="muted">' +
    help +
    "</p>" +
    (rows || empty("No " + kind.toLowerCase() + "s yet."))
  );
}
function referenceLinks(source) {
  const refs = resourcesOf("Reference").filter((r) =>
    typeof source === "number"
      ? r.sops.includes(source)
      : source.references.includes(r.id),
  );
  return refs.length
    ? '<div class="wrap"><b>References</b>' +
        refs
          .map((r) =>
            btn("readReference:" + r.id, esc(r.name), "BookOpen", "border"),
          )
          .join("") +
        "</div>"
    : "";
}
function skillFile(r) {
  return (
    [
      "---",
      "name: " + JSON.stringify(r.name),
      "description: " + JSON.stringify(r.summary),
      "---",
      "",
      r.body,
      r.examples && "\n## Examples\n" + r.examples,
      r.tests && "\n## Test cases\n" + r.tests,
    ]
      .join("\n")
      .trimEnd() + "\n"
  );
}
function openResource(a, id, version) {
  const skill = a.endsWith("Skill"),
    kind = skill ? "Skill" : "Reference",
    label = kind.toLowerCase();
  if (skill && a === "editSkill" && id === "example")
    id = $("#skill-options select")?.value || id;
  const starter = skill && a === "editSkill" && skillStarters.find(s => s.code === id);
  const example = starter || (skill && id === "example" && a === "editSkill");
  const r =
    version ??
    (example ? starter || skillExample : resourcesOf(kind).find((item) => item.id === id));
  if (id && !r) return toast("This item is unavailable.");
  if (a === "exportSkill") {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([skillFile(r)], { type: "text/markdown" }),
    );
    link.download = "SKILL.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    return;
  }
  const users = resourcesOf("Skill")
    .filter((item) => item.references.includes(id))
    .map((item) => item.name)
    .concat((r?.sops || []).map((i) => procedures()[i].name));
  const source = a === "readReference" && deliveries.source(r);
  if (a.startsWith("read"))
    return show(
      r.name,
      `<div class="library-read"><p class="muted">${esc(r.summary)}</p><p>${esc(r.body)}</p>
 ${source ? btn("openDeliverySource:" + r.id, "Open VK-" + source.task + " results", "", "border") : ""}
 ${[
   ["Examples", r.examples],
   ["Test cases", r.tests],
   ["Used by", users.join(", ")],
 ]
   .map(([heading, v]) => (v ? `<h2>${heading}</h2><p>${esc(v)}</p>` : ""))
   .join("")}
 ${skill ? skillHistory(r) + referenceLinks(r) + `<details class="skill-preview"><summary>Preview SKILL.md</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(skillFile(r))}</pre></details>` + "<small>Download includes instructions, examples and tests. Linked references stay in this workspace.</small><div>" + btn("exportSkill:" + id, "Download SKILL.md", "", "border") + "</div>" : ""}</div>`,
    );
  if (cannotEditBoard()) return;
  if (a.startsWith("remove"))
    return show(
      "Remove " + label,
      `<p>Remove <b>${esc(r.name)}</b> from the Library?</p>${users.length ? "<p>This will also unlink it from " + esc(users.join(", ")) + ".</p>" : ""}`,
      a + ":" + id,
      "Remove " + label,
    );
  const multiline = (key, title, max, required = false) =>
    field(
      title,
      `<textarea name="${key}" maxlength="${max}" ${required ? "required" : ""}>${esc(r?.[key])}</textarea>`,
    );
  const links = (skill ? resourcesOf("Reference") : procedures())
    .map((item, i) => {
      const key = skill ? "references" : "sops",
        value = skill ? item.id : i;
      return `<label class="check"><input type="checkbox" name="${key}" value="${value}" ${r?.[key]?.includes(value) ? "checked" : ""}><span>${esc(item.name)}</span></label>`;
    })
    .join("");
  const related = links
    ? `<section class="resource-links"><h2>${skill ? "References" : "Link to SOPs"}</h2>
      ${skill ? "" : "<p class='muted'>Choose where this reference appears.</p>"}${links}</section>`
    : "";
  const editor = skill
    ? `${field("Skill name", inp("title", r?.name, "Skill name", "required maxlength=64"))}
       <small>Use lowercase letters, numbers and single hyphens, like reviewing-release-notes.</small>
       ${multiline("summary", "What it does and when to use it", 1024, true)}
       ${starter ? '<small>Draft skill. Test it with fictional work first. Check the answer against your records.</small>' : ''}
       ${multiline("body", "Instructions", 32000, true)}
       <small>Chat and provider profiles use the instructions only. The SKILL.md download includes examples and tests.</small>
       <div class="library-pair">${multiline("examples", "Examples", 8000)}${multiline("tests", "Test cases", 8000)}</div>`
    : `${field("Reference name", inp("title", r?.name, "Reference name", "required maxlength=120"))}
       ${field("Summary", `<textarea name="summary" required maxlength="1024" placeholder="When should someone use this reference?">${esc(r?.summary)}</textarea>`)}
       ${field("Reference material", `<textarea name="body" required maxlength="32000" placeholder="Write or paste your guidelines, definitions or notes…">${esc(r?.body)}</textarea>`)}`;
  show(
    (r?.id ? "Edit " : "New ") + label,
    `<div class="resource-editor"><div class="library-form">${!skill && version && deliveries.source(version) ? '<p class="muted">Everyone on this board can read the saved reference. Leave private details in the original task.</p>' : ""}${editor}</div>${related}</div>`,
    a + (r?.id ? ":" + id : ""),
    "Save " + label,
  );
  if (!skill) {
    const panel=$(".screen .resource-editor .library-form");
    import("./reference-source.js").then(({referenceSource})=>{
      if(panel?.isConnected)referenceSource(panel);
    });
  }
  if (example) $(".screen form").dataset.example = starter?.code || "true";
}
function saveResource(a, id, f, d) {
  if (cannotEditBoard()) return;
  const items = (db.resources ??= []),
    kind = a.endsWith("Skill") ? "Skill" : "Reference";
  const i = items.findIndex((item) => item.id === id && item.kind === kind);
  if (id && i < 0) return toast("Item unavailable.");
  if (a.startsWith("remove")) {
    const [removed] = items.splice(i, 1);
    const links = items
      .filter((r) => r.references.includes(id))
      .map((r) => [r, r.references]);
    (db.resourceArchive ??= []).push({
      item: removed,
      links: links.map(([r]) => r.id),
    });
    for (const item of items)
      item.references = item.references.filter((ref) => ref !== id);
    screens.length = 0;
    saveWithUndo(kind + " removed", () => {
      db.resourceArchive.pop();
      items.splice(i, 0, removed);
      for (const [item, refs] of links) item.references = refs;
    });
    return render();
  } else {
    const name = d.title.trim();
    if (
      resourcesOf(kind).some(
        (r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase(),
      )
    )
      return toast("Choose a different name.");
    if (
      kind === "Skill" &&
      (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || /anthropic|claude/.test(name))
    )
      return toast(
        "Use lowercase words separated by hyphens without reserved names anthropic or claude.",
      );
    if (kind === "Skill" && /[<>]/.test(d.summary))
      return toast("Remove angle brackets from the description.");
    if (!d.body.trim() || !d.summary.trim())
      return toast("Enter a description and content.");
    const data = new FormData(f),
      sops = data.getAll("sops").map(Number);
    if (sops.length) saveLibraryDefaults();
    items[i < 0 ? items.length : i] = {
      ...(kind === "Skill" && i >= 0
        ? { versions: skillVersions(items[i]) }
        : {}),
      id: id || crypto.randomUUID(),
      kind,
      name,
      summary: d.summary.trim(),
      body: d.body.trim(),
      examples: d.examples?.trim() || "",
      tests: d.tests?.trim() || "",
      references: data.getAll("references"),
      sops,
    };
  }
  screens.length = 0;
  commit(kind + " saved");
}

function skillVersions(r) {
  const { name, summary, body, examples, tests, references } = r;
  return [
    ...(r.versions || []),
    { name, summary, body, examples, tests, references, at: Date.now() },
  ];
}
function skillHistory(r) {
  const past = r.versions ?? [];
  return (
    "<h2>Version " +
    (past.length + 1) +
    "</h2>" +
    past
      .map(
        (v, i) =>
          "<details><summary>Compare version " +
          (i + 1) +
          "</summary>" +
          ["name", "summary", "body", "examples", "tests", "references"]
            .map((k) => {
              const display = (x) =>
                k === "references"
                  ? x
                      .map(
                        (id) =>
                          db.resources.find((item) => item.id === id)?.name ??
                          "Removed reference",
                      )
                      .join(", ")
                  : x;
              return JSON.stringify(v[k]) === JSON.stringify(r[k])
                ? ""
                : "<h3>" +
                    esc(k) +
                    "</h3>" +
                    pair("Earlier", display(v[k])) +
                    pair("Current", display(r[k]));
            })
            .join("") +
          (cannotEditBoard()
            ? ""
            : btn(
                "restoreSkill:" + r.id + ":" + i,
                "Restore as draft",
                "",
                "border",
              )) +
          "</details>",
      )
      .reverse()
      .join("")
  );
}

function libraryArchive() {
  if (view === 1 || view === 5 || cannotEditBoard()) return "";
  const labels =
    view === 0
      ? (db.templateArchive ?? []).map((t) => t[0])
      : view === 2
        ? toolsCatalog().map((t, i) =>
            db.removedActions?.includes(i) ? t.name : null,
          )
        : (db.resourceArchive ?? []).map(({ item }) =>
            item.kind === (view === 3 ? "Skill" : "Reference")
              ? item.name
              : null,
          );
  const rows = labels
    .map((name, i) =>
      name
        ? '<div class="bar"><span>' +
          esc(name) +
          "</span>" +
          btn("restoreLibrary:" + i, "Restore", "", "border") +
          "</div>"
        : "",
    )
    .join("");
  return rows
    ? "<details><summary>Archive (" +
        labels.filter(Boolean).length +
        ")</summary>" +
        rows +
        "</details>"
    : "";
}
function changeArchive(a, i) {
  if (cannotEditBoard()) return;
  if (a === "archiveTemplate") {
    if (!db.templates[i]) return toast("Template unavailable.");
    (db.templateArchive ??= []).push(...db.templates.splice(i, 1));
    return commit("Template archived");
  }
  const duplicate = () =>
    toast("An active item already uses this name. Rename it first.");
  if (view === 0) {
    const saved = db.templateArchive?.[i];
    if (!saved) return toast("Archived template unavailable.");
    if (db.templates.some((t) => t[0] === saved[0]))
      return duplicate();
    db.templates.push(...db.templateArchive.splice(i, 1));
  } else if (view === 2) {
    if (!db.actions?.[i] || !db.removedActions?.includes(i)) return toast("Archived action unavailable.");
    if (
      db.actions.some(
        (t, j) =>
          !db.removedActions.includes(j) &&
          t.name.toLowerCase() === db.actions[i].name.toLowerCase(),
      )
    )
      return duplicate();
    db.removedActions = db.removedActions.filter((j) => j !== i);
  } else {
    const entry = db.resourceArchive?.[i];
    if (!entry || entry.item.kind !== (view === 3 ? "Skill" : "Reference")) return toast("Archived item unavailable.");
    const { item, links } = entry;
    if (
      resourcesOf(item.kind).some(
        (r) => r.name.toLowerCase() === item.name.toLowerCase(),
      )
    )
      return duplicate();
    db.resourceArchive.splice(i, 1);
    if (item.kind === "Skill") {
      for (const archived of db.resourceArchive)
        if (archived.item.kind === "Reference" && item.references.includes(archived.item.id) &&
            !archived.links.includes(item.id)) archived.links.push(item.id);
      item.references = item.references.filter(id => resourcesOf("Reference").some(r => r.id === id));
    } else {
      const archivedSkills = db.resourceArchive.map(entry => entry.item).filter(entry => entry.kind === "Skill");
      for (const skill of [...resourcesOf("Skill"), ...archivedSkills])
        if (links.includes(skill.id) && !skill.references.includes(item.id)) skill.references.push(item.id);
    }
    db.resources.push(item);
  }
  commit("Restored to Library");
}

function libraryEntries() {
  return [
    ...db.templates.map(([name, body], i) => ({
      name,
      kind: "Task template",
      key: "template:" + encodeURIComponent(name),
      action: (cannotEditBoard() ? "readTemplate:" : "use:") + i,
      terms: [body],
    })),
    ...procedures().flatMap((s, i) =>
      s.retired
        ? []
        : [
            {
              name: s.name,
              kind: "SOP",
              action: "readSop:" + i,
              terms: [s.purpose],
            },
          ],
    ),
    ...toolsCatalog().flatMap((t, i) =>
      db.removedActions?.includes(i)
        ? []
        : [
            {
              name: t.name,
              kind: "Action",
              action: "readAction:" + i,
              terms: [t.usage, t.inputs, t.output],
            },
          ],
    ),
    ...(db.workflows ?? []).filter((item) => !item.archived).map((item) => ({
      name: item.editions.at(-1).name,
      kind: "Workflow",
      key: "workflow:" + item.id,
      action: "openLibraryWorkflow:search:" + item.id,
      terms: [],
    })),
    ...(db.resources ?? []).map((r) => ({
      name: r.name,
      kind: r.kind,
      action: "read" + r.kind + ":" + r.id,
      terms: [r.summary, r.body, r.examples],
    })),
  ];
}
function favoriteButton(key) {
  const on = deviceItems("favorites").includes(key);
  const label=on?"Remove from favorites":"Add to favorites";
  return `<button type="button" data-a="favorite:${key}" class="icon ${on?"blue":"muted"}" title="${label}" aria-label="${label}" aria-pressed="${on}"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="${on?"currentColor":"none"}" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="m12 2 3.1 6.5 7.1 1-5.1 5 1.2 7-6.3-3.4-6.3 3.4 1.2-7-5.1-5 7.1-1Z"/></svg></button>`;
}
function toggleFavorite(key) {
  const keys = deviceItems("favorites");
  if (
    !homePreference(
      "favorites",
      JSON.stringify(
        keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key],
      ),
    )
  )
    return toast("Browser storage unavailable.");
  render();
}
function libraryFavorites() {
  const keys = deviceItems("favorites");
  const links = libraryEntries()
    .filter(
      (r) =>
        keys.includes(r.key ?? r.action),
    )
    .map((r) => btn(r.action, esc(r.name), "", "border"))
    .join("");
  return links ? '<div class="wrap"><b>Favorites</b>' + links + "</div>" : "";
}

function libraryWorkflowRows(source) {
  const management = source === "library" && !cannotEditBoard();
  const records = db.workflows ?? [];
  const row = (item) => {
    const current = item.editions.at(-1);
    const action = "openLibraryWorkflow:" + source + ":" + item.id;
    return libraryRow(current.name,
      `<p class="muted">Edition ${current.edition}${item.archived ? " · Archived" : ""}</p>`,
      btn(action, management && !item.archived ? "Edit workflow" : "Open workflow", "", "border") +
      (item.archived ? "" : favoriteButton("workflow:" + item.id)) +
      (management ? btn("toggleLibraryWorkflow:" + item.id, item.archived ? "Restore" : "Archive") : ""));
  };
  const active = records.filter(item => !item.archived).map(row).join("");
  const archive = management ? records.filter(item => item.archived) : [];
  return (active || empty("No workflows yet. Create one in Library.")) +
    (archive.length ? `<details class="project-guide"><summary>Archive (${archive.length})</summary>${archive.map(row).join("")}</details>` : "");
}
