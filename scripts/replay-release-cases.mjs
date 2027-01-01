// Node test reporter. Run from standalone/ after the backlog is complete.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { caseRows } from './release-criteria.mjs';
import { csv } from '../standalone/public/imports.js';

export function replayCases() {
  const read = file => readFileSync(new URL('../docs/v7/' + file, import.meta.url), 'utf8');
  const [, ...history] = caseRows(read('release-cases.csv'));
  const cases = new Map(history.map(row => [row[0], row.slice(0, 4)]));
  if (cases.size !== history.length) throw Error('Duplicate case ID');
  const [header, ...changes] = csv(read('replay-changes.csv'));
  if (header?.[0] !== 'Case') throw Error('Missing replay change header');
  const seen = new Set();
  for (const row of changes) {
    const [id, file, previous, line, name] = row;
    const old = cases.get(id);
    if (row.length !== 5 || seen.has(id) || !/^[1-9]\d*$/.test(id) || !file || !name || !/^[1-9]\d*$/.test(line) ||
        (old ? old[1] !== file || old[2] !== previous || old[3] !== name : previous !== ''))
      throw Error('Invalid replay change for case ' + id);
    seen.add(id);
    cases.set(id, [id, file, line, name]);
  }
  return [...cases.values()];
}

export default async function* report(events) {
  const cases = replayCases();
  const expected = new Map(
    cases.map(([id, file, line, name]) => [JSON.stringify([file, Number(line), name]), id])
  );
  if (!cases.length || expected.size !== cases.length)
    throw Error('Empty or duplicate test inventory');
  let errors = 0;
  for await (const { type, data } of events) {
    if (!['test:pass', 'test:fail'].includes(type)) continue;
    const key = JSON.stringify([basename(data.file || ''), data.line, data.name]);
    const id = expected.get(key);
    if (!expected.delete(key) || type !== 'test:pass' || data.skip || data.todo) {
      errors++;
      // The final rejection can close a second reporter before it flushes.
      // Keep source locations without copying assertion values into the ledger.
      const error = data.details?.error;
      const stack = error?.cause?.stack ?? error?.stack ?? '';
      for (const frame of stack.matchAll(/(?:^|[/\\])([\w.-]+\.test\.js:\d+:\d+)\)?$/gm))
        yield '  at ' + frame[1] + '\n';
      yield 'Failed, skipped or unexpected case ' + key + '\n';
    } else {
      yield 'Passed ' + id + ' ' + data.name + '\n';
    }
  }
  for (const key of expected.keys()) yield 'Missing case ' + key + '\n';
  if (errors || expected.size) throw Error('Incomplete 7.0 acceptance test replay');
  yield (
    cases.length + ' cases matched and passed. Review the individual requirements separately.\n'
  );
}
