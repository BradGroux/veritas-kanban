import { visibleControls } from './demo-controls.js';
const safe = (value) =>
  value.trim() &&
  !/(?:password|passcode|token|authorization|session|secret|api.?key|https?:\/\/|[?&]\w+=)/i.test(
    value
  );
export function openPlanner() {
  closeActions();
  const start = page === 'task' ? 'task' : page === 'library' ? 'library' : 'project';
  const state = visibleControls(location.origin);
  const names = [
    ...new Set(state.controls.map((c) => c.name).filter((n) => safe(n) && n.length <= 240)),
  ];
  const field = (title, key, placeholder, value = '') =>
    `<label class="field">${title}<input autocomplete="off" maxlength="240" name="${key}" placeholder="${esc(placeholder)}" value="${esc(value)}" required></label>`;
  const button = (role, label, cls = 'border') =>
    `<button type="button" data-plan="${role}" class="${cls}">${label}</button>`;
  show(
    'Record demo',
    `<div class="library-form"><section class="stack">
    <h2>Plan the walkthrough</h2>
    <p class="muted">Use a test workspace and fictional data. Planning won’t record the screen or run any steps.</p>
    ${field('What do you want to show?', 'goal', 'Send a task to review')}
    ${field('Audience', 'audience', 'Project owners')}
    <details class="project-guide"><summary>Test setup ${I('ChevronDown')}</summary><div class="stack">
    ${field('Test environment name', 'environment', 'Local test workspace', 'local')}
    ${field('Starting page name', 'start', 'task', start)}
    ${field('Fictional data set', 'fixture', 'launch', 'example')}
    <div class="wrap">${field('Width', 'width', '1280', state.width)}${field('Height', 'height', '800', state.height)}</div></div></details>
    <div class="wrap">${button('suggest', 'Suggest steps', 'primary')}${button('add', 'Add step')}</div></section>
    <div class="stack" data-scenes></div>
    <div class="wrap">${button('download', 'Download plan')}${btn('close', 'Cancel')}</div>
    <p role="status" data-plan-status></p></div>`
  );
  const root = screens.at(-1).content;
  const status = root.querySelector('[data-plan-status]');
  const list = root.querySelector('[data-scenes]');
  const read = (key, node = root) => node.querySelector('[name=' + key + ']').value.trim();
  function refresh() {
    for (const [i, row] of [...list.children].entries()) {
      row.querySelector('h2').textContent = 'Step ' + (i + 1);
      for (const b of row.querySelectorAll('[data-plan=up],[data-plan=down]'))
        b.hidden = list.children.length < 2;
      row.querySelector('[data-plan=up]').disabled = i === 0;
      row.querySelector('[data-plan=down]').disabled = i === list.children.length - 1;
      const matches = state.controls.filter((c) => c.name === read('control', row));
      const control = matches[0];
      const needsInput = !control || ['fill', 'select'].includes(control.action);
      row.querySelector('[name=input]').closest('label').hidden = !needsInput;

      row.querySelector('small').textContent =
        matches.length > 1
          ? 'More than one matching control. Choose a unique label.'
          : !control
            ? 'This control needs inspection.'
            : control.disabled
              ? 'This control is unavailable.'
              : [
                  {
                    click: 'Choose “' + control.name + '”.',
                    select: 'Select an option',
                    check: 'Check the box',
                    fill: 'Enter text',
                    navigate: 'Follow the link',
                  }[control.action],
                  control.required ? 'Required' : '',
                  control.choices.join(', '),
                ]
                  .filter(Boolean)
                  .join(' · ');
    }
    status.textContent = '';
  }
  function add(name = '') {
    const row = document.createElement('section');
    row.className = 'section resource-links';
    row.innerHTML = `<div class="bar"><h2></h2><div class="wrap">${button('up', 'Move up', '')}${button('down', 'Move down', '')}${button('remove', 'Remove', '')}</div></div>
    <label class="field">Button or field name<input name="control" maxlength="240" list="demo-controls" autocomplete="off" value="${esc(name)}"></label>
    <small></small>
    ${field('Expected result', 'expected', 'What should the viewer see?')}
    <label class="field">Fictional input name (optional)<input name="input" autocomplete="off" maxlength="61" placeholder="Use a field name, never a real value"></label>
    <label class="check"><input type="checkbox" name="recovery"><span>Recovery step</span></label>`;
    list.append(row);
    refresh();
  }
  const choices = document.createElement('datalist');
  choices.id = 'demo-controls';
  for (const n of names) choices.append(new Option(n, n));
  root.append(choices);
  root.oninput = refresh;
  root.onclick = (e) => {
    const target = e.target.closest('[data-plan]');
    if (!target) return;
    const action = target.dataset.plan;
    const row = target.closest('section');
    if (action === 'add') return add();
    if (action === 'suggest') {
      const goal = read('goal').toLowerCase();
      const match = names.filter((n) => n.length > 2 && goal.includes(n.toLowerCase()));
      if (!match.length || match.length > 10) {
        status.textContent = 'Name a visible control in the goal or add a step yourself.';
        return;
      }
      for (const n of match.sort(
        (a, b) => goal.indexOf(a.toLowerCase()) - goal.indexOf(b.toLowerCase())
      )) {
        if (![...list.children].some((r) => read('control', r) === n)) add(n);
      }
      status.textContent = 'Check the order and describe what should happen after each step.';
      return;
    }
    if (action === 'up') list.insertBefore(row, row.previousElementSibling);
    if (action === 'down') list.insertBefore(row.nextElementSibling, row);
    if (action === 'remove') row.remove();
    if (action !== 'download') return refresh();
    const data = {
      version: 1,
      goal: read('goal'),
      audience: read('audience'),
      environment: read('environment'),
      start: read('start'),
      fixture: read('fixture'),
      width: Number(read('width')),
      height: Number(read('height')),
      steps: [],
    };
    const alias = (v) => /^[a-zA-Z][a-zA-Z0-9_-]{0,60}$/.test(v) && safe(v);
    if (!safe(data.goal) || !safe(data.audience)) {
      status.textContent = 'Enter a goal and audience without links or sensitive information.';
      return;
    }
    if (
      ![data.environment, data.start, data.fixture].every(alias) ||
      ![data.width, data.height].every(Number.isInteger) ||
      data.width < 320 ||
      data.width > 3840 ||
      data.height < 320 ||
      data.height > 2160
    ) {
      root.querySelector('details').open = true;
      status.textContent =
        'Use short test names without spaces and a screen between 320 × 320 and 3840 × 2160.';
      return;
    }
    if (!list.children.length || list.children.length > 100) {
      status.textContent = 'Add between 1 and 100 steps.';
      return;
    }
    for (const step of list.children) {
      const control = read('control', step),
        expected = read('expected', step),
        input = step.querySelector('[name=input]').closest('label').hidden
          ? ''
          : read('input', step);
      if (!safe(control) || !safe(expected) || (input && !alias(input))) {
        status.textContent =
          'Check the control, expected result and fictional input name. Leave out credentials and links.';
        return;
      }
      data.steps.push({
        control,
        expected,
        ...(input ? { input } : {}),
        recovery: step.querySelector('[name=recovery]').checked,
      });
    }
    const a = document.createElement('a');
    a.download = 'veritas-demo-plan.json';
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    );
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    status.textContent = 'Plan prepared for download. Rehearse each step before recording.';
  };
}
