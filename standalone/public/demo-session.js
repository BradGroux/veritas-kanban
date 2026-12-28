import { editGuide } from './demo-guide-editor.js';
export function setupSession(root, button, status, config) {
  if (!window.demoStudio) return;
  const group = document.createElement('section');
  group.className = 'section stack';
  group.innerHTML = `<h2>Rehearse on a fresh personal board</h2>
 <p class="muted">Choose project, task or library in Test setup. Use local and example. The task starts as “Check launch pricing”. Enter fictional values only. They stay out of the saved plan.</p>
 <div class="stack" data-values></div>
 <small data-space></small>
 <div class="wrap">${button('rehearse', 'Rehearse', 'primary')}${button('record', 'Record', 'primary')}${button('stop', 'Stop', 'border')}</div>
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
  let readGuide;
  function review(take) {
    preview.replaceChildren();
    const video = document.createElement('video');
    video.controls = true;
    video.width = 768;
    video.style.maxHeight = '65vh';
    video.style.maxWidth = '100%';
    video.src = '/' + take.name + '.mp4';
    const track = document.createElement('track');
    track.kind = 'captions';
    track.srclang = 'en';
    track.label = 'English';
    track.src = '/' + take.name + '.vtt';
    video.append(track);
    const heading = document.createElement('h2');
    heading.textContent = 'Review browser recording · ' + Math.ceil(take.duration) + ' seconds';
    preview.append(heading, video);
    readGuide = editGuide(preview, take, video, readGuide?.());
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
    if (action === 'loaded') return invalidate();
    if (running) return;
    const values = Object.fromEntries(
      [...group.querySelectorAll('[data-key]')].map((el) => [
        el.dataset.key,
        el.querySelector('input').value,
      ])
    );
    running = true;
    ready = false;
    render();
    const fields = [...root.querySelectorAll('input:not(:disabled),button:not(:disabled)')].filter(
      (el) => el !== control('stop') && !el.closest('header')
    );
    fields.forEach((el) => (el.disabled = true));
    try {
      status.textContent = 'Starting…';
      const result = await window.demoStudio(action, {
        plan,
        values,
        theme: document.body.classList.contains('dark') ? 'dark' : 'light',
      });
      if (action === 'rehearse') {
        ready = true;
        status.textContent =
          (result.steps === 1 ? 'One step' : 'All ' + result.steps + ' steps') +
          ' passed at ' + result.viewport + '. Record when ready.';
      } else {
        review(result);
        status.textContent =
          'Check the recording before saving. Closing this window discards unsaved files.';
      }
    } catch (error) {
      status.textContent = error.message;
    } finally {
      running = false;
      fields.forEach((el) => (el.disabled = false));
      render();
    }
  };
}
