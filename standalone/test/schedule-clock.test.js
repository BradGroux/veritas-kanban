import test from 'node:test';
import assert from 'node:assert/strict';
import {
  configure,
  options,
  runDue,
  upcoming,
  validRule,
  intervals,
} from '../public/recurrence.js';

function setup(first, values = {}) {
  const board = { tasks: [], projects: ['Trial'], messages: [] };
  const args = {
    kind: 'task',
    title: 'Review',
    action: 'add',
    project: 0,
    frequency: 'daily',
    ...options({ first, zone: 'America/Chicago', ...values }),
  };
  assert.equal(configure(board, args, 0, 0), undefined);
  const [rule] = board.recurring;
  return { board, rule, tick: (now, role = 'owner') => runDue(board, [{ role }], now) };
}
test('Chicago spring gap shifts one run then returns to the original hour', () => {
  const { rule, tick } = setup('2026-03-07T02:30');
  assert.equal(upcoming(rule).length, 3);
  for (const iso of ['2026-03-07T08:30Z', '2026-03-08T08:30Z', '2026-03-09T07:30Z']) {
    assert.equal(rule.next, Date.parse(iso));
    assert(tick(rule.next));
    assert(!tick(Date.parse(iso)));
  }
});
test('Fall overlap uses only the earlier instant and the last day is inclusive', () => {
  const { rule, tick, board } = setup('2026-10-31T01:30', { end: '2026-11-01' });
  assert.equal(upcoming(rule).length, 2);
  tick(rule.next);
  assert.equal(rule.next, Date.parse('2026-11-01T06:30Z'));
  tick(rule.next);
  assert(!tick(Date.parse('2026-11-01T07:30Z')));
  assert.equal(board.tasks.length, 2);
  assert(rule.paused);
  assert.match(configure(board, { id: rule.id, action: 'resume' }, 0, rule.last), /No runs/);
});
test('Outages and unfinished work do not consume skipped runs or cause a backlog', () => {
  const { rule, tick, board } = setup('2026-01-01T10:00', {
    missed: 'skip',
    overlap: 'skip',
    budget: '2',
  });
  const late = rule.next + intervals.daily * 300;
  assert(tick(late));
  assert(!tick(late));
  assert.match(rule.receipt.result, /late/);
  assert.equal(board.tasks.length, 0);
  tick(rule.next);
  tick(rule.next);
  assert.match(rule.receipt.result, /previous task/);
  assert.equal(rule.budget, 1);
  board.tasks[0].s = 3;
  tick(rule.next);
  assert(rule.paused);
  assert.equal(rule.budget, 0);
  assert(validRule(rule));
  assert.equal(board.tasks.length, 2);
  assert(!tick(rule.next));
});
test('Recheck access and reject invalid time zones and limits', () => {
  const { rule, tick, board } = setup('2026-01-01T09:00');
  assert(tick(rule.next, 'member'));
  assert(rule.paused);
  assert.equal(board.tasks.length, 0);
  for (const patch of [
    { zone: 'Missing/Place' },
    { missed: 'repeat' },
    { budget: -1 },
    { overlap: 'queue' },
  ])
    assert(!validRule({ ...rule, ...patch }));
});
