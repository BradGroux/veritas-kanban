import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { reviewCriteria } from './release-criteria.mjs';

const read = (name) =>
  readFileSync(new URL('../docs/v7/release-' + name + '.csv', import.meta.url), 'utf8');
const rows = read('criteria');
const cases = read('cases');

test('7.0 acceptance rejects omitted, altered and duplicated requirements', () => {
  assert.ok(Number.isInteger(reviewCriteria(rows, cases)));
  const [header, first, ...rest] = rows.split('\n');
  for (const changed of [rest, [first, first, ...rest], [first.replace('2196', '2195'), ...rest]]) {
    assert.throws(() => reviewCriteria([header, ...changed].join('\n'), cases), /inventory/);
  }
});

test('7.0 acceptance rejects missing case IDs and failed results', () => {
  assert.throws(() => reviewCriteria(rows, cases.split('\n')[0]), /evidence/);
  assert.throws(() => reviewCriteria(rows, cases.replace(',Passed,', ',Failed,')), /unsuccessful/);
});

test('7.0 acceptance rejects unsupported status changes and moving checks past release', () => {
  const [header, first, ...rest] = rows.split('\n');
  for (const state of ['Verified', 'Rescoped', 'After publication', '']) {
    const changed = first.split(',').slice(0, 3).join(',') + ',' + state + ',-,Unchecked';
    assert.throws(
      () => reviewCriteria([header, changed, ...rest].join('\n'), cases),
      /verification/
    );
  }
});

import { csv } from '../standalone/public/imports.js';
import report from './replay-release-cases.mjs';

test('the reporter requires exactly one successful execution per indexed test', async () => {
  const events = csv(cases)
    .slice(1)
    .map(([, file, line, name]) => ({
      type: 'test:pass',
      data: { file, line: Number(line), name },
    }));
  const replay = async (input) => {
    const output = [];
    for await (const line of report(input)) output.push(line);
    return output.at(-1);
  };
  assert.match(await replay(events), /cases matched and passed/);
  const [first, ...rest] = events;
  for (const invalid of [
    rest,
    [...events, first],
    [{ ...first, type: 'test:fail' }, ...rest],
    [{ ...first, data: { ...first.data, skip: true } }, ...rest],
    [{ ...first, data: { ...first.data, todo: true } }, ...rest],
    [{ ...first, data: { ...first.data, name: 'another case' } }, ...rest],
  ])
    await assert.rejects(replay(invalid), /Incomplete/);
});

test('failed cases retain local source locations without assertion values', async () => {
  const stack = 'Error: private value\n    at TestContext.<anonymous> (/private/location/test/inbox.test.js:45:9)';
  const output = [];
  await assert.rejects(async () => {
    for await (const line of report([{
      type: 'test:fail',
      data: { name: 'failure', details: { error: { cause: { stack } } } },
    }])) output.push(line);
  }, /Incomplete/);
  assert.ok(output.includes('  at inbox.test.js:45:9\n'));
  assert.doesNotMatch(output.join(''), /private value|private\/location/);
});
