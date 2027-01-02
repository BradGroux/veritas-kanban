export function scheduledRunPanel(root, workflow, context) {
  const activeWorkspace = session.workspace;
  const edition = workflow.editions.at(-1);
  const timed = edition.trigger === 'manual';
  const eventTrigger = ['task', 'agent'].includes(edition.trigger);
  const taskWatch = eventTrigger && !!context().task;
  const fromWebhook = edition.trigger === 'webhook' && !!context().webhook;
  const watchWebhook = edition.trigger === 'webhook' && !!context().watchGrant;
  const eligible = !workflow.archived && (timed || taskWatch || fromWebhook || watchWebhook);
  const canUseModel = session.workflowAgentModel && edition.steps.some(step => step.kind === "agent");
  const needsApproval = edition.steps.some(step => step.kind === "approval");
  const eligibleApprovers = db.accounts.filter(account => ["owner", "admin"].includes(account.role));
  root.innerHTML = '<h2>Scheduled runs</h2><p class="muted">Runs use the saved edition and the built-in Open items action. An admin can approve or reject a waiting step.</p>' +
    (eligible && canUseModel ? `<label class="check"><input type="checkbox" data-live-agent><span>Send reached agent-step inputs to the workspace model · ${esc(session.workflowAgentModel)}. Charges may apply.</span></label>` : "") +
    (eligible ? (needsApproval ? '<label class="field">Approver<select data-approver><option value="">Choose an owner or admin</option>' +
      eligibleApprovers.map(account => `<option value="${esc(account.id)}">${esc(account.username || db.people[account.slot])}</option>`).join('') +
      '</select></label>' : '') + (timed ? '<label class="field">Run at<input type="datetime-local"></label>' +
      '<div class="wrap"><button type="button" class="border" data-start>Run now</button>' +
      '<button type="button" class="border" data-schedule>Schedule run</button></div>' : fromWebhook ?
      '<div><button type="button" class="border" data-start>Run from approved receipt</button></div>' : watchWebhook ?
      '<p class="muted">Run this edition once after you approve the next eligible request from this connection.</p>' +
      '<div><button type="button" class="border" data-arm>Watch for approved webhook</button></div>' :
      '<p class="muted">Watch for the next matching change on this task within 30 days.</p>' +
      '<div><button type="button" class="border" data-arm>Watch this task</button></div>') : '') +
    (!workflow.archived && eventTrigger && !taskWatch ? '<p class="muted">Open this workflow from a task to watch it.</p>' : '') +
    '<p role="status"></p><div data-runs class="stack"></div><div><button type="button" class="border" data-refresh>Refresh runs</button></div>';
  const output = root.querySelector('[data-runs]');
  const status = root.querySelector('[role=status]');
  const valid = () => root.isConnected && session.workspace === activeWorkspace;
  let pending, busy = false;
  const apiCall = (data) => api('workflow/runs', { ...data, workspace: activeWorkspace });
  async function refresh() {
    const rows = await apiCall({ action: 'list', workflow: workflow.id });
    if (!valid()) return;
    output.innerHTML = rows.map(record => {
      const actor = db.accounts.find(account => account.id === record.actor);
      const source = record.task === undefined
        ? (db.projects[record.project] || 'Workspace') : 'VK-' + record.task;
      const approver = db.accounts.find(account => account.id === record.approver);
      const review = record.status === 'approval' && ['owner', 'admin'].includes(db.accounts[me].role) &&
        (!record.approver || record.approver === db.accounts[me].id);
      const ongoing = ['scheduled', 'armed', 'wait', 'approval', 'agent', 'dispatching'].includes(record.status);
      return `<details class="project-guide"><summary>${esc(record.definition.name)} · Edition ${record.definition.edition} · ${esc(record.status)}</summary>
        <p>${esc(new Date(record.due).toLocaleString())} · ${esc(source)} · ${esc(actor ? db.people[actor.slot] || actor.username : 'Workspace member')}</p>
        <p>${esc(record.event.title)}</p>
        ${record.approver ? `<p>Approver · ${esc(approver?.username || "Unavailable")}</p>` : ""}
        ${record.run?.trace.map(line => `<p>${line.step + 1}. ${esc(line.detail)}</p>`).join('') || ''}
        ${record.events.map(event => `<p>${esc(new Date(event.at).toLocaleString())} · ${esc(event.action)}</p>`).join('')}
        <div class="wrap">${review ? '<button type="button" data-run-action="approve">Approve step</button><button type="button" data-run-action="reject">Reject step</button>' : ''}
        ${ongoing ? '<button type="button" data-run-action="cancel">Cancel run</button>' : ''}</div></details>`;
    }).join('') || '<p class="muted">No runs yet.</p>';
    [...output.querySelectorAll('details')].forEach((row, index) => {
      const record = rows[index];
      for (const button of row.querySelectorAll('[data-run-action]'))
        button.onclick = () => perform(async () => {
          await apiCall({ action: button.dataset.runAction, id: record.id, revision: record.revision });
          await refresh();
        });
    });
  }
  async function perform(operation) {
    if (busy || !valid()) return;
    busy = true;
    status.textContent = '';
    try { await operation(); }
    catch (error) { if (valid()) status.textContent = error.message; }
    finally { busy = false; }
  }
  function start(useTime, arm = false) {
    return perform(async () => {
      const { confirmed, task, project, sample, webhook, watchGrant } = context();
      if (!confirmed) throw Error('Finish the preview of this saved edition first.');
      if (arm && !watchWebhook && !task) throw Error('Open the workflow from the task you want to watch.');
      const approver = root.querySelector('[data-approver]')?.value;
      if (needsApproval && !approver) throw Error('Choose an approver first.');
      const due = useTime ? new Date(root.querySelector('input[type=datetime-local]').value).getTime() : Date.now();
      if (!Number.isFinite(due)) throw Error('Choose a run time.');
      const request = {
        action: fromWebhook ? 'webhook' : arm ? 'arm' : 'schedule', workflow: workflow.id, edition: edition.edition,
        due, event: sample,
        ...(approver ? { approver } : {}),
        ...(fromWebhook ? { webhook } : {}),
        ...(watchWebhook ? { watchGrant } : {}),
        ...(root.querySelector('[data-live-agent]')?.checked ? { liveAgent: true } : {}),
        ...(task ? { task: task.id, project: task.p } : project >= 0 ? { project } : {}),
      };
      // Reuse an unresolved submission for the same input to avoid duplicate runs.
      const signature = JSON.stringify({ ...request, due: useTime ? due : null });
      if (!pending || pending.signature !== signature)
        pending = { signature, data: { ...request, id: crypto.randomUUID() } };
      await apiCall(pending.data);
      pending = null;
      await refresh();
    });
  }
  root.querySelector('[data-refresh]').onclick = () => perform(refresh);
  const startButton = root.querySelector('[data-start]');
  const scheduleButton = root.querySelector('[data-schedule]');
  const armButton = root.querySelector('[data-arm]');
  if (startButton) startButton.onclick = () => start(false);
  if (scheduleButton) scheduleButton.onclick = () => start(true);
  if (armButton) armButton.onclick = () => start(false, true);
  // The initial refresh owns the panel. Do not offer actions that the busy
  // guard would silently discard. Restore them even if the list fails.
  const controls = root.querySelectorAll('button');
  for (const button of controls) button.disabled = true;
  root.setAttribute('aria-busy', 'true');
  void perform(refresh).finally(() => {
    root.removeAttribute('aria-busy');
    for (const button of controls) button.disabled = false;
  });
}
