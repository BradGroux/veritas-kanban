import { attachments } from './demo-attachments.js';
import { setupSession } from './demo-session.js';
import { visibleControls } from './demo-controls.js';
const safe = (value) =>
  typeof value === 'string' &&
  value.length <= 240 &&
  value.trim() &&
  !/[\r\n]/.test(value) &&
  !/(?:password|passcode|token|authorization|session|secret|api.?key|https?:\/\/|[?&]\w+=)/i.test(
    value
  );
const alias = (v) => safe(v) && /^[a-zA-Z][a-zA-Z0-9_-]{0,60}$/.test(v);
function validPlan(data) {
  const shape = (value, fields) =>
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => fields.includes(k));
  return (
    shape(data, [
      'version',
      'goal',
      'audience',
      'environment',
      'start',
      'fixture',
      'width',
      'height',
      'steps',
    ]) &&
    data.version === 1 &&
    safe(data.goal) &&
    safe(data.audience) &&
    [data.start, data.environment, data.fixture].every(alias) &&
    Number.isInteger(data.width) &&
    data.width >= 320 &&
    data.width <= 3840 &&
    Number.isInteger(data.height) &&
    data.height >= 320 &&
    data.height <= 2160 &&
    Array.isArray(data.steps) &&
    data.steps.length > 0 &&
    data.steps.length <= 100 &&
    data.steps.every(
      (step) =>
        shape(step, ['control', 'expected', 'input', 'recovery', 'caption', 'pause', 'sourceEdition']) &&
        safe(step.control) &&
        safe(step.expected) &&
        (step.sourceEdition === undefined || safe(step.sourceEdition)) &&
        (step.pause === undefined ||
          (Number.isInteger(step.pause) && step.pause >= 1 && step.pause <= 20)) &&
        (step.caption === undefined || safe(step.caption)) &&
        (step.input === undefined || alias(step.input)) &&
        (step.recovery === undefined || typeof step.recovery === 'boolean')
    )
  );
}
export function openPlanner(config) {
  closeActions();
  const start =
    config?.start ?? (page === 'task' ? 'task' : page === 'library' ? 'library' : 'project');
  let state = config?.state ?? visibleControls(location.origin);
  const namesForPage = () => [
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
    ${page === 'task' && task()?.importRef ? '<p class="delivery-copy">' + esc(taskLinks.destinationLabel(db, task())) + '</p>' : ''}
    <p class="muted">${window.demoStudio
      ? 'Studio rehearses and records in Chrome with fictional data. It cannot record your desktop.'
      : 'Plan here with fictional data. To rehearse and record, download the plan and open it in the separate local studio. This planner cannot record your screen.'}</p>
    ${field('What do you want to show?', 'goal', 'Send a task to review')}
    ${field('Audience', 'audience', 'Project owners')}
    <details class="project-guide"><summary>Test setup ${I('ChevronDown')}</summary><div class="stack">
    <label class="field">Open a saved plan or recording receipt<input data-load-plan type="file" accept=".json"></label>
    ${field('Test environment name', 'environment', 'Local test workspace', config?.environment ?? 'local')}
    ${field('Starting page name', 'start', 'task', start)}
    ${field('Fictional data set', 'fixture', 'launch', config?.fixture ?? 'example')}
    <div class="wrap">${field('Width', 'width', '1280', state.width)}${field('Height', 'height', '800', state.height)}</div></div></details>
    <div class="wrap">${button('suggest', 'Suggest steps', 'primary')}${button('add', 'Add step')}</div></section>
    <div class="stack" data-scenes></div>
    ${window.demoStudio ? '' : '<small>Run <code>npm run demo</code> in the source project’s standalone folder with Chrome, Playwright, FFmpeg and ffprobe installed. In Studio, open <strong>Test setup</strong> and select your plan.</small>'}
    <div class="wrap">${button('download', 'Download plan')}${btn('close', 'Cancel')}</div>
    ${cannotEditBoard() ? '' : '<div class="wrap">' + button('skill', 'Create reusable skill') + '</div>'}
    <p role="status" data-plan-status></p></div>`
  );
  const root = screens.at(-1).content;
  if (page === 'task' && task()) void attachments(root, task().id);
  const status = root.querySelector('[data-plan-status]');
  const run = setupSession(root, button, status, config);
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
      // The same label can refer to a field on a later page in the recording.
      const input = row.querySelector('[name=input]');
      const needsInput = !control || ['fill', 'select'].includes(control.action);
      input.closest('label').hidden = !needsInput && !input.value && document.activeElement !== input;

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
    <label class="field">Source and edition (optional)<input name="sourceEdition" maxlength="240" placeholder="Refund policy, edition 3"></label>
    <label class="field">Caption (optional)<input name="caption" maxlength="240" placeholder="Describe this step"></label>
    <label class="field">Pause in seconds (optional)<input name="pause" type="number" min="1" max="20" placeholder="Allow time to read"></label>
    <label class="field">Fictional input name (optional)<input name="input" autocomplete="off" maxlength="61" placeholder="Use a field name, never a real value"></label>
    <label class="check"><input type="checkbox" name="recovery"><span>Recovery step</span></label>`;
    list.append(row);
    refresh();
  }
  const choices = document.createElement('datalist');
  choices.id = 'demo-controls';
  for (const n of namesForPage()) choices.append(new Option(n, n));
  root.append(choices);
  let edited = false;
  root.oninput = (event) => {
    if (event.target.matches('[data-load-plan]')) return;
    edited = true;
    refresh();
  };
  const picker = root.querySelector('[data-load-plan]');
  let selection = 0;
  picker.onchange = async () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file) return;
    const current = ++selection;
    try {
      if (file.size > 1048576) throw Error();
      const text = await file.text();
      if (current !== selection || !picker.isConnected) return;
      const source = JSON.parse(text);
      const receipt = source?.source === 'Browser' ? source : null;
      const data = receipt ? receipt.plan : source;
      if (!validPlan(data)) throw Error();
      const previous = receipt ? savedEdition(receipt) : null;
      if (edited || list.children.length) {
        status.textContent =
          'Download your current plan first. Open Record demo again to load another plan.';
        return;
      }
      for (const key of ['goal', 'audience', 'environment', 'start', 'fixture', 'width', 'height'])
        root.querySelector('[name=' + key + ']').value = data[key];
      for (const step of data.steps) {
        add(step.control);
        const row = list.lastElementChild;
        row.querySelector('[name=sourceEdition]').value = step.sourceEdition || '';
        row.querySelector('[name=pause]').value = step.pause || '';
        row.querySelector('[name=caption]').value = step.caption || '';
        row.querySelector('[name=expected]').value = step.expected;
        row.querySelector('[name=input]').value = step.input || '';
        row.querySelector('[name=recovery]').checked = !!step.recovery;
      }
      edited = true;
      refresh();
      run?.('loaded', previous);
      status.textContent = previous
        ? 'Previous take opened. Reenter the examples and rehearse. Check your guide edits after recording.'
        : 'Plan opened. Check the steps against this page before rehearsal.';
    } catch {
      if (current !== selection || !picker.isConnected) return;
      status.textContent = 'Choose a valid version 1 demo plan or recording receipt under 1 MB.';
    }
  };
  root.onclick = async (e) => {
    const target = e.target.closest('[data-plan]');
    if (!target) return;
    const action = target.dataset.plan;
    const row = target.closest('section');
    if (action === 'skill' && !cannotEditBoard()) {
      openResource('editSkill', '', {
        name: 'planning-a-demo',
        summary: 'Use this skill to plan a walkthrough in a test workspace.',
        body: 'Choose Record demo. Name the audience and goal. Check the starting page, fictional data and screen size in Test setup. Suggest steps. Match each control to its visible label. Describe the expected result and a recovery path. Download the plan and rehearse before recording. Stop if the page changes.',
        examples:
          'Show a project lead how to send a launch task for review. Check that the task moves to In review.',
        tests:
          'Two controls share a label. Ask which one to use before continuing. Leave out passwords and private details.',
      });
      return;
    }
    if (action === 'add') {
      add();
      edited = true;
      list.lastElementChild.querySelector('[name=control]').focus();
      return;
    }
    if (action === 'suggest') {
      if (list.children.length) {
        status.textContent = 'Keep your existing steps or remove them to suggest a new sequence.';
        return;
      }
      const goal = read('goal').toLowerCase();
      if (!safe(goal)) {
        status.textContent = 'Describe what you want to show without links or private details.';
        return;
      }
      if (run) {
        const selected = await run('inspect', {
          start: read('start'),
          fixture: read('fixture'),
          environment: read('environment'),
          width: Number(read('width')),
          height: Number(read('height')),
        });
        if (!selected || !root.isConnected) return;
        state = selected;
        choices.replaceChildren(...namesForPage().map((name) => new Option(name, name)));
        refresh();
      }
      let scenes;
      try {
        scenes = goalScenes(read('goal'), state.controls);
      } catch (error) {
        status.textContent = error.message;
        return;
      }
      if (scenes) {
        for (const scene of scenes) {
          add(scene.name);
          const row = list.lastElementChild;
          row.querySelector('[name=expected]').value = scene.expected;
          row.querySelector('[name=caption]').value = scene.caption;
          if (scene.input)
            row.querySelector('[name=input]').value = 'example' + list.children.length;
        }
        edited = true;
        run?.('updated');
        status.textContent = scenes.some((scene) => scene.unseen)
          ? 'Some controls are missing on the starting page. Check them during rehearsal.'
          : 'Check each proposed action and expected result before rehearsal.';
        return;
      }
      const names = namesForPage();
      // Offer the known task transition only on a VERITAS task with one enabled action.
      const review = state.controls.filter((c) => c.name === 'Send to review');
      if (
        !config &&
        read('start') === 'task' &&
        !list.children.length &&
        /^send(?: (?:this |the |a )?task)? (?:to|for) review[.!]?$/.test(goal) &&
        review.length === 1 &&
        !review[0].disabled
      ) {
        add(review[0].name);
        list.lastElementChild.querySelector('[name=caption]').value = 'Send the task to review.';
        list.lastElementChild.querySelector('[name=expected]').value = 'In review';
        edited = true;
        status.textContent = 'Check the proposed caption and result before rehearsal.';
        return;
      }
      // Prefer a complete label over a shorter label contained within it.
      const spans = names
        .flatMap((name) => {
          const label = name.toLowerCase();
          if (label.length < 3) return [];
          const hits = [];
          for (let at = goal.indexOf(label); at >= 0; at = goal.indexOf(label, at + 1)) {
            const end = at + label.length;
            if (/[\p{L}\p{N}]/u.test(goal[at - 1] ?? '') || /[\p{L}\p{N}]/u.test(goal[end] ?? ''))
              continue;
            hits.push({ name, at, end });
          }
          return hits;
        })
        .sort((a, b) => a.at - b.at || b.end - a.end);
      const match = [];
      let lastEnd = 0;
      for (const span of spans) {
        if (span.end <= lastEnd) continue;
        if (span.at < lastEnd) {
          status.textContent =
            'Two controls match part of the same phrase. Use one label at a time.';
          return;
        }
        lastEnd = span.end;
        match.push(span.name);
      }
      if (
        match.some(
          (name) =>
            state.controls.filter((c) => c.name.toLowerCase() === name.toLowerCase()).length !== 1
        )
      ) {
        status.textContent = 'More than one control has that label. Choose a unique label.';
        return;
      }
      const unavailable = state.controls.find((c) => c.disabled && match.includes(c.name));
      if (unavailable) {
        status.textContent =
          '“' + unavailable.name + '” is unavailable. Check the starting page before adding steps.';
        return;
      }
      if (!match.length || match.length > 10) {
        status.textContent = 'Name a visible control in the goal or add a step yourself.';
        return;
      }
      for (const n of match) {
        add(n);
        const step = list.lastElementChild;
        const { action } = state.controls.find((c) => c.name === n);
        const label = {
          click: 'Choose',
          navigate: 'Open',
          select: 'Select an option for',
          fill: 'Fill in',
          check: 'Check',
        }[action];
        const caption = label + ' ' + n + '.';
        if (safe(caption)) step.querySelector('[name=caption]').value = caption;
        if (['select', 'fill'].includes(action))
          step.querySelector('[name=input]').value = 'example' + list.children.length;
      }
      run?.('updated');
      status.textContent = 'Check the order and describe what should happen after each step.';
      return;
    }
    if (['up', 'down', 'remove'].includes(action)) {
      const next = action === 'remove' ? row.nextElementSibling ?? row.previousElementSibling : row;
      if (action === 'up') list.insertBefore(row, row.previousElementSibling);
      if (action === 'down') list.insertBefore(row.nextElementSibling, row);
      if (action === 'remove') row.remove();
      edited = true;
      refresh();
      (next?.querySelector('[name=control]') ?? root.querySelector('[data-plan=add]')).focus();
      return;
    }
    if (action === 'stop') return run?.('stop');
    if (!['download', 'rehearse', 'record'].includes(action)) return;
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
      const pause = read('pause', step);
      if (pause && (!Number.isInteger(+pause) || +pause < 1 || +pause > 20)) {
        status.textContent = 'Choose a pause between 1 and 20 seconds.';
        return;
      }
      const sourceEdition = read('sourceEdition', step);
      if (sourceEdition && !safe(sourceEdition)) {
        status.textContent = 'Use a short source name and edition. Leave out credentials and links.';
        return;
      }
      const caption = read('caption', step);
      if (
        (caption && !safe(caption)) ||
        !safe(control) ||
        !safe(expected) ||
        (input && !alias(input))
      ) {
        status.textContent =
          'Check the control, expected result and fictional input name. Leave out credentials and links.';
        return;
      }
      data.steps.push({
        ...(pause ? { pause: +pause } : {}),
        ...(sourceEdition ? { sourceEdition } : {}),
        ...(caption ? { caption } : {}),
        control,
        expected,
        ...(input ? { input } : {}),
        recovery: step.querySelector('[name=recovery]').checked,
      });
    }
    if (action !== 'download') return run?.(action, data);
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

// A receipt provides editable context only. It never sets runner permissions.
export function savedEdition({
  plan,
  revision,
  viewport,
  details,
  data,
  chapters,
  guideSelection,
}) {
  if (
    !validPlan(plan) ||
    ![revision, details, data].every((x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)) ||
    typeof viewport !== 'string' ||
    viewport.length > 80 ||
    !Array.isArray(chapters) ||
    chapters.length !== plan.steps.length ||
    !Array.isArray(guideSelection) ||
    !guideSelection.length ||
    guideSelection.length > chapters.length
  )
    throw Error('Invalid receipt.');
  const order = new Map();
  for (const { index, title, action, outcome, note, alt } of guideSelection) {
    if (
      !Number.isInteger(index) ||
      !chapters[index] ||
      order.has(index) ||
      ![title, action, outcome, note, alt].every(
        (x, i) => typeof x === 'string' && x.length <= [500, 500, 500, 2000, 500][i]
      ) ||
      ![title, action, outcome].every((x) => x.trim())
    )
      throw Error('Invalid guide step.');
    order.set(index, { title, action, outcome, note, alt });
  }
  const rows = chapters.map(({ control, input, time, caption, expected, sourceEdition }, i) => {
    if (
      control !== plan.steps[i].control ||
      input !== plan.steps[i].input ||
      sourceEdition !== plan.steps[i].sourceEdition ||
      expected !== plan.steps[i].expected ||
      !Number.isFinite(time) ||
      time < 0 ||
      time >= 86400 ||
      (i > 0 && chapters[i - 1].time >= time) ||
      ![caption, expected].every((x) => typeof x === 'string' && x.length <= 500)
    )
      throw Error('Invalid chapter.');
    return {
      control,
      input,
      time,
      caption,
      expected,
      ...(sourceEdition ? { sourceEdition } : {}),
      include: order.has(i),
      fields: order.get(i) ?? {
        title: control,
        action: caption,
        outcome: expected,
        note: '',
        alt: '',
      },
    };
  });
  return {
    plan,
    revision,
    viewport,
    details,
    data,
    rows: [...order.keys()].map((i) => rows[i]).concat(rows.filter((x) => !x.include)),
  };
}
// An expected result may name a button. Never treat that part as another action.
function goalScenes(goal, controls) {
  if (!/\s+to see\s+/i.test(goal)) return;
  const parts = goal.split(/,?\s+then\s+/i);
  if (parts.length > 10) throw Error('Suggest up to ten steps at once.');
  return parts.map((part, i) => {
    const fields = part.split(/\s+to see\s+/i);
    const action = fields[0].trim().match(/^(choose|select|click|open|fill in|check)\s+(.+)$/i);
    if (fields.length !== 2 || !action || !safe(fields[1]))
      throw Error('Describe each step like “Choose New task to see Create task”.');
    const label = action[2].trim();
    const found = controls.filter((c) => c.name.toLowerCase() === label.toLowerCase());
    if (found.length > 1)
      throw Error('More than one control has that label. Choose a unique label.');
    const control = found[0];
    if (control?.disabled)
      throw Error('“' + control.name + '” is unavailable. Check the starting page.');
    if (!control && !i) throw Error('“' + label + '” is missing from the starting page.');
    const verb = action[1].toLowerCase();
    const types = {
      'fill in': ['fill'],
      select: ['select'],
      check: ['check'],
      click: ['click', 'navigate'],
      open: ['navigate', 'click'],
      choose: ['click', 'navigate', 'select'],
    };
    if (control && !types[verb].includes(control.action))
      throw Error('Check the action for “' + control.name + '”.');
    const name = control?.name ?? label;
    const input = control
      ? ['fill', 'select'].includes(control.action)
      : ['fill in', 'select'].includes(verb);
    return {
      name,
      input,
      expected: fields[1].trim(),
      caption: verb[0].toUpperCase() + verb.slice(1) + ' ' + name + '.',
      unseen: !control,
    };
  });
}
