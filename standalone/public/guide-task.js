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
  if (!options.length && (sourceTask!==undefined || !activeProject(p))) return;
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
  const creator=sourceTask===undefined?allowNewTask(picker,p,reset):null;
  const selected = () => db.tasks.find((t) => String(t.id) === picker.value);
  panel.querySelector('button').onclick = () => {
    reset();
    let text,t,proposed;
    try {
      proposed=creator?.proposal();
      t=proposed||selected();
      if(!proposed && !allowed(t))throw Error('Choose an open task.');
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
    if (proposed) show('New task in '+db.projects[t.p],t.title);
    if (prior) show('Current work product', prior);
    show('Proposed work product', text);
    const row = document.createElement('div');
    row.className = 'wrap';
    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.className = 'primary';
    saveButton.textContent = proposed?'Create task with guide':'Save to task';
    row.append(saveButton);
    preview.append(row);
    saveButton.onclick = async () => {
      saveButton.disabled = true;
      try {
        if (saving || failed || queued) throw Error('Finish saving the board, then preview again.');
        const live = await api('state');
        if (!panel.isConnected || !preview.contains(saveButton)) return;
        let target = selected();
        if (
          cannotEditBoard() ||
          (!proposed && (!allowed(target) || target.id !== t.id)) ||
          workspace !== session.workspace ||
          workspace !== live.workspace ||
          revision !== live.revision ||
          revision !== session.revision ||
          saving ||
          failed ||
          queued ||
          text !== copyText() ||
          (target?.output || '') !== prior
        )
          throw Error(
            'The task or draft changed. Keep your draft and compare again before saving.'
          );
        if (proposed) t=target=creator.create(proposed);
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

// A task and its video live in separate stores. Save the task once and keep it selected
// so a failed link can be retried without creating a second issue.
export function allowNewTask(picker, project, after){
  if(!activeProject(project)||cannotEditBoard())return;
  const workspace=session.workspace, actor=session.accounts[me].id, name=db.projects[project];
  picker.add(new Option('New task in '+name,'new'));
  const row=document.createElement('label');
  row.className='field';
  row.hidden=true;
  row.innerHTML='New task title<input maxlength="500" autocomplete="off"><small></small>';
  row.querySelector('small').textContent='Create an unassigned task in '+name+'. If the attachment fails, the task will remain available.';
  picker.closest('label').after(row);
  const title=row.querySelector('input');
  picker.addEventListener('change',()=>{row.hidden=picker.value!=='new';});
  title.oninput=()=>after?.();
  const current=()=>picker.isConnected && session.workspace===workspace && session.accounts[me].id===actor &&
    !cannotEditBoard() && activeProject(project) && db.projects[project]===name;
  const proposal=()=>{
    if(picker.value!=='new')return null;
    if(!current()||!title.value.trim())throw Error('Check the project and enter a task title.');
    return {title:title.value.trim(),p:project};
  };
  const create=(draft)=>{
    if(!current() || saving || queued || failed || proposal()?.title!==draft.title)
      throw Error('Check the new task and wait for the board to finish saving.');
    const task={...draft,id:Math.max(0,...db.tasks.map(t=>t.id))+1,priority:2,s:0,type:0,owner:-1,
      bin:'',checks:[],events:[],reviewer:-1,minutes:0,desc:'',date:'',output:''};
    db.tasks.unshift(task);
    picker.add(new Option(name+' · VK-'+task.id+' · '+task.title,String(task.id)));
    picker.value=String(task.id);
    title.value='';
    row.hidden=true;
    return task;
  };
  return {proposal,create};
}
