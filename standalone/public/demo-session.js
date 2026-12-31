export function takeChanges(previous, current) {
  if (!previous) return [];
  const diff = [];
  if (previous.revision !== current.revision)
    diff.push(
      'App fingerprint changed from ' +
        previous.revision.slice(0, 12) +
        ' to ' +
        current.revision.slice(0, 12) +
        '.'
    );
  if (previous.viewport !== current.viewport)
    diff.push('Screen changed from ' + previous.viewport + ' to ' + current.viewport + '.');
  if (previous.details !== current.details)
    diff.push('The audience, goal or starting page changed.');
  if (previous.data !== current.data) diff.push('The example data changed.');
  const a = previous.plan.steps,
    b = current.plan.steps;
  // Align unchanged controls first so one inserted action does not mark every later step.
  const lengths=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1));
  const matches=(i,j)=>a[i].control===b[j].control && (a[i].input??'')===(b[j].input??'');
  for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)
    lengths[i][j]=matches(i,j)?1+lengths[i+1][j+1]:Math.max(lengths[i+1][j],lengths[i][j+1]);
  let i=0,j=0;
  while(i<a.length||j<b.length){
    const label='Step '+(j+1)+' · ';
    if(!a[i] || (b[j]&&!matches(i,j)&&lengths[i][j+1]>lengths[i+1][j])){
      diff.push(label+'Added '+b[j++].control);
    }else if(!b[j]||(!matches(i,j)&&lengths[i+1][j]>lengths[i][j+1])){
      diff.push('Step '+(i+1)+' · Removed '+a[i++].control);
    }else{
      const changes = Object.entries({
        control: 'control',
        input: 'input',
        caption: 'caption',
        pause: 'pause',
        expected: 'result',
        sourceEdition: 'source edition',
        recovery: 'recovery',
      })
        .filter(([key]) => (a[i][key] ?? null) !== (b[j][key] ?? null))
        .map(([, label]) => label);
      if (changes.length) diff.push(label + b[j].control + ' · Changed ' + changes.join(', '));
      i++;j++;
    }
  }
  return diff;
}
import { editGuide } from './demo-guide-editor.js';
export function setupSession(root, button, status, config) {
  if (!window.demoStudio) return;
  status.tabIndex = -1;
  const group = document.createElement('section');
  group.className = 'section stack';
  group.innerHTML = `<h2>Rehearse on a fresh personal board</h2>
 <p class="muted">Choose project, task or library in Test setup. Use local and example. The task starts as “Check launch pricing”. Enter fictional values only. They stay out of the saved plan.</p>
 <div class="stack" data-values></div>
 <small data-space></small>
 <div class="wrap">${button('rehearse', 'Rehearse', 'primary')}${button('record', 'Record', 'primary')}${button('stop', 'Stop', 'border')}</div>
 <small>Studio keeps verified footage on this computer until you save or delete it. You can recover it as a draft.</small>
 <div class="stack" data-drafts></div>
 <div class="stack" data-preview></div>`;
  if (config) {
    group.querySelector('h2').textContent = 'Rehearse in ' + config.environment;
    group.querySelector('p').textContent =
      'Each run opens a fresh copy of ' +
      config.start +
      ' with the ' +
      config.fixture +
      ' data set. Use fictional values only.';
  }
  root.querySelector('[data-plan-status]').before(group);
  const preview = group.querySelector('[data-preview]');
  const control = (key) => group.querySelector('[data-plan=' + key + ']');
  let ready = false,
    running = false;
  function render() {
    control('record').hidden = running || !ready;
    control('rehearse').hidden = running;
    control('stop').hidden = !running;
  }
  const drafts = group.querySelector('[data-drafts]');
  async function refresh() {
    try {
      const items = await window.demoStudio('drafts');
      drafts.replaceChildren();
      if (!items.length) return;
      const title = document.createElement('h2');
      title.textContent = 'Unsaved recordings';
      drafts.append(title);
      for (const { id, steps, total, date } of items) {
        const row = document.createElement('div');
        row.className = 'wrap';
        const info = document.createElement('span');
        info.textContent = steps
          ? new Date(date).toLocaleString() + ' · ' + steps + ' of ' + total + ' steps'
          : 'No readable checkpoint · ' + id;
        row.append(info);
        const act = (text, fn) => {
          const el = document.createElement('button');
          el.type = 'button';
          el.className = 'border';
          el.textContent = text;
          el.onclick = fn;
          row.append(el);
          return el;
        };
        const run = async (action) => {
          if (running) return;
          running = true;
          render();
          status.textContent = action === 'recover' ? 'Recovering draft…' : 'Deleting draft…';
          if (row.contains(document.activeElement)) status.focus();
          drafts.inert = true;
          try {
            const path = await window.demoStudio(action, { id });
            status.textContent = path
              ? 'Draft saved in ' + path + '. Rehearse again to record a complete take.'
              : 'Draft deleted.';
          } catch (error) {
            status.textContent = error.message;
          } finally {
            running = false;
            render();
            drafts.inert = false;
            await refresh();
          }
        };
        if (steps) act('Recover draft', () => run('recover'));
        const remove = act('Delete draft', () => {
          const previous = [...row.children];
          row.replaceChildren(info);
          act('Delete permanently', () => run('discard'));
          act('Cancel', () => {
            row.replaceChildren(...previous);
            remove.focus();
          }).focus();
        });
        drafts.append(row);
      }
    } catch {
      drafts.textContent = 'Could not list drafts. Check access to your recovery folder.';
    }
  }
  refresh();
  render();
  window
    .demoStudio('capacity')
    .then((mb) => (group.querySelector('[data-space]').textContent = mb + ' MB available locally.'))
    .catch(
      () =>
        (group.querySelector('[data-space]').textContent =
          'Check your disk space before recording.')
    );
  function invalidate() {
    lastRehearsal = null;
    changes.replaceChildren();
    ready = false;
    render();
    const list = group.querySelector('[data-values]');
    const keys = new Set(
      [...root.querySelectorAll('[name=input]')]
        .filter((el) => !el.closest('label').hidden)
        .map((el) => el.value.trim())
        .filter(Boolean)
    );
    for (const label of [...list.children]) if (!keys.delete(label.dataset.key)) label.remove();
    for (const key of keys) {
      const label = document.createElement('label');
      label.className = 'field';
      label.dataset.key = key;
      label.textContent = 'Example for ' + key;
      const input = document.createElement('input');
      input.autocomplete = 'off';
      input.maxLength = 240;
      label.append(input);
      list.append(label);
    }
  }
  root.addEventListener('input', invalidate);
  root.addEventListener('click', (e) => {
    if (
      ['add', 'suggest', 'up', 'down', 'remove'].includes(
        e.target.closest('[data-plan]')?.dataset.plan
      )
    )
      invalidate();
  });
  const progress = ({ detail }) =>
    (status.textContent = 'Step ' + detail.step + ' of ' + detail.total + '…');
  const gone = new MutationObserver(() => {
    if (root.isConnected) return;
    gone.disconnect();
    window.removeEventListener('demoProgress', progress);
    if (running) window.demoStudio('stop').catch(() => {});
  });
  gone.observe(document.body, { subtree: true, childList: true });
  window.addEventListener('demoProgress', progress);
  let readGuide, prior, lastRehearsal;
  const changes = document.createElement('section');
  changes.className = 'stack';
  group.querySelector('[data-space]').after(changes);
  function compare() {
    changes.replaceChildren();
    if (!lastRehearsal) return;
    const title = document.createElement('h3');
    title.textContent =
      'App fingerprint ' + lastRehearsal.revision.slice(0, 12) + ' · ' + lastRehearsal.viewport;
    changes.append(title);
    const diff = takeChanges(prior, lastRehearsal);
    if (prior && !diff.length) diff.push('The plan, app files and screen match the previous take.');
    for (const item of diff) {
      const line = document.createElement('p');
      line.textContent = item;
      changes.append(line);
    }
  }
  function review(take) {
    preview.replaceChildren();
    const video = document.createElement('video');
    video.controls = true;
    video.width = 768;
    video.style.maxHeight = '65vh';
    video.style.maxWidth = '100%';
    video.src = take.videoURL ?? '/' + take.name + '.mp4';
    const track = document.createElement('track');
    track.kind = 'captions';
    track.srclang = 'en';
    track.label = 'English';
    track.src = take.captionsURL ?? '/' + take.name + '.vtt';
    video.append(track);
    const heading = document.createElement('h2');
    heading.textContent = 'Review browser recording · ' + Math.ceil(take.duration) + ' seconds';
    preview.append(heading, video);
    readGuide = editGuide(preview, take, video, readGuide?.(), readGuide?.unmatched);
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'primary';
    save.textContent = 'Save recording and files';
    preview.oninput = () => {
      save.disabled = false;
    };
    preview.onclick = (e) => {
      if (e.target.closest('[data-up],[data-down]')) save.disabled = false;
    };
    save.onclick = async () => {
      status.textContent = 'Saving…';
      if (document.activeElement === save) status.focus();
      save.disabled = true;
      try {
        const selection = readGuide()
          .filter((s) => s.include)
          .map((s) => ({ index: s.index, ...s.fields }));
        if (
          !selection.length ||
          selection.some((s) => ![s.title, s.action, s.outcome].every((v) => v.trim()))
        )
          throw Error('Include at least one step and complete its heading, action and result.');
        status.textContent =
          'Saved in ' + (await window.demoStudio('save', { name: take.name, selection }));
      } catch (error) {
        status.textContent = error.message;
        save.disabled = false;
      }
    };
    const row = document.createElement('div');
    row.className = 'wrap';
    row.append(save);
    preview.append(row);
  }
  return async (action, plan) => {
    if (action === 'stop') return window.demoStudio('stop');
    if (action === 'updated') return invalidate();
    if (action === 'loaded') {
      prior = plan;
      readGuide = plan ? () => plan.rows : undefined;
      return invalidate();
    }
    if (running) return;
    const values = Object.fromEntries(
      [...group.querySelectorAll('[data-key]')].map((el) => [
        el.dataset.key,
        el.querySelector('input').value,
      ])
    );
    const trigger = document.activeElement;
    let resultVideo;
    running = true;
    ready = false;
    render();
    const fields = [...root.querySelectorAll('input:not(:disabled),button:not(:disabled)')].filter(
      (el) => el !== control('stop') && !el.closest('header')
    );
    if (fields.includes(trigger)) control('stop').focus();
    fields.forEach((el) => (el.disabled = true));
    try {
      status.textContent = 'Starting…';
      const result = await window.demoStudio(action, {
        plan,
        values,
        theme: document.body.classList.contains('dark') ? 'dark' : 'light',
      });
      if (action === 'inspect') return result;
      if (action === 'rehearse') {
        lastRehearsal = { ...result, plan: structuredClone(plan) };
        compare();
        ready = true;
        status.textContent =
          (result.steps === 1 ? 'One step' : 'All ' + result.steps + ' steps') +
          ' passed at ' +
          result.viewport +
          '. Record when ready.';
      } else {
        prior = lastRehearsal;
        review(result);
        resultVideo = preview.querySelector('video');
        status.textContent =
          'Check the recording before saving. Save before closing to keep your guide edits.';
      }
    } catch (error) {
      status.textContent = error.message;
    } finally {
      await refresh();
      const restoreFocus = document.activeElement === control('stop');
      running = false;
      fields.forEach((el) => (el.disabled = false));
      render();
      if (restoreFocus) {
        if (ready) control('record').focus();
        else if (resultVideo) resultVideo.focus();
        else if (trigger.isConnected && !trigger.hidden) trigger.focus();
        else control('rehearse').focus();
      }
    }
  };
}
