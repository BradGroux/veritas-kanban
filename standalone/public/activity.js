// Actor selection and older-page boundaries live in the current tab.
{
  const selection = { actor: "", pages: [] };
  window.showAgentEvents = () => {
    selection.actor = "events";
    selection.pages = [];
    go("inbox", 2);
  };
  let focusEntry;
  function actorName(id) {
    const account = db.accounts.find((a) => a.id === id);
    if (!account || account.role === "removed") return "Former member";
    return account.name + (account.username ? " · @" + account.username : "");
  }
  function describe(row) {
    if (row.created) return "Created task";
    const fields = row.fields.filter((f) => f !== "events");
    return fields.length
      ? "Changed " + fields.map((f) => historyModel.fields[f] || f).join(", ")
      : "Added activity";
  }
  let visit;
  class HomeActivity extends HTMLElement {
    connectedCallback() {
      const key = homeKey("seen");
      if (!visit || visit.key !== key)
        visit = { key, seen: Number(homePreference("seen")) || 0 };
      this.innerHTML = '<p role="status">Loading changes…</p>';
      this.load();
    }
    disconnectedCallback() {
      this.request = null;
      if (
        (page !== "mine" && !(page === "task" && origin === "mine")) ||
        view !== 3
      )
        visit = null;
    }
    async load() {
      const request = (this.request = {});
      try {
        const { rows, more } = await api("activity", {});
        if (this.request !== request || ending) return;
        const tasks = new Map(
          activeTasks()
            .filter((t) => !t.bin)
            .map((t) => [t.id, t]),
        );
        const visible = rows.filter((r) => tasks.has(r.task));
        const finished=[...new Set(visible.filter(r=>r.fields.includes("s")&&tasks.get(r.task).s===3&&Date.now()-r.at<7*86400000).map(r=>r.task))].slice(0,5);
        const completed=app.querySelector("[data-completed]");
        if(completed&&finished.length)completed.innerHTML="<h2>Recently completed</h2>"+finished.map(id=>homeRow(tasks.get(id),"Completed in the last 7 days","Done")).join("");
        const newer = visible.filter((r) => r.seq > visit.seen);
        const status = visit.seen
          ? newer.length
            ? newer.length +
              (more && newer.length === visible.length ? "+" : "") +
              " new since your last visit"
            : "No new changes since your last visit."
          : "Latest activity on this board";
        this.innerHTML = visible.length
          ? '<p role="status" class="muted">' +
            status +
            "</p>" +
            visible
              .slice(0, 5)
              .map((r) =>
                homeRow(
                  tasks.get(r.task),
                  describe(r) +
                    " · " +
                    (r.agent
                      ? r.agent + " for " + actorName(r.actor)
                      : r.origin === "agent"
                      ? "Agent"
                      : r.origin === "system"
                        ? "System"
                        : actorName(r.actor)) +
                    " · " +
                    new Date(r.at).toLocaleString(),
                ),
              )
              .join("")
          : '<p role="status">No recent changes.</p>';
        const buttons = [...this.querySelectorAll("button")];
        buttons.forEach((button, i) => (button.dataset.seq = visible[i].seq));
        if (
          this.returnTo &&
          document.activeElement === app.querySelector(".tabs .chosen")
        ) {
          buttons.find((b) => b.dataset.seq === this.returnTo)?.focus();
          this.returnTo = null;
        }
        if (visible.length)
          homePreference(
            "seen",
            Math.max(
              Number(homePreference("seen")) || 0,
              ...visible.slice(0, 5).map((r) => r.seq),
            ),
          );
      } catch (e) {
        if (this.request !== request || ending) return;
        if ([401, 403, 409].includes(e.status)) return leaveSession();
        this.innerHTML =
          '<p role="status">Changes unavailable.</p><button type="button" class="border">Retry</button>';
        this.querySelector("button").onclick = () => this.load();
      }
    }
  }
  customElements.define("vk-home-activity", HomeActivity);
  class Activity extends HTMLElement {
    connectedCallback() {
      const options = db.accounts.filter((a) => a.role !== "removed");
      if (
        selection.actor &&
        !["agent", "system", "events"].includes(selection.actor) &&
        !options.some((a) => a.id === selection.actor)
      ) {
        selection.actor = "";
        selection.pages = [];
      }
      this.innerHTML = `<div class="wrap"><label class="wrap">Actor<select aria-label="Actor"><option value="">Everyone</option>${options.map((a) => `<option value="${esc(a.id)}">${esc(actorName(a.id))}</option>`).join("")}<option value="system">System</option><option value="agent">Agent</option><option value="events">Agents and system</option></select></label>
     <button type="button" class="border" data-reset>Reset</button>
     ${btn("reviewDecisions", "Decisions and evidence", "ArrowUpRight", "border")}</div>
     <div data-events hidden></div>
     <p role="status"></p><ol aria-label="Recent changes"></ol>
     <div class="wrap"><button class="border" data-newer hidden>Newer changes</button><button class="border" data-older hidden>Older changes</button><button class="border" data-retry hidden>Retry</button></div>`;
      const actor = this.querySelector("select");
      actor.value = selection.actor;
      actor.onchange = () => {
        selection.actor = actor.value;
        selection.pages = [];
        this.load();
      };
      this.querySelector("[data-reset]").onclick = () => {
        actor.value = "";
        actor.onchange();
        actor.focus();
      };
      this.querySelector("[data-newer]").onclick = () => {
        selection.pages.pop();
        this.load(true);
      };
      this.querySelector("[data-older]").onclick = () => {
        selection.pages.push(this.boundary);
        this.load(true);
      };
      this.retry = async () => {
        await syncWorkspace();
        if (this.isConnected) this.load();
      };
      this.querySelector("[data-retry]").onclick = this.retry;
      window.addEventListener("online", this.retry);
      this.querySelector("ol").onclick = (e) => {
        const link = e.target.closest("a");
        if (!link || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        e.preventDefault();
        this.open(link);
      };
      this.load();
    }
    disconnectedCallback() {
      window.removeEventListener("online", this.retry);
      this.request = null;
    }
    async open(link) {
      const n = Number(link.dataset.task);
      try {
        const state = await latestWorkspace();
        if (!link.isConnected || ending) return;
        if (
          state.revision !== session.revision ||
          saving ||
          queued ||
          failed ||
          !taskLinks.visibleTask(
            state.shared,
            state.shared.tasks.find((t) => t.id === n),
          )
        ) {
          await syncWorkspace();
          if (this.isConnected) this.load();
          return toast("The board changed. Check the latest activity.");
        }
        history.replaceState(
          {
            ...history.state,
            vkActivity: session.workspace,
            user: session.accounts[me].id,
            actor: selection.actor,
            pages: selection.pages,
            seq: link.dataset.seq,
          },
          "",
        );
        history.pushState({ vkActivityTask: session.workspace }, "", link.href);
        openTask(n);
      } catch {
        if (this.isConnected) toast("Couldn’t verify access. Try again.");
      }
    }
    async load(move = false) {
      const request = (this.request = {});
      const status = this.querySelector('[role="status"]'),
        list = this.querySelector("ol");
      list.replaceChildren();
      for (const button of this.querySelectorAll(
        "[data-retry],[data-older],[data-newer]",
      ))
        button.hidden = true;
      const events = this.querySelector("[data-events]");
      events.hidden = selection.actor !== "events";
      list.hidden = !events.hidden;
      if (!events.hidden) {
        status.textContent = "";
        if (!events.firstChild) events.innerHTML = "<vk-squad></vk-squad>";
        return;
      }
      events.replaceChildren();
      status.textContent = "Loading activity…";
      try {
        const result = await api("activity", {
          actor: selection.actor,
          before: selection.pages.at(-1),
        });
        if (this.request !== request || ending) return;
        const tasks = new Map(
          db.tasks
            .filter((t) => taskLinks.visibleTask(db, t))
            .map((t) => [t.id, t]),
        );
        list.innerHTML = result.rows
          .map((row) => {
            const task = tasks.get(row.task);
            if (!task) return "";
            const when = new Date(row.at);
            const role = {
              system: "System",
              agent: "Agent",
              human: "",
              account: "Account",
            }[row.origin];
            const slot = db.accounts.findIndex(
              (a) => a.id === row.actor && a.role !== "removed",
            );
            const badge =
              row.origin === "system"
                ? I("Clock")
                : row.origin === "agent"
                  ? I("Bot")
                  : av(slot);
            return `<li class="entry">${badge}<div><div class="wrap"><b>${esc(row.agent || actorName(row.actor))}</b>${row.agent ? `<small>Agent · authorized by ${esc(actorName(row.actor))}</small>` : role ? `<small>${role}</small>` : ""}<time datetime="${when.toISOString()}">${esc(when.toLocaleString())}</time></div><p>${esc(describe(row))} · <a data-task="${row.task}" data-seq="${row.seq}" href="#task/${row.task}">VK-${row.task} · ${esc(task.title)}</a></p></div></li>`;
          })
          .join("");
        const last = result.rows.at(-1);
        if (last) this.boundary = { at: last.at, seq: last.seq };
        this.querySelector("[data-newer]").hidden = !selection.pages.length;
        this.querySelector("[data-older]").hidden = !result.more;
        status.textContent = list.childElementCount
          ? ""
          : "No matching activity.";
        if (focusEntry) {
          const link = list.querySelector(`[data-seq="${focusEntry}"]`);
          focusEntry = null;
          (link || this.querySelector("select")).focus();
        } else if (move)
          (list.querySelector("a") || this.querySelector("select")).focus();
      } catch (e) {
        if (this.request !== request || ending) return;
        if ([401, 403, 409].includes(e.status)) return leaveSession();
        status.textContent =
          "Activity unavailable. Check your connection and try again.";
        this.querySelector("[data-retry]").hidden = false;
      }
    }
  }
  customElements.define("vk-activity", Activity);
  window.addEventListener("popstate", ({ state }) => {
    if (
      state?.vkActivity !== session.workspace ||
      state.user !== session.accounts[me].id ||
      screens.length ||
      document.querySelector("dialog[open]")
    )
      return;
    selection.actor = state.actor;
    selection.pages = state.pages;
    focusEntry = state.seq;
    go("inbox", 2);
  });
}
