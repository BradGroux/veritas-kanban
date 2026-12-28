// A claim is data. This module neither opens its links nor interprets its instructions.
const key = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const names = (s) => [
  ...new Map(
    s
      .split('\n')
      .filter((x) => x.trim())
      .map((x) => [key(x), x.trim()])
  ).values(),
];
export function compareSources(rows, choices, criteria) {
  const options = names(choices),
    tests = names(criteria);
  if (options.length < 2 || options.length > 10 || !tests.length || tests.length > 20)
    throw Error('Use 2 to 10 distinct options and 1 to 20 criteria. Put each on its own line.');
  const evidence = new Map(),
    warnings = [];
  for (const row of rows) {
    if (row.retired) continue;
    if (!row.hash) {
      warnings.push('A selected source is unavailable.');
      continue;
    }
    const origin = row.facts
      .find((f) => f.label.startsWith('Origin · '))
      ?.label.slice(9)
      .trim();
    const date = row.facts
      .find((f) => f.label.startsWith('Evidence date · '))
      ?.label.slice(16)
      .trim();
    const validDate =
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date);
    if (row.gap || row.facts.some((f) => f.external || f.invalidLink))
      warnings.push(row.location + ' · Verify the source and its links.');
    for (const fact of row.facts) {
      const parts = /^Claim · ([^|]+)\|([^=]+)=(.+)$/.exec(fact.label);
      if (!parts) continue;
      const id = JSON.stringify([key(parts[1]), key(parts[2])]);
      if (!evidence.has(id)) evidence.set(id, []);
      evidence
        .get(id)
        .push({
          value: parts[3].trim(),
          source: row.location,
          hash: row.hash,
          anchor: fact.anchor,
          origin: origin || null,
          date: validDate ? date : null,
        });
    }
  }
  const cells = tests.flatMap((test) =>
    options.map((option) => {
      const citations = evidence.get(JSON.stringify([key(option), key(test)])) || [];
      const origins = new Set(citations.filter((c) => c.origin).map((c) => key(c.origin))).size;
      const status = !citations.length
        ? 'Missing evidence'
        : new Set(citations.map((c) => c.value)).size > 1
          ? 'Conflicting evidence'
          : citations.some((c) => !c.date || !c.origin)
            ? 'Check origin or date'
            : 'Cited';
      return { test, option, status, origins, citations };
    })
  );
  return { warnings, cells };
}
export function offerComparison(root, rows) {
  const panel = document.createElement('details');
  panel.className = 'project-guide';
  panel.innerHTML = `<summary>Compare options ${I('ChevronDown')}</summary><div class="stack">
 <p>Only the selected records are used. No outside requests or charges. Each claim needs a named option and criterion.</p>
 <label class="field">Question<input maxlength="300"></label><label class="field">Scope<input maxlength="300"></label>
 <label class="field">Review by<input type="date"></label>
 <label class="field">Options, including the current approach<textarea rows="3" maxlength="800"></textarea></label>
 <label class="field">Criteria, one per line<textarea rows="3" maxlength="800"></textarea></label>
 <div class="wrap"><button class="border" type="button">Compare selected records</button></div>
 <p role="status"></p><div data-comparison class="stack"></div></div>`;
  root.append(panel);
  const form = panel.querySelector('.stack'),
    out = panel.querySelector('[data-comparison]'),
    notice = panel.querySelector('[role=status]');
  const [question, scope, deadline, options, criteria] = form.querySelectorAll('input,textarea');
  const notes = new Map();
  form.oninput = (e) => {
    if (!out.contains(e.target)) {
      out.replaceChildren();
      notice.textContent = '';
    }
  };
  panel.querySelector('button').onclick = () => {
    out.replaceChildren();
    if (!question.value.trim() || !scope.value.trim() || !deadline.value) {
      notice.textContent = 'Enter a question, scope and review date.';
      return;
    }
    let comparison;
    try {
      comparison = compareSources(rows, options.value, criteria.value);
    } catch (e) {
      notice.textContent = e.message;
      return;
    }
    const { cells, warnings } = comparison;
    const heading =
      warnings.length || cells.some((c) => c.status !== 'Cited')
        ? 'Conditional. Check the gaps before deciding.'
        : 'Review each citation before deciding.';
    notice.textContent = heading;
    const citations = (c) =>
      c.citations.map((s) =>
        [
          s.value,
          s.source,
          s.anchor,
          s.origin || 'Unknown origin',
          s.date || 'Unknown date',
          'SHA-256 ' + s.hash,
        ].join(' · ')
      );
    for (const warning of warnings) {
      const line = document.createElement('p');
      line.textContent = warning;
      out.append(line);
    }
    const sections = [];
    for (const c of cells) {
      const title = c.test + ' · ' + c.option;
      const state =
        c.status + ' · ' + c.origins + ' known ' + (c.origins === 1 ? 'origin' : 'origins');
      const section = document.createElement('section');
      section.className = 'section stack';
      section.innerHTML =
        '<h3></h3><p></p><div class="delivery-copy"></div><label class="field">Interpretation, correction or next check and owner<textarea maxlength="2000"></textarea></label>';
      section.querySelector('h3').textContent = title;
      section.querySelector('p').textContent = state;
      section.querySelector('.delivery-copy').textContent = citations(c).join('\n');
      const note = section.querySelector('textarea'),
        id = JSON.stringify([c.test, c.option]);
      note.value = notes.get(id) || '';
      note.oninput = () => notes.set(id, note.value);
      sections.push(() =>
        [title, state, ...citations(c), 'Interpretation · ' + (note.value || 'None')].join('\n')
      );
      out.append(section);
    }
    const end = document.createElement('div');
    end.className = 'stack';
    end.innerHTML =
      '<label class="field">Contrary evidence and when to reconsider<textarea maxlength="2000"></textarea></label><div class="wrap"><button type="button" class="border">Download comparison</button></div>';
    const contrary = end.querySelector('textarea');
    contrary.value = notes.get('other') || '';
    contrary.oninput = () => notes.set('other', contrary.value);
    end.querySelector('button').onclick = () => {
      if (!out.isConnected || !end.isConnected) return;
      const text = [
        question.value,
        scope.value,
        'Review by ' + deadline.value,
        'Selected records only · No cost',
        heading,
        ...warnings,
        ...sections.map((read) => read()),
        'Reconsider · ' + (contrary.value || 'Not recorded'),
      ].join('\n\n');
      downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), 'comparison.txt');
    };
    out.append(end);
  };
}
