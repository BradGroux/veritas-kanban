// Compose from approved totals only. Never serialize the full report or private task rows.
const sections = ['Summary', 'Progress', 'Blockers and reviews'];
function totals(snapshot) {
  return [snapshot.open, ...snapshot.groups.map((g) => g.items.length)];
}
export function outline(snapshot, audience, slides) {
  const [open, done, active, blocked, review] = totals(snapshot);
  if (
    !['External readers', 'Project owners', 'Leadership'].includes(audience) ||
    !slides.length ||
    new Set(slides.map((s) => s.id)).size !== slides.length
  )
    throw Error('Choose at least one section.');
  return slides.map(({ id, title, text }) => {
    const chart = [
      null,
      [
        ['Finished', 'With activity'],
        [done, active],
      ],
      [
        ['Open', 'Blocked', 'In review'],
        [open, blocked, review],
      ],
    ][id];
    if (
      !Number.isInteger(id) ||
      !sections[id] ||
      !title.trim() ||
      title.length > 48 ||
      text.length > 180 ||
      /[\r\n\x00-\x1f]/.test(title + text) ||
      (!id && !text.trim())
    )
      throw Error('Add a heading and a short summary. Keep each field on one line.');
    return { title: title.trim(), text: text.trim(), chart };
  });
}
export async function buildSlides(snapshot, audience, slides) {
  const plan = outline(snapshot, audience, slides);
  const { default: Pptx } = await import('./pptx-bundle.js');
  const doc = new Pptx();
  doc.layout = 'LAYOUT_WIDE';
  doc.author = 'VERITAS';
  doc.company = '';
  doc.title = 'Project update';
  const stamp = new Date(snapshot.asOf).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const period = snapshot.first + ' – ' + snapshot.last;
  const sheet = () => {
    const slide = doc.addSlide();
    slide.background = { color: 'FFFFFF' };
    const line = (body, y, h, size, opts = {}) =>
      slide.addText(body, {
        x: 0.74,
        w: 11.85,
        y,
        h,
        fontFace: 'Arial',
        fontSize: size,
        color: '20252C',
        margin: 0,
        fit: 'shrink',
        valign: 'middle',
        ...opts,
      });
    line(audience + '    /    ' + period, 0.37, 0.36, 15, { color: '425170' });
    return { line, slide };
  };
  for (const [i, { title, text, chart }] of plan.entries()) {
    const { line, slide } = sheet();
    line(title, 0.95, 0.97, 30, { bold: true });
    if (text) line(text, 2.04, chart ? 1.15 : 3.6, chart ? 18 : 24);
    if (chart) {
      const [labels, values] = chart;
      const maximum = Math.max(...values);
      const description = maximum === 0
        ? (labels.length === 2 ? 'No tasks finished or updated in this period.' : 'No open, blocked or in-review tasks.')
        : labels.map((label, j) => values[j] + ' ' + label.toLowerCase()).join(' · ');
      line(description, 3.34, 0.52, 20, { bold: true });
      slide.addChart(doc.ChartType.bar, [{ name: 'Tasks', labels, values }], {
        x: 0.74,
        y: 4.02,
        w: 11.85,
        h: 2.27,
        barDir: 'bar',
        showLegend: false,
        showValue: true,
        showTitle: false,
        chartColors: ['3559BD'],
        catAxisLabelFontSize: 15,
        valAxisLabelFontSize: 12,
        valAxisMinVal: 0,
        // Counts use whole units. Leave the maximum automatic for later spreadsheet edits.
        valAxisMajorUnit: Math.max(1, Math.ceil(maximum / 6)),
        dataLabelPosition: 'outEnd',
        dataLabelFormatCode: '0',
        dataLabelFormatBold: true,
        dataLabelColor: '20252C',
        altText: description,
      });
    }
    line('Source and definitions', 6.75, 0.37, 15, { w: 7, hyperlink: { slide: plan.length + 1 } });
    line(String(i + 1), 6.75, 0.37, 15, { x: 11.52, w: 1, align: 'right' });
  }
  const { line } = sheet();
  line('Source and definitions', 0.95, 0.97, 30, { bold: true });
  line('VERITAS · Reports → Trends · ' + stamp, 2, 0.6, 20);
  line(
    'Finished counts tasks completed in the period that are still complete. Activity counts tasks with recorded changes during the period.',
    2.95,
    1.1,
    18
  );
  line(
    'Open, blocked and in review reflect the board at the time shown above. A task can appear in multiple groups. Do not add the totals.',
    4.34,
    1.1,
    18
  );
  line('Cost data is unavailable.', 5.84, 0.58, 18);
  line('Back to the first slide', 6.75, 0.37, 15, { hyperlink: { slide: 1 } });
  return doc.write({ outputType: 'blob' });
}
export function offerSlides(panel, snapshot, current, key, verifySource) {
  const area = panel.querySelector('[data-slides]');
  const audience = panel.querySelector('[name=report-audience]');
  const choices = new Map();
  const load = () => {
    const selected = audience.value;
    const slot = JSON.stringify(['slides', key, selected]);
    let draft = choices.get(selected);
    if (!draft)
      try {
        const stored = JSON.parse(sessionStorage.getItem(slot));
        if (
          stored?.rows?.length === 3 &&
          stored.rows.every(
            (r) =>
              typeof r.title === 'string' &&
              typeof r.text === 'string' &&
              typeof r.include === 'boolean'
          ) &&
          stored.rows
            .map((r) => r.id)
            .sort()
            .join(',') === '0,1,2'
        )
          draft = stored;
      } catch {}
    draft ??= {
      rows: sections.map((title, id) => ({ id, title, text: '', include: id !== 0 })),
      figures: totals(snapshot),
    };
    choices.set(selected, draft);
    area.innerHTML =
      '<p>Choose slides for the selected audience. Only these words and the selected totals go into the file. A final slide explains the source. Costs are unknown.</p><div class="stack" data-outline></div><label class="check"><input type="checkbox"><span></span></label><div class="wrap"><button type="button" class="border">Download PowerPoint</button></div><p role="status"></p>';
    const host = area.querySelector('[data-outline]'),
      confirm = area.querySelector('input'),
      save = area.querySelector('button'),
      status = area.querySelector('[role=status]');
    confirm.nextElementSibling.textContent =
      'I checked the figures and wording for ' + selected + '.';
    let editVersion = 0;
    const persist = () => {
      editVersion++;
      confirm.checked = false;
      try {
        sessionStorage.setItem(slot, JSON.stringify(draft));
        status.textContent = '';
      } catch {
        status.textContent = 'Tab storage unavailable. Keep a copy before refreshing.';
      }
    };
    const numbers = totals(snapshot);
    const changes = document.createElement('p');
    changes.className = 'delivery-copy';
    const previous = draft.figures;
    if (Array.isArray(previous) && previous.length === numbers.length && previous.every(Number.isSafeInteger)) {
      const labels = ['Open', 'Finished', 'With activity', 'Blocked', 'In review'];
      const changed = numbers.flatMap((n,i) => n === previous[i] ? [] :
        [labels[i] + ' changed from ' + previous[i] + ' to ' + n + '.']);
      if (changed.length) {
        changes.textContent = 'Figures changed. ' + changed.join(' ') + ' Check your wording before downloading.';
        host.before(changes);
      }
    } else {
      changes.textContent = 'Earlier totals unavailable. Check each figure before downloading.';
      host.before(changes);
    }
    function render() {
      host.replaceChildren();
      draft.rows.forEach((row, i) => {
        const group = document.createElement('section');
        group.className = 'stack section';
        group.innerHTML =
          '<label class="check"><input type="checkbox"><span></span></label><div class="stack"><label class="field">Slide title<input maxlength="48"></label><label class="field">Slide text<input maxlength="180"></label><small></small></div><div class="wrap"><button type="button" class="border">Move up</button><button type="button" class="border">Move down</button></div>';
        host.append(group);
        const [include, title, text] = group.querySelectorAll('input');
        include.nextElementSibling.textContent = sections[row.id];
        include.checked = row.include;
        const fields = group.children[1];
        fields.hidden = !row.include;
        title.value = row.title;
        text.value = row.text;
        group.querySelector('small').textContent = [
          'Write a summary for this audience.',
          numbers[1] + ' finished · ' + numbers[2] + ' with activity',
          numbers[0] + ' open · ' + numbers[3] + ' blocked · ' + numbers[4] + ' in review',
        ][row.id];
        group.oninput = () => {
          row.title = title.value;
          row.text = text.value;
          row.include = include.checked;
          fields.hidden = !row.include;
          persist();
        };
        group.querySelectorAll('button').forEach((b, j) => {
          const dest = i + (j ? 1 : -1);
          b.disabled = !draft.rows[dest];
          b.setAttribute('aria-label', b.textContent + ' · ' + sections[row.id]);
          b.onclick = () => {
            draft.rows.splice(dest, 0, ...draft.rows.splice(i, 1));
            persist();
            render();
            host.children[dest].querySelector('input').focus();
          };
        });
      });
    }
    render();
    save.onclick = async () => {
      if (!current()) {
        status.textContent = 'Refresh the report before exporting.';
        return;
      }
      if (!confirm.checked) {
        status.textContent = 'Check the audience and figures first.';
        confirm.focus();
        return;
      }
      const rows = draft.rows.filter((r) => r.include);
      try {
        outline(snapshot, selected, rows);
      } catch (e) {
        status.textContent = e.message;
        return;
      }
      const exporting = editVersion;
      save.disabled = true;
      try {
        const file = await buildSlides(snapshot, selected, rows);
        if (!(await verifySource())) {
          status.textContent = 'Refresh the report before exporting. Your outline is still here.';
          return;
        }
        if (
          !current() ||
          editVersion !== exporting ||
          !confirm.checked ||
          !status.isConnected ||
          audience.value !== selected
        ) {
          status.textContent = 'The report changed. Review it again.';
          return;
        }
        downloadBlob(
          file,
          'project-update-' + snapshot.last + '-' + crypto.randomUUID().slice(0, 8) + '.pptx'
        );
        changes.remove();
        draft.figures = numbers;
        persist();
      } catch {
        status.textContent = 'Could not build the file. Your outline is still here. Try again.';
      } finally {
        save.disabled = false;
      }
    };
  };
  audience.addEventListener('change', load);
  load();
}
