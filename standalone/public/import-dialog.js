import {backupIdentity,digest,retryRecord,readRecords,saveRecord,prepareRecord,observed,committed} from "./migration-receipts.js";
import {
  planMigration,
  migrationLimit,
  attachSelected,
  reconciliation,
  capacity,
} from "./migrate.js";
import {
  limit,
  parseIssues,
  previewIssues,
  applyIssues,
  rollbackCandidates,
} from "./imports.js";
export function openImport(initial, migrate = false) {
  const panel = document.createElement("dialog");
  panel.className = "sync-warning issue-import";
  panel.setAttribute("aria-labelledby", "issues-heading");
  panel.innerHTML = `<div class="bar"><h2 id="issues-heading">Import issues</h2><button type="button" class="icon" aria-label="Close import">${I("X")}</button></div>
 <div class="stack">
 <label class="field">Destination project<select name="destination">${db.projects.map((name, i) => (activeProject(i) ? `<option value="${i}" ${initial === i ? "selected" : ""}>${esc(name)}</option>` : "")).join("")}</select></label>
 <details open id="sources"><summary>Source</summary><div class="stack">
 <label class="field">Export format<select name="format"><option value="jira">Jira CSV</option><option value="linear">Linear CSV</option><option value="github">GitHub JSON</option></select></label>
 <label class="field" hidden>Default repository<input name="repo" placeholder="owner/repository"></label>
 <p class="muted">Choose a UTF-8 file or paste up to 500 issues (1 MB). Only the reference and title are imported. Status starts at To do. Labels and assignments are skipped.</p>
 <label class="field">Export file<input name="file" type="file" accept=".csv,.json"></label>
 <label class="field">Paste export<textarea name="raw" rows="4"></textarea></label>
 </div></details>
 <div id="mapping" class="wrap"></div><div id="summary" role="status"></div>
 <div id="rows" tabindex="0" role="region" aria-label="Import report" hidden></div>
 <p role="alert" class="danger"></p>
 <div class="wrap import-actions"><button class="primary" id="preview-import">Preview</button><button id="apply-import" class="primary" hidden>Import</button><button id="cancel-import">Cancel</button></div>
 <div class="stack" id="past"></div></div>`;
  const find = (s) => panel.querySelector(s);
  const [dest, format] = panel.querySelectorAll("select");
  const repo = find("[name=repo]"),
    file = find("[name=file]"),
    raw = find("textarea"),
    alert = find("[role=alert]"),
    summary = find("#summary"),
    list = find("#rows"),
    mapping = find("#mapping"),
    apply = find("#apply-import"),
    past = find("#past"),
    cancel = find("#cancel-import");
  let plan, phase, committedRevision, journalEntry, taskHash;
  const owner = session.accounts[me].id;
  const destination = session.workspace;
  const authorized=()=>!ending && destination===session.workspace && owner===session.accounts[me].id && db.accounts[me].role==="owner";
  async function showReceipts(){
    if(!authorized())return;
    try{
      const records=(await readRecords(destination,owner)).sort((a,b)=>b.created-a.created);
      if(!records.length||!panel.isConnected||!authorized())return;
      const section=document.createElement("details");
      section.innerHTML="<summary>Previous migrations on this device</summary>";
      for(const entry of records){
        const line=document.createElement("p");
        const check=document.createElement("button");
        check.type="button";
        check.className="border";
        check.textContent="Check receipt";
        const note=document.createElement("span");
        note.textContent=new Date(entry.created).toLocaleString()+" · "+entry.phase+" ";
        check.onclick=async()=>{
          if(!authorized()||!panel.isConnected)return;
          line.querySelector("[data-end-retry]")?.remove();
          check.disabled=true;
          try{
            const {receipt}=await api("migration-receipt",{workspace:destination,mutation:entry.mutation});
            const state=await api("state");
            if(!authorized()||!panel.isConnected)return;
            const outcome=observed(entry,state,receipt);
            if(outcome==="committed"){
              const current=committed(entry,receipt.revision);
              await saveRecord(current);
              note.textContent="Saved at revision "+receipt.revision+". Verify the imported files and a separate restore. ";
              check.textContent="Download private record";
              check.onclick=()=>{if(authorized()&&panel.isConnected)downloadJSON(current,"VERITAS-migration-receipt.json")};
            }else if(outcome==="retry"){
              note.textContent="No receipt. Select the same export, backup report and files to review a retry. ";
              const stop=document.createElement("button");
              stop.type="button";
              stop.dataset.endRetry="";
              stop.textContent="End this retry";
              stop.onclick=async()=>{
                if(!authorized()||!panel.isConnected)return;
                stop.disabled=check.disabled=true;
                try{
                  const current=await api("migration-receipt",{workspace:destination,mutation:entry.mutation});
                  const latest=await api("state");
                  if(!authorized()||observed(entry,latest,current.receipt)!=="retry")throw Error();
                  await saveRecord({...entry,phase:"stopped"});
                  note.textContent="Retry stopped. Original record retained. ";
                  stop.remove();
                  check.remove();
                }catch{
                  note.textContent="Could not verify the original state. Check the receipt again. ";
                  stop.remove();
                  check.disabled=false;
                  check.focus();
                }
              };
              line.append(stop);
            }else note.textContent="The board or receipt differs. Stop and compare the backup and board. ";
          }catch{note.textContent="Receipt unavailable. Reconnect before retrying. "}
          finally{check.disabled=false}
        };
        line.append(note,check);
        section.append(line);
      }
      past.append(section);
    }catch{alert.textContent="Private migration history is unavailable. Check device storage."}
  }
  function migrationStep(step) {
    find("#issues-heading").textContent = step;
    panel.scrollTop = 0;
  }
  if (migrate) {
    migrationStep("1. Prepare your 6.4 export");
    find("#sources summary").textContent = "Select files";

    find("#sources").insertAdjacentHTML(
      "afterend",
      `<section id="reconciliation" class="stack" hidden>
    <div><button type="button" class="border" id="download-map">Download preview report</button></div>
    <p class="muted">Keep this report private. It includes task titles, file names and IDs.</p>
    <label class="wrap"><input type="checkbox" id="backup-ready">I verified my 6.4 backup and reviewed who can see these tasks and files.</label></section>`,
    );
    find("#backup-ready").onchange = (e) => {
      apply.disabled = !plan?.backupId || !e.target.checked;
    };
    find("#download-map").onclick = () =>
      downloadJSON(
        reconciliation(plan, phase, committedRevision),
        "VERITAS-migration-" + phase + ".json",
      );
    dest.closest("label").hidden =
      format.closest("label").hidden =
      raw.closest("label").hidden =
        true;
    file.accept = ".json";
    file.closest("label").firstChild.textContent = "Export file (tasks.json)";
    file
      .closest("label")
      .insertAdjacentHTML(
        "afterend",
        '<label class="field">Backup report (rehearsal.json, required to import)<input name="inventory" type="file" accept=".json"></label><label class="field">Original attachment files (optional, up to 256 KiB each)<input name="attachments" type="file" multiple></label>',
      );
    find("[name=inventory]").onchange = reset;
    find("[name=attachments]").onchange = reset;
    find("#sources .muted").textContent =
      "Choose data/sqlite/tasks.json (up to 64 MiB) from your 6.4 export. Add rehearsal.json from the backup check before importing. Preview shows the changes without saving them.";
  }
  let source,
    request,
    receipt,
    busy = false,
    load = 0;
  const project = () => Number(dest.value);
  const columns = () =>
    source.origin === "github"
      ? source.mapping
      : [...mapping.querySelectorAll("select")].map((s) =>
          s.value === "" ? -1 : Number(s.value),
        );
  function reset() {
    source = plan = null;
    if (migrate) {
      migrationStep("1. Prepare your 6.4 export");
      find("#reconciliation").hidden = true;
      find("#backup-ready").checked = false;
      find("#sources summary").textContent = "Select files";
      apply.disabled = true;
    } else find("#sources summary").textContent = "Source";
    alert.textContent =
      summary.textContent =
      list.textContent =
      mapping.textContent =
        "";
    list.hidden = apply.hidden = true;
  }
  function batches() {
    if (migrate) return;
    past.replaceChildren();
    const groups = new Map();
    for (const t of db.tasks) {
      const r = t.importRef;
      if (!r || r.project !== project()) continue;
      if (!groups.has(r.batch)) groups.set(r.batch, []);
      groups.get(r.batch).push(t);
    }
    if (!groups.size) return;
    past.innerHTML =
      "<h2>Previous imports</h2><p class='muted'>Undo moves unchanged tasks to Archive. Edited or linked tasks stay in place. Archived references still count as duplicates.</p>";
    for (const [batch, tasks] of [...groups].reverse()) {
      const row = document.createElement("div");
      row.className = "bar";
      const ref = tasks[0].importRef;
      const label = [...format.options].find(option => option.value === ref.origin)?.textContent;
      row.innerHTML = `<span>${esc(label ?? ref.origin)} · VK-${tasks[0].id} · ${tasks.length} imported</span><button class="border">Review batch</button>`;
      row.querySelector("button").onclick = () => {
        reset();
        const ids = new Set(
          rollbackCandidates(db, batch, project()).map((t) => t.id),
        );
        summary.textContent =
          ids.size +
          " to archive · " +
          (tasks.length - ids.size) +
          " preserved";
        list.hidden = false;
        list.innerHTML = tasks
          .map(
            (t) =>
              `<p>VK-${t.id} · ${esc(t.title)} · ${ids.has(t.id) ? "Archive" : "Keep"}</p>`,
          )
          .join("");
        apply.textContent = "Archive " + ids.size + " tasks";
        apply.hidden = !ids.size;
        apply.onclick = () => write(batch);
        find("#sources").open = false;
        panel.scrollTop = 0;
        list.focus({ preventScroll: true });
      };
      past.append(row);
    }
  }
  function review() {
    apply.hidden = list.hidden = true;
    alert.textContent = summary.textContent = "";
    try {
      const rows = previewIssues(db, project(), source, columns(), repo.value);
      const errors = rows.filter((r) => r.error).length,
        duplicates = rows.filter((r) => r.duplicate).length;
      const count = rows.length - errors - duplicates;
      summary.textContent = `${count} new · ${duplicates} duplicate · ${errors} invalid`;
      list.innerHTML = rows.map((r) => {
        const prefix = "Row " + r.row + " · ";
        if (r.error) return "<p>" + prefix + esc(r.error) + " · Skipped" + "</p>";
        const ref = esc(r.ref.repo) + " " + esc(r.ref.externalId);
        if (!r.comparison) {
          const outcome = r.duplicate ? "Duplicate · Skipped" : "New";
          return "<p>" + prefix + outcome + " · " + ref + " · " + esc(r.title) + "</p>";
        }
        const { task, conflict, original, current } = r.comparison;
        const outcome = conflict ? "Title conflict" : "Proposed title edit";
        return `<p><strong>${prefix}${outcome} · ${ref}</strong>
          <br>Original · ${esc(original)}
          <br>VK-${task} now · ${esc(current)}
          <br>Incoming · ${esc(r.title)}
          <br>Skipped. Review the title on VK-${task}.</p>`;
      }).join("");
      list.hidden = false;
      apply.hidden = !count;
      apply.textContent =
        "Import " + count + (count === 1 ? " task" : " tasks");
      const {workspace, version, revision} = session;
      apply.onclick = () => write(undefined, {workspace, version, revision});
    } catch (e) {
      alert.textContent = e.message;
    }
  }
  async function preview() {
    reset();
    try {
      if (migrate) {
        const proposed = {
          ...planMigration(db, raw.value),
          revision: session.revision,
          version: session.version,
        };
        const selected = Array.from(find("[name=attachments]").files);
        busy = panel.inert = true;
        try {
          const inventory = find('[name=inventory]').files[0];
          if (inventory) {
            if (inventory.size > migrationLimit) throw Error('Choose a backup report up to 64 MiB.');
            let report;
            try {
              report = JSON.parse(await inventory.text());
            } catch {
              throw Error('Choose a readable rehearsal.json file from the 6.4 backup check.');
            }
            proposed.backupId = await backupIdentity(report, proposed.workspace, taskHash, proposed.report.length);
          }
          await attachSelected(proposed, selected);
        } finally {
          busy = panel.inert = false;
        }
        plan = {
          ...proposed,
          destination: session.workspace,
          selected: new Set(selected.map((f) => f.name)),
          tasksById: new Map(proposed.tasks.map((t) => [t.legacyId, t])),
        };
        plan.capacity = capacity(
          plan,
          db.people[me],
          session.personal ? migrationLimit : (session.saveBytes ?? 8388608),
        );
        const { bytes, limit: maximum, fits } = plan.capacity;
        phase = "preview";
        find("#sources").open = false;
        find("#sources summary").textContent = "Change selected files";
        find("#reconciliation").hidden = false;
        migrationStep("2. Review changes");
        const count = (n, noun) => n + " " + noun + (n === 1 ? "" : "s");
        summary.textContent =
          bytes.toLocaleString() +
          " of " +
          maximum.toLocaleString() +
          " bytes · " +
          "New projects and files will be visible to everyone on this board. Comments become description text. Reassign people manually. There is no batch undo. " +
          plan.workspace +
          " · " +
          selected.length +
          " of " +
          count(plan.attachments.length, "attachment") +
          " selected · " +
          count(plan.projects, "new project") +
          " · " +
          count(plan.tasks.length, "task") +
          " · " +
          count(plan.report.length - plan.tasks.length, "deleted row") +
          " skipped";
        list.hidden = false;
        list.innerHTML = plan.report
          .map(
            (r) =>
              "<p>" +
              esc(
                r.source +
                  " → " +
                  (r.disposition ||
                    r.target +
                      " · " +
                      r.project +
                      " · " +
                      r.title +
                      " · " +
                      r.from +
                      " → " +
                      r.to +
                      " · " +
                      r.area +
                      ` · Type: ${r.sourceType} → ${r.type}` +
                      ` · Priority: ${r.sourcePriority} → ${r.priority}` +
                      ` · Tracked time: ${r.sourceSeconds} s → ${r.minutes} min` +
                      (r.discardedSeconds ? ` · ${r.discardedSeconds} s left in the backup only` : "") +
                      " · Selected files: " +
                      (plan.tasksById
                        .get(r.source)
                        ?.sources?.map((f) => f.name)
                        .join(", ") || "none") +
                      " · Original metadata in backup: " +
                      (r.backupFields.join(", ") || "none")),
              ) +
              "</p>",
          )
          .join("");
        find("#backup-ready").closest("label").hidden = !fits || !plan.backupId;
        summary.textContent += plan.backupId
          ? ' · Backup ' + plan.backupId.slice(0, 12)
          : ' · Preview only. Open Change selected files and add rehearsal.json to import.';
        if (!fits)
          alert.textContent =
            "Over the save limit. Keep all projects together. Omit optional files or ask the host to check VERITAS_SAVE_MIB. Keep 6.4 until verified.";
        else if (bytes >= maximum * 0.8)
          alert.textContent =
            "This import would use at least 80% of the save limit. Leave room for future edits.";
        apply.hidden = !plan.tasks.length || !fits || !plan.backupId;
        apply.textContent = "Import " + plan.tasks.length + " tasks";
        apply.onclick = () => write();
        list.focus({ preventScroll: true });
        return;
      }
      source = parseIssues(format.value, raw.value);
      if (source.origin === "github")
        mapping.textContent = "number → ID · title → Task title";
      else
        mapping.innerHTML = ["External ID", "Task title"]
          .map(
            (name, i) =>
              `<label class="field grow">${name}<select><option value="">Choose column</option>${source.headers.map((h, j) => `<option value="${j}" ${source.mapping[i] === j ? "selected" : ""}>${j + 1} · ${esc(h)}</option>`).join("")}</select></label>`,
          )
          .join("");
      review();
      find("#sources summary").textContent =
        format.selectedOptions[0].textContent + " · Edit source";
      find("#sources").open = false;
      panel.scrollTop = 0;
      (mapping.querySelector("select") || list).focus({ preventScroll: true });
    } catch (e) {
      alert.textContent = e.message;
    }
  }
  async function write(batch, reviewed) {
    if (busy) return;
    busy = true;
    panel.inert = true;
    let sent = false;
    alert.textContent = "";
    try {
      await savingDone;
      if (failed || queued || saving || cannotEditBoard())
        throw Error("Check editing access and finish saving changes first.");
      if (!request) {
        if (
          migrate &&
          (!plan ||
            !plan.backupId ||
            !plan.capacity.fits ||
            !find("#backup-ready").checked ||
            plan.destination !== session.workspace ||
            session.revision !== plan.revision ||
            session.version !== plan.version ||
            db.accounts[me]?.role !== "owner")
        )
          throw Error("Workspace changed. Preview again.");
        if (!migrate && !batch) {
          if (!reviewed || reviewed.workspace !== session.workspace)
            throw Error("Close the import and select the right workspace.");
          if (reviewed.revision !== session.revision || reviewed.version !== session.version) {
            alert.textContent = "Workspace changed. Preview again.";
            apply.textContent = "Refresh preview";
            apply.onclick = review;
            return;
          }
        }
        const data = migrate ? plan.data : structuredClone(db);
        const tasks = migrate
          ? plan.tasks
          : batch
            ? rollbackCandidates(data, batch, project())
            : applyIssues(
                data,
                project(),
                source,
                columns(),
                repo.value,
                crypto.randomUUID(),
              );
        if (!tasks.length) throw Error("Review the batch again.");
        if (batch) tasks.forEach(archiveTask);
        taskLinks.prunePins(data, data);
        request = {
          mutation: crypto.randomUUID(),
          revision: session.revision,
          version: session.version,
          name: data.people[me],
          data,
        };
        receipt =
          tasks.length +
          (batch ? " archived" : " imported") +
          " · VK-" +
          tasks.map((t) => t.id).join(", VK-");
      }
      if(migrate){
        if(!authorized()||plan.destination!==destination)throw Error("Workspace changed. Review the destination again.");
        if(!journalEntry){
          const entry=await prepareRecord(plan,request,raw.value,owner,reconciliation(plan,"unconfirmed"));
          const match=retryRecord(await readRecords(destination,owner),entry);
          if(match){
            const {receipt}=await api("migration-receipt",{workspace:destination,mutation:match.mutation});
            const current=await api("state");
            if(observed(match,current,receipt)!=="retry")throw Error("Check the saved receipt before importing again.");
            request.mutation=match.mutation;
          }
          const record=match||entry;
          await saveRecord(record);
          journalEntry=record;
        }
        if(!authorized()||session.revision!==request.revision||session.version!==request.version)
          throw Error("Check the migration receipt before continuing.");
      }
      sent = true;
      const updated = await api("save", request);
      if (migrate) {
        phase = "committed";
        await saveRecord(committed(journalEntry,updated.revision)).catch(()=>{ /* Recover from the durable unconfirmed record. */ });
        committedRevision = updated.revision;
        find("#download-map").disabled = false;
        find("#download-map").textContent = "Download import report";
        find("#backup-ready").closest("label").hidden = true;
        migrationStep("3. Save your ID map");
      }
      if (
        session.revision !== request.revision ||
        session.version !== request.version ||
        saving ||
        queued
      ) {
        if (migrate) {
          apply.hidden = true;
          find("#sources").hidden = true;
          cancel.textContent = "Done";
          summary.textContent =
            "Saved. Download the report before closing, then reload to see other changes.";
          return;
        }
        panel.close();
        toast("Import saved. Refreshing changes.");
        return;
      }
      Object.assign(session, updated);
      db = request.data;
      acknowledged.set(session, structuredClone(db));
      request = null;
      summary.textContent = receipt;
      if (batch) list.hidden = true;
      alert.textContent = "";
      cancel.disabled = false;
      find(".icon").disabled = false;
      apply.hidden = true;
      find("#sources").hidden = mapping.hidden = true;
      dest.disabled = true;
      cancel.textContent = "Done";
      batches();
      render();
      panel.scrollTop = 0;
    } catch (e) {
      if (!sent || (e.status >= 400 && e.status < 500)) {
        alert.textContent = e.message;
        request = null;
        journalEntry=undefined;
        apply.hidden = true;
      } else {
        alert.textContent =
          "Save unconfirmed. Retry the same request or reload to check the board.";
        for (const control of panel.querySelectorAll(
          "button,input,select,textarea",
        ))
          control.disabled = control !== apply && control !== cancel;
        if (migrate) {
          phase = "unconfirmed";
          find("#sources").hidden = true;
          find("#download-map").disabled = false;
          find("#download-map").textContent = "Download unconfirmed report";
        }
        apply.textContent = "Retry";
      }
    } finally {
      panel.inert = false;
      busy = false;
    }
  }
  panel.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  cancel.onclick = find(".icon").onclick = () => panel.close();
  panel.onclose = () => {
    panel.remove();
    void syncWorkspace();
  };
  find("#sources").ontoggle = () => {
    if (find("#sources").open) reset();
  };
  panel.onchange = (e) => e.stopPropagation();
  panel.oninput = (e) => e.stopPropagation();
  file.onchange = async () => {
    const f = file.files[0];
    if (migrate) find("[name=attachments]").value = "";
    const token = ++load;
    reset();
    raw.value = "";
    if (!f) return;
    try {
      if (f.size > (migrate ? migrationLimit : limit)) throw Error();
      const bytes = await f.arrayBuffer();
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const hash = migrate ? await digest(bytes) : undefined;
      if (token === load && panel.open) {
        taskHash = hash;
        raw.value = text;
      }
    } catch {
      if (token === load)
        alert.textContent = migrate
          ? "Choose tasks.json up to 64 MiB."
          : "Choose a UTF-8 file up to 1 MB.";
    }
  };
  raw.oninput = () => {
    load++;
    file.value = "";
    reset();
  };
  repo.oninput = reset;
  format.onchange = () => {
    reset();
    repo.closest("label").hidden = format.value !== "github";
  };
  dest.onchange = () => {
    if (source && !migrate && !find("#sources").open) review();
    else reset();
    batches();
  };
  mapping.onchange = review;
  find("#preview-import").onclick = preview;
  batches();
  document.body.append(panel);
  openReview(panel);
  if(migrate)void showReceipts();
}
