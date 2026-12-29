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

test('checklist report counts the full active project and keeps private text out', () => {
  const board = { projects: ['Launch', 'Other'], tasks: [], messages: [] };
  const people = [{ role: 'owner' }];
  for (let i = 1; i <= 14; i++)
    board.tasks.push({
      id: i,
      p: i === 11 ? 1 : 0,
      title: 'Private title',
      s: i === 12 ? 3 : 0,
      bin: i === 13 ? 'archive' : i === 14 ? 'backlog' : '',
      checks: [
        ['Private note', false],
        ['Ready', true],
        ['Second', false],
      ],
    });
  const add = {
    action: 'add',
    project: 0,
    kind: 'checks',
    title: 'Morning check',
    frequency: 'daily',
    budget: 2,
  };
  assert.equal(configure(board, add, 0, 1), undefined);
  const [rule] = board.recurring;
  assert.ok(runDue(board, people, 1));
  assert.ok(!runDue(board, people, 1));
  assert.equal(rule.receipt.result, 'Open items · 20 · Tasks · 10');
  assert.equal(board.messages.length, 1);
  assert.match(board.messages[0][1], /VK-8 \(2\) and 2 more/);
  assert.doesNotMatch(board.messages[0][1], /Private|Second|VK-11/);
  board.tasks = [];
  runDue(board, people, rule.next);
  assert.equal(rule.receipt.result, 'No open checklist items');
  assert.ok(rule.paused);
  assert.equal(rule.budget, 0);
});
test('failed resume leaves the previous actor and due date intact', () => {
  const { rule, board } = setup('2026-10-31T01:30', { end: '2026-10-31' });
  rule.paused = true;
  const before = structuredClone(rule);
  assert.match(configure(board, { action: 'resume', id: rule.id }, 1, rule.next + 1), /No runs/);
  assert.deepEqual(rule, before);
});
test('recent results survive restart with skipped occurrences and permission stops', () => {
  const { board, rule, tick } = setup('2026-01-01T10:00', { overlap: 'skip' });
  assert(tick(rule.next));
  for (let i = 0; i < 35; i++) {
    const due = rule.next;
    assert(tick(due));
    assert(!tick(due));
  }
  assert(tick(rule.next, 'viewer'));
  const [copy] = JSON.parse(JSON.stringify(board.recurring));
  assert.equal(copy.history.length, 29);
  assert.match(copy.receipt.result, /Paused/);
  assert(
    copy.history.every(
      (row, i) => /Skipped/.test(row.result) && (!i || row.due < copy.history[i - 1].due)
    )
  );
  assert(validRule(copy));
  assert(!validRule({ ...copy, history: [...copy.history, copy.receipt] }));
  assert(!validRule({ ...copy, history: [{ due: 9e15, result: 'Bad date' }] }));
  assert.equal(board.tasks.length, 1);
});

test('scheduled agent assignments respect access, limits, same-tick work and missed runs', () => {
  const board = { projects: ['Trial'], tasks: [], messages: [] };
  const rule = { action: 'add', project: 0, title: 'Check costs', kind: 'task',
    frequency: 'daily', executor: 'Veritas', budget: 2 };
  const routes = ['Veritas'];
  const owner = [{ role: 'owner' }];
  assert.match(configure(board, rule, 0, 10), /unavailable/);
  assert.match(configure(board, { ...rule, kind: 'report' }, 0, 10, routes), /Check/);
  assert.equal(configure(board, rule, 0, 10, routes), undefined);
  assert.equal(configure(board, rule, 0, 10, routes), undefined);
  const [a, b] = board.recurring;
  const profile = { key: 'Veritas', project: 0, types: [0], maxOpen: 1, budgetHold: true };
  board.helperProfiles = [profile];
  runDue(board, owner, a.next, routes);
  assert.match(a.receipt.result, /Budget/);
  profile.budgetHold = false;
  runDue(board, owner, a.next);
  assert.match(a.receipt.result, /unavailable/);
  const late = a.next + 3 * intervals.daily;
  assert(runDue(board, owner, late, routes));
  assert(!runDue(board, owner, late, routes));
  assert.equal(board.tasks.length, 1);
  assert.equal(board.tasks[0].executor, 'Veritas');
  assert.match(a.receipt.result, /Start manually/);
  assert.match(b.receipt.result, /workload/);
  assert.equal(b.budget, 2);
  assert.equal(a.budget, 1);
  runDue(board, [{role:'admin'}], a.next, routes);
  assert(a.paused && b.paused);
  assert.match(configure(board, { action:'resume', id:b.id }, 0, late), /unavailable/);
});

test('report drafts preserve scope across missed runs, overlap and lost access',()=>{
  const now=Date.parse('2026-06-12T10:00:00Z');
  const make=(id,s,p=0)=>({id,s,p,block:id===1?'Private reason':'',title:'Internal',events:[[0,'Private note',new Date(now).toISOString()]]});
  const {board,rule,tick}=setup('2026-06-06T05:00',{kind:'update'});
  Object.assign(rule,{kind:'update',audience:'External readers',days:7,overlap:'skip'});
  for(const days of [1,7,30])assert.ok(validRule({...rule,days}));
  assert.ok(!validRule({...rule,days:0}));
  assert.ok(!validRule({...rule,audience:'Someone else'}));
  board.tasks=[make(1,1), make(2,2), make(3,3), make(4,2,1), {...make(5,0),bin:'archive'}];
  board.tasks[2].events[0][2]=new Date(now-intervals.weekly).toISOString();
  assert.ok(tick(now));
  assert.equal(tick(now),false);
  const draft=board.tasks[0];
  assert.equal(draft.owner,0);
  assert.deepEqual(draft.links.map(e=>e.target),[1,2]);
  assert.match(draft.output,/External readers · As of 2026-06-12/);
  assert.match(draft.output,/Tasks with activity since .* · 2/);
  assert.match(draft.output,/Blocked now · 1/);
  assert.match(draft.output,/Decisions needed · 1 awaiting review/);
  assert.match(draft.output,/Costs unknown/);
  assert.doesNotMatch(draft.output,/Private|Internal|VK-/);
  assert.ok(tick(rule.next));
  assert.match(rule.receipt.result,/Skipped/);
  assert.ok(tick(rule.next,'viewer'));
  assert.ok(rule.paused);
  assert.equal(board.tasks.length,6);
  assert.deepEqual(board.messages,[]);
});

test('combined report scopes counts and links and pauses on loss of a source project', () => {
  const {board,rule,tick}=setup('2026-06-06T05:00');
  board.projects.push('Launch','Other');
  Object.assign(rule,{kind:'update',audience:'Leadership',days:7,include:[1]});
  for (const include of [[0],[1,1],[-1],['1'],null]) assert.equal(validRule({...rule,include}),false);
  assert.ok(validRule(rule));
  board.tasks=[0,1,2].map(p=>({p,id:p+1,s:2,events:[],costCents:[105,0,900][p]}));
  board.tasks.push({id:4,p:1,s:0,events:[]});
  const before = board.tasks.length;
  assert.ok(tick(rule.next));
  const report = board.tasks[0];
  assert.equal(report.p,0);
  assert.match(report.output,/Combined totals for 2 projects/);
  assert.match(report.output,/2 awaiting review/);
  assert.match(report.output,/USD 1.05 · Tasks with unknown costs · 1/);
  assert.deepEqual(report.links.map(link=>link.target),[1,2]);
  board.archived=[1];
  assert.ok(tick(rule.next));
  assert.equal(rule.paused,true);
  assert.equal(board.tasks.length,before+1);
  assert.match(configure(board,{action:'resume',id:rule.id},0,rule.next),/Restore/);
});
