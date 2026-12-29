// An offline description can request a role. Only the local host can grant it.
export const profiles = [
  [
    'caller',
    'project.summary',
    'Read task counts',
    'Read open and completed task counts in one project without asking each time. No titles or files.',
  ],
  [
    'caller',
    'task.create',
    'Create tasks',
    'Incoming title and optional description. You approve each task.',
  ],
  [
    'caller',
    'task.update',
    'Update tasks',
    'Incoming task number, title and optional description. You approve each change.',
  ],
  [
    'caller',
    'quorum.request',
    'Request a quorum review',
    'The app proposes a question. The assigned reviewer chooses two people and a deadline.',
  ],
  [
    'caller',
    'guide.generate',
    'Generate a tutorial',
    'Incoming tutorial facts. Review the guide before creating a task with the draft in Results.',
  ],
  [
    'caller',
    'prd.generate',
    'Draft product requirements',
    'Review the requirements before creating a task with an editable brief in Plan.',
  ],
  [
    'caller',
    'demo.record',
    'Record a demo',
    'Review a sample scene and its destination before Chrome records on the team server. The requesting app cannot download the recording.',
  ],
  [
    'caller',
    'workflow.start',
    'Start a workflow',
    'Incoming request for a published procedure without tools or agent steps. You approve each start.',
  ],
  [
    'subscriber',
    'events.read',
    'Receive notifications',
    'Outgoing task and review events. Choose the events and optional fields.',
  ],
  [
    'worker',
    'work.run',
    'Do assigned work',
    'Requires an approved worker identity and a work packet.',
  ],
  [
    'reviewer',
    'review.respond',
    'Review work',
    'Requires a verified identity and an invitation to a specific review.',
  ],
];
export function description(input) {
  if (
    !input ||
    Object.keys(input).sort().join(',') !== 'actions,name,version' ||
    input.version !== 1 ||
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    input.name.length > 128 ||
    /[\u0000-\u001f]/.test(input.name) ||
    !Array.isArray(input.actions) ||
    !input.actions.length ||
    input.actions.length > profiles.length ||
    new Set(input.actions).size !== input.actions.length ||
    input.actions.some((a) => !profiles.some(([, action]) => a === action))
  )
    throw Error(
      'Use version 1, an app name and a list of supported actions. Leave out account details and codes.'
    );
  return { name: input.name.trim(), actions: input.actions };
}

export function catalog({ list, button, configure, load, check, ready, demoRunner }) {
  list.innerHTML = `<h3>Connection catalog</h3>
  <p>Version 1 · Local host only. Each role needs its own access. No paid calls. External app costs are unknown.</p>
  <label class="field">Find a capability<input type="search" placeholder="Search by role or action"></label>
  <label class="field">Open an app description<input type="file" accept=".json,application/json"></label>
  <small>Use a JSON file up to 16 KB. Opening a file grants no access.</small>
  <p role="status"></p><div class="stack" data-results></div><div class="wrap" data-back></div>`;
  const [search, file] = list.querySelectorAll('input');
  const status = list.querySelector('[role=status]'),
    results = list.querySelector('[data-results]');
  let app;
  const live = () => ready() && list.contains(results);
  function render() {
    results.replaceChildren();
    const query = search.value.toLowerCase().trim();
    for (const [role, action, title, summary] of profiles) {
      if (app && !app.actions.includes(action)) continue;
      if (![role, action, title, summary].join(' ').toLowerCase().includes(query)) continue;
      const row = document.createElement('section');
      row.className = 'section stack';
      row.innerHTML = `<h3>${title}</h3><p>${summary}</p><small>${role} · ${action} · App compatibility unverified</small><div class="wrap"></div>`;
      results.append(row);
      const controls = row.lastElementChild;
      if (action === 'demo.record' && !demoRunner) {
        controls.textContent = 'Demo recording is unavailable on this host.';
        continue;
      }
      if (['worker', 'reviewer'].includes(role)) {
        controls.textContent = 'Unavailable until this role passes verification.';
        continue;
      }
      button(controls, 'Check local access', async () => {
        let answer;
        try {
          answer = await check();
        } catch (error) {
          if (live())
            status.textContent = [401, 403].includes(error.status)
              ? 'Sign in as the local owner and try again.'
              : 'Could not reach the local host. Check the connection and try again.';
          return;
        }
        if (!live() || !results.contains(row)) return;
        if (answer?.version !== 1 || !Array.isArray(answer[role]) || !answer[role].includes(action)) {
          status.textContent =
            action === 'workflow.start'
              ? 'Publish an eligible procedure first.'
              : 'This host does not offer that action.';
          return;
        }
        controls.replaceChildren();
        status.textContent = 'The local host supports this action. No access has been granted.';
        button(controls, 'Preview access', () =>
          configure(role === 'subscriber', { action, name: app?.name ?? '' })
        );
        controls.firstChild.focus();
      });
    }
    if (!results.children.length) results.textContent = 'No matching capabilities.';
  }
  file.onchange = async () => {
    const selected = file.files[0];
    if (!selected) return;
    results.replaceChildren();
    try {
      if (selected.size > 16384) throw Error('Choose a description under 16 KB.');
      const input = await selected.text();
      if (!live() || file.files[0] !== selected) return;
      app = description(JSON.parse(input));
      status.textContent = app.name + ' · Requested actions only';
      search.value = '';
      render();
    } catch (error) {
      if (!live() || file.files[0] !== selected) return;
      app = null;
      file.value = '';
      status.textContent =
        error instanceof SyntaxError ? 'Choose a valid JSON file.' : error.message;
      render();
    }
  };
  button(list.querySelector('[data-back]'), 'Back to connections', () => load(), '');
  search.oninput = render;
  render();
  search.focus();
}
