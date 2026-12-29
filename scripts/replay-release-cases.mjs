// Node test reporter. Run from standalone/ against the revision in the worksheet.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { caseRows } from './release-criteria.mjs';

export default async function* report(events) {
  const [, ...cases] = caseRows(
    readFileSync(new URL('../docs/v7/release-cases.csv', import.meta.url), 'utf8')
  );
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
