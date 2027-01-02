// Checklist jobs use worker leases independent of browser Chat sessions.
function checklistHold(id) {
  return session?.local && !browserBoard && session.accounts?.[me]?.role === "owner"
    ? session.checklistHolds?.[id]
    : undefined;
}

function checklistLabel(hold) {
  if (!hold) return "";
  const label = { leased: "Waiting to start", running: "Running", uncertain: "Uncertain outcome" };
  return "Checklist worker · " + label[hold.status];
}

function updateChecklistHolds(holds) {
  if (JSON.stringify(session.checklistHolds) === JSON.stringify(holds)) return;
  const panel = document.querySelector("vk-checklist-hold");
  const before = panel && checklistHold(panel.dataset.task);
  session.checklistHolds = holds;
  if (panel && JSON.stringify(before) !== JSON.stringify(checklistHold(panel.dataset.task))) {
    const preview = document.querySelector("[data-preview]");
    if (preview && task()?.id === Number(panel.dataset.task)) preview.innerHTML = runPreview(task());
    panel.draw();
  }
  refreshHolderLabels();
}

class ChecklistHold extends HTMLElement {
  connectedCallback() {
    this.taskId = Number(this.dataset.task);
    this.onclick = event => {
      const button = event.target.closest("[data-hold-cancel], [data-hold-save]");
      if (button) void this.resolve(button);
    };
    this.draw();
  }

  disconnectedCallback() {
    this.replaceChildren();
  }

  draw() {
    const focused = this.contains(document.activeElement);
    const hold = checklistHold(this.taskId);
    this.binding = JSON.stringify(hold);
    this.hidden = !hold;
    if (!hold) {
      this.replaceChildren();
      if (focused) {
        const preview = document.querySelector("[data-preview]");
        if (preview) {
          preview.tabIndex = -1;
          (preview.querySelector("button") || preview).focus();
        }
      }
      return;
    }
    const worker = { builtin: "Built-in", python: "Python", remote: "Enrolled" }[hold.kind];
    this.innerHTML = `<div class="note">
      <h3>${esc(checklistLabel(hold))}</h3>
      <small>${esc(worker)} worker · Attempt ${esc(hold.attempt.slice(0, 8))}</small>
      ${hold.status === "uncertain" ? `
        <p>Check the worker’s records before deciding. Retry only if you verified that the work had no effect.</p>
        <label class="field">Evidence
          <textarea data-hold-evidence maxlength="512" required placeholder="What did you verify? Leave out private details."></textarea>
        </label>
        <label class="field">Outcome
          <select data-hold-resolution required>
            <option value="">Choose an outcome</option>
            <option value="cancelled">Record cancellation</option>
            <option value="confirmed">Confirm completion</option>
            <option value="no-effect">No effect · Request retry</option>
          </select>
        </label>
        <button type="button" class="primary" data-hold-save>Save outcome</button>` : `
        <p>${hold.status === "running" ? "Stopping work leaves the outcome uncertain. Check the worker’s records before trying again." : "This worker has reserved the task. You can cancel before it starts."}</p>
        <button type="button" class="border" data-hold-cancel>Cancel checklist work</button>`}
      <small role="status"></small>
    </div>`;
    if (focused) this.querySelector("textarea, button")?.focus();
  }

  async resolve(button) {
    const hold = checklistHold(this.taskId);
    if (!hold || !button.isConnected || this.busy || this.binding !== JSON.stringify(hold) ||
        task()?.id !== this.taskId || taskSection !== "Run") return;
    const { run, attempt, status } = hold;
    const command = { action: "resolve-task-hold", task: this.taskId, run, attempt, status };
    if (status === "uncertain") {
      const input = this.querySelector("[data-hold-evidence]");
      const choice = this.querySelector("[data-hold-resolution]");
      if (!input.value.trim()) {
        this.querySelector('[role="status"]').textContent = "Describe what you verified.";
        return input.focus();
      }
      if (!choice.reportValidity()) return;
      command.resolution = { [choice.value]: { evidence: input.value.trim() } };
    }
    const message = this.querySelector('[role="status"]');
    const workspace = session.workspace;
    const actor = session.accounts[me].id;
    this.busy = true;
    button.setAttribute("aria-disabled", "true");
    message.textContent = "Saving…";
    try {
      const { data } = await api("native/jobs", { workspace, version: 1, command }, AbortSignal.timeout(10000));
      if (!this.isConnected || session?.workspace !== workspace || session.accounts[me]?.id !== actor) return;
      const labels = { cancelled: "Checklist work cancelled.", succeeded: "Completion recorded.",
        queued: "Checklist retry queued.", failed: "Retry limit or deadline reached.",
        uncertain: "Check the worker’s records and record the outcome." };
      message.textContent = labels[data.status];
      toast(labels[data.status]);
    } catch (error) {
      if (message.isConnected) message.textContent = error.status
        ? error.message
        : "Could not confirm the change. Refresh before trying again.";
    } finally {
      this.busy = false;
      button.removeAttribute("aria-disabled");
      if (this.isConnected && session?.workspace === workspace && session.accounts[me]?.id === actor)
        await syncWorkspace({ savedControl: button });
    }
  }
}
customElements.define("vk-checklist-hold", ChecklistHold);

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
          : checklistHold(t.id)
            ? "Finish the checklist work before starting another run."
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
    (macAgent() && "Choose " + chatProviders().join(" or ") + " in Ask AI.") ||
    (agent
      ? provider
        ? provider.limits.join(" · ")
        : "Provider unavailable"
      : session.engines.length || piModel()
        ? "Choose a provider in Ask AI."
        : "No agent connected.");
  return `<div class="note">
  <strong>${esc(agent || (macAgent() ? "AI agents" : "No provider selected"))}</strong> · ${esc(reason || "Ready for preview")}
  <p>${esc(session.personal ? "Personal board" : session.team?.name || "Local workspace")} / ${esc(db.projects[t.p])}${repository ? " · " + esc(repository) : ""}</p>
  <small>${piModel() ? "Text review only" : "Text only · No worktree access"}</small>
  ${piModel() && !next ? `<p>Choose Pi · ${esc(piModel())} in task chat for a local review. Pi can read the host’s checkout. Tools and checkout writes are disabled.</p>` : ""}
  ${next ? "" : macAgent() ? btn("askTask", "Ask AI", "MessageSquare", "border") : `<p>Review the draft in Ask AI. Sending it to a provider starts the session. Approval rules still apply.</p>${btn("askTask", "Ask AI", "MessageSquare", "border")}`}
  </div>${codingControls(t, next)}`;
}
function attemptAdvice(r) {
  return {
    queued: "Waiting for a slot. Check the queue before submitting more work.",
    running: "Work started. Wait for the result or cancel this attempt in Ask AI.",
    cancelled: "Cancellation recorded. Check the agent for any changes before starting again.",
    interrupted: "The server restarted during this run. Check the agent’s history before assigning again.",
    expired: "The request timed out. Check for a result before starting another run.",
    failed: "The agent returned no confirmed result. Check the connection and agent settings.",
    completed: "Review the reply and record any checks separately.",
  }[r.status] || "Refresh this task to check the latest status.";
}
class TaskAttempts extends HTMLElement {
  binding() {
    const row = task();
    if (!session?.local || browserBoard || !row || row.id !== this.taskId ||
        !session.holders?.[this.taskId] || cannotEditBoard() || !taskLinks.visibleTask(db,row))
      return null;
    return JSON.stringify([session.workspace,session.accounts[me]?.id,session.accounts?.[me]?.role,
      row.id,session.holders[this.taskId],inspectedRun?.ref,taskSection]);
  }
  disconnectedCallback() {
    this.token=null;
    this.current=null;
    this.replaceChildren();
  }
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
      if (b.hasAttribute("data-share-status")) {
        const t = task(), r = this.current;
        if (!r || !this.loadedFor || this.binding() !== this.loadedFor ||
            t.p !== Number(b.dataset.shareStatus) || t.bin ||
            !["completed","failed"].includes(r.status) ||
            t.agentNotices?.some(n => n.ref === r.ref)) return this.load();
        b.disabled = true;
        (t.agentNotices ??= []).push({ ref:r.ref, status:r.status, project:t.p });
        commit();
        return;
      }
      if (b.hasAttribute("data-monitor")) {
        const result = this.querySelector("[data-monitor-result]");
        if (!this.current || this.binding() !== this.loadedFor) return this.load();
        const token = this.token;
        const stillCurrent=()=>this.isConnected && token===this.token && this.binding()===this.loadedFor;
        const session = this.querySelector("[data-rex-session]").value.trim();
        if (!session) {
          result.textContent = "Enter a Rex session ID.";
          return;
        }
        b.disabled = true;
        result.textContent = "Opening viewer…";
        api("agent/monitor", { task: this.taskId, ref: this.current.ref, session })
          .then(() => { if(stillCurrent()) result.textContent = "Viewer opened in Rex."; })
          .catch(() => {
            if(!stillCurrent()) return;
            result.textContent = "Viewer unavailable. Check the Rex session and current attempt.";
            b.disabled = false;
          });
      }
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
    const binding = this.binding();
    this.loadedFor = null;
    if (!binding || inspectedRun?.ref === null) {
      this.current = null;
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
    if (binding !== this.binding()) {
      this.replaceChildren();
      return;
    }
    if (!response) {
      this.innerHTML =
        '<button class="border" data-refresh>Retry loading sessions</button>';
      return;
    }
    const { items, current: r, reply } = response;
    if (r && (!items.some(item=>item.ref===r.ref) ||
        (inspectedRun?.ref!=null && inspectedRun.ref!==r.ref) ||
        (response.rex && items[0]?.ref!==r.ref))) {
      this.replaceChildren();
      return;
    }
    this.loadedFor = binding;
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
    <p>${esc(attemptAdvice(r))}</p>
    ${r.progress?.phase ? `<small>Last reported stage · ${esc(r.progress.phase)}</small>` : ""}
    ${response.rex ? `<details><summary>Follow in Rex</summary>
      <p>Open a read-only status viewer in a new tab. Copy the session ID from rex ls --json.</p>
      <label class="field">Rex session ID<input data-rex-session placeholder="session:…" autocomplete="off"></label>
      <button type="button" class="border" data-monitor>Open viewer</button>
      <small role="status" data-monitor-result></small></details>` : ""}
    ${r.model ? "<small>Model · " + esc(r.model) + "</small>" : ""}
    ${r.progress?.phase === "denied" ? "<small>Pi requested a tool. The request was denied.</small>" : ""}
    ${r.progress?.input != null ? `<small>Tokens · ${esc(String(r.progress.input))} in · ${esc(String(r.progress.output))} out</small>` : ""}
    ${target === "Run" && reply ? `<p class="private-reply">${esc(reply)}</p>` : ""}
    ${checks.length ? checks.map(({ result: c, status }) => `<p>${esc(c.title)} · ${status === "Passed" ? "Verified" : esc(status)} · ${attemptLink(t, c)}</p>`).join("") : "<p>Incomplete · No recorded checks for this session.</p>"}
   </div>
   ${!t.bin && ["completed","failed"].includes(r.status) ?
      t.agentNotices?.some(n=>n.ref===r.ref) ? '<small>Agent status added to task history.</small>' :
      `<details class="project-guide"><summary>Share agent status ${I("ChevronDown")}</summary>
       <div class="stack"><p>Add “${r.status === "completed" ? "Completed" : "Failed"}” to this task in ${esc(db.projects[t.p])}. Subscribers can receive the status and permitted task details. The prompt and reply stay private.</p>
       <div class="wrap"><button type="button" class="border" data-share-status="${t.p}">Share status</button></div></div></details>` : ""}
   <div class="wrap">${record}<button class="border" data-view="${target}">View ${target}</button></div>`
       : ""
   }</section>`;
    if (focus) this.querySelector("select").focus({ preventScroll: true });
  }
}
customElements.define("vk-attempts", TaskAttempts);

// Personal Board only. The native confirmation chooses the repository and authorizes one job.
let codingJob;
let codingSelection;
const codingGuideBase =
  'https://github.com/BradGroux/veritas-kanban/blob/main/docs/v7/PROVIDERS.md';
const codingInstallScriptUrl =
  'https://github.com/BradGroux/veritas-kanban/blob/main/mac/runner/install.sh';
const codingTestLabels = {
  node: 'node --test',
  npm: 'npm test',
  python: 'python3 -m unittest discover',
  swift: 'swift test',
};
async function checkCoding(t) {
  const bridge = window.webkit?.messageHandlers?.codingTask;
  if (!browserBoard || !bridge || codingJob || !t || !codingScope(t.id)) return;
  const profile = document.querySelector('#coding-provider')?.value;
  const test = document.querySelector('#coding-test')?.value;
  if (!Object.hasOwn(codingProfiles,profile) || !test) return;
  const job = codingJob = {id:t.id,scope:codingScope(t.id),attempt:crypto.randomUUID(),workspace:session.workspace,profile,test,checking:true,status:'Checking setup…'};
  codingSelection={...job};
  render();
  try {
    const r=await bridge.postMessage({action:'check',attempt:job.attempt,profile,test});
    if (r.protocol!=='setup-v1'||r.profile!==profile||r.test!==test) throw Error('Update veritas-run and check setup again.');
    const validCommit = /^[a-f0-9]{40}([a-f0-9]{24})?$/.test(r.revision);
    const commit=validCommit?'Commit '+r.revision.slice(0,12):r.problem||'Check the repository.';
    codingSelection.code=r.problem?'GIT-01':r.scratch==='full'?'SPACE-01':r.agent!=='available'||r.verification!=='available'?'SETUP-01':undefined;
    codingSelection.report=[
      commit, r.agent==='available'?'Agent tool found.':r.agent==='configuration'?'Check the provider settings for '+codingProfiles[profile]+'.':'Check the installation for '+codingProfiles[profile]+'.',
      r.verification==='available'?'Test tool found.':'Install the selected test tool.',
      r.scratch==='full'?'Temporary storage is full.':r.scratch==='available'?'Temporary storage has free space.':'Temporary storage unknown.',
      'Sign-in and service access are unverified. No task was sent.'
    ].join(' ');
    codingSelection.checks=[
      {
        id:'action',
        label:'VERITAS user action (veritas-run)',
        status:'ready',
        detail:'Installed and reachable.',
        linkLabel:'Update instructions',
        href:codingGuideBase+'#updating-and-checking-the-installed-action',
      },
      {
        id:'repo',
        label:'Git repository',
        status:validCommit && !r.problem ? 'ready' : 'missing',
        detail:validCommit && !r.problem ? 'Commit '+r.revision.slice(0,12) : (r.problem || 'Choose a clean Git checkout or registered worktree.'),
        linkLabel:'Repository setup',
        href:codingGuideBase+'#set-up-a-coding-agent',
      },
      {
        id:'agent',
        label:'Coding agent ('+codingProfiles[profile]+')',
        status:r.agent==='available' ? 'ready' : 'missing',
        detail:r.agent==='available' ? 'Tool found. Sign-in is verified when you run.' : r.agent==='configuration' ? 'Check provider settings for '+codingProfiles[profile]+'.' : 'Install '+codingProfiles[profile]+' and sign in.',
        linkLabel:'Client instructions',
        href:codingGuideBase+'#coding-clients',
      },
      {
        id:'verification',
        label:'Verification tool ('+(codingTestLabels[test]||test)+')',
        status:r.verification==='available' ? 'ready' : 'missing',
        detail:r.verification==='available' ? 'Tool found.' : 'Install the selected test tool.',
        linkLabel:'Tool instructions',
        href:codingGuideBase+'#set-up-a-coding-agent',
      },
      {
        id:'scratch',
        label:'Temporary storage',
        status:r.scratch==='available' ? 'ready' : r.scratch==='full' ? 'missing' : 'unknown',
        detail:r.scratch==='available' ? 'Free space available.' : r.scratch==='full' ? 'Temporary storage is full. Free space on this Mac.' : 'Free space could not be verified.',
        linkLabel:'Setup instructions',
        href:codingGuideBase+'#set-up-a-coding-agent',
      },
    ];
  } catch (error) {
    if (cancelledBeforeDispatch(job, error.message)) {
      codingSelection.report='Setup cancelled. No task was sent.';
    } else {
      codingSelection.code='SETUP-01';
      codingSelection.report=error.message || 'Setup stopped. No task was sent.';
      codingSelection.checks=[
        {
          id:'action',
          label:'VERITAS user action (veritas-run)',
          status:/install|update|unavailable|not found/i.test(error.message || '') ? 'missing' : 'unknown',
          detail:error.message || 'Install veritas-run before assigning coding work.',
          linkLabel:'Install without source checkout',
          href:codingGuideBase+'#install-without-a-source-checkout',
        },
        {
          id:'script',
          label:'Installer script (install.sh)',
          status:'missing',
          detail:'Read the script before running it in Terminal.',
          linkLabel:'Read install.sh',
          href:codingInstallScriptUrl,
        },
        {
          id:'agent',
          label:'Coding agent ('+codingProfiles[profile]+')',
          status:'unknown',
          detail:'Checked after veritas-run is installed.',
          linkLabel:'Client instructions',
          href:codingGuideBase+'#coding-clients',
        },
        {
          id:'verification',
          label:'Verification tool ('+(codingTestLabels[test]||test)+')',
          status:'unknown',
          detail:'Checked after veritas-run is installed.',
          linkLabel:'Tool instructions',
          href:codingGuideBase+'#set-up-a-coding-agent',
        },
      ];
    }
  } finally {
    if(job.cancelled) {
      codingSelection.report=job.cancelConfirmed ? 'Setup cancelled. No task was sent.' : 'Setup cancellation unconfirmed. No task was sent.';
      codingSelection.checks=undefined;
    }
    if(job.scope!==codingScope(job.id)) codingSelection=undefined;
    codingJob=null;
    if(page==='task'&&taskSection==='Run'&&!document.querySelector('.screen,.inline-editor,dialog[open]')) render();
  }
}

const codingProfiles = {
  'codex-cli': 'Codex CLI',
  'codex-sdk': 'Codex SDK',
  'codex-app-server': 'Codex app-server',
  'claude-code': 'Claude Code',
  'pi-cli': 'Pi (ChatGPT)',
  copilot: 'GitHub Copilot',
  'grok-build': 'Grok Build',
  antigravity: 'Google Antigravity',
  'buzz-goose': 'Buzz Desktop · Goose with Codex (GPT-5.5)',
  'buzz-agent': 'Buzz Agent CLI',
  'acp-stdio': 'Custom ACP',
  'hermes-cli': 'Hermes',
  openclaw: 'OpenClaw',
};
// These clients have no live check for 7.0. Keep this in step with docs/v7/PROVIDERS.md.
const uncheckedProfiles = ['buzz-agent'];
function codingStorage() {
  const encoded=db.tasks.flatMap(row=>row.sources||[]).reduce((sum,file)=>sum+file.bytes.length,0);
  return Math.max(0,Math.floor((2796204-encoded)/4)*3);
}
// Never retain native messages, repository paths or task text in recovery history.
function codingScope(id) {
  const owner=session.accounts[me];
  if(!browserBoard || !session.workspace || !owner?.id || owner.role !== 'owner' || cannotEditBoard()) return;
  return JSON.stringify(['vk.coding',session.workspace,owner.id,id]);
}
const codingStates = {
  confirm:'Waiting for confirmation',
  checkout:'Preparing checkout',
  agent:'Running agent',
  test:'Checking changes',
  cancel:'Cancellation requested',
  saved:'Saved in Results',
  failed:'Tests failed. See Results',
  stopped:'Stopped without a confirmed result'
};
function codingEntries(key){
  try {
    const data=JSON.parse(localStorage.getItem(key)||'[]');
    return data.filter(e=>Number.isSafeInteger(e?.at) && Object.hasOwn(codingProfiles,e.profile) && Object.hasOwn(codingStates,e.stage));
  } catch {return [];}
}
const codingReasons = {
  notSent:'Assignment cancelled. No task was sent.',
  cancelled:'Cancelled',
  unconfirmed:'Cancellation unconfirmed',
  timeout:'Timed out',
  changed:'Task changed',
  storage:'Storage limit reached',
  setup:'Check setup',
  checkout:'Check the repository',
  save:'Board save unconfirmed',
  unknown:'No confirmed result'
};
function codingFailureCode(message) {
  if (/temporary storage is full/i.test(message)) return 'SPACE-01';
  if (/make room|attachment limit|patch exceeds/i.test(message)) return 'SPACE-02';
  if (/repository|checkout|worktree/i.test(message)) return 'GIT-01';
  if (/veritas-run|setup|installation|configuration/i.test(message)) return 'SETUP-01';
  return 'RUN-01';
}
function cancelledBeforeDispatch(job, message) {
  // Only these native responses confirm cancellation before the provider can run.
  return !job.dispatchApproved && (message === 'Assignment cancelled.' || message === 'Setup cancelled.');
}
function stopReason(job, message) {
  if (cancelledBeforeDispatch(job, message)) return 'notSent';
  if (job.cancelled && !job.cancelConfirmed) return 'unconfirmed';
  if (job.cancelled || /cancelled/i.test(message)) return 'cancelled';
  if (/timeout|timed out/i.test(message)) return 'timeout';
  if (/task changed/i.test(message)) return 'changed';
  if (/saving the board/i.test(message)) return 'save';
  if (/storage|make room|attachment limit|patch exceeds/i.test(message)) return 'storage';
  if (/repository|checkout|worktree/i.test(message)) return 'checkout';
  if (/veritas-run|setup|installation/i.test(message)) return 'setup';
  return 'unknown';
}
function recordCoding(job,stage,reason){
  if(!job?.scope || job.scope!==codingScope(job.id))return;
  const rows=codingEntries(job.scope).filter(e=>e.attempt!==job.attempt);
  if (['confirm','checkout','agent','test'].includes(stage)) job.lastStage=stage;
  rows.unshift({attempt:job.attempt,at:Date.now(),profile:job.profile,stage,reason,lastStage:job.lastStage});
  try {localStorage.setItem(job.scope,JSON.stringify(rows.slice(0,20)));} catch {return;}
}
function codingHistory(id){
 const key=codingScope(id);
 const entries=key && codingEntries(key).filter(e=>e.attempt!==codingJob?.attempt);
 if(!entries?.length)return '';
 return '<details data-coding-history><summary>Recent runs on this Mac</summary><ol>'+entries.map(e=>{
   const uncertain=!['saved','failed'].includes(e.stage) && e.reason !== 'notSent';
   const last = uncertain && ['stopped','cancel'].includes(e.stage) && Object.hasOwn(codingStates,e.lastStage) ? codingStates[e.lastStage]+' · ' : '';
   const state = Object.hasOwn(codingReasons,e.reason) ? codingReasons[e.reason] : codingStates[e.stage];
   return '<li>'+esc(new Date(e.at).toLocaleString())+' · '+esc(codingProfiles[e.profile])+' · '+esc(last+state)+(uncertain?' · Check Results and the agent’s history before retrying.':'')+'</li>';
 }).join('')+'</ol></details>';
}
function codingSetupChecklist(selected) {
  if (!selected?.checks?.length) return '';
  const labels = { ready: 'Ready', missing: 'Missing', unknown: 'Not checked' };
  return `<ul class="coding-setup-list" data-setup-checklist aria-label="Coding setup status">${selected.checks
    .map(
      (item) =>
        `<li data-setup-part="${item.id}" data-setup-status="${item.status}"><span class="setup-badge setup-${item.status}">${labels[item.status] || 'Check'}</span><span class="grow"><b>${esc(item.label)}</b> <small class="muted">${esc(item.detail)}</small></span><a href="${item.href}" target="_blank" rel="noopener noreferrer">${esc(item.linkLabel)}</a></li>`
    )
    .join('')}</ul>`;
}
function codingControls(t, blocked) {
  if (!browserBoard || !window.webkit?.messageHandlers?.codingTask) return '';
  const running = !!codingJob;
  const local = running && codingJob.scope === codingScope(codingJob.id) && codingJob.id === t.id;
  const other = running && !local && codingJob.scope === codingScope(codingJob.id) &&
    db.tasks.some(row=>row.id===codingJob.id && !row.bin && taskLinks.visibleTask(db,row));
  const selected=codingSelection?.id===t.id && codingSelection.scope===codingScope(t.id) ? codingSelection : undefined;
  const code=selected?.code;
  const remaining=codingStorage();
  return `<div class="stack"><h3>Assign coding work</h3>
    <p class="coding-optional" data-coding-optional><strong>Optional setup for developers.</strong> Boards, checklists, the Library and Ask AI work without this. Coding assignments require Git, Node.js 24+, the separate <code>veritas-run</code> user action, and a signed-in coding client. <a href="${codingGuideBase}#install-without-a-source-checkout" target="_blank" rel="noopener noreferrer">Setup instructions</a> · <a href="${codingInstallScriptUrl}" target="_blank" rel="noopener noreferrer">Read install.sh</a></p>
    <small>Choose a clean Git repository. Review the changes and test output here before applying the patch.</small>
    <label class="field">Coding agent<select id="coding-provider" ${running ? 'disabled' : ''}>${Object.entries(
      codingProfiles
    )
      .map(
        ([key, label]) =>
          `<option value="${key}" ${selected?.profile === key ? 'selected' : ''}>${label}${uncheckedProfiles.includes(key) ? ' · not checked live in 7.0' : ''}</option>`
      )
      .join('')}</select></label>
    <vk-agent-comparison></vk-agent-comparison>
    <label class="field">Verification<select id="coding-test" ${running ? 'disabled' : ''}>${Object.entries(
      codingTestLabels
    )
      .map(
        ([k, v]) => `<option value="${k}" ${selected?.test === k ? 'selected' : ''}>${v}</option>`
      )
      .join('')}</select></label>
    <div class="wrap">${running && !local ? (other ? btn('homeTask:'+codingJob.id+':Run', 'Go to VK-'+codingJob.id) : '') : running ? codingJob.saving ? '' : btn('cancelCoding', codingJob.checking?'Cancel check':'Cancel run') : (blocked?'':btn('assignCoding', 'Choose repository…', 'Folder', 'border')) + btn('checkCoding','Check setup')}</div>
    <small id="coding-progress" role="status">${running && !local ? 'Another task is using the Mac action.' : running ? esc('Task ' + codingJob.id + ' · ' + codingJob.status) : selected?.report ? esc(selected.report) : 'Requires the optional veritas-run user action and a signed-in agent.'}</small>
    ${code ? `<details data-fix-code><summary>${recoveryTopic(code)[0]} · ${code}</summary><p>${recoveryTopic(code)[2]}</p>${helpCodeLink(code) ? `<p>${helpCodeLink(code)}</p>` : ""}</details>`:''}
    ${codingSetupChecklist(selected)}
    ${codingHistory(t.id)}
    <details><summary>Run limits</summary><p>${Math.floor(remaining/1024)} KiB left for task files across this board. Patches can be up to 200 KB. Each result file must fit within 256 KiB. Check setup for temporary space on your Mac. Check board storage separately in Settings. Free space at the backup destination is unknown.</p></details></div>`;
}
function codingProgress(status, attempt) {
  if (!codingJob || codingJob.attempt!==attempt || codingJob.scope!==codingScope(codingJob.id)) return;
  if (codingJob.cancelled && status !== 'Cancelling…') return;
  codingJob.status = status;
  if (!codingJob.checking) {
    const stage = codingJob.cancelled ? 'cancel' : /^Preparing/.test(status) ? 'checkout' : /^Checking/.test(status) ? 'test' : 'agent';
    recordCoding(codingJob,stage);
  }
  const el = document.querySelector('#coding-progress');
  if (el && page==='task' && task()?.id===codingJob.id) el.textContent = 'Task ' + codingJob.id + ' · ' + status;
}
let codingOutcome = '';
async function cancelCoding(job) {
  if (job.saving || job.scope!==codingScope(job.id)) return;
  job.cancelled = true;
  codingProgress("Cancelling…",job.attempt);
  try {
    job.cancelConfirmed = await window.webkit.messageHandlers.codingTask.postMessage({action:"cancel",attempt:job.attempt}) === true;
  } catch {
    job.cancelConfirmed = false;
  }
  if (!job.cancelConfirmed && codingJob === job && job.workspace === session.workspace) {
    job.status = "Cancellation unconfirmed. Check the agent before retrying.";
    if (!job.checking) recordCoding(job,"cancel","unconfirmed");
    const progress = document.querySelector('#coding-progress');
    if (page==='task' && task()?.id === job.id && progress) progress.textContent=job.status;
  }
}

function canDispatchCoding(attempt) {
  const job = codingJob;
  return !!job && job.attempt === attempt && !job.cancelled && !job.checking &&
    page === 'task' && taskSection === 'Run' && task()?.id === job.id &&
    job.scope === codingScope(job.id) && session.workspace === job.workspace &&
    JSON.stringify(task()) === job.snapshot && !cannotEditBoard() &&
    !saving && !queued && !failed && !document.querySelector('.screen, .inline-editor, dialog[open]');
}

// Only the native review can advance an attempt to dispatch. Leaving Run
// invalidates that review, without interrupting work already in progress.
function beginCodingReview(attempt) {
  if (!canDispatchCoding(attempt)) return null;
  codingJob.reviewing = true;
  return true;
}

function finishCodingReview(attempt) {
  if (!codingJob?.reviewing || !canDispatchCoding(attempt)) return false;
  codingJob.reviewing = false;
  codingJob.dispatchApproved = true;
  return true;
}

function dismissCodingReview() {
  const job = codingJob;
  if (!job?.reviewing) return;
  job.reviewing = false;
  job.cancelled = true;
  // The old scope may already have gone away. Send only the attempt ID.
  window.webkit.messageHandlers.codingTask.postMessage({action:'cancel', attempt:job.attempt})
    .catch(() => {}); // Even if the bridge closes, finishCodingReview will refuse dispatch.
}

async function assignCoding(t) {
  codingOutcome = '';
  const bridge = window.webkit?.messageHandlers?.codingTask;
  if (
    !browserBoard ||
    !bridge ||
    !t ||
    !codingScope(t.id) ||
    codingJob ||
    cannotEditBoard() ||
    t.bin ||
    t.block ||
    t.s === 3 ||
    workflow.stop(t) ||
    sessionBusy(t) ||
    saving ||
    failed ||
    queued
  )
    return toast('Finish saving and check the task status.');
  const profile = document.querySelector('#coding-provider')?.value;
  const test = document.querySelector('#coding-test')?.value;
  if (!Object.hasOwn(codingProfiles, profile) || !test) return;
  const { id, title, desc } = t;
  const snapshot = JSON.stringify(t);
  const workspace = session.workspace;
  const job = (codingJob = { id, profile, test, snapshot, scope:codingScope(id), workspace, attempt:crypto.randomUUID(), status: 'Waiting for confirmation' });
  recordCoding(job,'confirm');
  codingSelection={id,workspace,profile,test,scope:job.scope};
  render();
  let notice;
  try {
    const result = await bridge.postMessage({
      action: 'run',
      attempt: job.attempt,
      profile,
      test,
      title,
      description: desc || '',
    });
    if (job.cancelled) throw Error(job.cancelConfirmed ? 'Run cancelled. No result was saved.' : 'Cancellation unconfirmed. Check the agent before retrying.');
    const current = db.tasks.find((row) => row.id === id);
    if (
      job.scope !== codingScope(id) ||
      session.workspace !== workspace ||
      JSON.stringify(current) !== snapshot ||
      cannotEditBoard() ||
      failed
    )
      throw Error('Task changed. No work was overwritten. Run again against the latest task.');
    if (
      result.profile !== profile ||
      !result.diff?.startsWith('diff --git ') ||
      !Number.isInteger(result.exit)
    )
      throw Error('Invalid run evidence.');
    const name = profile + '-' + crypto.randomUUID().slice(0, 8);
    const summary =
      codingProfiles[profile] +
      ' · ' +
      result.command +
      ' · exit ' +
      result.exit +
      '\nBase ' +
      result.revision;
    const encode = (text) => {
      const bytes = new TextEncoder().encode(text);
      if (bytes.length > 256 * 1024) throw Error('Run evidence exceeds the attachment limit.');
      let s = '';
      for (const byte of bytes) s += String.fromCharCode(byte);
      return btoa(s);
    };
    const files = [
      { name: name + '.patch', bytes: encode(result.diff) },
      { name: name + '.txt', bytes: encode(summary + '\n' + result.log) },
    ];
    const size = db.tasks
      .flatMap((x) => x.sources || [])
      .concat(files)
      .reduce((n, f) => n + f.bytes.length, 0);
    if (size > 2796204) throw Error('Make room for the patch and test output before retrying.');
    (current.sources ??= []).push(...files);
    if (current.output) (current.versions ??= []).push(current.output);
    changeWork(current);
    current.output =
      summary + '\n' + files.map((f) => f.name).join('\n') + '\n' + result.log.slice(-2400);
    log(
      current,
      'Assigned to ' + codingProfiles[profile] + ' · ' + result.command + ' exited ' + result.exit
    );
    job.status="Saving results…";
    job.saving=true;
    if (page==="task" && task()?.id===job.id) {
      document.querySelector("[data-a=cancelCoding]")?.remove();
      const progress=document.querySelector("#coding-progress");
      if (progress) progress.textContent=job.status;
    }
    save();
    await savingDone;
    if (failed)
      throw Error('Run finished. Retry saving the board to keep the patch and test output.');
    recordCoding(job,result.exit===0?'saved':'failed');
    notice = result.exit === 0
      ? 'Patch and test output ready in Results.'
      : 'Tests failed. Review the patch in Results.';
  } catch (error) {
    const reason = stopReason(job, error.message);
    if (codingSelection?.scope===codingScope(id) && !job.cancelled && reason !== 'notSent')
      codingSelection.code=codingFailureCode(error.message);
    if(job.scope && codingEntries(job.scope).some(e=>e.attempt===job.attempt)) recordCoding(job,'stopped',reason);
    notice = reason === 'notSent' ? codingReasons.notSent : error.message;
    if (job.scope===codingScope(id)) codingOutcome=notice;
  } finally {
    codingJob = null;
    if (page === 'task' && taskSection === 'Run' && !document.querySelector('.screen,.inline-editor,dialog[open]'))
      render();
  }
  // Rendering the task clears any previous notice. Publish the outcome last.
  if (workspace===session.workspace && job.scope===codingScope(id)) {
    if (!db.tasks.some(row=>row.id===id && !row.bin)) toast('The task was removed. Check the agent’s history for any work.');
    else if (page==='task' && task()?.id===id) toast(notice);
    else toast('Mac run ended for VK-'+id+'. Check Results and Run.');
  }
}
