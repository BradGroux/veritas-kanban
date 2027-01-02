// Keep inspection state across screen redraws, never across sign-ins.
{
  let state;
  class ConnectionDiagnostics extends HTMLElement {
    connectedCallback() {
      const identity = () => JSON.stringify([
        session?.workspace,
        session?.accounts?.[me]?.id,
        session?.accounts?.[me]?.role,
      ]);
      const key = identity();
      if (state?.key !== key)
        state = {
          key,
          open: false,
          paused: false,
          draft: "",
          cursor: "",
          rows: [],
          count: 0,
        };
      this.current = state;
      this.innerHTML = `<details class="diagnostic-panel" ${state.open ? "open" : ""}>
      <summary>Connection diagnostics</summary>
      <section class="stack">
      <div class="wrap"><b class="grow" role="status"></b><button type="button" class="border" data-pause></button></div>
      <label class="field">Last seen position<textarea rows="2" readonly aria-label="Last seen position" placeholder="No position yet"></textarea></label>
      <form class="wrap"><label class="field grow">Resume after cursor<input name="cursor" maxlength="160" autocomplete="off" spellcheck="false" placeholder="Paste a saved position"></label>
      <button class="border">Apply cursor</button></form>
      <div class="wrap"><button type="button" class="border" data-copy>Copy position</button><button type="button" class="border" data-reset>Read from beginning</button><button type="button" class="border" data-retry>Retry connection</button></div>
      <p class="muted" data-connection hidden></p><p data-connection-help hidden>${helpCodeLink("SYNC-01")}</p><p class="muted" data-note></p>
      <section class="stack"><h3>Support report</h3>
      <label class="field">Problem<select data-symptom><option value="">General connection check</option>
        ${Object.entries(offlineFixes).map(([code,[label]])=>`<option value="${code}">${label} · ${code}</option>`).join("")}</select></label>
      <p data-fix hidden></p>
      <p data-fix-link hidden></p>
      <div><button type="button" class="border" data-preview>Preview report</button></div>
      <div data-report hidden>
        <pre></pre>
        <p>Review these details before sharing them in <a href="https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a" target="_blank" rel="noopener noreferrer">GitHub Q&amp;A</a>. Nothing is sent automatically.</p>
        <button type="button" class="border" data-download>Download report</button>
        <button type="button" data-discard>Discard preview</button>
      </div></section>
      <ol aria-label="Change sequence"></ol>
      </section></details>`;
      const preview = this.querySelector("[data-report]");
      const choice = this.querySelector("[data-symptom]");
      const fix = this.querySelector("[data-fix]");
      const fixLink = this.querySelector("[data-fix-link]");
      const discard = this.discard = () => {
        preview.hidden = true;
        preview.querySelector("pre").textContent = "";
        preview.querySelector("[data-download]").onclick = null;
      };
      choice.onchange = () => {
        discard();
        const topic = choice.value && recoveryTopic(choice.value);
        fix.textContent = topic ? topic[2] : "";
        fix.hidden = !topic;
        const link = choice.value ? helpCodeLink(choice.value) : "";
        fixLink.innerHTML = link;
        fixLink.hidden = !link;
      };
      this.querySelector("[data-discard]").onclick = () => {
        discard();
        choice.focus();
      };
      this.querySelector("[data-preview]").onclick = () => {
        if (!this.isConnected || key !== identity()) return discard();
        const code = choice.value;
        // Only fixed labels and booleans. Never serialize session, errors or feed rows.
        const report = {
          version: clientVersion,
          build: clientBuild(),
          ...(Object.hasOwn(offlineFixes, code) ? {symptom:code, stage:offlineFixes[code][1]} : {}),
          mode: session.personal ? "personal" : "server",
          browserOnline: navigator.onLine,
          changeFeed: this.current.paused ? "paused" :
            this.current.disconnected ? "disconnected" :
            this.current.cursor ? "connected" : "waiting",
          savePending: Boolean(saving || queued),
          saveFailed: Boolean(failed),
        };

        preview.querySelector("pre").textContent = JSON.stringify(report, null, 2);
        preview.hidden = false;
        preview.querySelector("[data-download]").onclick = () => {
          if (!this.isConnected || state !== this.current || key !== identity() || ending)
            return discard();
          downloadJSON(report, "VERITAS-support.json");
        };
      };
      this.panel = this.querySelector("details");
      this.draft = this.querySelector("[name=cursor]");
      this.draft.value = state.draft;
      this.draft.oninput = () => {
        this.current.draft = this.draft.value;
      };
      this.querySelector("[readonly]").onclick = (e) => e.target.select();
      this.querySelector("[data-copy]").onclick = async () => {
        const field = this.querySelector("[readonly]");
        try {
          await navigator.clipboard.writeText(field.value);
          toast("Position copied");
        } catch {
          field.select();
          toast("Position selected. Use Copy to save it.");
        }
      };
      this.querySelector("form").onsubmit = (e) => {
        e.preventDefault();
        const cursor = this.draft.value.trim();
        if (!/^[a-zA-Z0-9.-]{1,160}$/.test(cursor)) return this.invalid(400);
        this.restart(cursor);
      };
      this.querySelector("[data-reset]").onclick = () => {
        this.draft.value = this.current.draft = "";
        this.restart("");
      };
      this.querySelector("[data-pause]").onclick = () => {
        this.current.paused = !this.current.paused;
        this.update();
      };
      this.querySelector("[data-retry]").onclick = () => this.update();
      this.panel.ontoggle = () => {
        if (!this.isConnected) return;
        this.current.open = this.panel.open;
        this.update();
      };
      this.connectivity = () => this.update();
      window.addEventListener("offline", this.connectivity);
      window.addEventListener("online", this.connectivity);
      this.drawRows();
      this.drawStatus();
      this.checkPreview = () => { if (key !== identity()) discard(); };
    }
    disconnectedCallback() {
      this.discard?.();
      window.removeEventListener("offline", this.connectivity);
      window.removeEventListener("online", this.connectivity);
      this.stop();
    }
    stop() {
      clearTimeout(this.timer);
      this.request = null;
    }
    restart(cursor) {
      Object.assign(this.current, {
        paused: false,
        cursor,
        error: "",
        rows: [],
        count: 0,
      });
      this.drawRows();
      this.update();
    }
    invalid(status) {
      this.stop();
      this.current.error =
        status === 410
          ? "Position expired or from another workspace."
          : "Invalid position.";
      this.current.cursor = "";
      this.current.rows = [];
      this.current.count = 0;
      this.drawRows();
      this.drawStatus();
    }
    drawStatus() {
      this.checkPreview?.();
      const s = this.current;
      const offline =
        !session.personal &&
        (!navigator.onLine ||
          s.disconnected ||
          !!document.querySelector(".refresh-notice"));
      const connection = this.querySelector("[data-connection]");
      connection.hidden = session.personal;
      const connectionHelp = this.querySelector("[data-connection-help]");
      if (connectionHelp) connectionHelp.hidden = !offline;
      const last = s.lastVerified ? new Date(s.lastVerified).toLocaleString() : "Not checked this session";
      connection.textContent = session.personal ? "" : (session.team?.name || location.host) + " · Last verified connection · " + last + (offline ? " · SYNC-01 · " + recoveryTopic("SYNC-01")[2] : "");
      const status =
        s.error ||
        [
          s.paused ? "Paused" : "",
          offline
            ? "Disconnected"
            : !s.paused
              ? s.cursor
                ? session.personal
                  ? "Reading local board"
                  : "Connected"
                : "Connecting…"
              : "",
        ]
          .filter(Boolean)
          .join(" · ");
      const label = this.querySelector('[role="status"]');
      if (label.textContent !== status) label.textContent = status;
      const pause = this.querySelector("[data-pause]");
      pause.textContent = s.paused ? "Resume updates" : "Pause updates";
      pause.disabled = !!s.error;
      this.querySelector("[data-retry]").hidden =
        !s.disconnected || !!s.error || s.paused;
      const position = this.querySelector("[readonly]");
      if (position.value !== s.cursor) position.value = s.cursor;
      this.querySelector("[data-copy]").disabled = !s.cursor;
      if (this.panel.open) {
        position.style.height = "auto";
        position.style.height = position.scrollHeight + 2 + "px";
      }
      this.querySelector("[data-note]").textContent = s.error
        ? "Check the workspace and paste a valid cursor, or read from the beginning to rebuild this view. This does not change tasks."
        : s.count
          ? `Showing ${s.rows.length} of ${s.count} changes in sequence order.`
          : "No changes read yet.";
    }
    drawRows() {
      const list = this.querySelector("ol");
      const tasks = new Map(
        db.tasks
          .filter((t) => taskLinks.visibleTask(db, t))
          .map((t) => [t.id, t]),
      );
      list.innerHTML = this.current.rows
        .map(
          (row) =>
            `<li data-seq="${row.seq}"><div class="wrap"><small>#${row.seq}</small>${tasks.has(row.task) ? `<a href="#task/${row.task}">VK-${row.task}</a>` : "Task unavailable"}<span>${esc(row.kind)}</span><small>${esc(new Date(row.at).toLocaleString())}</small></div><small>${esc(row.fields.map((field) => historyModel.fields[field] || field).join(", "))}</small></li>`,
        )
        .join("");
    }
    async update() {
      this.stop();
      const s = this.current;
      this.drawStatus();
      if (
        !this.isConnected ||
        !this.panel.open ||
        s.paused ||
        s.error ||
        ending
      )
        return;
      const request = (this.request = {});
      let delay = 4000;
      try {
        const page = session.personal
          ? await api("changes", { cursor: s.cursor })
          : await api(
              "changes?" +
                new URLSearchParams(
                  s.cursor ? { cursor: s.cursor } : { limit: 50 },
                ),
            );
        if (this.request !== request || ending) return;
        if (page.workspace !== session.workspace) return leaveSession();
        s.disconnected = false;
        s.lastVerified = Date.now();
        for (const row of page.events) {
          if (row.seq <= (s.rows.at(-1)?.seq ?? 0)) continue;
          s.rows.push(row);
          s.count++;
        }
        s.cursor = page.cursor;
        if (page.events.length) {
          s.rows = s.rows.slice(-100);
          this.drawRows();
        }
        if (page.more) delay = 0;
      } catch (e) {
        if (this.request !== request || ending) return;
        if ([400, 410].includes(e.status)) return this.invalid(e.status);
        if ([401, 403, 404].includes(e.status)) return leaveSession();
        s.disconnected = true;
      }
      this.drawStatus();
      this.timer = setTimeout(() => this.update(), delay);
    }
  }
  customElements.define("vk-diagnostics", ConnectionDiagnostics);
}
