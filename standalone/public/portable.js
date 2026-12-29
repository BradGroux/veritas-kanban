// Portable work is a handoff. Local backups and server recovery use different formats.
import { linkError } from "./links.js";
import { capacity, migrationLimit } from "./migrate.js";
const format = "veritas-work-transfer";
function requireValue(ok, message = "Choose an intact VERITAS work transfer.") {
  if (!ok) throw Error(message);
}
const text = (value) =>
  typeof value === "string" && value.trim() && !value.includes("\0");
export function portable(board, source, projects, includeDescriptions) {
  const tasks = board.tasks.filter((t) => projects.includes(t.p));
  requireValue(
    projects.length && projects.every((p) => text(board.projects[p])),
    "Choose a project.",
  );
  const error = linkError({ tasks });
  requireValue(
    !error,
    "Include every project referenced by the selected tasks.",
  );
  return {
    format,
    version: 1,
    source,
    projects: projects.map((i) => board.projects[i]),
    tasks: tasks.map((t) => ({
      id: t.id,
      project: projects.indexOf(t.p),
      title: t.title,
      type: board.types[t.type],
      priority: t.priority ?? 2,
      date: t.date,
      area: t.bin,
      stage: t.s,
      checks: t.checks.map(([label, checked]) => [label, checked]),
      parent: t.parent ?? null,
      links: (t.links ?? []).map(({ kind, target }) => ({
        v: 1,
        kind,
        target,
      })),
      description: includeDescriptions ? (t.desc ?? "") : "",
    })),
  };
}
export function prepareTransfer(board, file, destination) {
  requireValue(
    file?.format === format &&
      file.version === 1 &&
      text(file.source) &&
      Array.isArray(file.projects) &&
      file.projects.length &&
      file.projects.every(text) &&
      Array.isArray(file.tasks),
  );
  requireValue(
    file.source !== destination,
    "This transfer came from the current board.",
  );
  const data = structuredClone(board),
    projects = data.projects.length;
  const projectNames = new Set(data.projects.map((n) => n.toLowerCase()));
  for (const name of file.projects) {
    const label = "Imported · " + name;
    requireValue(
      !projectNames.has(label.toLowerCase()),
      "Project already exists. Compare the existing work before continuing.",
    );
    projectNames.add(label.toLowerCase());
    data.projects.push(label);
  }
  const ids = new Map(),
    known = new Set(board.tasks.map((t) => t.transferKey));
  let next = board.tasks.reduce((n, t) => Math.max(t.id, n), 0);
  for (const t of file.tasks) {
    requireValue(
      Number.isSafeInteger(t.id) && t.id >= 0 && Number.isSafeInteger(next + 1),
    );
    requireValue(
      !known.has(JSON.stringify([file.source, t.id])),
      "Previously imported task. No changes were made.",
    );
    ids.set(t.id, ++next);
  }
  requireValue(!linkError(file));
  const mapped = file.tasks.map((t) => {
    requireValue(
      Number.isInteger(t.project) &&
        t.project >= 0 &&
        t.project < file.projects.length &&
        text(t.title) &&
        text(t.type) &&
        typeof t.description === "string" &&
        (t.date === "" ||
          (typeof t.date === "string" &&
            /^\d{4}-\d{2}-\d{2}$/.test(t.date) &&
            !t.date.startsWith("0000") &&
            Number.isFinite(Date.parse(t.date)) &&
            new Date(t.date).toISOString().slice(0, 10) === t.date)) &&
        ["", "archive", "backlog"].includes(t.area) &&
        [0, 1, 2, 3].includes(t.stage) &&
        Array.isArray(t.links) &&
        Array.isArray(t.checks) &&
        t.checks.every(
          (c) => Array.isArray(c) && text(c[0]) && typeof c[1] === "boolean",
        ),
    );
    let type = data.types.findIndex(
      (x) => x.toLowerCase() === t.type.toLowerCase(),
    );
    if (type < 0) {
      type = data.types.push(t.type) - 1;
      data.order?.push(type);
    }
    return {
      id: ids.get(t.id),
      transferKey: JSON.stringify([file.source, t.id]),
      p: projects + t.project,
      title: t.title,
      desc: t.description,
      type,
      priority: t.priority ?? 2,
      date: t.date,
      bin: t.area,
      checks: t.checks.map(([label, checked]) => [label, checked]),
      s: t.stage === 2 ? 0 : t.stage,
      owner: -1,
      reviewer: -1,
      events: [],
      minutes: 0,
      output: "",
      ...(t.parent == null ? {} : { parent: ids.get(t.parent) }),
      links: t.links.map(({ kind, target }) => ({
        v: 1,
        kind,
        target: ids.get(target),
      })),
    };
  });
  data.tasks.push(...mapped);
  requireValue(!linkError(data));
  return { data, mapped };
}
export function openTransfer() {
  const panel = document.createElement("dialog");
  panel.className = "sync-warning issue-import";
  panel.setAttribute("aria-labelledby", "transfer-title");
  panel.innerHTML = `<div class="stack"><h2 id="transfer-title">Transfer work</h2>
 <div class="tabs" aria-label="Transfer direction" role="group">
   <button class="chosen" aria-pressed="true" aria-controls="transfer-out">Export</button>
   <button aria-pressed="false" aria-controls="transfer-in">Import</button>
 </div>
 <section id="transfer-out" class="stack">
   <h2>Choose projects</h2>
   <div id="choices"></div>
   <label class="wrap"><input type="checkbox" id="with-desc">Include task descriptions</label>
   <p class="muted">Check descriptions for private information before sharing the file.</p>
 </section>
 <section id="transfer-in" class="stack" hidden>
   <h2>Import projects</h2>
   <label class="field">VERITAS transfer file<input type="file" accept=".json"></label>
   <p class="muted">Preview the file before adding new projects to this workspace.</p>
 </section>
 <details class="project-guide"><summary>What gets copied? ${I("ChevronDown")}</summary>
   <dl class="transfer-info">
     <dt>Included</dt><dd>Project names, tasks, types, dates, priorities, stages, checklists and links.</dd>
     <dt>Stays in the original workspace</dt><dd>Chats, history, approvals, results, files, automations and Library items.</dd>
     <dt>After import</dt><dd>Assign owners and recheck completed work. Tasks in review return to To do.</dd>
   </dl>
 </details>
 <p role="alert" class="danger"></p><p role="status"></p>
 <div id="rows" role="region" aria-label="Work transfer preview" tabindex="0" hidden></div>
 <div class="wrap"><button class="border" id="export-plan">Preview export</button><button class="primary" hidden></button><button id="exit-transfer">Cancel</button></div></div>`;
  const q = (s) => panel.querySelector(s),
    preview = q("#rows"),
    apply = q(".primary"),
    status = q("[role=status]"),
    error = q("[role=alert]"),
    input = q("[type=file]");
  q("#choices").innerHTML = db.projects
    .map(
      (name, i) =>
        `<label class="wrap"><input type="checkbox" value="${i}">${esc(name)}${db.archived?.includes(i) ? " (archived)" : ""}</label>`,
    )
    .join("");
  let pending = false;
  const reset = () => {
    apply.hidden = preview.hidden = true;
    error.textContent = status.textContent = preview.textContent = "";
    apply.onclick = null;
  };
  const directions = panel.querySelectorAll(".tabs button");
  for (const button of directions) {
    button.onclick = () => {
      if (pending || button.classList.contains("chosen")) return;
      reset();
      input.value = "";
      for (const tab of directions) {
        const chosen = tab === button;
        tab.classList.toggle("chosen", chosen);
        tab.setAttribute("aria-pressed", String(chosen));
        q("#" + tab.getAttribute("aria-controls")).hidden = !chosen;
      }
      q("#export-plan").hidden = q("#transfer-out").hidden;
    };
  }
  const guard = async (fn) => {
    if (pending) return;
    pending = panel.inert = true;
    try {
      await savingDone;
      requireValue(
        !saving &&
          !queued &&
          !failed &&
          panel.open &&
          !cannotEditBoard() &&
          db.accounts[me]?.role === "owner",
        "Wait for saving or check owner access.",
      );
      await fn();
    } catch (e) {
      reset();
      error.textContent =
        e instanceof SyntaxError ? "Invalid JSON file." : e.message;
    } finally {
      pending = panel.inert = false;
    }
  };
  function show(file, plan) {
    const { revision, version, workspace } = session,
      board = db;
    const message = plan
      ? session.personal
        ? "Only this personal profile can see the copy."
        : "Everyone on this board can see the copy."
      : "Anyone with the file can read it.";
    status.textContent =
      file.projects.length +
      " projects · " +
      file.tasks.length +
      " tasks. " +
      message +
      " New projects are active. Review every field before continuing.";
    preview.hidden = apply.hidden = false;
    const groups = file.projects.map(
      (n) => "<h3>" + esc((plan ? "Imported · " : "") + n) + "</h3>",
    );
    file.tasks.forEach((row, i) => {
      const task = plan?.mapped[i] ?? row;
      const summary = [
        row.type,
        stages[task.s ?? row.stage],
        ["Urgent", "High", "Normal", "Low"][task.priority],
        task.bin ?? row.area,
        row.date,
        task.parent && "Parent VK-" + task.parent,
        ...task.links.map(
          (l) => taskLinks.linkKinds[l.kind][0] + " VK-" + l.target,
        ),
      ].filter(Boolean);
      groups[row.project] +=
        "<p><b>VK-" +
        row.id +
        (plan ? " → VK-" + task.id : "") +
        " · " +
        esc(row.title) +
        "</b><br>" +
        esc(summary.join(" · ")) +
        (row.description ? "<br>" + esc(row.description) : "") +
        row.checks
          .map(
            ([label, checked]) => "<br>" + (checked ? "☑ " : "☐ ") + esc(label),
          )
          .join("") +
        "</p>";
    });
    preview.innerHTML = groups.join("");
    requestAnimationFrame(() => preview.focus());
    apply.textContent = plan
      ? "Import into new projects"
      : "Download work transfer";
    apply.onclick = () =>
      guard(async () => {
        requireValue(
          board === db &&
            session.workspace === workspace &&
            session.revision === revision &&
            session.version === version,
          "Board changed. Preview again.",
        );
        if (!plan) return downloadJSON(file, "VERITAS-work.json", 0);
        const { data } = plan;
        const size = capacity(
          { revision, version, data },
          data.people[me],
          session.personal ? migrationLimit : (session.saveBytes ?? 8388608),
        );
        requireValue(size.fits, "Transfer exceeds board capacity.");
        let updated;
        try {
          updated = await api("save", {
            mutation: crypto.randomUUID(),
            revision,
            version,
            name: data.people[me],
            data,
          });
        } catch (e) {
          if (!e.status)
            throw Error(
              "Save unconfirmed. Reload and check for imported projects before retrying.",
            );
          throw e;
        }
        if (
          board === db &&
          revision === session.revision &&
          version === session.version &&
          !saving &&
          !queued
        ) {
          Object.assign(session, updated);
          db = data;
          acknowledged.set(session, structuredClone(db));
          render();
        }
        panel.close();
        toast("Transfer saved. Check the new projects.");
      });
  }
  q("#export-plan").onclick = () =>
    guard(async () => {
      reset();
      input.value = "";
      const indices = Array.from(
        q("#choices").querySelectorAll(":checked"),
        (x) => Number(x.value),
      );
      const file = portable(
        db,
        session.workspace,
        indices,
        q("#with-desc").checked,
      );
      requireValue(
        new Blob([JSON.stringify(file)]).size <= migrationLimit,
        "Transfer is larger than 64 MiB.",
      );
      show(file);
    });
  input.onchange = () =>
    guard(async () => {
      reset();
      const file = input.files[0];
      if (!file) return;
      requireValue(
        file.size <= migrationLimit,
        "Choose a transfer up to 64 MiB.",
      );
      const contents = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await file.arrayBuffer(),
        ),
      );
      show(contents, prepareTransfer(db, contents, session.workspace));
    });
  panel.onchange = (e) => {
    e.stopPropagation();
    if (e.target !== input) reset();
  };
  panel.oninput = (e) => e.stopPropagation();
  panel.oncancel = (e) => {
    if (pending) e.preventDefault();
  };
  q("#exit-transfer").onclick = () => panel.close();
  panel.onclose = () => {
    panel.remove();
    void syncWorkspace();
  };
  document.body.append(panel);
  openReview(panel);
}
