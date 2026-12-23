import { createHash } from 'node:crypto';
import { csv } from '../standalone/public/imports.js';

// Issue, body line and requirement in the order frozen at 0f6ee783.
// The five zero-line records are deliberately separate from the 364 checkboxes.
const baseline = 'd1d30d06e4ee9a68e1cc28be57f63d0c822765646c9274b6ca8068d44c776439';
const pending = new Set(['Open', 'Mismatch', 'Partial', 'Supported']);

export function reviewCriteria(worksheet, results) {
  const [header, ...rows] = csv(worksheet);
  const [caseHeader, ...cases] = csv(results);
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
  let unresolved = 0;
  for (const [issue, line, , state, linked, note] of rows) {
    const key = '#' + issue + ' line ' + line;
    if (
      !note?.trim() ||
      !linked ||
      (linked !== '-' && linked.split(' ').some((id) => !ids.has(id)))
    ) {
      throw Error('Missing evidence reference or review note for ' + key);
    }
    if (pending.has(state)) unresolved++;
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
  return unresolved;
}
