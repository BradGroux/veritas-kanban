import { adapters, helperChoices } from './assignments.js';
// Shared by the host and the personal board's IndexedDB writer.
export const intervals = {
  hourly: 3600000,
  daily: 86400000,
  weekly: 604800000,
};
export const kinds = {
  task: 'Scheduled work',
  queue: 'Queue monitor',
  report: 'Scheduled report',
  update: 'Project update draft',
  checks: 'Open checklist report',
};
export const reportAudiences = ['Project owners', 'Leadership', 'External readers'];
export const reportWindows = [1, 7, 30];
export const stages = ['To do', 'In progress', 'In review', 'Done'];
const active = (board, p) => !!board.projects[p] && !board.archived?.includes(p);

function available(board, rule) {
  return active(board, rule.project) && (rule.include ?? []).every(id => active(board, id));
}
export function validRule(r) {
  return (
    !!r &&
    typeof r.id === 'string' &&
    /^[a-f0-9-]{36}$/.test(r.id) &&
    typeof r.title === 'string' &&
    r.title.trim().length > 0 &&
    r.title.length <= 120 &&
    Number.isSafeInteger(r.actor) &&
    r.actor >= 0 &&
    Number.isSafeInteger(r.project) &&
    r.project >= 0 &&
    typeof r.kind === 'string' &&
    (r.last === undefined ||
      (Number.isSafeInteger(r.last) && r.last >= 0 && r.last < 8640000000000000)) &&
    Object.hasOwn(kinds, r.kind) &&
    (r.include === undefined || (r.kind === 'update' && Array.isArray(r.include) &&
      new Set(r.include).size === r.include.length &&
      r.include.every(id => Number.isSafeInteger(id) && id >= 0 && id !== r.project))) &&
    (r.kind === 'update'
      ? reportAudiences.includes(r.audience) && reportWindows.includes(r.days)
      : r.audience === undefined && r.days === undefined) &&
    (r.executor === undefined || (r.kind === 'task' && adapters.includes(r.executor))) &&
    typeof r.paused === 'boolean' &&
    validLimits(r) &&
    (r.kind === 'queue'
      ? Number.isInteger(r.stage) &&
        r.stage >= 0 &&
        r.stage <= 2 &&
        Number.isInteger(r.threshold) &&
        r.threshold >= 1 &&
        r.threshold <= 999 &&
        typeof r.triggered === 'boolean'
      : typeof r.frequency === 'string' &&
        Object.hasOwn(intervals, r.frequency) &&
        Number.isSafeInteger(r.next) &&
        r.next >= 0 &&
        r.next < 8640000000000000)
  );
}
// Calendar days use the selected zone. Hours are elapsed time.
function calendar(zone) {
  if (!zone || zone === 'UTC') return { wall: (n) => n, instant: (n) => n };
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  function wall(n) {
    const p = Object.fromEntries(format.formatToParts(n).map((part) => [part.type, part.value]));
    return Date.UTC(
      +p.year,
      +p.month - 1,
      +p.day,
      +p.hour,
      +p.minute,
      +p.second,
      new Date(n).getUTCMilliseconds()
    );
  }
  // Earlier instant at a fold. At a gap, move ahead by the clock change.
  function instant(local) {
    const choices = [-1, 0, 1]
      .map((d) => local + d * intervals.daily)
      .map((n) => local - (wall(n) - n));
    return Math.min(...choices.filter((n) => wall(n) >= local));
  }
  return { wall, instant };
}
export function options(values, now = Date.now()) {
  const zone = values.zone || 'UTC';
  const clock = calendar(zone);
  const next = values.first ? clock.instant(Date.parse(values.first + 'Z')) : now;
  const until = values.end
    ? clock.instant(Date.parse(values.end + 'T00:00Z') + intervals.daily)
    : undefined;
  const budget = values.budget ? Number(values.budget) : undefined;
  return {
    next,
    zone,
    until,
    budget,
    missed: values.missed || 'once',
    overlap: values.overlap || 'allow',
  };
}
function validLimits(r) {
  if (r.zone !== undefined && (typeof r.zone !== 'string' || !r.zone || r.zone.length > 80))
    return false;
  try {
    calendar(r.zone);
  } catch {
    return false;
  }
  return (
    (r.until === undefined ||
      (Number.isSafeInteger(r.until) && r.until > 0 && r.until < 8640000000000000)) &&
    (r.budget === undefined ||
      (Number.isInteger(r.budget) && r.budget >= 0 && r.budget <= 10000)) &&
    (r.anchor === undefined ||
      (Number.isInteger(r.anchor) && r.anchor >= 0 && r.anchor < intervals.daily)) &&
    [undefined, 'skip', 'once'].includes(r.missed) &&
    [undefined, 'skip', 'allow'].includes(r.overlap) &&
    (r.pending === undefined ||
      (Array.isArray(r.pending) &&
        r.pending.length <= 10000 &&
        r.pending.every(Number.isSafeInteger))) &&
    (r.receipt === undefined || validReceipt(r.receipt)) &&
    (r.history === undefined ||
      (Array.isArray(r.history) && r.history.length <= 29 && r.history.every(validReceipt)))
  );
}
function validReceipt(row) {
  return (
    Number.isSafeInteger(row?.due) &&
    row.due >= 0 &&
    row.due < 8640000000000000 &&
    typeof row.result === 'string' &&
    row.result.length <= 160
  );
}
function remember(rule) {
  if (rule.receipt) rule.history = [rule.receipt, ...(rule.history ?? []).slice(0, 28)];
}
function advance(r, now) {
  if (r.next > now) return;
  const step = intervals[r.frequency];
  if (r.anchor === undefined || !r.zone || r.zone === 'UTC' || r.frequency === 'hourly') {
    r.next += (Math.floor((now - r.next) / step) + 1) * step;
    return;
  }
  const { instant, wall } = calendar(r.zone);
  const start = wall(r.next);
  const base = start - (start % intervals.daily) + r.anchor;
  let i = Math.max(1, Math.floor((wall(now) - base) / step));
  do {
    r.next = instant(base + i++ * step);
  } while (r.next <= now);
}
export function upcoming(rule) {
  const copy = { ...rule },
    times = [];
  if (copy.zone) copy.anchor ??= calendar(copy.zone).wall(copy.next) % intervals.daily;
  for (let i = 0; i < Math.min(3, copy.budget ?? 3) && !(copy.next >= copy.until); i++) {
    times.push(
      new Date(copy.next).toLocaleString(undefined, {
        timeZone: copy.zone || 'UTC',
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    );
    advance(copy, copy.next);
  }
  return times;
}
function assignmentLimit(board, rule, routes = []) {
  if (!routes.includes(rule.executor)) return 'Agent unavailable';
  const agent = helperChoices(board, { p: rule.project, type: 0 }, [], routes)
    .find(c => c.agent && c.key === rule.executor);
  return agent ? agent.limits[0] : 'Agent unavailable';
}
export function configure(board, command, actor, now, routes) {
  const rules = (board.recurring ??= []);
  const { action, id } = command;
  if (action === 'add') {
    if (rules.length >= 50) return 'Remove an unused schedule first.';
    const { title, project, kind, stage, threshold, frequency } = command;
    const rule = {
      id: crypto.randomUUID(),
      title: typeof title === 'string' ? title.trim() : '',
      project,
      kind,
      actor,
      ...(kind === 'update' ? { audience: command.audience, days: command.days } : {}),
      ...(command.include !== undefined ? { include: command.include } : {}),
      ...(command.executor !== undefined ? { executor: command.executor } : {}),
      paused: false,
      ...(kind === 'queue'
        ? { stage, threshold, triggered: false }
        : {
            frequency,
            next: command.next ?? now,
            zone: command.zone,
            until: command.until,
            budget: command.budget,
            missed: command.missed,
            overlap: command.overlap,
          }),
    };
    if (!validRule(rule)) return 'Check the name, project and trigger.';
    if (!available(board, rule)) return 'Choose an active project.';;
    if (rule.executor) {
      const limit = assignmentLimit(board, rule, routes);
      if (limit) return limit;
    }
    if (kind !== 'queue') {
      if (rule.next >= rule.until || rule.budget === 0) return 'Check the end date and run limit.';
      if (rule.zone)
        rule.anchor =
          ((calendar(rule.zone).wall(rule.next) % intervals.daily) + intervals.daily) %
          intervals.daily;
    }
    rules.push(rule);
    return;
  }
  const i = rules.findIndex((r) => r.id === id);
  if (i < 0) return 'Recurring work no longer exists.';
  const rule = rules[i];
  if (action === 'remove') rules.splice(i, 1);
  else if (action === 'pause') rule.paused = true;
  else if (action === 'resume') {
    if (!available(board, rule)) return rule.include?.length ? 'Restore all selected projects before resuming.' : 'Restore this project before resuming.';
    if (now >= rule.until || rule.budget === 0)
      return 'This schedule has ended. Add a new schedule.';
    if (rule.executor) {
      const limit = assignmentLimit(board, rule, routes);
      if (limit) return limit;
    }
    const resumed = { ...rule };
    if (rule.kind !== 'queue') advance(resumed, now);
    if (resumed.next >= rule.until) return 'No runs remain before the end date.';
    if (rule.kind !== 'queue') rule.next = resumed.next;
    rule.actor = actor;
    rule.paused = false;
  } else return 'Unknown schedule action.';
}
// Generate from the same pre-run snapshot as the stage totals. No report sends
// itself. An owner can edit the work product and request review like any task.
function reportDraft(rule, tasks, counts, now, scope) {
  const start = now - rule.days * intervals.daily;
  let changed = 0, blocked = 0, recorded = 0, missing = 0;
  let cents = 0n;
  const links = [];
  for (const task of tasks) {
    if (!scope.has(task.p) || task.bin) continue;
    if (Number.isSafeInteger(task.costCents) && task.costCents >= 0) {
      recorded++;
      cents += BigInt(task.costCents);
    } else missing++;
    const activity = task.events?.some(event => {
      const at = Date.parse(event[2]);
      return at > start && at <= now;
    });
    const stopped = task.s !== 3 && !!task.block;
    if (activity) changed++;
    if (stopped) blocked++;
    if (links.length < 20 && (activity || stopped || task.s === 2))
      links.push({v:1, kind:'related', target:task.id});
  }
  const asOf = new Date(now).toISOString();
  const lines = [
    rule.audience + ' · As of ' + asOf,
    ...(scope.size > 1 ? ['Combined totals for ' + scope.size + ' projects'] : []),
    stages.map((stage, i) => stage + ' ' + counts[i]).join(' · '),
    'Tasks with activity since ' + new Date(start).toISOString() + ' · ' + changed,
    'Blocked now · ' + blocked,
    'Decisions needed · ' + counts[2] + ' awaiting review',
    recorded
      ? 'Recorded task costs to date · USD ' + (cents / 100n) + '.' +
        String(cents % 100n).padStart(2, '0') + ' · Tasks with unknown costs · ' + missing
      : 'Costs unknown',
  ];
  return {
    owner: rule.actor,
    desc: 'Check the figures and describe the decisions you need before sharing. Up to 20 related tasks are linked for internal review. Nothing has been sent.',
    output: lines.join('\n'),
    links,
  };
}

function checklistReport(tasks, project) {
  let open = 0,
    affected = 0;
  const examples = [];
  for (const task of tasks) {
    if (task.p !== project || task.bin || task.s === 3) continue;
    const count = (task.checks ?? []).reduce((sum, check) => sum + Number(!check[1]), 0);
    if (!count) continue;
    open += count;
    affected++;
    if (examples.length < 8) examples.push('VK-' + task.id + ' (' + count + ')');
  }
  return open
    ? 'Open items · ' +
        open +
        ' · Tasks · ' +
        affected +
        ' · ' +
        examples.join(', ') +
        (affected > examples.length ? ' and ' + (affected - examples.length) + ' more' : '')
    : 'No open checklist items';
}

function pauseInactive(board, accounts, now) {
  let changed = false;
  for (const rule of board.recurring || []) {
    if (
      !rule.paused &&
      (!available(board, rule) ||
        (rule.executor && accounts[rule.actor]?.role !== 'owner') ||
        !['owner', 'admin'].includes(accounts[rule.actor]?.role))
    ) {
      rule.paused = true;
      remember(rule);
      rule.receipt = { due: now, result: 'Paused because the project or access changed' };
      changed = true;
    }
  }
  return changed;
}
// One run per missed window, even if the host was asleep for a week.
// A queue alert rearms only after a sample below its threshold.
export function runDue(board, accounts, now, routes, owner = -1) {
  if (!board?.recurring?.length) return false;
  let changed = pauseInactive(board, accounts, now);
  const at = new Date(now).toISOString();
  const snapshot = board.tasks.slice();
  let nextId = snapshot.reduce((max, t) => Math.max(max, t.id), 0);
  for (const r of board.recurring) {
    if (r.paused || (r.kind !== 'queue' && r.next > now)) continue;
    const counts = [0, 0, 0, 0];
    const scope = new Set([r.project, ...(r.include ?? [])]);
    for (const t of snapshot) if (scope.has(t.p) && !t.bin) counts[t.s]++;
    const createsTask = r.kind === 'task' || r.kind === 'update';
    if (r.kind === 'queue') {
      const above = counts[r.stage] >= r.threshold;
      if (above === r.triggered) continue;
      changed = true;
      r.triggered = above;
      if (!above) continue;
      remember(r);
      r.receipt = { due: now, result: stages[r.stage] + ' · ' + counts[r.stage] + ' waiting' };
    } else {
      changed = true;
      remember(r);
      const due = r.next;
      if (now >= r.until || r.budget === 0) {
        r.paused = true;
        r.receipt = { due, result: 'Schedule ended' };
        continue;
      }
      advance(r, now);
      if (r.next >= r.until) r.paused = true;
      if (r.missed === 'skip' && now - due >= 60000) {
        r.receipt = { due, result: 'Skipped because the run was at least a minute late' };
        continue;
      }
      if (r.executor) {
        const limit = assignmentLimit(board, r, routes);
        if (limit) {
          r.receipt = { due, result: 'Skipped · ' + limit };
          continue;
        }
      }
      if (createsTask && r.overlap === 'skip') {
        const pending = new Set(r.pending);
        r.pending = snapshot
          .filter((t) => pending.has(t.id) && !t.bin && t.s !== 3)
          .map((t) => t.id);
        if (r.pending.length) {
          r.receipt = { due, result: 'Skipped while the previous task is open' };
          continue;
        }
        r.pending.push(nextId + 1);
      }
      if (r.budget !== undefined && --r.budget === 0) r.paused = true;
      r.receipt = {
        due,
        result: r.executor
          ? 'Assigned VK-' + (nextId + 1) + ' to ' + r.executor + ' · Start manually'
          : createsTask ? 'Created task ' + (nextId + 1) : 'Posted report',
      };
    }
    if (createsTask) {
      board.tasks.unshift({
        id: ++nextId,
        title: r.title,
        p: r.project,
        s: 0,
        type: 0,
        owner,
        ...(r.executor ? { executor: r.executor } : {}),
        reviewer: -1,
        minutes: 0,
        date: '',
        bin: '',
        checks: [],
        desc: '',
        output: '',
        ...(r.kind === 'update' ? reportDraft(r, snapshot, counts, now, scope) : {}),
        events: [[r.actor, 'Created by schedule · ' + r.title, at, 'activity']],
      });
    } else {
      const details =
        r.kind === 'queue'
          ? stages[r.stage] + ' · ' + counts[r.stage] + ' waiting'
          : r.kind === 'checks'
            ? checklistReport(snapshot, r.project)
            : stages.map((s, i) => s + ' ' + counts[i]).join(' · ');
      if (r.kind === 'checks') r.receipt.result = details.split(' · ').slice(0, 4).join(' · ');
      board.messages.push([
        r.actor,
        kinds[r.kind] + ' · ' + r.title + ' · ' + details,
        at,
        r.project + 1,
      ]);
    }
    changed = true;
    r.last = now;
  }
  return changed;
}
