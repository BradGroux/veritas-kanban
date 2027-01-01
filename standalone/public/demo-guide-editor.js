export function editGuide(parent, take, video, previous = [], earlier = []) {
  const list = document.createElement('div');
  list.className = 'stack';
  parent.append(list);
  function refresh() {
    for (const row of list.children) {
      row.querySelector('[data-up]').disabled = !row.previousElementSibling;
      row.querySelector('[data-down]').disabled = !row.nextElementSibling;
    }
  }
  const retained = [];
  for (const [index, c] of take.chapters.entries()) {
    const row = document.createElement('section');
    row.className = 'section stack';
    row.dataset.index = index;
    const prior = previous.find((s) => s.control === c.control && s.input === c.input);
    const same =
      prior &&
      previous.filter((s) => s.control === c.control && s.input === c.input).length === 1 &&
      take.chapters.filter((s) => s.control === c.control && s.input === c.input).length === 1;
    row.innerHTML = `<div class="wrap"><button type="button" class="border" data-seek></button><button type="button" data-up>Move up</button><button type="button" data-down>Move down</button></div>
 <label class="check"><input type="checkbox" checked><span>Include in guide</span></label>
 <label class="field">Heading<input name="title" maxlength="500"></label>
 <label class="field">Action<input name="action" maxlength="240"></label>
 <label class="field">Visible result<input name="outcome" maxlength="240"></label>
 <label class="field">Reader note (optional)<textarea name="note" maxlength="2000"></textarea></label>
 <label class="field">Image description (leave blank to omit the image)<input name="alt" maxlength="500"></label>`;
    if (previous.length && !same) row.querySelector('[type=checkbox]').checked = false;
    const sourceChanged = same && prior.sourceEdition !== c.sourceEdition;
    const changed = same && (sourceChanged || prior.caption !== c.caption || prior.expected !== c.expected);
    if (c.sourceEdition || sourceChanged) {
      const source = document.createElement('small');
      source.textContent = sourceChanged
        ? 'Source changed from ' + (prior.sourceEdition || 'none') + ' to ' + (c.sourceEdition || 'none') + '.'
        : 'Source · ' + c.sourceEdition;
      row.querySelector('.wrap').after(source);
    }
    if (same) {
      row.querySelector('[type=checkbox]').checked = prior.include && !changed;
      retained.push({ order: previous.indexOf(prior), row });
    }
    row.querySelector('[data-seek]').textContent = c.time.toFixed(1) + 's · ' + c.control;
    row.querySelector('[data-seek]').onclick = () => {
      video.currentTime = c.time;
      video.focus();
    };
    row.querySelector('[data-up]').onclick = () => {
      list.insertBefore(row, row.previousElementSibling);
      refresh();
      row.querySelector('[name=title]').focus();
    };
    row.querySelector('[data-down]').onclick = () => {
      list.insertBefore(row.nextElementSibling, row);
      refresh();
      row.querySelector('[name=title]').focus();
    };
    const defaults = {
      title: c.control,
      action: c.caption,
      outcome: c.expected,
      note: '',
      alt: '',
    };
    for (const [name, value] of Object.entries(defaults)) {
      const generated =
        same &&
        ((name === 'action' && prior.fields.action === prior.caption) ||
          (name === 'outcome' && prior.fields.outcome === prior.expected));
      row.querySelector('[name=' + name + ']').value =
        same && !generated ? prior.fields[name] : value;
    }
    if (previous.length) {
      const info = document.createElement('small');
      info.textContent = !same
        ? 'Check this new or repeated step before including it.'
        : (prior.time !== c.time
            ? 'Time changed from ' + prior.time.toFixed(1) + 's to ' + c.time.toFixed(1) + 's. '
            : '') +
          (sourceChanged && prior.caption === c.caption && prior.expected === c.expected
            ? 'Check the new source before including this step.'
            : changed
            ? 'Compare your edits with the new recording. Select Include in guide after checking this step. Earlier: ' +
              prior.caption +
              ' · ' +
              prior.expected +
              '. Now: ' +
              c.caption +
              ' · ' +
              c.expected
            : '');
      row.prepend(info);
    }
    list.append(row);
  }
  // Preserve the author's reading order for unambiguous matches.
  if (previous.length) {
    const matched = new Set(retained.map((x) => x.row));
    const ordered = [...retained].sort((a, b) => a.order - b.order);
    const rows = [...list.children].map((row) => (matched.has(row) ? ordered.shift().row : row));
    list.replaceChildren(...rows);
  }
  // These edits remain available to read, but cannot be exported with another step.
  const matchedOrders = new Set(retained.map((item) => item.order));
  const lost = previous.filter(
    (step, i) =>
      !matchedOrders.has(i) &&
      (step.include ||
        step.fields.note ||
        step.fields.alt ||
        step.fields.title !== step.control ||
        step.fields.action !== step.caption ||
        step.fields.outcome !== step.expected)
  );
  const unmatched = [
    ...new Map([...earlier, ...lost].map((step) => [JSON.stringify(step), step])).values(),
  ];
  if (unmatched.length) {
    const details = document.createElement('details');
    details.className = 'project-guide';
    const title = document.createElement('summary');
    title.textContent = 'Earlier steps to review · ' + unmatched.length;
    details.append(title);
    const hint = document.createElement('p');
    hint.textContent =
      'These steps were removed or repeated. Copy any edits you want to keep before closing. They stay out of the new guide.';
    details.append(hint);
    for (const step of unmatched) {
      const section = document.createElement('section');
      section.className = 'section stack';
      const heading = document.createElement('h3');
      heading.textContent = step.time.toFixed(1) + 's · ' + step.fields.title;
      section.append(heading);
      for (const [field, label] of Object.entries({
        action: 'Action',
        outcome: 'Visible result',
        note: 'Reader note',
        alt: 'Image description',
      })) {
        if (!step.fields[field]) continue;
        const paragraph = document.createElement('p');
        paragraph.textContent = label + ' · ' + step.fields[field];
        section.append(paragraph);
      }
      details.append(section);
    }
    list.before(details);
  }
  refresh();
  const read = () =>
    [...list.children].map((row) => {
      const index = Number(row.dataset.index);
      const fields = Object.fromEntries(
        [...row.querySelectorAll('[name]')].map((el) => [el.name, el.value])
      );
      return {
        ...take.chapters[index],
        index,
        fields,
        include: row.querySelector('[type=checkbox]').checked,
      };
    });
  read.unmatched = unmatched;
  return read;
}
