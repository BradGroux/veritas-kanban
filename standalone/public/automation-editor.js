import { exercisePanel } from './workflow-exercise.js';
import { previewImpact, advancePreview, compile, kinds, triggers, simulate, previewKey } from './automation.js';
const starter = () => ({
  name: 'Review a request',
  trigger: 'manual',
  edition: 1,
  steps: [
    { kind: 'condition', field: 'ready', equals: true, yes: 1, no: 4 },
    { kind: 'agent', label: 'Review assistant', field: 'title', retries: 1, next: 2 },
    { kind: 'approval', label: 'Project owner', next: 3 },
    { kind: 'result', label: 'Review notes', field: 'reply2' },
    { kind: 'result', label: 'Incomplete request', field: 'title' },
  ],
});
export function openAutomation() {
  show(
    'Workflow preview',
    `<div class="library-form stack">
 <p>Try a workflow with fictional data. No tasks change, no messages leave this browser and no external agent runs.</p>
 <div class="wrap"><button class="border" data-open>Open workflow</button><input hidden type="file" accept=".json" data-file><button class="border" data-save>Download workflow</button></div>
 <label class="field">Workflow name<input maxlength="120" data-name></label>
 <div class="wrap"><label class="field">Start<select data-trigger></select></label><label class="field">Edition<input type="number" min="1" max="1000000" data-edition></label></div>
 <div class="bar"><h2>Steps</h2><div class="tabs" aria-label="Workflow view"><button data-view="map">Map</button><button data-view="list">List</button></div></div>
 <div data-steps class="stack workflow-steps"></div>
 <div class="wrap"><button class="border" data-add>Add step</button></div>
 <section class="section stack"><h2>Example event</h2>
 <label class="field">Task title<input maxlength="120" data-title></label>
 <label class="field">Units<input type="number" data-units></label>
 <label class="check"><input type="checkbox" data-ready>Ready for review</label>
 <div class="wrap"><button class="primary" data-test>Preview workflow</button><button data-clear>Clear preview</button></div>
 <small>Preview progress stays in this tab. Download the workflow to keep its steps without example values.</small>
 <p role="status"></p><div data-report class="stack"></div></section><section hidden class="section stack" data-exercise></section></div>`
  );
  const root = screens.at(-1).content;
  const find = (q) => root.querySelector(q);
  const steps = find('[data-steps]'),
    report = find('[data-report]'),
    status = find('[role=status]');
  const key = homeKey('workflow-preview');
  const access = () => [homeKey('workflow-preview'), db.accounts[me].role, db.boardOnly === true];
  let flow = starter(),
    sample = { title: 'Review launch pricing', units: 12, ready: true },
    mode = 'map',
    run;
  const displayExercise = exercisePanel(find('[data-exercise]'), key, () => ({
    def: flow,
    event: sample,
    access: access(),
    preview: run,
  }));
  const options = (map, value) =>
    Object.entries(map)
      .map(
        ([k, v]) =>
          `<option value="${esc(k)}" ${String(value) === k ? 'selected' : ''}>${esc(v)}</option>`
      )
      .join('');
  const text = (el, value) => {
    const p = document.createElement('p');
    p.textContent = value;
    el.append(p);
  };
  function persist() {
    const permissions = access();
    if (permissions[0] !== key) return;
    // A view switch can save the tab after a permission change.
    if (run && run.key !== previewKey(flow, sample, permissions)) {
      run = null;
      present();
      status.textContent = 'Access changed. Preview the workflow again.';
    }
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({ flow, sample, mode, commands: run?.commands, access: permissions })
      );
    } catch {
      status.textContent = 'Tab storage unavailable. Download your workflow before leaving.';
    }
  }
  function change() {
    if (run) status.textContent = 'The workflow changed. Preview again.';
    else status.textContent = '';
    run = null;
    report.replaceChildren();
    displayExercise();
    persist();
  }
  function present() {
    report.replaceChildren();
    displayExercise();
    if (!run) return;
    const state = run.state;
    status.textContent =
      'Simulation · ' + state.status + ' · ' + state.seconds + ' seconds on the test clock';
    text(
      report,
      'Example only · ' + sample.title + ' · No records change. Nothing leaves this browser.'
    );
    const impact = previewImpact(flow, sample);
    const details = document.createElement('details');
    details.className = 'project-guide';
    const heading = document.createElement('summary');
    const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's');
    heading.textContent = 'Example path · ' + count(impact.agents.length, 'agent request') +
      ' · ' + count(impact.reviewers.length, 'approval');
    details.append(heading);
    text(details, triggers[flow.trigger] + ' · Steps ' + impact.steps.map(i => i + 1).join(' → '));
    text(details, 'This path assumes successful replies and approvals. No permission is granted.');
    for (const agent of impact.agents)
      text(details, 'Step ' + (agent.step + 1) + ' · ' + agent.label + ' needs permission to receive ' +
        fields(agent.step)[agent.field] + '.');
    for (const reviewer of impact.reviewers)
      text(details, 'Step ' + (reviewer.step + 1) + ' · ' + reviewer.label + ' must approve.');
    text(details, impact.expired ? 'The scheduled waits reach the one-hour limit.' :
      'Scheduled waits · ' + impact.seconds + ' seconds.');
    if (impact.agents.length) text(details, 'Provider charges and response times are unknown.');
    if (impact.reviewers.length) text(details, 'Review time depends on the people assigned.');
    report.append(details);
    if (state.status === 'expired') text(report, 'The workflow reached the one-hour limit. Shorten the waits and preview again.');
    for (const line of state.trace) text(report, line.step + 1 + '. ' + line.summary);
    const bar = document.createElement('div');
    bar.className = 'wrap';
    report.append(bar);
    const actions = {
      approval: { approve: 'Simulate approval', reject: 'Simulate rejection' },
      agent: { answer: 'Use example reply', fail: 'Simulate failure' },
      wait: { advance: 'Advance clock' },
      paused: { resume: 'Resume' },
    };
    if (!actions[state.status]) return;
    for (const [command, title] of Object.entries({
      ...actions[state.status],
      ...(state.paused ? {} : { pause: 'Pause' }),
      cancel: 'Cancel preview',
    })) {
      const b = document.createElement('button');
      b.className = 'border';
      b.textContent = title;
      b.onclick = () => preview(command);
      bar.append(b);
    }
  }
  function preview(command) {
    try {
      run = advancePreview(command ? run : null, flow, sample, access(), command);
      present();
      persist();
      (report.querySelector('button') || find('[data-test]')).focus();
    } catch (e) {
      run = null;
      report.replaceChildren();
      displayExercise();
      status.textContent = e.message;
      persist();
    }
  }
  const fields = (i) => {
    const labels = { title: 'Task title', units: 'Units', ready: 'Ready for review' };
    flow.steps.slice(0, i).forEach((s, j) => {
      if (s.kind === 'agent') labels['reply' + (j + 1)] = 'Reply from step ' + (j + 1);
    });
    return labels;
  };
  function render(focus = -1, field = 'kind') {
    steps.replaceChildren();
    root.querySelectorAll('[data-view]').forEach((b) => {
      b.setAttribute('aria-pressed', String(mode === b.dataset.view));
      b.classList.toggle('chosen', mode === b.dataset.view);
    });
    find('[data-add]').disabled = flow.steps.length >= 40;
    flow.steps.forEach((s, i) => {
      const box = document.createElement('section');
      box.className = 'workflow-step';
      const destinations = Object.fromEntries(
        flow.steps.map((d, j) => [j, j + 1 + ' · ' + kinds[d.kind]]).slice(i + 1)
      );
      const pick = (k, title, opts) =>
        `<label class="field">${title}<select data-k="${k}"><option value="">Choose</option>${options(opts, s[k])}</select></label>`;
      const input = (k, title, num = false) =>
        `<label class="field">${title}<input data-k="${k}" type="${num ? 'number' : 'text'}" maxlength="120" value="${esc(s[k])}"></label>`;
      const links = s.kind === 'condition' ? ['yes', 'no'] : s.kind === 'result' ? [] : ['next'];
      const controls = `<div class="wrap">${pick('kind', 'Action', kinds)}${'label' in s ? input('label', s.kind === 'approval' ? 'Reviewer' : s.kind === 'agent' ? 'Agent' : 'Result name') : ''}
     ${'field' in s ? pick('field', 'Use', fields(i)) : ''}
     ${s.kind === 'condition' ? (s.field === 'ready' ? pick('equals', 'Equals', { true: 'Yes', false: 'No' }) : input('equals', 'Equals', s.field === 'units')) : ''}
     ${s.kind === 'agent' ? input('retries', 'Retries', true) : ''}${s.kind === 'wait' ? input('seconds', 'Seconds', true) : ''}
     ${links.map((k) => pick(k, { yes: 'If yes', no: 'If no', next: 'Next step' }[k], destinations)).join('')}</div>`;
      const heading =
        i + 1 + '. ' + kinds[s.kind] + (mode === 'list' && s.label ? ' · ' + esc(s.label) : '');
      const remove = `<button aria-label="Remove step ${i + 1}" data-remove>Remove</button>`;
      box.innerHTML =
        mode === 'map'
          ? `<div class="bar"><h3>${heading}</h3>${remove}</div>${controls}<div class="wrap" data-paths></div>`
          : `<details><summary>${heading}</summary>${controls}<div class="wrap">${remove}</div></details>`;
      for (const k of links) {
        const paths = box.querySelector('[data-paths]');
        if (!paths || !destinations[s[k]]) continue;
        const b = document.createElement('button');
        b.className = 'blue';
        b.textContent = { yes: 'Yes', no: 'No', next: 'Next' }[k] + ' → ' + destinations[s[k]];
        b.onclick = () => steps.children[s[k]].querySelector('select').focus();
        paths.append(b);
      }
      box.querySelector('[data-remove]').onclick = () => {
        flow.steps.splice(i, 1);
        for (const row of flow.steps) {
          for (const k of ['next', 'yes', 'no'])
            if (k in row && row[k] >= i) row[k] = row[k] === i ? -1 : row[k] - 1;
          if (/^reply\d+$/.test(row.field)) {
            const n = Number(row.field.slice(5));
            if (n > i) row.field = n === i + 1 ? '' : 'reply' + (n - 1);
          }
        }
        change();
        render(Math.max(0, i - 1));
      };
      box.oninput = (e) => {
        const el = e.target,
          k = el.dataset.k,
          v = el.value;
        if (!k) return;
        if (k === 'kind') {
          if (!v) {
            el.value = s.kind;
            return;
          }
          const next = i + 1 < flow.steps.length ? i + 1 : -1;
          flow.steps[i] = {
            condition: { kind: v, field: 'ready', equals: true, yes: next, no: -1 },
            agent: { kind: v, label: '', field: 'title', retries: 0, next },
            approval: { kind: v, label: '', next },
            wait: { kind: v, seconds: 60, next },
            result: { kind: v, label: '', field: 'title' },
          }[v];
        } else if (el.type === 'number' || ['next', 'yes', 'no'].includes(k))
          s[k] = v === '' ? null : Number(v);
        else if (k === 'equals' && s.field === 'ready') s[k] = v === '' ? null : v === 'true';
        else s[k] = v;
        if (k === 'field' && s.kind === 'condition')
          s.equals = v === 'ready' ? true : v === 'units' ? 0 : '';
        change();
        if (el.tagName === 'SELECT') render(i, k);
        else if (k === 'label' && mode === 'list')
          box.querySelector('summary').textContent =
            i + 1 + '. ' + kinds[s.kind] + (v ? ' · ' + v : '');
      };
      steps.append(box);
      if (i === focus) {
        const d = box.querySelector('details');
        if (d) d.open = true;
        box.querySelector('[data-k="' + field + '"]').focus();
      }
    });
  }
  function load() {
    for (const [k, source] of Object.entries({
      name: flow,
      trigger: flow,
      edition: flow,
      title: sample,
      units: sample,
      ready: sample,
    })) {
      const input = find('[data-' + k + ']');
      if (k === 'trigger') input.innerHTML = options(triggers, flow.trigger);
      if (k === 'ready') input.checked = source[k];
      else input.value = source[k];
      input.oninput = () => {
        source[k] =
          input.type === 'checkbox'
            ? input.checked
            : input.type === 'number'
              ? input.value === ''
                ? null
                : Number(input.value)
              : input.value;
        change();
      };
    }
    render();
    present();
  }
  find('[data-add]').onclick = () => {
    flow.steps.push({ kind: 'result', label: '', field: 'title' });
    change();
    render(flow.steps.length - 1);
  };
  root.querySelectorAll('[data-view]').forEach(
    (b) =>
      (b.onclick = () => {
        mode = b.dataset.view;
        render();
        persist();
      })
  );
  find('[data-test]').onclick = () => preview();
  find('[data-clear]').onclick = () => {
    run = null;
    report.replaceChildren();
    displayExercise();
    status.textContent = 'Preview cleared.';
    persist();
  };
  find('[data-save]').onclick = () => {
    try {
      compile(flow);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify(flow, null, 2)], { type: 'application/json' })
      );
      a.download = 'workflow.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      status.textContent = e.message;
    }
  };
  find('[data-open]').onclick = () => find('[data-file]').click();
  find('[data-file]').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      if (f.size > 65536) throw Error('Choose a workflow under 64 KiB.');
      const next = JSON.parse(await f.text());
      compile(next);
      if (!root.isConnected) return;
      const replace = document.createElement('button');
      replace.textContent = 'Replace draft with ' + next.name;
      replace.className = 'border';
      replace.onclick = () => {
        flow = next;
        change();
        load();
      };
      status.textContent = 'Download the current draft before replacing it. ';
      status.append(replace);
    } catch {
      status.textContent = 'Choose a valid workflow file. The current draft is unchanged.';
    }
  };
  try {
    const data = JSON.parse(sessionStorage.getItem(key));
    if (data) {
      if (
        !data.flow ||
        !Array.isArray(data.flow.steps) ||
        data.flow.steps.length > 40 ||
        data.flow.steps.some((s) => !s || !Object.hasOwn(kinds, s.kind)) ||
        !data.sample
      )
        throw Error();

      flow = data.flow;
      sample = data.sample;
      mode = data.mode;
      if (data.commands && JSON.stringify(data.access) === JSON.stringify(access()))
        run = {
          key: previewKey(flow, sample, access()),
          commands: data.commands,
          state: simulate(flow, sample, access(), data.commands),
        };
    }
  } catch {
    status.textContent = 'Could not reopen this preview. Check your saved workflow.';
  }
  load();
}
