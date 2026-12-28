import {checkGuide} from './guide-review.js';
// Keep private source paths and reviewer notes out of the proposed task text.
export function taskText(draft) {
  checkGuide(draft);
  const sections = draft.sections.filter((s) => s.body.trim() && (!s.gap || s.text !== s.body));
  if (!sections.length) throw Error('Write at least one section before sharing.');
  return [
    draft.format + ' for ' + draft.audience,
    ...sections.map((s) => s.title + '\n' + s.body.trim()),
  ].join('\n\n');
}
export function offerTask(parent, snapshot, sourceTask) {
  if (cannotEditBoard()) return;
  const allowed = (t) =>
    t && (sourceTask === undefined || t.id === sourceTask) && t.s < 2 && !t.bin && taskLinks.visibleTask(db, t) && (page === 'library' || t.p === p);
  const options = db.tasks.filter(allowed);
  if (!options.length) return;
  const copyText = () => {
    const copy = sourceTask === undefined ? taskText(snapshot()) : snapshot();
    if(copy.length>4000) throw Error('The guide exceeds the 4,000 character task limit. Shorten it before saving.');
    return copy;
  };
  const workspace = session.workspace;
  const panel = document.createElement('details');
  panel.className = 'project-guide';
  panel.innerHTML = `<summary>Use this guide on a task ${I('ChevronDown')}</summary><div class="stack">
 <p>Choose an open task. Check the text everyone in the workspace will see. The task keeps earlier versions.</p>
 <label class="field">Task<select><option value="">Choose a task</option></select></label>
 <div class="wrap"><button type="button" class="border">Preview task update</button></div>
 <div class="stack" data-copy></div><p role="status"></p></div>`;
  parent.append(panel);
  const picker = panel.querySelector('select'),
    preview = panel.querySelector('[data-copy]'),
    status = panel.querySelector('[role=status]');
  for (const t of options)
    picker.add(new Option(db.projects[t.p] + ' · VK-' + t.id + ' · ' + t.title, String(t.id)));
  if(sourceTask!==undefined) picker.value=String(sourceTask);
  const reset = () => {
    preview.replaceChildren();
    status.textContent = '';
  };
  picker.onchange = reset;
  const selected = () => db.tasks.find((t) => String(t.id) === picker.value);
  panel.querySelector('button').onclick = () => {
    reset();
    const t = selected();
    if (!allowed(t)) return (status.textContent = 'Choose an open task.');
    let text;
    try {
      text = copyText();
    } catch (e) {
      status.textContent = e.message;
      return;
    }
    const revision = session.revision,
      prior = t.output || '';
    if (prior === text) return (status.textContent = 'The task already has this edition.');
    const show = (label, body) => {
      const h = document.createElement('h3'),
        copy = document.createElement('p');
      h.textContent = label;
      copy.style.whiteSpace = 'pre-wrap';
      copy.style.overflowWrap = 'anywhere';
      copy.textContent = body;
      preview.append(h, copy);
    };
    if (prior) show('Current work product', prior);
    show('Proposed work product', text);
    const row = document.createElement('div');
    row.className = 'wrap';
    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.className = 'primary';
    saveButton.textContent = 'Save to task';
    row.append(saveButton);
    preview.append(row);
    saveButton.onclick = async () => {
      saveButton.disabled = true;
      try {
        if (saving || failed || queued) throw Error('Finish saving the board, then preview again.');
        const live = await api('state');
        if (!panel.isConnected || !preview.contains(saveButton)) return;
        const target = selected();
        if (
          cannotEditBoard() ||
          !allowed(target) ||
          target.id !== t.id ||
          workspace !== session.workspace ||
          workspace !== live.workspace ||
          revision !== live.revision ||
          revision !== session.revision ||
          saving ||
          failed ||
          queued ||
          text !== copyText() ||
          (target.output || '') !== prior
        )
          throw Error(
            'The task or draft changed. Keep your draft and compare again before saving.'
          );
        if (prior) (target.versions ??= []).push(prior);
        changeWork(target);
        log(target, 'Saved guide as work product');
        target.output = text;
        status.textContent = 'Saving guide…';
        save(false, undefined, () => {
          reset();
          status.textContent =
            'Saved on VK-' + t.id + '. Open the task and choose Send to review when ready.';
          preview.innerHTML = btn('open:' + t.id, 'Open VK-' + t.id, '', 'border');
        });
      } catch (e) {
        status.textContent = e.message;
        saveButton.disabled = false;
      }
    };
  };
}
