function heading(value) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');
}
export function coverage(rows) {
  const paths = new Map();
  for (const r of rows)
    if (r.hash && !r.retired) {
      const set = paths.get(r.location) ?? [];
      set.push(r);
      paths.set(r.location, set);
    }
  const items = rows.map((row, index) => {
    const location = row.location || 'Selection ' + (index + 1);
    const findings = [];
    if (!row.hash)
      return {
        location,
        state: 'inaccessible',
        findings: ['Select a readable copy and check it again.'],
      };
    if (row.retired) return { location, state: 'retired', findings: ['Retain for history only.'] };
    if (row.conflict) findings.push('Compare current editions and resolve the disagreement.');
    if (row.gap) findings.push(row.gap);
    const headings = new Set();
    const markdown = /\.mdx?$/i.test(location);
    let uncertain = false;
    for (const f of row.facts) {
      const prefix = f.anchor + ' · ';
      if (f.label.startsWith('Heading · ')) {
        const slug = heading(f.label.slice(10));
        if (!slug || headings.has(slug)) findings.push(prefix + 'Use a distinct heading.');
        headings.add(slug);
      }
      if (f.invalidLink) findings.push(prefix + 'Correct the link address and check again.');
      if (f.external) {
        uncertain = true;
        findings.push(prefix + 'Check the outside reference separately.');
      }
      if (f.target) {
        const matches = paths.get(f.target) || [];
        if (matches.length !== 1 || matches[0].conflict)
          findings.push(prefix + 'Select one current copy of ' + f.target + '.');
        else if (
          f.fragment &&
          !matches[0].facts.some(
            (item) =>
              item.label.startsWith('Heading · ') && heading(item.label.slice(10)) === f.fragment
          )
        )
          findings.push(prefix + 'Check the heading link in ' + f.target + '.');
      }
    }
    if (markdown && !headings.size) findings.push('Add a heading to identify this page.');
    const failed = findings.some(
      (text) => !text.endsWith('Check the outside reference separately.')
    );
    return { location, findings, state: failed ? 'failed' : uncertain ? 'unverified' : 'checked' };
  });
  const count = (state) => items.filter((i) => i.state === state).length;
  return {
    items,
    total: items.length,
    checked: count('checked') + count('failed'),
    failed: count('failed'),
    unverified: count('unverified'),
    inaccessible: count('inaccessible'),
    retired: count('retired'),
  };
}
export function showCoverage(root, rows) {
  const report = coverage(rows);
  const panel = document.createElement('section');
  panel.className = 'stack section';
  panel.innerHTML =
    '<h2>Check documentation</h2><p></p><small>Checks cover selected sources and local heading links. Check facts and external sources separately.</small>';
  panel.querySelector('p').textContent = [
    report.total + ' selected',
    report.checked + ' checked',
    report.failed + ' failed',
    report.inaccessible + ' inaccessible',
    report.unverified + ' unverified',
    report.retired + ' retired',
  ].join(' · ');
  for (const [index, item] of report.items.entries()) {
    const entry = document.createElement('details');
    entry.className = 'project-guide';
    const summary = document.createElement('summary');
    summary.textContent = item.location + ' · ' + item.state;
    entry.append(summary);
    for (const finding of item.findings) {
      const text = document.createElement('p');
      text.textContent = finding;
      entry.append(text);
    }
    if (item.findings.length && !['retired', 'inaccessible'].includes(item.state)) {
      const title = ('Check documentation for ' + item.location).slice(0, 120);
      const row = document.createElement('div');
      row.className = 'wrap';
      const task = db.tasks.find(
        (t) => t.title === title && t.p === p && taskLinks.visibleTask(db, t)
      );
      if (task) row.innerHTML = btn('open:' + task.id, 'Open VK-' + task.id, '', 'border');
      else if (!cannotEditBoard() && p >= 0) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'border';
        button.textContent = 'Preview follow-up task';
        button.onclick = () => {
          if (cannotEditBoard()) return;
          action('new');
          const field = screens.at(-1)?.content.querySelector('[name=title]');
          if (field && !field.value) {
            field.value = title;
            field.dispatchEvent(new Event('input', { bubbles: true }));
          }
        };
        row.append(button);
      }
      entry.append(row);
    }
    panel.append(entry);
  }
  root.append(panel);
}
