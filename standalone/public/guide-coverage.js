function heading(value) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');
}
function claimIssues(rows,today){
  const claims=new Map(),issues=new Map();
  function flag(row,value){
    if(!issues.has(row))issues.set(row,new Set());
    issues.get(row).add(value);
  }
  for(const row of rows){
    if(!row.hash||row.retired)continue;
    for(const {label,anchor} of row.facts){
      const date=/^Review by · (.*)$/.exec(label)?.[1].trim();
      if(date!==undefined){
        const instant=Date.parse(date+'T00:00:00Z');
        if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(instant)||new Date(instant).toISOString().slice(0,10)!==date)
          flag(row,anchor+' · Use a valid review date in YYYY-MM-DD format.');
        else if(date<today)flag(row,anchor+' · Evidence review overdue since '+date+'.');
      }
      const match=/^(?:Claim|Decision|Rule) · ([^=]+?)\s*=\s*(.+)$/.exec(label);
      if(!match)continue;
      const key=match[1].trim().replace(/\s+/g,' ').toLowerCase();
      if(!claims.has(key))claims.set(key,new Map());
      const values=claims.get(key);
      const value=match[2].trim();
      if (!values.has(value)) values.set(value, []);
      values.get(value).push({row, anchor});
    }
  }
  for(const [key,values] of claims){
    if(values.size<2)continue;
    // A different selection order must not create another follow-up. A
    // different claim at the same location must change the finding.
    const affected = new Set();
    const evidence = new Set();
    for (const [value, entries] of values)
      for (const {row, anchor} of entries) {
        affected.add(row);
        evidence.add([row.location, anchor, row.owner || 'Unknown', value].join(' · '));
      }
    const finding = 'Compare conflicting values for “' + key + '”\n' +
      [...evidence].sort().join('\n');
    for (const row of affected) flag(row, finding);
  }
  return issues;
}
export function coverage(rows,now=new Date()) {
  const today=new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
  const issues=claimIssues(rows,today);
  const paths = new Map();
  for (const r of rows)
    if (r.hash && !r.retired) {
      const set = paths.get(r.location) ?? [];
      set.push(r);
      paths.set(r.location, set);
    }
  const items = rows.map((row, index) => {
    const location = row.location || 'Selection ' + (index + 1);
    const findings = [...(issues.get(row)||[])];
    if (!row.hash)
      return {
        location,
        state: 'inaccessible',
        findings: [row.gap || 'Select a readable copy and check it again.'],
      };
    if (row.retired) return { location, state: 'retired', findings: ['Retain for history only.'] };
    if (row.conflict) findings.push('Compare current editions and resolve the disagreement.');
    if (row.gap) findings.push(row.gap);
    const changedSources = new Set();
    const headings = new Set();
    const markdown = /\.mdx?$/i.test(location);
    let uncertain = false;
    const links = new Map();
    for (const f of row.facts)
      if (f.target || f.external || f.invalidLink) {
        if (!links.has(f.anchor)) links.set(f.anchor, []);
        links.get(f.anchor).push(f);
      }
    for (const f of row.facts) {
      const prefix = f.anchor + ' · ';
      if (f.label.startsWith('Heading · ')) {
        const slug = heading(f.label.slice(10));
        if (!slug || headings.has(slug)) findings.push(prefix + 'Use a distinct heading.');
        headings.add(slug);
      }
      if (f.reference) {
        const listed = links.get(f.anchor) || [];
        if (!listed.length)
          findings.push(prefix + 'Add a link for ' + f.reference.toLowerCase() + '.');
        if (f.expected && listed.length !== 1)
          findings.push(prefix + 'Use one source per recorded revision.');
        for (const link of listed) {
          const target = paths.get(link.target)?.[0];
          if (!target) continue;
          if (f.expected && target.hash !== f.expected) {
            changedSources.add(JSON.stringify([link.target, target.hash]));
            findings.push(
              prefix + 'The source changed. Compare ' + link.target + ' with this guide.'
            );
          }
          if (
            f.reference.toLowerCase() === 'decision index' &&
            !target.facts.some((x) => x.label.startsWith('Decision · '))
          )
            findings.push(prefix + 'Link to a recorded decision in ' + link.target + '.');
        }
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
    return { location, findings, ...(changedSources.size ? {changedSources:[...changedSources].sort()} : {}), state: failed ? 'failed' : uncertain ? 'unverified' : 'checked' };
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
function exceptionOption(form) {
  const option = document.createElement('label');
  option.className = 'check';
  option.innerHTML = '<input type="checkbox"><span>Request a temporary exception</span>';
  const reason = document.createElement('label');
  reason.hidden = true;
  reason.className = 'field';
  reason.innerHTML = '<span>Why is the exception needed?</span><textarea rows="2" maxlength="500"></textarea>' +
    '<small>Choose a reviewer and set the due date for the next review. The finding stays open.</small>';
  form.querySelector('.compose-body').append(option,reason);
  const toggle = option.querySelector('input');
  const note = reason.querySelector('textarea');
  const {reviewBy, due} = form.elements;
  toggle.onchange = () => {
    reason.hidden = !toggle.checked;
    if (toggle.checked) note.focus();
  };
  form.documentationRequest = () => {
    if (!toggle.checked) return '';
    const now = new Date();
    const today = new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
    if (!note.value.trim()) {
      note.focus();
      throw Error('Give a reason for the exception.');
    }
    if (!assignments.eligible(db.accounts[reviewBy.value], 'reviewer')) {
      reviewBy.focus();
      throw Error('Choose a reviewer for the exception.');
    }
    if (!due.value || due.value < today) {
      due.focus();
      throw Error('Set the due date to today or later for the next review.');
    }
    return '\n\nTemporary exception requested · ' + note.value.trim() + '\nReview by · ' + due.value;
  };
}

export async function showCoverage(root, rows, digest, current) {
  const report = coverage(rows);
  // A linked source can change the findings even when this source is unchanged.
  const stamps = await Promise.all(report.items.map(item => {
    if (!item.findings.length) return null;
    const messages = [...item.findings].sort();
    // A second edit to a stale citation can produce the exact same warning.
    const identity = item.changedSources ? [messages, item.changedSources] : messages;
    return digest(new TextEncoder().encode(JSON.stringify(identity)));
  }));
  if (!current()) return;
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
  const sources = root.querySelectorAll(':scope > details');
  const followUps = new Map();
  for (const task of db.tasks) {
    if (task.p !== p || task.s === 3 || !taskLinks.visibleTask(db, task)) continue;
    for (const line of (task.desc || '').split('\n'))
      if (line.startsWith('Source edition · ')) {
        if (!followUps.has(line)) followUps.set(line, []);
        followUps.get(line).push(task);
      }
  }
  let position = 0;
  for (const [index, item] of report.items.entries()) {
    const entry = document.createElement('details');
    entry.className = 'project-guide';
    const summary = document.createElement('summary');
    summary.textContent = item.location + ' · ' + item.state;
    entry.append(summary);
    for (const finding of item.findings) {
      const text = document.createElement('p');
      text.className = 'delivery-copy';
      text.style.whiteSpace = 'pre-wrap';
      text.textContent = finding;
      entry.append(text);
    }
    const source = rows[index].hash ? sources[position++] : null;
    if (item.findings.length && rows[index].hash) {
      if (source) {
        const controls = document.createElement('div');
        controls.className = 'wrap';
        const jump = document.createElement('button');
        jump.type = 'button';
        jump.textContent = 'Show source';
        jump.onclick = () => {
          source.open = true;
          source.querySelector('summary').focus();
          source.scrollIntoView({ block: 'start' });
        };
        controls.append(jump);
        entry.append(controls);
      }
    }
    if (item.findings.length && !['retired', 'inaccessible'].includes(item.state)) {
      // Only the filename and edition travel to a proposed task. Findings can quote private sources.
      const name = item.location.split('/').at(-1).trim();
      const title = ('Check documentation for ' + name).slice(0, 120);
      const edition = 'Source edition · ' + rows[index].hash +
        (rows[index].locationId ? ' · ' + rows[index].locationId : '');
      const row = document.createElement('div');
      row.className = 'wrap';
      const stamp = 'Findings · ' + stamps[index];
      const related = followUps.get(edition) || [];
      const task = related.find(t => t.desc.split('\n').includes(stamp));
      if (!task && related.length) {
        const message = document.createElement('p');
        message.textContent = 'The earlier task has different or unrecorded findings. Compare them before creating another task.';
        entry.append(message);
        row.innerHTML = btn('open:' + related[0].id, 'Open VK-' + related[0].id, '', 'border');
      }
      if (task) row.innerHTML = btn('open:' + task.id, 'Open VK-' + task.id, '', 'border');
      else if (!cannotEditBoard() && activeProject(p)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'border';
        button.textContent = 'Preview follow-up task';
        button.onclick = () => {
          if (cannotEditBoard() || !activeProject(p)) return;
          const description = 'Review the documentation findings for ' + name +
            '. Run Check documentation again after correcting them.\n\n' + edition + '\n' + stamp;
          // Use the template path so this preview cannot inherit or erase another task draft.
          show('New task', taskFields([title, '', { description, projectId: p }]), 'create:0');
          const form = screens.at(-1).content.querySelector('form');
          form.dataset.template = '-1';
          bindChecklist(form);
          exceptionOption(form);
          form.elements.title.focus();
        };
        row.append(button);
      }
      entry.append(row);
    }
    panel.append(entry);
  }
  root.append(panel);
}
