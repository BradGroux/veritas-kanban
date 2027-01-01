// Coding work for a task linked to Board Chat. The server checks the member,
// their own worker, the owner setting and the task again when work starts.
const codingFiles = new Map();
const codingRequests = new Map();
const codingOpen = new Set();

class CodingWork extends HTMLElement {
  connectedCallback() {
    this.task = Number(this.dataset.task);
    this.workspace = session.workspace;
    this.actor = session.accounts[me].id;
    this.key = [this.workspace, this.actor, this.task].join("/");
    this.innerHTML = `<details${codingOpen.has(this.key) ? " open" : ""}><summary>Coding work</summary>
      <div data-body><small>Checking…</small></div><small role="status"></small></details>`;
    this.panel = this.firstElementChild;
    this.body = this.querySelector("[data-body]");
    this.panel.ontoggle = () => {
      codingOpen[this.panel.open ? "add" : "delete"](this.key);
      if (this.panel.open) this.load();
      else clearTimeout(this.timer);
    };
    this.oninput = (event) => {
      if (event.target.matches("[data-files]"))
        codingFiles.set(this.key, event.target.value);
    };
    this.onclick = (event) => {
      const button = event.target.closest("[data-coding]");
      if (button) this.act(button);
    };
    if (this.panel.open) this.load();
  }

  disconnectedCallback() {
    clearTimeout(this.timer);
    this.connection = null;
    this.replaceChildren();
  }

  current() {
    return this.isConnected && session?.workspace === this.workspace &&
      session.accounts[me]?.id === this.actor;
  }

  async call(command) {
    const reply = await api("native/coding", { workspace: this.workspace, version: 1, command },
      AbortSignal.timeout(10000));
    return reply.data;
  }

  say(text) {
    this.querySelector('[role="status"]').textContent = text;
  }

  async load() {
    clearTimeout(this.timer);
    if (!this.current()) return;
    const token = (this.token = {});
    let view;
    try {
      view = await this.call({ action: "view", task: this.task });
    } catch (error) {
      if (this.token !== token || !this.current()) return;
      if (!this.view) this.body.innerHTML = `<p>${esc(error.status ? error.message : "Could not load coding work.")}</p>`;
    }
    if (this.token !== token || !this.current()) return;
    if (view && JSON.stringify(view) !== this.drawn) {
      this.view = view;
      this.drawn = JSON.stringify(view);
      this.draw();
    }
    if (!this.panel.open) return;
    const active = this.view?.runs.some((run) => run.live);
    this.timer = setTimeout(() => this.load(), document.hidden ? 30000 : active ? 3000 : 10000);
  }

  draw() {
    const { worker, runs } = this.view;
    if (worker?.connected) this.connection = null;
    const active = document.activeElement;
    const field = this.contains(active) && active.matches("textarea, input")
      ? { name: active.getAttribute("aria-label"), from: active.selectionStart, to: active.selectionEnd, value: active.value }
      : null;
    const focused = this.contains(active) && active.dataset.coding;
    this.body.innerHTML = this.next() + (runs.length
      ? `<h3>Recent work</h3>${runs.map((run) => this.run(run)).join("")}` : "");
    if (field) {
      const input = [...this.querySelectorAll("textarea, input")]
        .find((item) => item.getAttribute("aria-label") === field.name);
      if (input) {
        input.value = field.value;
        input.focus({ preventScroll: true });
        input.setSelectionRange(field.from, field.to);
      }
    } else if (focused) {
      (this.querySelector(`[data-coding="${focused}"]`) || this.querySelector("summary"))
        .focus({ preventScroll: true });
    }
  }

  button(action, label, style = "border", value = "") {
    return `<button type="button" class="${style}" data-coding="${action}" data-value="${esc(value)}">${label}</button>`;
  }

  next() {
    const { edit, paused, owner, blocked, worker, runs, title, description } = this.view;
    if (runs[0]?.live) return "";
    if (!edit) return runs.length ? "" : "<p>No coding work yet.</p>";
    if (this.connection)
      return `<p>Save this connection to a private file on the computer with the repository. It is shown once.</p>
        <textarea readonly rows="4" aria-label="Worker connection">${esc(this.connection)}</textarea>
        ${this.button("copy", "Copy connection")}
        <p>Then run this on that computer:</p>
        <code>vk worker serve REPOSITORY PRIVATE_FOLDER &lt; connection.json</code>
        <p>Waiting for the worker…</p>${this.button("disconnect", "Cancel")}`;
    if (!worker)
      return `<p>Connect your own computer to run coding work. It uses your repository and your agent sign-in. Teammates can't use it.</p>
        <label class="field">Computer name<input data-name aria-label="Computer name" maxlength="60" autocomplete="off"></label>
        ${this.button("connect", "Connect computer", "primary")}`;
    const disconnect = this.button("disconnect", "Disconnect " + esc(worker.name), "border");
    if (paused)
      return owner
        ? `<p>Workers are paused. Allowing them lets editors run approved work on their own computers. It also resumes checklist workers.</p>
          ${this.button("allow", "Allow workers", "primary")}${disconnect}`
        : `<p>Workers are paused. Ask the workspace owner to allow them.</p>${disconnect}`;
    if (!worker.online || !worker.offer)
      return `<p>${esc(worker.name)} isn't ready. Check the message from <code>vk worker serve</code> on that computer.</p>${disconnect}`;
    if (blocked) return `<p>${esc(blocked)}</p>${disconnect}`;
    const offer = worker.offer;
    return `<h3>Review before running</h3>
      <dl>
        <dt>Repository</dt><dd>${esc(offer.repository)} at <code>${esc(offer.revision.slice(0, 12))}</code></dd>
        <dt>Worker</dt><dd>${esc(worker.name)}</dd>
        <dt>Agent</dt><dd>${esc(offer.agent)}</dd>
        <dt>Test command</dt><dd><code>${esc(offer.command)}</code></dd>
        <dt>Limits</dt><dd>${Math.round(offer.maxMillis / 60000)} minutes · ${Math.round(offer.maxPatchBytes / 1000)} KB patch · only the files listed</dd>
        <dt>Task sent to the agent</dt><dd class="coding-task"><b>${esc(title)}</b>${description ? "\n" + esc(description) : ""}</dd>
      </dl>
      <label class="field">Files it may change
        <textarea data-files rows="3" aria-label="Files it may change" placeholder="One path per line, such as src/price.js" spellcheck="false">${esc(codingFiles.get(this.key) || "")}</textarea>
      </label>
      <p>Work runs in a private copy. The patch and test output go to Results for review. Your repository stays unchanged.</p>
      ${this.button("approve", "Approve and run", "primary")}${disconnect}`;
  }

  run(run) {
    const label = { queued: "Waiting for the worker", leased: "Preparing", running: "Working",
      succeeded: "Ready for review", failed: "Stopped", cancelled: "Cancelled" }[run.status] || "Check the worker";
    return `<div class="note" data-run="${esc(run.id)}"><strong>${esc(label)}</strong>
      <small>${esc(run.by || "Former member")} · ${esc(run.repository)} at ${esc(run.revision.slice(0, 12))} · ${esc(new Date(run.at).toLocaleString())}</small>
      <small>${esc(run.agent)} · ${esc(run.files.join(", "))}</small>
      ${run.message ? `<p>${esc(run.message)}</p>` : ""}
      ${run.saved ? this.button("results", "View results") : ""}
      ${run.cancel ? this.button("cancel", "Cancel work", "border", run.id) : ""}</div>`;
  }

  approval() {
    const files = (codingFiles.get(this.key) || "").split("\n").map((line) => line.trim()).filter(Boolean);
    if (!files.length) {
      this.querySelector("[data-files]").focus();
      throw Object.assign(new Error("List each file the work may change."), { status: 400 });
    }
    const { worker, title, description } = this.view;
    const plan = { offer: worker.offer, title, description, files };
    // Keep the same request after an unclear reply, so it can't start twice.
    const text = JSON.stringify(plan);
    let request = codingRequests.get(this.key);
    if (request?.text !== text) {
      request = { text, key: crypto.randomUUID() };
      codingRequests.set(this.key, request);
    }
    return { action: "approve", key: request.key, task: this.task, plan };
  }

  async act(button) {
    if (this.busy || !this.current()) return;
    const action = button.dataset.coding;
    if (action === "copy") {
      const field = button.parentElement.querySelector("[readonly]");
      try {
        await navigator.clipboard.writeText(field.value);
        this.say("Connection copied.");
      } catch {
        field.select();
        this.say("Connection selected. Copy it now.");
      }
      return;
    }
    if (action === "results") {
      // Open boards wait for Chat to close before they show new work.
      const id = this.task;
      closeChat();
      await syncWorkspace();
      if (!db.tasks.some((t) => t.id === id)) return;
      openTask(id);
      return switchSection("Results");
    }
    this.busy = true;
    button.setAttribute("aria-disabled", "true");
    this.say("Saving…");
    try {
      let command = { action };
      if (action === "connect") {
        const name = this.querySelector("[data-name]");
        if (!name.value.trim()) {
          name.focus();
          throw Object.assign(new Error("Name this computer."), { status: 400 });
        }
        command.name = name.value.trim();
      } else if (action === "allow") command = { action: "pause", paused: false };
      else if (action === "cancel") command.run = button.dataset.value;
      else if (action === "approve") command = this.approval();
      const result = await this.call(command);
      if (!this.current()) return;
      if (action === "connect") this.connection = JSON.stringify(result);
      if (action === "disconnect") this.connection = null;
      if (action === "approve") codingRequests.delete(this.key);
      this.say("");
    } catch (error) {
      if (!this.current()) return;
      if (error.status && error.status < 500) codingRequests.delete(this.key);
      this.say(error.status ? error.message : "Could not confirm the change. Check the latest status before trying again.");
    } finally {
      this.busy = false;
      button.removeAttribute("aria-disabled");
    }
    // Draw again even if the server's view is unchanged, such as after connecting.
    this.drawn = "";
    await this.load();
  }
}
customElements.define("vk-coding-work", CodingWork);

function codingWork() {
  if (!session.codingWorkers || browserBoard || chatTask === null) return "";
  const row = db.tasks.find((t) => t.id === chatTask && t.p === chatScope && taskLinks.visibleTask(db, t));
  return row ? `<vk-coding-work data-task="${row.id}"></vk-coding-work>` : "";
}
