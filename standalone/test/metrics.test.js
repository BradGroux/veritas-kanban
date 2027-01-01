import test from "node:test";
import assert from "node:assert/strict";
import { period, metrics, reportHistory } from "../public/metrics.js";
process.env.TZ = "America/Los_Angeles";
const hour = 3600000;
const task = (id, owner = 0) => ({
  id,
  p: 0,
  s: 1,
  owner,
  bin: "",
  checks: [],
});
test("Inclusive local report dates follow both Pacific DST changes", () => {
  for (const [date, length] of [
    ["2026-03-08", 23],
    ["2026-11-01", 25],
  ]) {
    const days = period(date, date);
    const { from, to } = days[0];
    assert.equal(to - from, length * hour);
    const {
      rows: [r],
    } = metrics(
      [task(1)],
      [{ task: 1, start: from - hour, at: to + hour }],
      days,
      to,
    );
    assert.equal(r.elapsed, length * hour);
    assert.equal(r.logged, length * hour);
  }
  assert.throws(() => period("2026-02-30", "2026-03-01"));
  assert.throws(() => period("2026-01-01", "2025-12-31"));
});
test("Same-owner overlap, distinct owners, missing dates and running timers", () => {
  const days = period("2026-03-07", "2026-03-09");
  const { from, to } = days[1];
  const tasks = [
    task(1),
    task(2),
    { ...task(3, 1), started: from + hour },
    { ...task(4), minutes: 25, s: 3 },
  ];
  const events = [
    { task: 1, start: from, at: from + 2 * hour },
    { task: 2, start: from + hour, at: from + 3 * hour },
  ];
  const result = metrics(tasks, events, days, from + 4 * hour);
  assert.deepEqual(
    result.rows.map((r) => [r.elapsed / hour, r.logged / hour]),
    [
      [0, 0],
      [4, 6],
      [0, 0],
    ],
  );
  assert.deepEqual(
    result.rows[1].byOwner.map((x) => x.ms / hour),
    [3, 3],
  );
  assert.deepEqual(result.missing, result.undated);
  assert.equal(result.missing.length, 1);
  assert.equal(result.open.length, 3);
  assert.equal(result.rows[1].timed.length, 3);
});
test("Latest completion uses local midnight, omits missing dates and filters archived work", () => {
  const days = period("2026-06-01", "2026-06-03");
  const tasks = [1, 2, 3, 4].map((id) => ({ ...task(id), s: 3 }));
  tasks[3].bin = "archive";
  const rows = [1, 2, 3, 4, 1].map((id, i) => ({
    task: id,
    at: days[1].from + [-1, 0, 1, 2, 3][i],
    created: id === 3,
    delta: { s: [1, 3], desc: ["a", "b"] },
  }));
  const events = reportHistory({ tasks }, rows);
  assert.equal(events.length, 3);
  assert.ok(!JSON.stringify(events).includes("desc"));
  assert.deepEqual(
    metrics(tasks.slice(0, 3), events, days, Date.now()).rows.map(
      (r) => r.done.length,
    ),
    [0, 2, 0],
  );
});

test("A skipped midnight cannot shift later report days or drop the final date", (t) => {
  const original = process.env.TZ;
  t.after(() => {
    process.env.TZ = original;
  });
  process.env.TZ = "America/Santiago";
  const days = period("2026-09-05", "2026-09-08");
  assert.deepEqual(
    days.map(({ from, to }) => (to - from) / hour),
    [24, 23, 24, 24],
  );
  const boundary = Date.parse("2026-09-07T00:00:00-03:00");
  assert.equal(days[1].to, boundary);
  const work = [{ ...task(1), s: 3 }];
  const events = [
    { task: 1, start: boundary - hour, at: boundary + hour, done: true },
  ];
  const { rows } = metrics(work, events, days, days[3].to);
  assert.deepEqual(
    rows.map((r) => [r.done.length, r.logged / hour, r.elapsed / hour]),
    [
      [0, 0, 0],
      [0, 1, 1],
      [1, 1, 1],
      [0, 0, 0],
    ],
  );
  assert.deepEqual(period("2026-09-06", "2026-09-06"), [days[1]]);
});

import {projectUpdate as report,metrics as summarize,period as dateRange} from '../public/metrics.js';
test('project update excludes reopened completions, tracks reviewed work and dates',()=>{
 const days=dateRange('2026-06-01','2026-06-02'),now=days[1].from+500;
 const tasks=[3,1,2,3].map((s,i)=>({id:i,title:'Work '+i,s,checks:[],events:[[0,'Updated',new Date(now).toISOString()]],block:i===1?'Blocked':''}));
 const events=[0,1,0].map((task,i)=>({task,at:now-5+i,done:true}));
 const summary=report(summarize(tasks,events,days,now),tasks,days,now);
 assert.equal(summary.open,2);
 assert.equal(summary.undated,1);
 assert.deepEqual(summary.groups.map(g=>g.items.map(t=>t.id)),[[0],[0,1,2,3],[1],[2]]);
});
