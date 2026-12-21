// Retain report filters while drilling into a task and returning to Reports.
{
  window.useMyReports = () => {
    owner = String(me);
    detail = null;
  };
  let range,
    metric = "done",
    owner = "all",
    detail;
  const plural = (n, label) => n + " " + label + (n === 1 ? "" : "s");
  const duration = (ms) =>
    (ms / 3600000).toLocaleString(undefined, { maximumFractionDigits: 3 }) +
    " h";
  function ownerLabel(i) {
    return i === -1 ? "Unassigned" : db.people[i] || "Former member";
  }
  customElements.define(
    "vk-trends",
    class extends HTMLElement {
      connectedCallback() {
        const today = new Date(),
          first = new Date(today);
        first.setDate(first.getDate() - 6);
        range ??= [reportMath.localDate(first), reportMath.localDate(today)];
        this.innerHTML = `<div class="wrap report-controls">
  <label>From<input type="date" value="${esc(range[0])}"></label>
  <label>Through<input type="date" value="${esc(range[1])}"></label>
  <label>Owner<select name="owner"><option value="all">All owners</option>${[-1, ...db.people.keys()].map((i) => `<option value="${i}">${esc(ownerLabel(i))}</option>`).join("")}</select></label>
  <label>Metric<select name="metric"><option value="done">Throughput</option><option value="logged">Logged hours</option><option value="elapsed">Elapsed hours</option></select></label>
  <button class="border">Refresh</button></div>
  <div role="status"></div><div data-output></div>`;
        this.querySelector("[name=owner]").value = owner;
        this.querySelector("[name=metric]").value = metric;
        this.output = this.querySelector("[data-output]");
        this.status = this.querySelector("[role=status]");
        this.onchange = () => {
          range = [...this.querySelectorAll("input")].map((el) => el.value);
          owner = this.querySelector("[name=owner]").value;
          metric = this.querySelector("[name=metric]").value;
          detail = null;
          this.load();
        };
        this.querySelector("button").onclick = () => this.load();
        this.load();
      }
      async load() {
        const token = (this.token = {});
        this.output.replaceChildren();
        this.status.textContent = "Loading report…";
        let days;
        try {
          days = reportMath.period(...range);
        } catch (err) {
          this.status.textContent = err.message;
          return;
        }
        try {
          const data = await api("metrics", {});
          if (!this.isConnected || token !== this.token || ending) return;
          if (
            data.revision !== session.revision ||
            failed ||
            saving ||
            queued
          ) {
            this.status.textContent =
              "The board changed. Wait for sync and refresh the report.";
            return;
          }
          const tasks = activeTasks().filter(
            (t) =>
              !t.bin &&
              (reportProject === -1 || t.p === reportProject) &&
              (owner === "all" || t.owner === Number(owner)),
          );
          this.status.textContent = "";
          this.draw(reportMath.metrics(tasks, data.events, days, Date.now()));
        } catch {
          if (this.isConnected && token === this.token)
            this.status.textContent =
              "Couldn’t load this period. Check your connection and refresh.";
        }
      }
      draw(result) {
        const { rows, open, blocked, checks, missing, undated } = result;
        const time = metric !== "done",
          format = (value) => (time ? duration(value) : plural(value, "task"));
        const groups = new Map();
        const drill = (key, label, list) => {
          groups.set(key, { label, list });
          return `<button data-drill="${key}" class="blue">${esc(label)}</button>`;
        };
        const values = rows.map((r) => (time ? r[metric] : r.done.length));
        const total = values.reduce((a, b) => a + b, 0),
          max = Math.max(1, ...values);
        const owners = new Map();
        for (const r of rows)
          for (const x of r.byOwner)
            owners.set(x.owner, (owners.get(x.owner) || 0) + x.ms);
        const count = checks.reduce(
          (sum, t) => sum + t.checks.filter(([, v]) => !v).length,
          0,
        );
        this.output.innerHTML = `<section class="report"><h2>Current board</h2><div class="wrap">
    ${drill("open", plural(open.length, "open task"), open)}
    ${drill("blocked", plural(blocked.length, "blocked task"), blocked)}
    ${drill("checks", plural(count, "unfinished check"), checks)}
   </div><p class="muted">Open includes all unfinished board tasks. Blocked counts open tasks with a blocker. Checks count individual unfinished items.</p></section>
   <section class="report"><h2>${esc(this.querySelector("[name=metric] option:checked").textContent)} · ${format(total)}</h2>
   <p class="muted">${esc(range[0])} through ${esc(range[1])} · ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)} · Current project and owner assignments</p>
   <p>${time ? "Logged hours merge overlaps per owner, including one unassigned group. Elapsed hours merge overlaps across all owners. Running timers count through refresh." : "Each task still Done counts once on its latest recorded completion date."}</p>
   ${time ? [...owners].map(([i, ms]) => `<p>${esc(ownerLabel(i))} · ${duration(ms)} logged</p>`).join("") : ""}
   ${time && undated.length ? drill("undated", plural(undated.length, "task") + " with undated minutes", undated) : ""}
   ${!time && missing.length ? drill("missing", missing.length + " done without a recorded date", missing) : ""}
   <table><caption>Daily totals · Select a date to see matching tasks</caption><thead><tr><th>Date</th><th>${time ? "Hours" : "Tasks"}</th></tr></thead>
   <tbody>${rows.map((r, i) => `<tr><th scope="row">${drill(r.label, r.label, time ? r.timed : r.done)}</th><td><span aria-hidden="true" style="width:${(values[i] / max) * 100}%"></span>${format(values[i])}</td></tr>`).join("")}</tbody></table></section>
   <section class="report" data-detail tabindex="-1"></section>`;
        const selected = this.output.querySelector("[data-detail]");
        const show = () => {
          const group = groups.get(detail);
          selected.hidden = !group;
          if (group)
            selected.innerHTML = `<h2>${esc(group.label)}</h2>${group.list.map((t) => btn("open:" + t.id, esc(t.title) + " · VK-" + t.id, "", "item")).join("") || empty("No matching tasks.")}`;
        };
        this.output.onclick = (e) => {
          const key = e.target.closest("[data-drill]")?.dataset.drill;
          if (!key) return;
          detail = key;
          show();
          selected.focus();
        };
        show();
      }
    },
  );
}
