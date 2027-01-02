// Compare candidates without launching a request or changing the accountable owner.
class HelperPicker extends HTMLElement {
  connectedCallback() {
    this.queue = { unverified: true };
    this.draw();
    this.onchange = (e) => {
      if (e.target === this.picker) this.describe();
    };
    this.onclick = (e) => {
      const button = e.target.closest("button");
      if (button?.hasAttribute("data-assign")) this.choose();
      if (button?.hasAttribute("data-clear")) this.choose(true);
      if (button?.hasAttribute("data-capacity")) this.load();
    };
    this.onsubmit = (e) => {
      e.preventDefault();
      this.update(new FormData(e.target));
    };
    if (session.engines.length && !db.boardOnly) this.load();
  }
  async load() {
    const request = (this.request = {});
    let status;
    try {
      status = await api("agent/capacity", {});
    } catch {
      status = { unverified: true };
    }
    if (!this.isConnected || request !== this.request) return;
    this.queue = status;
    const selected = this.picker.value;
    const focus = this.contains(document.activeElement);
    // Preserve an in-progress profile edit while checking capacity.
    const editor = this.querySelector("[data-summary] details[open]");
    if (editor) {
      editor.ontoggle = () => {
        if (!editor.open && editor.isConnected) {
          this.refreshOptions(this.picker.value);
          this.picker.focus({ preventScroll: true });
        }
      };
      return;
    }
    // Updating availability must not close a comparison or move focus out of it.
    const restoreFocus = focus && this.querySelector("[data-summary]").contains(document.activeElement);
    this.refreshOptions(selected);
    if (restoreFocus) this.picker.focus({ preventScroll: true });
  }
  options() {
    return assignments
      .helperChoices(
        db,
        task(),
        db.accounts,
        session.local ? session.engines : [],
        this.queue,
      )
      .filter((c) => !c.agent || !db.boardOnly);
  }
  draw(selected) {
    this.candidates = this.options();
    const t = task();
    this.innerHTML =
      '<div class="stack"><label class="field">Compare helpers<select></select></label><div class="stack" data-summary></div><div class="wrap">' +
      (t.executor && !db.boardOnly
        ? "<small>Task agent · " +
          esc(t.executor) +
          "</small>" +
          (session.local && me === 0
            ? '<button type="button" data-clear class="border">Clear agent</button>'
            : "")
        : "") +
      (session.engines.length && !db.boardOnly
        ? '<button type="button" class="blue" data-capacity>Check availability</button>'
        : "") +
      btn("section:Plan", "Back to plan") +
      "</div>" + (this.candidates.some(c=>c.agent) ? "<vk-agent-comparison></vk-agent-comparison>" : "") + "</div>";
    this.picker = this.querySelector("select");
    this.refreshOptions(selected, this.candidates);
  }
  refreshOptions(selected, candidates = this.options()) {
    this.candidates = candidates;
    this.picker.replaceChildren();
    for (const c of this.candidates) {
      this.picker.add(
        new Option(
          (c.agent ? "Agent · " : "") +
            c.name +
            (c.agent
              ? ""
              : db.accounts[c.slot].username
                ? " · @" + db.accounts[c.slot].username
                : "") +
            (c.matched
              ? " · Suggested"
              : c.limits.length
                ? " · Unavailable"
                : ""),
          c.key,
        ),
      );
    }
    if (this.candidates.some((c) => c.key === selected))
      this.picker.value = selected;
    this.describe();
  }
  describe() {
    const c = this.candidates[this.picker.selectedIndex],
      t = task();
    const summary = this.querySelector("[data-summary]");
    if (!c) {
      summary.textContent = "No eligible helpers.";
      return;
    }
    const profile = c.profile;
    const history = c.approved
      ? c.approved +
        " independently approved " +
        db.types[t.type] +
        " task" +
        (c.approved === 1 ? "" : "s") +
        " in this project"
      : "No independently approved work of this type here";
    const skills = profile?.types.map((i) => db.types[i]).join(", ");
    const role = db.accounts[me].role;
    const current = c.agent ? t.executor === c.key : t.owner === c.slot;
    const edit = c.agent
      ? role === "owner" && session.local
      : ["owner", "admin"].includes(role);
    const canAssign =
      !cannotEditBoard() && !current && !c.limits.length && t.s !== 3;
    const details = c.agent
      ? "Text replies only. Veritas sends board context and recent messages. It grants no tools."
      : "Workspace " +
        c.role +
        " · Uses existing board permissions. No extra tools or data access.";
    const why = c.matched
      ? c.approved
        ? history
        : db.types[t.type] + " is a declared skill"
      : c.limits.join(". ") ||
        "No recorded match for " +
          db.types[t.type] +
          (canAssign ? ". Manual selection available." : ".");
    summary.innerHTML =
      '<div role="status"><b>' +
      esc(c.matched ? "Suggested" : "Availability") +
      "</b><p>" +
      esc(why) +
      "</p></div>" +
      "<small>" +
      esc(
        c.total +
          (c.total === 1 ? " other open task" : " other open tasks") +
          " · " +
          c.load +
          (profile?.maxOpen ? " of " + profile.maxOpen : "") +
          " in this project" +
          (c.agent && c.key === db.defaultAgent ? " · Default agent" : ""),
      ) +
      "</small>" +
      (!c.matched || !c.approved ? "<p>" + esc(history) + "</p>" : "") +
      "<p>" +
      esc(details) +
      "</p>" +
      (c.agent && session.engines.includes(c.key)
        ? "<small>Local route configured. Provider connectivity untested.</small>"
        : "") +
      (skills && (!c.matched || c.approved || profile.types.length > 1)
        ? "<p>Declared skills · " + esc(skills) + "</p>"
        : "") +
      (profile?.limits
        ? "<p>Project guidance · " + esc(profile.limits) + "</p>"
        : "") +
      '<div class="wrap">' +
      (current
        ? "<b>" + (c.agent ? "Selected agent" : "Current owner") + "</b>"
        : canAssign
          ? '<button type="button" class="border" data-assign>' +
            (c.agent ? "Set task agent" : "Assign owner") +
            "</button>"
          : "") +
      (c.agent ? "<small>Nothing runs until you send in Ask AI.</small>" : "") +
      "</div>" +
      (edit ? this.editor(c) : "");
  }
  editor(c) {
    const r = c.profile;
    return (
      '<details class="project-guide"><summary>Project helper profile</summary><form class="stack"><p>Apply to ' +
      esc(c.name) +
      " in " +
      esc(db.projects[task().p]) +
      ".</p><b>Declared skills</b>" +
      db.types
        .map(
          (name, i) =>
            '<label class="check"><input type="checkbox" role="switch" name="types" value="' +
            i +
            '" ' +
            (r?.types.includes(i) ? "checked" : "") +
            ">" +
            esc(name) +
            "</label>",
        )
        .join("") +
      '<label class="field">Open task limit<input type="number" min="1" max="999" name="maxOpen" placeholder="No limit" value="' +
      (r?.maxOpen || "") +
      '"></label>' +
      '<label class="field">Data and tool guidance<textarea name="limits" maxlength="300">' +
      esc(r?.limits) +
      "</textarea></label>" +
      '<label class="check"><input name="suspended" type="checkbox" role="switch" ' +
      (r?.suspended ? "checked" : "") +
      ">Suspend suggestions and selection</label>" +
      (c.agent
        ? '<label class="check"><input name="budgetHold" type="checkbox" role="switch" ' +
          (r?.budgetHold ? "checked" : "") +
          ">Hold new assignments for budget review</label>"
        : "") +
      '<div><button class="border">Save profile</button></div></form></details>'
    );
  }
  update(data) {
    const key = this.picker.value,
      project = task().p;
    const profiles = (db.helperProfiles ??= []);
    const entry = {
      key,
      project,
      types: data.getAll("types").map(Number),
      maxOpen: Number(data.get("maxOpen")),
      limits: data.get("limits").trim(),
      budgetHold: data.has("budgetHold"),
      suspended: data.has("suspended"),
    };
    const existing = assignments.helperProfile(db, project, key);
    if (existing) profiles[profiles.indexOf(existing)] = entry;
    else profiles.push(entry);
    this.finish(key);
  }
  choose(clear = false) {
    const t = task();
    if (clear) {
      if (!session.local || me !== 0) return;
      t.executor = null;
    } else {
      const c = this.options().find((c) => c.key === this.picker.value);
      if (!c || cannotEditBoard() || c.limits.length || t.s === 3) {
        this.refreshOptions(this.picker.value);
        this.picker.focus({ preventScroll: true });
        return toast("Availability changed. Check the helper before assigning.");
      }
      if (c.agent) t.executor = c.key;
      else {
        if (t.decision) changeWork(t);
        t.owner = c.slot;
      }
    }
    this.finish(this.picker.value);
  }
  finish(key) {
    commit();
    const next = app.querySelector("vk-helpers");
    if (next) {
      next.draw(key);
      next.picker.focus({ preventScroll: true });
    }
  }
}
customElements.define("vk-helpers", HelperPicker);

// Imported observations are private and never set a task's executor.
customElements.define('vk-agent-comparison',class extends HTMLElement {
  connectedCallback(){
    if(this.firstChild)return;
    this.innerHTML=`<details class="project-guide"><summary>Compare agent results ${I('ChevronDown')}</summary>
      <div class="stack"><label class="field">Comparison file<input type="file" accept=".json,application/json"></label>
      <small>Choose a version 1 JSON file up to 1 MB. Results stay on this device and do not change access.</small>
      <p role="status"></p><div class="stack" data-comparison></div></div></details>`;
    const file=this.querySelector('input'),out=this.querySelector('[data-comparison]'),status=this.querySelector('[role=status]');
    out.style.overflowWrap='anywhere';
    file.oninput=e=>e.stopPropagation();
    file.onchange=async e=>{
      e.stopPropagation();
      const selected=file.files[0];
      out.replaceChildren();
      status.textContent='';
      if(!selected)return;
      if(selected.size>1048576){status.textContent='Choose a file up to 1 MB.';return;}
      try{
        const {renderComparison}=await import('./agent-cases.js');
        const input=JSON.parse(await selected.text());
        if(this.isConnected&&file.files[0]===selected) renderComparison(out,input);
      }catch(error){
        if(file.files[0]===selected)status.textContent=error.name==='Error'?error.message:'Choose a valid version 1 comparison file.';
      }
    };
  }
});
