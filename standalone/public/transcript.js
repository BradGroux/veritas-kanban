const kinds = ['Decision', 'Question', 'Requirement', 'Task', 'Unclear'];
export function statements(text) {
  const lines = text
    .split(/\r?\n/)
    .map((s, i) => ({ line: s.trim(), n: i + 1 }))
    .filter((x) => x.line);
  if (!lines.length || lines.length > 100 || text.length > 50000)
    throw Error('Choose 1 to 100 lines up to 50,000 characters.');
  return lines.map(({ line, n }) => {
    const match =
      /^(?:\[((?:\d{1,2}:)?[0-5]\d:[0-5]\d)\]\s*)?([^:]{1,80}):\s*(?:(Decision|Question|Requirement|Task):\s*)?(.+)$/i.exec(
        line
      );
    const kind = kinds.find((k) => k.toLowerCase() === match?.[3]?.toLowerCase()) || 'Unclear';
    return {
      speaker: match?.[2].trim() || '',
      position: match?.[1] || 'Line ' + n,
      kind,
      text: match?.[4].trim() || line,
    };
  });
}
export function meeting(form, list, add, edited) {
  const panel = document.createElement('details');
  panel.className = 'project-guide';
  // Keep raw text and unselected statements outside the saved brief and its draft.
  form.before(panel);
  panel.innerHTML = `<summary>Review meeting notes ${I('ChevronDown')}</summary><div class="stack">
 <p>Only selected tasks enter the brief. Everyone on the board can read a saved brief.</p>
 <label class="field">Meeting name and date<input maxlength="100" autocomplete="off"></label>
 <label class="check"><input type="checkbox"><span>I can use these notes for the brief’s audience.</span></label>
 <div class="stack" data-notes hidden>
 <label class="field">Private notes<textarea autocomplete="off" maxlength="50000" rows="5" placeholder="[10:15] Lee: Task: Confirm launch pricing"></textarea></label>
 <small>Use one statement per line. Mark decisions, questions, requirements and tasks. Private notes disappear when you leave.</small>
 <div class="wrap"><button type="button" class="border">Review statements</button><button type="button">Clear private notes</button></div>
 <div class="stack" data-rows></div></div><p role="status"></p></div>`;
  const [title, permission] = panel.querySelectorAll('input'),
    audience = form.querySelector('[name=audience]');
  const notes = panel.querySelector('[data-notes]'),
    raw = notes.querySelector('textarea'),
    rows = panel.querySelector('[data-rows]'),
    status = panel.querySelector('[role=status]');
  const [review, clear] = notes.querySelectorAll('button');
  function reset() {
    raw.value = '';
    rows.replaceChildren();
    permission.checked = false;
    notes.hidden = true;
    status.textContent = '';
  }
  title.oninput = reset;
  audience.addEventListener('input', reset);
  permission.onchange = () => {
    if (!permission.checked) return reset();
    if (!title.value.trim() || !audience.value.trim()) {
      reset();
      status.textContent = 'Enter the meeting name and date and the brief audience first.';
      return;
    }
    notes.hidden = false;
    status.textContent = '';
    raw.focus();
  };
  clear.onclick = () => {
    reset();
    permission.focus();
  };
  raw.oninput = () => {
    rows.replaceChildren();
    status.textContent = '';
  };
  const present = () =>
    [...list.children].map((el) => ({
      label: el.querySelector('[name=label]').value,
      proposal: el.querySelector('[name=proposal]').value,
    }));
  review.onclick = () => {
    rows.replaceChildren();
    status.textContent = '';
    let items;
    try {
      items = statements(raw.value);
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    const picks = [];
    for (const item of items) {
      const section = document.createElement('section');
      section.className = 'section stack';
      section.innerHTML = `<h3></h3><label class="field">Speaker<input maxlength="80"></label><label class="field">Statement type<select>${kinds.map((k) => '<option>' + k + '</option>').join('')}</select></label>
 <label class="field">Statement<textarea rows="2"></textarea></label>
 <div class="stack" data-work><label class="field">Proposed owner<input maxlength="120"></label>
 <label class="field">Proposed due date<input type="date"></label>
 <label class="check"><input type="checkbox"><span>Include in brief</span></label></div><small></small>`;
      rows.append(section);
      const [speaker, owner, date, pick] = section.querySelectorAll('input'),
        kind = section.querySelector('select'),
        body = section.querySelector('textarea');
      const origin = '[' + title.value.trim() + ' · ' + item.position + ']';
      section.querySelector('h3').textContent = item.position;
      speaker.value = item.speaker;
      body.value = item.text;
      kind.value = item.kind;
      const value = () => ({
        proposal: body.value.trim(),
        label: [
          origin,
          speaker.value.trim(),
          body.value.trim(),
          owner.value.trim() ? 'Proposed owner · ' + owner.value.trim() : '',
          date.value ? 'Due · ' + date.value : '',
        ]
          .filter(Boolean)
          .join(' · '),
      });
      const update = () => {
        const existing = present().find((x) => x.label.startsWith(origin + ' · '));
        const prior = value();
        const warning = existing
          ? existing.label === prior.label
            ? 'Already included.'
            : 'This statement changed. Compare it with the existing outcome before editing it.'
          : kind.value === 'Unclear' || !speaker.value.trim()
            ? 'Confirm the speaker and type.'
            : !prior.proposal || prior.proposal.length > 120
              ? 'Use up to 120 characters for a proposed task.'
              : present().some(
                    (x) => x.proposal && x.proposal.toLowerCase() === prior.proposal.toLowerCase()
                  )
                ? 'A proposal with this title already exists.'
                : '';
        section.querySelector('[data-work]').hidden = kind.value !== 'Task';
        pick.disabled = !!warning || kind.value !== 'Task';
        if (pick.disabled) pick.checked = false;
        section.querySelector('small').textContent = warning;
      };
      section.oninput = update;
      update();
      picks.push(() => (pick.checked ? { origin, ...value() } : null));
    }
    const bottom = document.createElement('div');
    bottom.className = 'wrap';
    bottom.innerHTML = '<button type="button" class="border">Add selected proposals</button>';
    rows.append(bottom);
    bottom.firstChild.onclick = () => {
      if (!permission.checked || notes.hidden) return;
      const chosen = picks.map((get) => get()).filter(Boolean);
      if (!chosen.length) {
        status.textContent = 'Select at least one task.';
        return;
      }
      const prior = present(),
        keys = new Set(prior.map((x) => x.proposal.toLowerCase())),
        origins = new Set();
      for (const entry of chosen) {
        const k = entry.proposal.toLowerCase();
        if (
          keys.has(k) ||
          origins.has(entry.origin) ||
          prior.some((x) => x.label.startsWith(entry.origin + ' · '))
        ) {
          status.textContent = 'Check for the same task or meeting position before adding work.';
          return;
        }
        keys.add(k);
        origins.add(entry.origin);
      }
      const first = list.firstElementChild;
      const empty =
        !first.dataset.outcome &&
        ![...first.querySelectorAll('input,select')].some((el) =>
          el.type === 'checkbox' ? el.checked : el.value
        );
      if (prior.length + chosen.length - Number(empty) > 100) {
        status.textContent = 'A brief can hold 100 outcomes.';
        return;
      }
      if (empty) first.remove();
      const added = chosen.map((entry) => add(entry));
      edited();
      reset();
      panel.open = false;
      added[0].querySelector('[name=proof]').focus();
    };
  };
}
