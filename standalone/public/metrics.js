// Project only the journal fields needed by Reports. Ignore archived and backlog tasks.
export function reportHistory(board, rows) {
  const ids = new Set(
    (board?.tasks || [])
      .filter((t) => !t.bin && !board.archived?.includes(t.p))
      .map((t) => t.id),
  );
  const out = [];
  for (const row of rows) {
    if (!ids.has(row.task)) continue;
    const delta =
      typeof row.delta === "string" ? JSON.parse(row.delta) : row.delta;
    const done = !row.created && delta.s?.[1] === 3;
    const start = delta.started?.[0];
    if (!done && !Number.isSafeInteger(start)) continue;
    out.push({ task: row.task, at: row.at, done, start: start ?? null });
  }
  return out;
}
export function localDate(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}
function midnight(label) {
  const d = new Date(label + "T00:00:00");
  if (!Number.isFinite(+d) || localDate(d) !== label)
    throw Error("Choose valid dates.");
  return d;
}
export function period(first, last) {
  const date = midnight(first),
    end = midnight(last),
    days = [];
  if (date > end) throw Error("Start must be on or before end.");
  while (date <= end) {
    if (days.length === 366) throw Error("Choose up to 366 days.");
    const from = +date,
      label = localDate(date);
    date.setDate(date.getDate() + 1);
    // A midnight DST jump can normalize the start to 01:00. Reset each day
    // so that hour is never carried into the next calendar date.
    date.setHours(0, 0, 0, 0);
    days.push({ from, to: +date, label });
  }
  return days;
}
function union(intervals) {
  let until = -Infinity,
    ms = 0;
  for (const [a, b] of intervals.sort((x, y) => x[0] - y[0])) {
    ms += Math.max(0, b - Math.max(a, until));
    until = Math.max(b, until);
  }
  return ms;
}
export function metrics(tasks, events, days, now) {
  const index = new Map(tasks.map((t) => [t.id, t]));
  const finished = new Map(),
    timers = [],
    recorded = new Map();
  for (const e of events) {
    const t = index.get(e.task);
    if (!t) continue;
    if (e.done && t.s === 3) finished.set(t.id, e.at);
    if (e.start != null && e.start > 0 && e.start < e.at) {
      timers.push({ t, start: e.start, end: e.at });
      recorded.set(
        t.id,
        (recorded.get(t.id) || 0) +
          Math.max(1, Math.round((e.at - e.start) / 60000)),
      );
    }
  }
  for (const t of tasks)
    if (t.started > 0 && t.started < now)
      timers.push({ t, start: t.started, end: now });
  const rows = days.map(({ label, from, to }) => {
    const done = tasks.filter(
      (t) => finished.get(t.id) >= from && finished.get(t.id) < to,
    );
    const owners = new Map(),
      timed = new Set(),
      all = [];
    for (const { t, start, end } of timers) {
      const a = Math.max(from, start),
        b = Math.min(to, end, now);
      if (b <= a) continue;
      timed.add(t);
      if (!owners.has(t.owner)) owners.set(t.owner, []);
      owners.get(t.owner).push([a, b]);
      all.push([a, b]);
    }
    const byOwner = [...owners].map(([owner, ranges]) => ({
      owner,
      ms: union(ranges),
    }));
    return {
      label,
      done,
      timed: [...timed],
      byOwner,
      logged: byOwner.reduce((sum, x) => sum + x.ms, 0),
      elapsed: union(all),
    };
  });
  return {
    rows,
    open: tasks.filter((t) => t.s !== 3),
    blocked: tasks.filter((t) => t.s !== 3 && t.block),
    checks: tasks.filter((t) => t.checks.some(([, v]) => !v)),
    missing: tasks.filter((t) => t.s === 3 && !finished.has(t.id)),
    undated: tasks.filter((t) => t.minutes > (recorded.get(t.id) || 0)),
  };
}

// The reporting journal has no ledger of charges. Never infer zero from an empty amount.
export function projectUpdate(result, tasks, days, asOf) {
  const updated = tasks.filter(t => t.events?.some(event => {
    const at = Date.parse(event[2]);
    return at >= days[0].from && at < days.at(-1).to && at <= asOf;
  }));
  return {
    asOf, first:days[0].label, last:days.at(-1).label,
    open:result.open.length, undated:result.missing.length,
    groups:[
      ['Finished in this period', result.rows.flatMap(r=>r.done)],
      ['Activity in this period', updated],
      ['Blocked now', result.blocked],
      ['Waiting for review', result.open.filter(t=>t.s===2)],
    ].map(([label,items])=>({label,items:items.map(t=>({id:t.id,title:t.title}))})),
  };
}
