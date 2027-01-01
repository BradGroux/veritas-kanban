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
  const selected = new Set(rows.filter(r => !r.retired && r.hash).map(r => r.location));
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
      new Date(date).toISOString().startsWith(date) &&
      date <= new Date().toISOString().slice(0, 10);
    const before = warnings.length;
    for (const fact of row.facts) {
      const at = row.location + ' · ' + fact.anchor + ' · ';
      if (fact.invalidLink) warnings.push(at + 'Link unreadable. Check the original.');
      else if (fact.external) warnings.push(at + 'Outside link. Verify it separately.');
      else if (fact.target && !selected.has(fact.target))
        warnings.push(at + 'Linked source missing or retired. Check the original.');
    }
    if (row.gap && before === warnings.length) warnings.push(row.location + ' · ' + row.gap);
    for (const fact of row.facts) {
      const parts = /^Claim · ([^|]+)\|([^=]+)=(.+)$/.exec(fact.label);
      if (!parts) continue;
      const id = JSON.stringify([key(parts[1]), key(parts[2])]);
      if (!evidence.has(id)) evidence.set(id, []);
      evidence.get(id).push({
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
  const drafts = new Map();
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
    const topic = JSON.stringify([key(question.value),key(scope.value)]);
    const notes = drafts.get(topic) || new Map();
    drafts.set(topic,notes);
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
    const sections = [],
      changes = [];
    for (const c of cells) {
      const title = c.test + ' · ' + c.option;
      const state =
        c.status + ' · ' + c.origins + ' known ' + (c.origins === 1 ? 'origin' : 'origins');
      const section = document.createElement('section');
      section.className = 'section stack';
      section.innerHTML =
        '<h3></h3><p></p><div class="delivery-copy"></div><label class="field">Interpretation or next check and owner<textarea maxlength="2000"></textarea></label>';
      section.querySelector('h3').textContent = title;
      const line = section.querySelector('p');
      line.textContent = state;
      const change = document.createElement('small');
      changes.push(change);
      line.append(change);
      section.querySelector('.delivery-copy').textContent = citations(c).join('\n');
      const note = section.querySelector('textarea'),
        id = JSON.stringify([key(c.test), key(c.option)]);
      note.value = notes.get(id) || '';
      note.oninput = () => notes.set(id, note.value);
      const corrections = [];
      if (c.citations.length) {
        const details = document.createElement('details');
        details.className = 'project-guide';
        details.innerHTML = `<summary>Correct a claim ${I('ChevronDown')}</summary>
          <div class="stack"><small>The report keeps the original evidence. Explain the correction and where you checked it.</small></div>`;
        const group = details.querySelector('div');
        const source = document.createElement('label');
        source.className = 'field';
        source.textContent = 'Source';
        const picker = document.createElement('select');
        source.append(picker);
        source.hidden = c.citations.length === 1;
        const label = document.createElement('label');
        label.className = 'field';
        const edit = document.createElement('textarea');
        edit.maxLength = 2000;
        edit.rows = 2;
        const claim = document.createElement('p');
        claim.className = 'delivery-copy';
        const locations = c.citations.map(citation => citation.source + ' · ' + citation.anchor);
        const repeated = new Set();
        const seen = new Set();
        for (const location of locations) {
          if (seen.has(location)) repeated.add(location);
          seen.add(location);
        }
        c.citations.forEach((citation, index) => {
          const ref = JSON.stringify([id, citation.source, citation.hash, citation.anchor]);
          corrections.push(ref);
          const location = repeated.has(locations[index])
            ? locations[index] + ' · ' + citation.hash.slice(0, 10) + ' · ' + (index + 1)
            : locations[index];
          picker.add(new Option(location, String(index)));
          if (notes.get(ref)) {
            if (!details.open) picker.value = String(index);
            details.open = true;
          }
        });
        picker.onchange = () => {
          claim.textContent = c.citations[picker.selectedIndex].value;
          label.textContent = 'Correction for ' + picker.selectedOptions[0].textContent;
          edit.value = notes.get(corrections[picker.selectedIndex]) || '';
          label.append(edit);
        };
        edit.oninput = () => notes.set(corrections[picker.selectedIndex], edit.value);
        picker.onchange();
        group.append(source, claim, label);
        section.querySelector('.field').before(details);
      }
      sections.push(() =>
        [
          title,
          state,
          ...(change.textContent ? [change.textContent.slice(3)] : []),
          ...citations(c).flatMap((original, index) => {
            const correction = notes.get(corrections[index])?.trim();
            return correction ? [original, 'Author correction · ' + correction] : [original];
          }),
          'Interpretation · ' + (note.value || 'None'),
        ].join('\n')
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
    comparisonRecord(question.value, scope.value, cells)
      .then((record) => {
        if (end.isConnected) offerRefresh(end, record, deadline.value, changes);
      })
      .catch(() => {
        if (end.isConnected)
          notice.textContent = heading + ' Could not prepare a comparison record.';
      });
  };
}

async function fingerprint(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function comparisonRecord(question, scope, cells) {
  const topic = await fingerprint([key(question), key(scope)]);
  const entries = await Promise.all(
    cells.map(async (c) => {
      const id = await fingerprint([key(c.test), key(c.option)]);
      const claims = c.citations
        .map(({ value, source, origin, date }) => JSON.stringify([value, source, origin, date]))
        .sort();
      const editions = c.citations.map(({ hash, anchor }) => JSON.stringify([hash, anchor])).sort();
      return {
        id,
        count: claims.length,
        claims: await fingerprint(claims),
        editions: await fingerprint(editions),
      };
    })
  );
  return { version: 1, topic, entries };
}

export function comparisonChanges(record, prior) {
  const invalid =
    'Choose a VERITAS comparison record for the same question, scope, options and criteria.';
  if (
    prior?.version !== 1 ||
    prior.topic !== record.topic ||
    !Array.isArray(prior.entries) ||
    prior.entries.length !== record.entries.length
  )
    throw Error(invalid);
  const byId = new Map(prior.entries.map((e) => [e?.id, e]));
  return record.entries.map((e) => {
    const old = byId.get(e.id);
    if (
      !old ||
      !Number.isSafeInteger(old.count) ||
      old.count < 0 ||
      ![old.claims, old.editions].every((x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x))
    )
      throw Error(invalid);
    if (old.count > e.count) return e.count ? 'Fewer citations' : 'Evidence no longer available';
    if (old.count < e.count) return 'New citations';
    if (old.claims !== e.claims) return 'Claim or source details changed';
    if (old.editions !== e.editions) return 'Edition or location changed';
    return 'No change';
  });
}

function offerRefresh(end, record, date, sections) {
  const panel = document.createElement('details');
  panel.className = 'project-guide';
  panel.innerHTML =
    '<summary>Review changes later ' +
    I('ChevronDown') +
    '</summary><div class="stack"><p>Select the files again on the review date. Use the same question, scope, options and criteria.</p><p>The private record saves fingerprints and counts. It leaves out source text and notes.</p><div class="wrap"><button type="button" class="border">Save comparison record</button><button type="button" class="border">Download reminder</button></div><label class="field">Compare with earlier record<input type="file" accept=".json"></label><p role="status"></p></div>';
  end.prepend(panel);
  const [save, remind] = panel.querySelectorAll('button'),
    picker = panel.querySelector('input'),
    status = panel.querySelector('[role=status]');
  save.onclick = () =>
    downloadBlob(
      new Blob([JSON.stringify(record)], { type: 'application/json' }),
      'comparison-record.json'
    );
  remind.onclick = () => {
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//VERITAS//Research//EN',
      'BEGIN:VEVENT',
      'UID:' + record.topic.slice(0, 32) + '@veritas.invalid',
      'DTSTAMP:' +
        new Date()
          .toISOString()
          .replace(/[-:]/g, '')
          .replace(/\.\d+Z$/, 'Z'),
      'DTSTART;VALUE=DATE:' + date.replaceAll('-', ''),
      'SUMMARY:Review VERITAS comparison',
      'TRANSP:TRANSPARENT',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ];
    downloadBlob(
      new Blob([lines.join('\r\n')], { type: 'text/calendar' }),
      'comparison-review.ics'
    );
  };
  function showChanges(prior) {
    const changes = comparisonChanges(record, prior);
    sections.forEach((p, i) => (p.textContent = ' · ' + changes[i]));
    status.textContent =
      changes.filter((x) => x !== 'No change').length +
      ' of ' + sections.length + ' results changed. Check the original sources before deciding.';
  }
  scheduleComparison(panel, record, date, showChanges);
  let turn = 0;
  picker.onchange = async () => {
    const revision = ++turn,
      file = picker.files[0];
    sections.forEach((p) => (p.textContent = ''));
    status.textContent = '';
    if (!file) return;
    if (file.size > 65536) {
      status.textContent = 'Choose a comparison record under 64 KB.';
      return;
    }
    let prior;
    try {
      prior = JSON.parse(await file.text());
    } catch {}
    if (turn !== revision || !panel.isConnected) return;
    try {
      showChanges(prior);
    } catch (e) {
      status.textContent = e.message;
    }
  };
}

// File permission belongs to the current selection. A schedule retains
// fingerprints only and runs when the author next supplies eligible sources.
function scheduleComparison(panel, record, date, compare) {
  const workspace = session.workspace, actor = session.accounts[me]?.id;
  if (!workspace || !actor || cannotEditBoard()) return;
  const key = JSON.stringify(['vk.comparison', workspace, actor, record.topic,
    record.entries.map(e => e.id).sort()]);
  const row = document.createElement('div');
  row.className = 'stack';
  row.innerHTML = '<div class="wrap"><button type="button" class="border">Schedule refresh</button></div><small role="status"></small>';
  panel.querySelector('label').before(row);
  const button = row.querySelector('button'), message = row.querySelector('small');
  const today = () => {
    const now = new Date();
    return new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
  };
  const scope = () => panel.isConnected && session.workspace === workspace &&
    session.accounts[me]?.id === actor && !cannotEditBoard();
  const unavailable = () => {
    message.textContent = 'Local storage is unavailable. Use a downloaded record and calendar reminder.';
    button.disabled = true;
  };
  let saved;
  function draw() {
    button.textContent = saved ? 'Remove schedule' : 'Schedule refresh';
    if (!saved) {
      message.textContent = 'Save fingerprints in this browser until you remove the schedule. On or after ' +
        date + ', compare the same question and options again to check newly selected sources.';
      button.disabled = date < today();
      if (button.disabled) message.textContent = 'Choose today or a later review date to schedule a refresh.';
      return;
    }
    try {
      const prior = JSON.parse(saved);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(prior.date)) throw Error();
      if (prior.date <= today()) {
        compare(prior.record);
        panel.open = true;
        message.textContent = 'Compared with the record scheduled for ' + prior.date +
          '. Remove this schedule to save a new comparison.';
      } else message.textContent = 'Refresh scheduled for ' + prior.date +
        '. Select the sources again on or after that date.';
    } catch {
      message.textContent = 'The scheduled record is unreadable. Remove it and choose an earlier file.';
    }
  }
  try { saved = localStorage.getItem(key); } catch { return unavailable(); }
  draw();
  button.onclick = () => {
    if (!scope()) return;
    try {
      if (localStorage.getItem(key) !== saved) {
        button.disabled = true;
        message.textContent = 'The schedule changed in another tab. Compare the selected records again.';
        return;
      }
      if (saved) {
        localStorage.removeItem(key);
        saved = null;
      } else {
        if (date < today()) return draw();
        const value = JSON.stringify({date,record});
        localStorage.setItem(key, value);
        saved = value;
      }
      draw();
    } catch { unavailable(); }
  };
}
