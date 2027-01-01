import { createHash } from 'node:crypto';
import { csv } from '../standalone/public/imports.js';

// Issue, body line and requirement in the order frozen at 0f6ee783.
// The five zero-line records are deliberately separate from the 364 checkboxes.
const baseline = 'd1d30d06e4ee9a68e1cc28be57f63d0c822765646c9274b6ca8068d44c776439';
const pending = new Set(['Open', 'Mismatch', 'Partial', 'Supported']);

// The test ledger has one case per line. Keep the product's 500-issue import limit.
export function caseRows(text) {
  return text.split(/\r?\n/).flatMap((line) => {
    const rows = csv(line);
    if (rows.some((row) => row.length !== 6)) throw Error('Invalid test ledger columns');
    return rows;
  });
}

export function reviewCriteria(worksheet, results, acceptance) {
  const [header, ...rows] = csv(worksheet);
  const [caseHeader, ...cases] = caseRows(results);
  if (header?.[3] !== 'Review' || caseHeader?.[0] !== 'Case') throw Error('Unknown audit format');
  const frozen = JSON.stringify(rows.map((row) => row.slice(0, 3)));
  if (createHash('sha256').update(frozen).digest('hex') !== baseline) {
    throw Error('7.0 acceptance inventory differs from the reviewed baseline');
  }
  const ids = new Set();
  for (const [id, file, line, name, result, revision] of cases) {
    if (
      !/^[1-9]\d*$/.test(id) ||
      ids.has(id) ||
      !file ||
      !name ||
      !/^[1-9]\d*$/.test(line) ||
      result !== 'Passed' ||
      !/^[a-f0-9]{40}$/.test(revision)
    ) {
      throw Error('Invalid or unsuccessful test record ' + id);
    }
    ids.add(id);
  }
  const final = acceptance ? verifySignoff(acceptance) : new Set();
  let unresolved = 0;
  for (const [issue, line, criterion, state, linked, note] of rows) {
    const key = '#' + issue + ' line ' + line;
    if (
      !note?.trim() ||
      !linked ||
      (linked !== '-' && linked.split(' ').some((id) => !ids.has(id)))
    ) {
      throw Error('Missing evidence reference or review note for ' + key);
    }
    if (issue === '1950' && state === 'Partial' && final.delete(line)) {
      if (acceptance.issue.body.split(/\r?\n/)[Number(line) - 1] !== '- [x] ' + criterion)
        throw Error('Missing checked requirement for ' + key);
    } else if (pending.has(state)) unresolved++;
    else if (state === 'After publication' && issue === '1950' && line === '24') continue;
    else if (
      !['Verified', 'Rescoped'].includes(state) ||
      !/https:\/\/github\.com\/BradGroux\/veritas-kanban\/(issues|pull)\/\d+#issuecomment-\d+\b/.test(
        note
      )
    ) {
      throw Error('Missing verification or scope decision for ' + key);
    }
  }
  if (final.size) throw Error('Final sign-off must match the pending requirements');
  return unresolved;
}

// Only the three final release decisions can be recorded outside the frozen checkout.
function verifySignoff({ comment, revision, zip, pkg, readEvidence }) {
  if (
    comment.author_association !== 'OWNER' ||
    comment.issue_url !== 'https://api.github.com/repos/BradGroux/veritas-kanban/issues/1950'
  )
    throw Error('Expected the repository owner’s sign-off on #1950');
  const lines = comment.body.trim().split(/\r?\n/);
  const expected = [
    'VERITAS 7.0 final verification',
    'Commit ' + revision,
    'ZIP ' + zip,
    'PKG ' + pkg,
  ];
  if (lines.length !== 7 || expected.some((value, index) => lines[index] !== value))
    throw Error('Sign-off does not match the exact commit and packages');
  const evidence = new Map();
  const required = ['13', '14', '15'];
  for (const [index, id] of required.entries()) {
    const [line, status, link, ...extra] = lines[4 + index].split(' ');
    if (
      line !== id ||
      status !== 'Verified' ||
      extra.length ||
      !/^https:\/\/github\.com\/BradGroux\/veritas-kanban\/issues\/1950#issuecomment-\d+$/.test(
        link ?? ''
      ) ||
      link === comment.html_url
    )
      throw Error('Missing final verification evidence for #1950 line ' + id);
    const number = link.split('-').at(-1);
    if (!evidence.has(link)) evidence.set(link, readEvidence(number));
    const record = evidence.get(link);
    if (
      record?.html_url !== link ||
      record.issue_url !== comment.issue_url ||
      record.author_association !== 'OWNER' ||
      !record.body?.includes(revision) ||
      !record.body.includes(zip) ||
      !record.body.includes(pkg)
    )
      throw Error('Unverified evidence for #1950 line ' + id);
  }
  return new Set(required);
}

// Keep the initial acceptance ledger immutable. These issues moved to 7.0 after build 11.
export function reviewAdditionalCriteria(source, readIssue) {
  const digest = createHash('sha256').update(source.replaceAll('\r\n', '\n')).digest('hex');
  if (digest !== 'cbeb4bde13233ff1fd971d1ba9c5f787d9fde168b606185eae5b0e3b3a0f1ea7')
    throw Error('Build 12 acceptance inventory changed');
  let pending = 0;
  for (const { issue, criteria } of JSON.parse(source)) {
    if (!readIssue) {
      pending += criteria.length;
      continue;
    }
    const live = readIssue(issue);
    const items = [...live.body.matchAll(/^- \[([ xX])\] (.+)$/gm)];
    if (live.number !== issue || live.milestone?.title !== 'v7.0.0' ||
        items.length !== criteria.length || items.some((item, i) => item[2] !== criteria[i]))
      throw Error('Check the live acceptance criteria for #' + issue);
    pending += items.filter((item) => item[1] === ' ').length;
  }
  return pending;
}
