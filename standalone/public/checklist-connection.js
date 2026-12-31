// This panel is inside the local owner's existing connections view.
export async function checklistConnection({
  parent,
  button,
  controls,
  call,
  load,
  ready,
  message,
  app,
}) {
  if (!app) {
    const { names, actions: libraryActions } = await call('workers');
    if (!ready()) return;
    parent.innerHTML = `<section class="stack"><h3>Add checklist worker</h3>
      <label class="field">Worker<select name="worker"></select></label>
      <label class="field">Project<select name="project"></select></label>
      ${libraryActions.length ? '<label class="field">Library action<select name="libraryAction"><option value="">Use worker directly</option></select></label>' : ''}
      <p>Find unchecked items in text you paste. VERITAS sends only your pasted text and a request number. Preview each request before sending it.</p>
      <small>10 requests in 15 minutes · One at a time · 5 seconds per run · No charge</small></section>`;
    const [worker, project, libraryAction] = parent.querySelectorAll('select');
    for (const action of libraryActions) libraryAction.add(new Option(action.name, String(action.slot)));
    for (const name of names) worker.add(new Option(name, name));
    db.projects.forEach((label, i) => {
      if (label && !db.archived?.includes(i)) project.add(new Option(label, String(i)));
    });
    const actions = controls(parent);
    if (project.options.length)
      button(
        actions,
        'Add paused worker',
        async () => {
          await call('addWorker', {
            worker: worker.value,
            project: Number(project.value),
            label: db.projects[Number(project.value)],
            ...(libraryAction?.value ? { libraryAction: Number(libraryAction.value) } : {}),
          });
          await load();
          message.textContent = 'Worker added. Resume the connection when you are ready.';
        },
        'primary'
      );
    else message.textContent = 'Choose an active project first.';
    button(actions, 'Cancel', () => load(), '');
    worker.focus();
    return;
  }
  const { grantId } = app;
  parent.innerHTML = `<label class="field">Checklist<textarea rows="5" maxlength="8000" placeholder="- [ ] Check the launch date"></textarea></label>
    <small>Use - [ ] for open items and - [x] for finished items. The receipt keeps a fingerprint of your text. Copy the result before leaving.</small>
    <div class="wrap"></div><section class="stack" aria-live="polite"></section>`;
  const field = parent.querySelector('textarea'),
    result = parent.querySelector('section');
  const write = (tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    node.style.whiteSpace = 'pre-wrap';
    result.append(node);
  };
  field.oninput = () => {
    result.replaceChildren();
    message.textContent = '';
  };
  const actions = parent.querySelector('.wrap');
  button(actions, 'Preview checklist', async () => {
    result.replaceChildren();
    if (!field.value.trim()) {
      message.textContent = 'Enter a checklist first.';
      field.focus();
      return;
    }
    const input = { action: 'checklist.open', text: field.value };
    const request = await call('previewWorker', { grantId, input });
    if (!ready() || !field.isConnected || input.text !== field.value) return;
    const { id, label, profile, limit, actionName } = request;
    message.textContent =
      'Review the text below. Run by ' + new Date(request.until).toLocaleTimeString() + '.';
    write('h4', (actionName ? actionName + ' · ' : '') + profile.name + ' · Version ' + profile.version + ' · ' + label);
    write(
      'small',
      'No charge · ' + limit / 1000 + ' seconds · Up to ' + profile.maxBytes + ' bytes of output'
    );
    write('p', request.input.text);
    const buttons = controls(result);
    button(
      buttons,
      'Run checklist',
      async () => {
        result.replaceChildren();
        message.textContent = 'Checking open items…';
        const { job, output } = await call('runWorker', { grantId, input, id });
        if (!ready() || !result.isConnected) return;
        message.textContent =
          job.status === 'succeeded'
            ? 'Checklist complete.'
            : 'Check the receipt before trying again.';
        write('small', 'Receipt ' + job.id + ' · ' + job.status);
        if (job.status === 'succeeded') write('p', output || 'No open items.');
        button(controls(result), 'Back to connections', () => load(), '');
      },
      'primary'
    );
    button(
      buttons,
      'Edit checklist',
      () => {
        result.replaceChildren();
        field.focus();
        message.textContent = '';
      },
      ''
    );
    buttons.firstChild.focus();
  });
  button(actions, 'Cancel', () => load(), '');
  field.focus();
}
