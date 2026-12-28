{
  const labels = {
    setup: "Created owner account",
    login: "Signed in",
    join: "Accepted invitation",
    recover: "Recovered account",
    issueToken: "Issued agent token",
    revokeToken: "Revoked agent token",
    invite: "Created invitation",
    resetMember: "Reset member access",
    operatorReset: "Reset owner access",
    role: "Changed role",
    logout: "Signed out",
    "revoke-browser": "Ended browser session",
    revoke: "Revoked invitation",
    restore: "Restored backup",
    denied: "Access denied",
    remove: "Removed member",
    password: "Changed password",
    projects: "Updated projects",
    taskTypes: "Updated task types",
    taskOrder: "Reordered tasks",
    templates: "Updated task templates",
    procedures: "Updated SOPs",
    actions: "Updated actions",
    goals: "Updated goals or checks",
    helpers: "Updated agent settings",
    discussion: "Added a board message",
    workspaceCreated: "Initialized workspace",
    profile: "Updated profile",
    recurrence: "Changed recurring work",
    addSkill: "Added skill",
    editSkill: "Edited skill",
    removeSkill: "Removed skill",
    addReference: "Added reference",
    editReference: "Edited reference",
    removeReference: "Removed reference",
    created: "Created task",
    edited: "Updated task",
    posted: "Posted a shared message",
  };
  function who(id) {
    if (id === "anonymous") return "Unknown visitor";
    if (id === "operator") return "Server operator";
    const account = db.accounts.find((a) => a.id === id);
    return account
      ? account.name + " (@" + account.username + ")"
      : "Former member · " + id.slice(0, 8);
  }
  function describe(row) {
    const actor =
      row.origin === "system"
        ? "Automation"
        : row.origin === "agent"
          ? "Agent"
          : who(row.actor);
    const parts = [labels[row.action] ?? "Workspace change"];
    if (row.category === "tasks" || row.category === "messages") {
      if (row.target != null && row.target >= 0) parts.push("VK-" + row.target);
      else if (row.project >= 0)
        parts.push(db.projects[row.project] ?? "Project " + (row.project + 1));
      else parts.push("Workspace");
    } else if (row.target && row.target !== row.actor) {
      parts.push(
        db.accounts.some((a) => a.id === row.target)
          ? who(row.target)
          : row.target.slice(0, 8),
      );
    }
    const fields = row.fields?.map((k) => historyModel.fields[k]).join(", ");
    return `<li><strong>${esc(parts.join(" · "))}</strong>
 ${row.action === "edited" && fields ? `<span>${esc(fields)}</span>` : ""}
 <span>${esc(actor)}</span><small>${esc(new Date(row.at).toLocaleString())}${row.revision != null ? " · Revision " + row.revision : ""}</small></li>`;
  }
  class AuditLog extends HTMLElement {
    // A board refresh should not reset a reader's filters, loaded pages or cursor.
    // Only reattach if the refreshed settings still provide the privileged control.
    preserveView() {
      if (!this.querySelector("details").open) return;
      const focused =
        this.contains(document.activeElement) && document.activeElement;
      return () => {
        const next = document.querySelector("vk-audit-log");
        if (!next) return;
        const actors = this.querySelector("[name=actor]");
        const selected = actors.value;
        actors.replaceChildren(...next.querySelectorAll("[name=actor] option"));
        actors.value = selected;
        next.replaceWith(this);
        if (focused) focused.focus({ preventScroll: true });
      };
    }
    connectedCallback() {
      if (this.list) return;
      this.innerHTML = `<details><summary>Audit log</summary>
   <div class="stack">
   <p>Shared changes and access events. Private chats, message text and field values stay out of the log.</p>
   <div class="wrap"><label class="field">Event type<select name="category"><option value="">All events</option><option value="access">Access</option><option value="tasks">Tasks</option><option value="workspace">Workspace</option><option value="messages">Shared messages</option></select></label>
   <label class="field">Actor<select name="actor"><option value="">Everyone</option>${db.accounts.map((a) => `<option value="${esc(a.id)}">${esc(who(a.id))}</option>`).join("")}<option value="operator">Server operator</option><option value="anonymous">Unknown visitor</option></select></label>
   <button class="border">Refresh log</button></div>
   <ol aria-label="Audit events"></ol><div class="wrap"><small role="status"></small><button class="border" hidden>Older events</button></div></div></details>`;
      this.list = this.querySelector("ol");
      this.status = this.querySelector("small");
      const [refresh, more] = this.querySelectorAll("button");
      const download = document.createElement("button");
      download.className = "border";
      download.textContent = "Export JSON";
      refresh.after(download);
      download.onclick = async () => {
        const filters = {
          actor: this.querySelector("[name=actor]").value,
          category: this.querySelector("[name=category]").value,
        };
        download.disabled = true;
        try {
          const events = [];
          let before = null;
          do {
            const page = await api("audit", { ...filters, before });
            if (!this.isConnected) return;
            events.push(...page.items);
            before = page.before;
          } while (before);
          const a = document.createElement("a");
          a.download = "veritas-audit.json";
          a.href = URL.createObjectURL(
            new Blob([JSON.stringify(events, null, 2)], {
              type: "application/json",
            }),
          );
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        } catch (e) {
          this.status.textContent = e.message;
        } finally {
          download.disabled = false;
        }
      };
      this.more = more;
      this.querySelector("details").ontoggle = (e) => {
        if (e.target.open) this.load();
        else {
          this.token = null;
          this.list.replaceChildren();
        }
      };
      this.onchange = refresh.onclick = () => this.load();
      more.onclick = () => this.load(this.before);
    }
    async load(before = null) {
      const token = (this.token = {});
      if (!before) this.list.replaceChildren();
      this.more.disabled = true;
      this.status.textContent = "Loading events…";
      try {
        const page = await api("audit", {
          category: this.querySelector("[name=category]").value,
          actor: this.querySelector("[name=actor]").value,
          before,
        });
        if (!this.isConnected || token !== this.token) return;
        this.before = page.before;
        this.list.insertAdjacentHTML(
          "beforeend",
          page.items.map(describe).join(""),
        );
        this.more.hidden = !page.before;
        this.more.disabled = false;
        const n = this.list.children.length;
        this.status.textContent = n
          ? n + " event" + (n === 1 ? "" : "s") + " shown"
          : "No matching events.";
      } catch (error) {
        if (!this.isConnected || token !== this.token) return;
        // A failed next page can be retried at the same cursor. Never retain
        // rows after permission loss or a change of filters.
        if (before && (error instanceof TypeError || error.status >= 500 || error.status === 429)) {
          this.more.disabled = false;
          this.status.textContent = (error.status ? error.message : "Connection lost.") +
            " Choose Older events to try again.";
          return;
        }
        this.before = null;
        this.list.replaceChildren();
        this.more.hidden = true;
        this.status.textContent = error.message;
      }
    }
  }
  customElements.define("vk-audit-log", AuditLog);
}
customElements.define(
  "vk-backups",
  class extends HTMLElement {
    connectedCallback() {
      this.innerHTML =
        '<h2>Automatic backups</h2><div class="wrap"><span role="status">Checking…</span><button class="border" type="button">Verify backup</button></div><small>The server keeps seven daily copies. Store a separate copy off this device.</small>';
      const button = this.querySelector("button"),
        status = this.querySelector("span");
      const check = async (verify) => {
        button.disabled = true;
        try {
          const { last, error, restoredAt } = await api("backups", { verify });
          status.textContent = error
            ? "Backup check failed. Check server storage and permissions."
            : last ? "Verified daily backup · " + last + " (UTC)" : "No daily backup recorded.";
          status.textContent += restoredAt
            ? " Last verified database restore · " + new Date(restoredAt).toLocaleString()
            : " No verified database restore recorded.";
        } catch (e) {
          status.textContent = e.message;
        } finally {
          button.disabled = false;
        }
      };
      button.onclick = () => check(true);
      check(false);
    }
  },
);
