import { mapEvent } from './event-map.js';

export function sourceEditor(form, revision) {
  const choice = form.elements.namedItem('mode'),
    container = form.querySelector('[data-mapping]');
  const names = {
    executor: 'Task agent',
    title: 'Title',
    desc: 'Description',
    task: 'Task number',
    revision: 'Board revision',
  };
  const defaults = { executor: 'agent', title: 'subject', desc: 'details', task: 'number', revision: 'revision' };
  const samples = {
    title: 'Confirm annual pricing',
    desc: 'Check totals',
    task: '1',
    revision: String(revision),
  };
  const route = () => {
    const {project, action, workflow, executor} = form.elements;
    return {
      project: project.value,
      action: action.value,
      workflow: action.value === 'workflow.start' ? workflow.value : undefined,
      executor: action.value === 'task.create' ? executor?.value : undefined,
    };
  };
  const keys = () =>
    Object.keys(names).filter(
      (k) =>
        (k !== 'executor' || route().executor) &&
        (k !== 'task' || form.elements.namedItem('action').value === 'task.update') &&
        (k !== 'desc' || form.elements.namedItem('scope').value === 'both')
    );
  let passed;
  const read = () => ({
    type: container.querySelector('[name=eventType]').value.trim(),
    map: Object.fromEntries(
      keys().map((key) => [key, container.querySelector('[name=from-' + key + ']').value.trim()])
    ),
  });
  function draw() {
    passed = null;
    container.replaceChildren();
    if (choice.value !== 'event') return;
    container.innerHTML = `<label class="field">Event type<input required maxlength="64" name="eventType" value="order.changed"></label>
 <h3>Incoming fields</h3>${keys()
   .map(
     (key) =>
       `<label class="field">${names[key]}<input name="from-${key}" required maxlength="64" value="${defaults[key]}"></label>`
   )
   .join('')}
 <label class="field">Fictional event fields<textarea name="sample" rows="6" maxlength="65536"></textarea></label>
 <div class="wrap"><button class="border" type="button">Test mapping</button></div>
 <p class="delivery-copy" role="status"></p>`;
    samples.executor = route().executor;
    container.querySelector('textarea').value = JSON.stringify(
      Object.fromEntries(keys().map((k) => [defaults[k], samples[k]])),
      null,
      2
    );
    const out = container.querySelector('p');
    container.oninput = () => {
      passed = null;
      out.textContent = '';
    };
    container.querySelector('button').onclick = () => {
      passed = null;
      let data;
      try {
        data = JSON.parse(container.querySelector('textarea').value);
      } catch {
        out.textContent = 'Use a JSON object with field names and text values.';
        return;
      }
      const source = read();
      const { errors, mapped } = mapEvent(source, keys(), data, route().executor);
      if (errors.length) {
        out.textContent = errors.join('\n');
        return;
      }
      passed = JSON.stringify([source, route()]);
      const selected = k => form.elements.namedItem(k).selectedOptions[0].textContent;
      out.textContent = [
        'Preview only. Nothing was sent or saved.',
        'Project · ' + selected('project'),
        'Action · ' + selected('action'),
        ...(route().workflow !== undefined ? ['Procedure · ' + selected('workflow')] : []),
        ...keys().map((k) => names[k] + ' · ' + mapped[k]),
      ].join('\n');
    };
  }
  for (const field of ['action', 'scope', 'mode', 'executor'])
    form.elements.namedItem(field)?.addEventListener('change', draw);
  for (const field of ['project','workflow'])
    form.elements.namedItem(field)?.addEventListener('change', () => container.oninput?.());
  return () => {
    if (choice.value !== 'event') return;
    const value = read();
    if (JSON.stringify([value, route()]) !== passed)
      throw Error('Test the mapping before creating this connection.');
    return value;
  };
}
