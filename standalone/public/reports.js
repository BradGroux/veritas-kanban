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
        this.onchange = (event) => {
          if (!event.target.closest(".report-controls")) return;
          range = [...this.querySelectorAll(".report-controls input[type=date]")].map((el) => el.value);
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
          const now=Date.now();
          const totals=reportMath.metrics(tasks,data.events,days,now);
          this.draw(totals);
          this.report(reportMath.projectUpdate(totals,tasks,days,now),data.revision);
        } catch {
          if (this.isConnected && token === this.token)
            this.status.textContent =
              "Couldn’t load this period. Check your connection and refresh.";
        }
      }
      report(snapshot, revision){
        const panel=document.createElement("details");
        panel.className="project-guide";
        const project=reportProject===-1?"All projects":db.projects[reportProject];
        const person=owner==="all"?"All owners":ownerLabel(Number(owner));
        const scope=[project,person,snapshot.first+" through "+snapshot.last,Intl.DateTimeFormat().resolvedOptions().timeZone].join(" · ");
        const at=new Date(snapshot.asOf).toISOString();
        const counts=snapshot.open+" open now · "+snapshot.undated+" done without a date · Costs unknown";
        panel.innerHTML=`<summary>Prepare a project update ${I("ChevronDown")}</summary><div class="stack">
          <label class="field">Audience<select name="report-audience"><option>Project owners</option><option>Leadership</option><option>External readers</option></select></label>
          <label class="field">Summary and decisions needed<textarea maxlength="4000" rows="3"></textarea></label>
          <div class="stack" data-summary></div>
          <small>Each audience has its own summary. Check the text before sharing the downloaded file.</small>
          <div class="wrap"><button type="button" class="border">Download report</button><button type="button" data-clear>Clear summary</button></div><p role="status"></p>
          <details class="project-guide"><summary>Prepare slides ${I("ChevronDown")}</summary><div class="stack" data-slides></div></details></div>`;
        const audience=panel.querySelector('select'),note=panel.querySelector('textarea'),preview=panel.querySelector('[data-summary]');
        const workspace=session.workspace, actor=db.accounts[me]?.id, role=db.accounts[me]?.role;
        const current=()=>revision===session.revision && workspace===session.workspace && actor===db.accounts[me]?.id && role===db.accounts[me]?.role && !failed && !saving && !queued && this.isConnected;
        // A teammate can change the source before our next board refresh.
        const verifySource = async () => {
          if (!current() || !panel.isConnected) return false;
          const live = await api("state");
          return current() && panel.isConnected && !live.login &&
            live.workspace === workspace && live.revision === revision &&
            live.accounts?.[live.slot]?.id === actor && live.accounts[live.slot].role === role;
        };
        const render=()=>{
          if(!current()){
            preview.replaceChildren();
            panel.querySelector('[role=status]').textContent='The board changed. Keep your summary and refresh the report before exporting.';
            return;
          }
          const internal=audience.value==='Project owners';
          const title=audience.value==='External readers'?'Project update':scope;
          const when='As of '+at;
          const privacy=internal?'Task titles are included.':'Totals only. Task names and links are excluded.';
          const groups=snapshot.groups.map(({label,items})=>{
            const heading='<h3>'+esc(label)+' · '+items.length+'</h3>';
            return heading+(!internal||!items.length?'':'<ul>'+items.map(t=>'<li>'+btn('open:'+t.id,esc('VK-'+t.id+' · '+t.title),'','item')+'</li>').join('')+'</ul>');
          }).join('');
          const html='<h2>'+esc(title)+'</h2><p>'+esc(audience.value+' · '+when)+'</p>'+
            (audience.value==='External readers'?'<p>'+esc(snapshot.first+' through '+snapshot.last)+'</p>':'')+
            '<p class="delivery-copy">'+esc(note.value)+'</p><p>'+esc(counts)+'</p>';
          preview.innerHTML=html+'<small>'+privacy+'</small>'+groups;
          const copy=preview.cloneNode(true);
          for(const button of copy.querySelectorAll('button'))button.replaceWith(button.textContent);
          return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Project update</title><style>body{font:1rem/1.5 system-ui;max-width:65ch;margin:auto;padding:1rem;overflow-wrap:anywhere}p{white-space:pre-wrap}</style><main><h1>Project update</h1>'+copy.innerHTML+'</main></html>';
        };
        panel.ontoggle=()=>{if(panel.open)render()};
        const draftKey=JSON.stringify(['report-summary',workspace,actor,db.accounts[me]?.role,reportProject,owner,scope]);
        const feedback=panel.querySelector('[role=status]');
        const summaries = new Map();
        const readers = [...audience.options].map(option => option.value);
        const validText = value => typeof value === 'string' && value.length <= 4000;
        try {
          const saved = JSON.parse(sessionStorage.getItem(draftKey));
          if (saved?.version === 2 && readers.includes(saved.audience)) {
            for (const reader of readers) {
              const text = saved.summaries?.[reader];
              if (validText(text) && text) summaries.set(reader, text);
            }
            audience.value = saved.audience;
            note.value = summaries.get(audience.value) || '';
            feedback.textContent = note.value ? 'Summary restored. Check it against the refreshed totals.' : '';
          } else if (validText(saved?.text) && saved.text) {
            // Older versions shared a draft across audiences. Its intended readers are unknown.
            summaries.set(readers[0], saved.text);
            audience.value = readers[0];
            note.value = saved.text;
            feedback.textContent = 'An earlier summary is in Project owners. Check who should read it.';
          }
        } catch {
          feedback.textContent = 'Tab storage unavailable. Copy your summary before refreshing.';
        }
        let selected = audience.value;
        panel.oninput = event => {
          if (event?.target.closest('[data-slides]')) return;
          if (selected !== audience.value) {
            selected = audience.value;
            note.value = summaries.get(selected) || '';
          }
          if (note.value) summaries.set(selected, note.value);
          else summaries.delete(selected);
          try {
            if (summaries.size || audience.selectedIndex !== 0) {
              sessionStorage.setItem(draftKey, JSON.stringify({
                version: 2, audience: selected, summaries: Object.fromEntries(summaries),
              }));
            } else sessionStorage.removeItem(draftKey);
            feedback.textContent = note.value ? 'Summary saved in this tab for ' + selected + '.' : '';
          } catch {
            feedback.textContent = 'Copy your summary before refreshing. This tab could not save it.';
          }
          render();
        };
        panel.querySelector('[data-clear]').onclick=()=>{
          note.value='';panel.oninput();note.focus();
        };
        const download = panel.querySelector('button');
        download.onclick = async () => {
          const file = render();
          if (!file) return;
          download.disabled = true;
          try {
            if (!(await verifySource())) {
              preview.replaceChildren();
              feedback.textContent = 'Refresh the report before exporting. Your summary is still here.';
              return;
            }
            if (file !== render()) {
              feedback.textContent = 'The report changed. Review it again.';
              return;
            }
            downloadBlob(new Blob([file],{type:'text/html;charset=utf-8'}),'project-update-'+snapshot.last+'.html');
          } catch {
            feedback.textContent = 'Could not export the report. Check your connection and try again. Your summary is still here.';
          } finally {
            download.disabled = false;
          }
        };
        const slides=panel.querySelector('[data-slides]');
        slides.parentElement.ontoggle=async()=>{
          if(!slides.parentElement.open||slides.childElementCount)return;
          try{
            const {offerSlides}=await import('./report-slides.js');
            if(slides.isConnected&&!slides.childElementCount)offerSlides(panel,snapshot,()=>current() && panel.isConnected,draftKey,verifySource);
          }catch{slides.textContent='Could not open the outline. Close and reopen this section to retry.';}
        };
        this.output.append(panel);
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
