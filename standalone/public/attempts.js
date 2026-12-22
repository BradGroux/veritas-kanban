// A private reply is never itself a verification or a shared work product.
let inspectedRun;
function runPreview(t) {
  const agent = t.executor || preferredAgent();
  const repository = projectInfo(t.p).repository;
  const next = cannotEditBoard()
    ? "View only"
    : t.block
      ? "Resolve the blocker before starting work."
      : t.bin || t.s === 3
        ? "Reopen the task before starting work."
        : workflow.stop(t)
          ? "Review the stopped workflow before starting work."
          : sessionBusy(t)
            ? "Wait for the current session to finish."
            : "";
  const provider = assignments
    .helperChoices(
      db,
      t,
      db.accounts,
      session.local && !db.boardOnly ? session.engines : [],
    )
    .find((x) => x.agent && x.key === agent);
  const reason =
    next ||
    (macAgent() && "Choose " + chatProviders().join(" or ") + " in Chat.") ||
    (agent
      ? provider
        ? provider.limits.join(" · ")
        : "Provider unavailable"
      : session.engines.length
        ? "Choose a provider in Chat."
        : "No agent connected.");
  return `<div class="note">
  <strong>${esc(agent || (macAgent() ? "AI agents" : "No provider selected"))}</strong> · ${esc(reason || "Ready for preview")}
  <p>${esc(session.personal ? "Personal board" : session.team?.name || "Local workspace")} / ${esc(db.projects[t.p])}${repository ? " · " + esc(repository) : ""}</p>
  <small>Text only · No worktree access</small>
  ${next ? "" : macAgent() ? btn("askTask", "Ask AI in Chat", "MessageSquare", "border") : `<p>Review the draft in Chat. Sending it to a provider starts the session. Approval rules still apply.</p>${btn("askTask", "Ask in chat", "MessageSquare", "border")}`}
  </div>`;
}
class TaskAttempts extends HTMLElement {
  connectedCallback() {
    this.taskId = Number(this.dataset.task);
    if (inspectedRun?.task !== this.taskId) inspectedRun = undefined;
    // A manual check has no private reply. Run still offers the session picker.
    if (inspectedRun?.ref === null && taskSection === "Run")
      inspectedRun = undefined;
    this.onchange = (e) => {
      if (!e.target.matches("[data-run]")) return;
      inspectedRun = { task: this.taskId, ref: e.target.value };
      this.load();
    };
    this.onclick = (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.hasAttribute("data-refresh")) this.load();
      if (b.dataset.view) switchSection(b.dataset.view);
      if (b.dataset.record)
        goalEditor(
          task(),
          "record",
          b.dataset.goal,
          b.dataset.record,
          this.current.ref,
        );
    };
    this.load();
  }
  async load() {
    const t = task();
    const token = (this.token = {});
    if (
      inspectedRun?.ref === null ||
      !session.holders?.[this.taskId] ||
      !session.local ||
      browserBoard ||
      !t ||
      t.id !== this.taskId ||
      cannotEditBoard() ||
      !taskLinks.visibleTask(db, t)
    ) {
      this.replaceChildren();
      return;
    }
    const focus = this.contains(document.activeElement);
    this.current = null;
    this.textContent = "Checking sessions…";
    let response;
    try {
      response = await api("agent/attempts", {
        task: t.id,
        ref: inspectedRun?.ref,
      });
    } catch {}
    if (!this.isConnected || this.token !== token) return;
    if (!response) {
      this.innerHTML =
        '<button class="border" data-refresh>Retry loading sessions</button>';
      return;
    }
    const { items, current: r, reply } = response;
    this.current = r;
    if (!items.length) {
      this.replaceChildren();
      return;
    }
    const target = taskSection === "Run" ? "Results" : "Run";
    const trail = goalModel.evidenceTrail(db, t.id);
    const checks = r ? trail.filter((x) => x.result.run === r.ref) : [];
    const goals = [...goalModel.projectGoals(db.goalEvents).values()].filter(
      (g) => g.tasks.has(t.id),
    );
    const record =
      r?.status === "completed" && target === "Run"
        ? goals
            .flatMap((g) =>
              [...g.checks.values()].map(
                (c) =>
                  `<button class="border" data-record="${esc(c.id)}" data-goal="${esc(g.id)}">Record check · ${esc(c.title)}</button>`,
              ),
            )
            .join("")
        : "";
    this.innerHTML = `<section class="stack"><h2>Private sessions</h2>
   <label class="field">Agent attempt<select data-run>${r ? "" : "<option disabled selected>Attempt unavailable</option>"}${items.map((a) => `<option value="${a.ref}" ${a.ref === r?.ref ? "selected" : ""}>${esc(a.agent)} · ${a.mode} · ${a.ref.slice(0, 10)}</option>`).join("")}</select></label>
   ${
     r
       ? `<div class="note"><strong>${esc(squadStatus[r.status] || r.status)}</strong><small>${esc(new Date(r.at).toLocaleString())}</small>
    ${r.model ? "<small>Model · " + esc(r.model) + "</small>" : ""}
    ${target === "Run" && reply ? `<p class="private-reply">${esc(reply)}</p>` : ""}
    ${checks.length ? checks.map(({ result: c, status }) => `<p>${esc(c.title)} · ${status === "Passed" ? "Verified" : esc(status)} · ${attemptLink(t, c)}</p>`).join("") : "<p>Incomplete · No recorded checks for this session.</p>"}
   </div><div class="wrap">${record}<button class="border" data-view="${target}">View ${target}</button></div>`
       : ""
   }</section>`;
    if (focus) this.querySelector("select").focus({ preventScroll: true });
  }
}
customElements.define("vk-attempts", TaskAttempts);
