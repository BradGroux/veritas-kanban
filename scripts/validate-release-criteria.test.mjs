import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { caseRows, reviewCriteria } from './release-criteria.mjs';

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
import report, { replayCases } from './replay-release-cases.mjs';

test('large case ledgers retain quoted names without raising the issue import limit', () => {
  const ledger = 'Case,file,line,name,result,revision\r\n' +
    '1,file,7,"one, two",Passed,revision\r\n'.repeat(501);
  assert.equal(caseRows(ledger)[501][3], 'one, two');
  assert.throws(() => csv(ledger), /500 issues/);
  assert.throws(() => caseRows(ledger + '1,file,7,extra,name,Passed,revision'), /columns/);
});

test('the reporter requires exactly one successful execution per indexed test', async () => {
  const events = replayCases()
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
  const old = caseRows(cases).slice(1);
  const changes = csv(readFileSync(new URL('../docs/v7/replay-changes.csv', import.meta.url), 'utf8')).slice(1);
  const added = changes.filter(row => !row[2]).length;
  assert.equal(events.length, old.length + added);
  const stale = events.map((e, i) => old[i] ? { ...e, data: { ...e.data, line: Number(old[i][2]) } } : e);
  if (changes.length > added) await assert.rejects(replay(stale), /Incomplete/);
  if (added) await assert.rejects(replay(events.slice(0, old.length)), /Incomplete/);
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
  const stack =
    'Error: private value\n    at TestContext.<anonymous> (/private/location/test/inbox.test.js:45:9)';
  const output = [];
  await assert.rejects(async () => {
    for await (const line of report([
      {
        type: 'test:fail',
        data: { name: 'failure', details: { error: { cause: { stack } } } },
      },
    ]))
      output.push(line);
  }, /Incomplete/);
  assert.ok(output.includes('  at inbox.test.js:45:9\n'));
  assert.doesNotMatch(output.join(''), /private value|private\/location/);
});

test('only checked release decisions with owner evidence for both frozen packages can pass', () => {
  const revision = 'a'.repeat(40),
    zip = 'b'.repeat(64),
    pkg = 'c'.repeat(64);
  const owner = {
    author_association: 'OWNER',
    issue_url: 'https://api.github.com/repos/BradGroux/veritas-kanban/issues/1950',
  };
  const prefix = 'https://github.com/BradGroux/veritas-kanban/issues/1950#issuecomment-';
  const requirements = ['13', '14', '15'];
  const checked = [];
  for (const [issue, line, criterion] of csv(rows)) {
    if (issue === '1950' && requirements.includes(line))
      checked[Number(line) - 1] = '- [x] ' + criterion;
  }
  const comment = {
    ...owner,
    html_url: prefix + '20',
    body: [
      'VERITAS 7.0 final verification',
      'Commit ' + revision,
      'ZIP ' + zip,
      'PKG ' + pkg,
      ...requirements.map((id) => id + ' Verified ' + prefix + id),
    ].join('\n'),
  };
  const evidence = (id) => ({
    ...owner,
    html_url: prefix + id,
    body: [revision, zip, pkg].join('\n'),
  });
  const acceptance = {
    revision,
    zip,
    pkg,
    comment,
    issue: { body: checked.join('\n') },
    readEvidence: evidence,
  };
  const verify = (changes) => reviewCriteria(rows, cases, { ...acceptance, ...changes });
  assert.equal(reviewCriteria(rows, cases), 3);
  assert.equal(verify({}), 0);
  for (const change of [
    { revision: 'd'.repeat(40) },
    { zip: pkg },
    { pkg: zip },
    { comment: { ...comment, author_association: 'MEMBER' } },
    { comment: { ...comment, issue_url: 'another issue' } },
    { readEvidence: () => null },
    { readEvidence: () => evidence('13') },
    ...[{ body: revision }, { issue_url: 'wrong' }, { author_association: 'NONE' }].map(
      (overrides) => ({ readEvidence: (id) => ({ ...evidence(id), ...overrides }) })
    ),
    ...['13 Verified', '14 Verified', '15 Verified'].flatMap((value) => [
      { comment: { ...comment, body: comment.body.replace(value, '13 Pending') } },
      {
        comment: {
          ...comment,
          body: comment.body
            .split('\n')
            .filter((row) => !row.startsWith(value))
            .join('\n'),
        },
      },
    ]),
    { comment: { ...comment, body: comment.body.replace('14 Verified', '13 Verified') } },
    { comment: { ...comment, body: comment.body.replace(prefix + '13', comment.html_url) } },
    { issue: { body: acceptance.issue.body.replace('[x]', '[ ]') } },
    { issue: { body: acceptance.issue.body.replace('[x]', '[x] altered') } },
  ])
    assert.throws(() => verify(change));
});

test('Build 12 requires every added checkbox on the original milestone', async () => {
  const { reviewAdditionalCriteria } = await import('./release-criteria.mjs');
  const source = readFileSync(new URL('../docs/v7/build-12-criteria.json', import.meta.url), 'utf8');
  const reports = new Map(JSON.parse(source).map(({ issue, criteria }) => [issue, {
    number: issue, milestone: { title: 'v7.0.0' }, body: criteria.map(s => '- [x] ' + s).join('\r\n')
  }]));
  const check = () => reviewAdditionalCriteria(source, id => reports.get(id));
  assert.equal(reviewAdditionalCriteria(source), 57);
  assert.throws(() => reviewAdditionalCriteria(source.slice(1)), /inventory/);
  assert.equal(check(), 0);
  const report = reports.get(2381);
  report.body = report.body.replace('[x]', '[ ]');
  assert.equal(check(), 1);
  report.body += '\n- [x] inserted';
  assert.throws(check, /2381/);
});

import { reviewWorkstreams } from './workstream-criteria.mjs';
const streams = readFileSync(new URL('../docs/v7/workstream-criteria.json', import.meta.url), 'utf8');
test('7.0 workstreams retain all checks and dependencies and require live completion', () => {
  const milestone = { title: 'v7.0.0' };
  const body = checks => checks.map(text => '- [x] ' + text).join('\n');
  const list = nodes => ({ nodes, totalCount: nodes.length });
  const repository = Object.fromEntries(JSON.parse(streams).map(group => ['p' + group.issue, {
    number: group.issue, milestone, body: body(group.checklist),
    subIssues: list(group.children.map(c => ({
      number: c.issue, milestone, body: body(c.criteria),
      blockedBy: list(c.blockers.map(number => ({
        number, state: 'CLOSED', repository: { nameWithOwner: 'BradGroux/veritas-kanban' }
      })))
    })))
  }]));
  assert.equal(reviewWorkstreams(streams), 331 + 66 + 200);
  assert.throws(() => reviewWorkstreams(streams.replace('2391', '2392')), /inventory/);
  assert.equal(reviewWorkstreams(streams, repository), 0);
  const v75 = repository.p2391.subIssues.nodes.find(c => c.number === 2447);
  const v64 = v75.blockedBy.nodes.find(b => b.number === 2441);
  v64.state = 'OPEN';
  repository.p2449.body = repository.p2449.body.replace('[x]', '[ ]');
  repository.p2465.subIssues.nodes[0].body = repository.p2465.subIssues.nodes[0].body.replace('[x]', '[ ]');
  assert.equal(reviewWorkstreams(streams, repository), 3);
  v64.number = 2440;
  assert.throws(() => reviewWorkstreams(streams, repository), /dependencies/);
  v64.number = 2441;
  v75.body += ' changed';
  assert.throws(() => reviewWorkstreams(streams, repository), /checklist/);
  repository.p2391.subIssues.nodes.pop();
  assert.throws(() => reviewWorkstreams(streams, repository), /Incomplete/);
});
