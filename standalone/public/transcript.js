const kinds = ['Decision', 'Question', 'Requirement', 'Task', 'Unclear'];
const normalize = (text) => text.trim().replace(/\s+/g, ' ').toLowerCase();
// Only a first-person commitment with a full calendar date can supply a proposed owner.
function commitment(speaker, text) {
  const promise = /^I(?: will|['’]ll) (.+) by (\d{4}-\d{2}-\d{2}|\d{1,2} [a-z]+ \d{4})\.?$/i.exec(
    text
  );
  if (!promise || !speaker || /^(unknown|someone|team|tbd)$|[?&/]|\b(or|and)\b/i.test(speaker))
    return;
  let date = promise[2];
  if (date.includes(' ')) {
    const [day, month, year] = date.toLowerCase().split(' ');
    const months =
      'january february march april may june july august september october november december'.split(
        ' '
      );
    if (!months.includes(month)) return;
    date = [year, String(months.indexOf(month) + 1).padStart(2, '0'), day.padStart(2, '0')].join(
      '-'
    );
  }
  if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
    return;
  return { kind: 'Task', owner: speaker, date, text: promise[1] };
}
export function statements(text) {
  const lines = text
    .split(/\r?\n/)
    .map((s, i) => ({ line: s.trim(), n: i + 1 }))
    .filter((x) => x.line);
  if (!lines.length || lines.length > 100 || text.length > 50000)
    throw Error('Choose 1 to 100 lines up to 50,000 characters.');
  return lines.map(({ line, n }) => {
    const match =
      /^(?:\[((?:\d{1,2}:)?[0-5]\d:[0-5]\d)\]\s*)?([^:]{1,80}):\s*(?:(Decision|Question|Requirement|Task|Suggestion|Promise|Commitment):\s*)?(.+)$/i.exec(
        line
      );
    const speaker = match?.[2].trim() || '';
    const content = match?.[4].trim() || line;
    const label = match?.[3]?.toLowerCase();
    const item = { speaker, position: match?.[1] || 'Line ' + n, text: content };
    if (label === 'suggestion' || (!label && content.endsWith('?')))
      return { ...item, kind: 'Question' };
    if (!label || label === 'promise' || label === 'commitment') {
      const proposal = commitment(speaker, content);
      if (proposal) return { ...item, ...proposal };
    }
    return { ...item, kind: kinds.find((k) => k.toLowerCase() === label) || 'Unclear' };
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
    const previous = present();
    const prefix = '[' + title.value.trim() + ' · ';
    const earlier = previous.filter((x) => x.label.startsWith(prefix));
    const imported = new Set(items.filter((x) => x.kind === 'Task').map((x) => normalize(x.text)));
    const unmatched = earlier.filter((x) => !x.proposal || !imported.has(normalize(x.proposal)));
    if (unmatched.length) {
      const comparison = document.createElement('section');
      comparison.className = 'section stack';
      comparison.innerHTML =
        '<h3>Check earlier outcomes</h3><p>These statements changed or disappeared. Keep existing work and edit its outcome if needed.</p>';
      for (const entry of unmatched) {
        const line = document.createElement('p');
        line.className = 'delivery-copy';
        line.textContent = entry.label;
        comparison.append(line);
      }
      rows.append(comparison);
    }
    const picks = [];
    const recap = document.createElement('details');
    recap.className = 'project-guide';
    recap.innerHTML = `<summary>Preview customer recap ${I('ChevronDown')}</summary><div class="stack">
      <p>Choose only commitments you can share. Check the wording before sending it yourself.</p>
      <div class="stack" data-choices></div>
      <label class="field">Customer text<textarea readonly rows="4"></textarea></label></div>`;
    const summary = document.createElement('section');
    summary.className = 'section stack';
    const preview = () => {
      const selected = picks.map((read) => read()).filter(Boolean);
      const agreed = selected.filter((entry) => entry.commitment);
      recap.hidden = !agreed.length;
      const options = recap.querySelector('[data-choices]');
      const copy = recap.querySelector('textarea');
      options.replaceChildren();
      copy.value = '';
      for (const entry of agreed) {
        const line = document.createElement('label');
        line.className = 'check';
        line.innerHTML = '<input type="checkbox"><span></span>';
        line.querySelector('span').textContent = entry.commitment;
        options.append(line);
      }
      options.onchange = () => {
        copy.value = [...options.querySelectorAll('input:checked')]
          .map((el) => el.nextElementSibling.textContent)
          .join('\n');
      };
      summary.hidden = !selected.length;
      summary.innerHTML = '<h3>What the board will see</h3>';
      for (const entry of selected) {
        const line = document.createElement('p');
        line.className = 'delivery-copy';
        line.textContent = entry.label;
        summary.append(line);
      }
    };
    for (const item of items) {
      const section = document.createElement('section');
      section.className = 'section stack';
      section.innerHTML = `<h3></h3><label class="field">Speaker<input maxlength="80"></label><label class="field">Statement type<select>${kinds.map((k) => '<option>' + k + '</option>').join('')}</select></label>
 <label class="field">Statement<textarea rows="2"></textarea></label>
 <div class="stack" data-work><label class="field">Proposed owner<input maxlength="120"></label>
 <label class="field">Proposed due date<input type="date"></label>
 <label class="check" data-confirm hidden><input type="checkbox"><span>I checked the earlier outcomes. This is a separate task.</span></label>
 <label class="check"><input type="checkbox"><span>Include in brief</span></label></div><small></small>`;
      rows.append(section);
      const [speaker, owner, date, confirm, pick] = section.querySelectorAll('input'),
        kind = section.querySelector('select'),
        body = section.querySelector('textarea');
      const origin = '[' + title.value.trim() + ' · ' + item.position + ']';
      section.querySelector('h3').textContent = item.position;
      speaker.value = item.speaker;
      owner.value = item.owner || '';
      date.value = item.date || '';
      body.value = item.text;
      kind.value = item.kind;
      const value = () => ({
        proposal: body.value.trim(),
        commitment:
          owner.value.trim() && date.value
            ? body.value.trim() + ' — ' + owner.value.trim() + ' · ' + date.value
            : '',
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
      const update = (event) => {
        if (event?.target === speaker && item.owner && owner.value === item.owner) owner.value = '';
        if (event && event.target !== confirm && event.target !== pick) confirm.checked = false;
        const prior = value();
        const same = earlier.find(
          (x) => x.proposal && normalize(x.proposal) === normalize(prior.proposal)
        );
        const existing = earlier.find((x) => x.label.startsWith(origin + ' · '));
        const moved = same && same !== existing;
        const warning = moved
          ? 'Already included at another position. Compare with ' + same.label
          : existing
            ? existing.label === prior.label
              ? 'Already included.'
              : 'This statement changed. Compare it with the existing outcome before editing it.'
            : kind.value === 'Unclear' || !speaker.value.trim()
              ? 'Confirm the speaker and type.'
              : kind.value !== 'Task'
                ? ''
                : !prior.proposal || prior.proposal.length > 120
                  ? 'Use up to 120 characters for a proposed task.'
                  : previous.some(
                        (x) => x.proposal && normalize(x.proposal) === normalize(prior.proposal)
                      )
                    ? 'A proposal with this title already exists.'
                    : '';
        section.querySelector('[data-work]').hidden = kind.value !== 'Task';
        const needsCheck = !warning && kind.value === 'Task' && !!unmatched.length;
        section.querySelector('[data-confirm]').hidden = !needsCheck;
        pick.disabled = !!warning || kind.value !== 'Task' || (needsCheck && !confirm.checked);
        if (pick.disabled) pick.checked = false;
        section.querySelector('small').textContent = warning;
        if (event) preview();
      };
      section.oninput = update;
      update();
      picks.push(() => (pick.checked ? { origin, ...value() } : null));
    }
    const bottom = document.createElement('div');
    bottom.className = 'wrap';
    bottom.innerHTML = '<button type="button" class="border">Add selected proposals</button>';
    preview();
    rows.append(summary, recap, bottom);
    bottom.firstChild.onclick = () => {
      if (!permission.checked || notes.hidden) return;
      const chosen = picks.map((get) => get()).filter(Boolean);
      if (!chosen.length) {
        status.textContent = 'Select at least one task.';
        return;
      }
      const prior = present();
      if (JSON.stringify(prior) !== JSON.stringify(previous)) {
        status.textContent = 'The brief changed. Review statements again before adding tasks.';
        return;
      }
      const keys = new Set(prior.map((x) => normalize(x.proposal))),
        origins = new Set();
      for (const entry of chosen) {
        const k = normalize(entry.proposal);
        if (
          keys.has(k) ||
          origins.has(entry.origin) ||
          earlier.some((x) => x.label.startsWith(entry.origin + ' · '))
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
      const added = chosen.map(({ label, proposal }) => add({ label, proposal }));
      edited();
      reset();
      panel.open = false;
      added[0].querySelector('[name=proof]').focus();
    };
  };
}
