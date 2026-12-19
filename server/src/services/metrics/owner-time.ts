import type { Task } from '@veritas-kanban/shared';

type Interval = [number, number];
function covered(intervals: Interval[]) {
  let end = -Infinity,
    total = 0;
  for (const [start, stop] of intervals.sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, stop - Math.max(start, end));
    end = Math.max(end, stop);
  }
  return total;
}

export function ownerTime(
  tasks: Pick<Task, 'assignment' | 'timeTracking'>[],
  from: number | null,
  to: number,
  now: number
) {
  const groups = new Map<string | undefined, { intervals: Interval[]; manual: number }>();
  let active = 0,
    skipped = 0;
  const start = from ?? -Infinity;
  const stop = Math.min(now, to);
  for (const task of tasks) {
    const tracking = task.timeTracking;
    if (!tracking) continue;
    const seen = new Set<string>();
    const owner = task.assignment?.assigneeId;
    const group = groups.get(owner) ?? { intervals: [], manual: 0 };
    for (const e of tracking.entries ?? []) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const a = Date.parse(e.startTime);
      if (!Number.isFinite(a)) {
        skipped++;
        continue;
      }
      if (a >= stop) continue;
      // The manual editor stores the booking time as both endpoints.
      if (e.manual && (!e.endTime || Date.parse(e.endTime) === a)) {
        if (a < start) continue;
        if (!e.duration || !Number.isFinite(e.duration) || e.duration <= 0) {
          skipped++;
          continue;
        }
        group.manual += e.duration * 1000;
        groups.set(owner, group);
        continue;
      }
      const running = !e.endTime && tracking.isRunning && tracking.activeEntryId === e.id;
      const b = running ? now : Date.parse(e.endTime ?? '');
      if (!Number.isFinite(b) || b <= a) {
        skipped++;
        continue;
      }
      const left = Math.max(a, start),
        right = Math.min(b, stop);
      if (left >= right) continue;
      if (running && now <= to) active++;
      group.intervals.push([left, right]);
      groups.set(owner, group);
    }
  }
  const owners = Array.from(groups, ([id, g]) => {
    const wallMs = covered(g.intervals);
    return { id, wallMs, loggedMs: wallMs + g.manual };
  });
  return {
    from: from === null ? null : new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    active,
    skipped,
    owners,
    wallMs: covered([...groups.values()].flatMap((g) => g.intervals)),
    loggedMs: owners.reduce((sum, o) => sum + o.loggedMs, 0),
  };
}
