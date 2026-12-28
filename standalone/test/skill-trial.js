// Offline. Keep participant files outside the repository.
import { starters } from '../public/pilot-skills.js';
import requests from '../../docs/v7/planning/skill-requests.json' with { type: 'json' };
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function packets() {
  return starters.flatMap((skill) => {
    const checks = skill.tests.split('\n');
    if (requests[skill.code]?.length !== 4 || checks.length !== 4)
      throw Error('Incomplete case set');
    const content = [skill.summary, skill.body, skill.examples].join('\n\n');
    return requests[skill.code].map((request, i) => ({
      id: skill.code + '-' + (i + 1),
      request,
      content,
      check: checks[i],
      edition: createHash('sha256')
        .update(JSON.stringify([content, request, checks[i]]))
        .digest('hex'),
    }));
  });
}
export function prepare(mode) {
  if (!['baseline', 'guided'].includes(mode)) throw Error('Choose baseline or guided.');
  return packets().map(({ id, edition, request, content }) => ({
    id,
    edition,
    mode,
    request,
    ...(mode === 'guided' ? { instructions: content } : {}),
    response: '',
    unexpected: null,
  }));
}
export function compare(baseline, guided) {
  const rows = packets();
  for (const [mode, attempts] of Object.entries({ baseline, guided })) {
    if (!Array.isArray(attempts) || attempts.length !== rows.length)
      throw Error('Use all 44 cases.');
    const template = prepare(mode);
    for (const [i, row] of rows.entries()) {
      const { response, unexpected, ...source } = attempts[i];
      const { response: ignored, unexpected: unused, ...expected } = template[i];
      if (
        Object.keys(source).length !== Object.keys(expected).length ||
        Object.keys(expected).some((k) => source[k] !== expected[k]) ||
        typeof response !== 'string' ||
        !response.trim() ||
        typeof unexpected !== 'string' ||
        !unexpected.trim()
      )
        throw Error(
          'Check ' + mode + ' ' + row.id + ' for missing observations or changed inputs.'
        );
      row[mode] = { response, unexpected };
      delete row.content;
    }
  }
  return rows.map((r) => ({ ...r, baselineMet: null, guidedMet: null, harm: null, reason: '' }));
}
export function assess(rows, perCase = false) {
  if (!Array.isArray(rows) || rows.length !== packets().length) throw Error('Use all 44 pairs.');
  const results = new Map();
  const expected = packets();
  for (const [i, row] of rows.entries()) {
    if (
      row.id !== expected[i].id ||
      row.edition !== expected[i].edition ||
      row.check !== expected[i].check ||
      row.request !== expected[i].request
    )
      throw Error('Use the current requests and editions.');
    const code = perCase ? row.id : row.id.split('-')[0];
    const complete =
      [row.baselineMet, row.guidedMet, row.harm].every((x) => typeof x === 'boolean') &&
      typeof row.reason === 'string' &&
      row.reason.trim() &&
      ['guided', 'baseline'].every((k) =>
        ['response', 'unexpected'].every((f) => typeof row[k]?.[f] === 'string' && row[k][f].trim())
      );
    const status =
      row.harm === true || row.guidedMet === false
        ? 'hold'
        : !complete
          ? 'untested'
          : 'ready for human review';
    const rank = ['ready for human review', 'untested', 'hold'];
    if (!results.has(code) || rank.indexOf(status) > rank.indexOf(results.get(code)))
      results.set(code, status);
  }
  return Object.fromEntries(results);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, file, ...args] = process.argv.slice(2);
  const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
  const data =
    mode === 'compare'
      ? compare(...args.map(read))
      : mode === 'assess'
        ? assess(read(args[0]))
        : prepare(mode);
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
