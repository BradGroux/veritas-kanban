export function editGuide(parent, take, video, previous = []) {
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
    const changed = same && (prior.caption !== c.caption || prior.expected !== c.expected);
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
    };
    row.querySelector('[data-down]').onclick = () => {
      list.insertBefore(row.nextElementSibling, row);
      refresh();
    };
    const defaults = {
      title: c.control,
      action: c.caption,
      outcome: c.expected,
      note: '',
      alt: '',
    };
    for (const [name, value] of Object.entries(defaults)) {
      const generated = same && ((name==='action' && prior.fields.action===prior.caption) ||
        (name==='outcome' && prior.fields.outcome===prior.expected));
      row.querySelector('[name=' + name + ']').value = same && !generated ? prior.fields[name] : value;
    }
    if (previous.length) {
      const info = document.createElement('small');
      info.textContent = !same
        ? 'Check this new or repeated step before including it.'
        : (prior.time !== c.time ? 'Time changed. ' : '') +
          (changed
            ? 'Compare your edits with the new recording. Select Include in guide after checking this step. Earlier: ' + prior.caption + ' · ' + prior.expected + '. Now: ' + c.caption + ' · ' + c.expected
            : '');
      row.prepend(info);
    }
    list.append(row);
  }
  // Preserve the author's reading order for unambiguous matches.
  if (previous.length) {
    const matched = new Set(retained.map((x) => x.row));
    const ordered = retained.sort((a, b) => a.order - b.order);
    const rows = [...list.children].map((row) => (matched.has(row) ? ordered.shift().row : row));
    list.replaceChildren(...rows);
  }
  refresh();
  return () =>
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
}
