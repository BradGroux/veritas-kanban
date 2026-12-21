// A read-only projection. Only the private composer can launch or cancel work.
let squadOpen = false;
function drawSquad() {
  dock.innerHTML = `<section class="chat-panel" aria-label="Squad Chat">
    <div class="row chat-head">${I("MessageSquare")}<b class="grow">Chat</b>${ib("chatMini", "Minimize chat", "Minus")}${ib("chatClose", "Close chat", "X")}</div>
    ${roomChoice()}
    <vk-squad class="chat-log"></vk-squad>
    <small>External delivery disabled</small>
  </section>`;
  dock.querySelector('[data-a="squad"]').focus();
}
const squadStatus = {
  running: "Working",
  queued: "Queued",
  completed: "Completed",
  cancelled: "Cancelled",
  expired: "Expired",
  interrupted: "Interrupted · Check the local agent.",
  failed: "Failed · Check the connection before retrying in Private.",
};
function squadRows(board, journal, attempts, project) {
  const tasks = new Map(
    (board.tasks || [])
      .filter(
        (t) =>
          (project === -1 || t.p === project) &&
          taskLinks.visibleTask(board, t),
      )
      .map((t) => [t.id, t]),
  );
  const chats = new Map(
    (board.chats || [])
      .filter(
        (c) =>
          !c.archived &&
          (project === -1 || c.project === project) &&
          !board.archived?.includes(c.project),
      )
      .map((c) => [c.id, c]),
  );
  const entries = new Map();
  for (const row of journal) {
    if (!tasks.has(row.task)) continue;
    entries.set("journal-" + row.seq, {
      at: row.at,
      seq: row.seq,
      task: tasks.get(row.task),
      origin: row.origin,
      sender: row.origin === "system" ? "System" : "Agent",
      body: row.created ? "Created task" : "Updated task",
    });
  }
  for (const row of attempts) {
    const chat = chats.get(row.threadId);
    if (!chat || (chat.task != null && !tasks.has(chat.task))) continue;
    entries.set(row.attemptId, {
      at: row.at,
      task: tasks.get(chat.task),
      origin: "agent",
      sender: [row.agent, row.model, squadStatus[row.status]]
        .filter(Boolean)
        .join(" · "),
      body: row.reply,
    });
  }
  return [...entries.values()].sort(
    (a, b) => b.at - a.at || (b.seq ?? 0) - (a.seq ?? 0),
  );
}
customElements.define(
  "vk-squad",
  class extends HTMLElement {
    connectedCallback() {
      this.innerHTML = `<div class="chat-meta"><div class="wrap"><b class="grow">${esc(db.projects[chatScope] || "Workspace")}</b>
      <select aria-label="Filter Squad Chat"><option value="">All events</option><option value="agent">Agents</option><option value="system">System</option></select></div></div>
      <small>Recent task events and your private agent runs this session, newest first.</small>
      <p role="status">Loading events…</p><button class="border" hidden>Retry</button>
      <div data-feed></div>`;
      this.status = this.querySelector('[role="status"]');
      this.feed = this.querySelector("[data-feed]");
      this.filter = this.querySelector("select");
      this.filter.onchange = () => this.renderRows();
      this.retry = this.querySelector("button");
      this.retry.onclick = this.refresh;
      this.feed.onclick = (e) => {
        const link = e.target.closest("[data-task]");
        if (link) this.open(Number(link.dataset.task));
      };
      window.addEventListener("online", this.refresh);
      this.timer = setInterval(() => {
        if (!document.hidden && !this.busy && this.retry.hidden) this.refresh();
      }, 6000);
      this.refresh();
    }
    disconnectedCallback() {
      clearInterval(this.timer);
      window.removeEventListener("online", this.refresh);
    }
    async open(id) {
      try {
        const state = await latestWorkspace();
        if (!this.isConnected || ending) return;
        const t = state.shared?.tasks?.find((t) => t.id === id);
        if (
          !t ||
          !taskLinks.visibleTask(state.shared, t) ||
          state.revision !== session.revision ||
          saving ||
          queued ||
          failed
        ) {
          this.refresh();
          return toast("The board changed. Close chat to refresh the board.");
        }
        if (screens.length || document.querySelector("#actions form"))
          return toast("Finish editing before opening the task.");
        minimizeChat();
        openTask(id);
      } catch {
        if (this.isConnected) toast("Couldn’t verify task access. Try again.");
      }
    }
    refresh = async () => {
      const project = chatScope;
      const request = (this.busy = {});
      this.retry.disabled = true;
      try {
        const [system, agents, attempts] = await Promise.all([
          api("activity", { actor: "system", project }),
          api("activity", { actor: "agent", project }),
          browserBoard ? [] : api("squad", { project }),
        ]);
        if (!this.isConnected || ending || request !== this.busy) return;
        const state = await latestWorkspace();
        if (!this.isConnected || ending || request !== this.busy) return;
        const board = workspace(state);
        if (
          project !== -1 &&
          (board.archived?.includes(project) || !board.projects?.[project])
        )
          return closeChat();
        this.rows = squadRows(
          board,
          [...system.rows, ...agents.rows],
          attempts,
          project,
        );
        if (document.activeElement === this.retry) this.filter.focus();
        this.retry.hidden = true;
        this.renderRows();
      } catch {
        if (!this.isConnected || ending || request !== this.busy) return;
        this.rows = null;
        this.feed.replaceChildren();
        this.markup = null;
        this.status.textContent =
          "Couldn’t refresh Squad Chat. Check your connection.";
        this.retry.hidden = false;
      } finally {
        if (request === this.busy) {
          this.busy = null;
          this.retry.disabled = false;
        }
      }
    };
    renderRows() {
      if (!this.rows) return;
      const rows = this.rows.filter(
        (r) => !this.filter.value || r.origin === this.filter.value,
      );
      const html = rows
        .map(
          (r) => `<article class="turn">
      <b>${esc(r.sender)}</b>
      <small><time datetime="${new Date(r.at).toISOString()}">${esc(new Date(r.at).toLocaleString())}</time></small>
      ${r.body ? `<p>${esc(r.body)}</p>` : ""}
      ${r.task ? `<button class="border" data-task="${r.task.id}">VK-${r.task.id} · ${esc(r.task.title)}</button>` : ""}
    </article>`,
        )
        .join("");
      if (html === this.markup) return;
      this.status.textContent = rows.length ? "" : "No recent events here.";
      const focused = this.feed.contains(document.activeElement)
        ? document.activeElement.dataset.task
        : null;
      this.feed.innerHTML = this.markup = html;
      if (focused)
        (
          this.feed.querySelector(`[data-task="${focused}"]`) || this.filter
        ).focus({ preventScroll: true });
    }
  },
);
