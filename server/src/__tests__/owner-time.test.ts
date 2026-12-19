import { it, expect } from 'vitest';
import type { TimeEntry } from '@veritas-kanban/shared';
import { ownerTime } from '../services/metrics/owner-time.js';
const task = (assigneeId: string, entries: TimeEntry[]) => ({
  assignment: { assigneeId, workspaceCreatedAt: '', workspaceId: 'local' },
  timeTracking: { entries, totalSeconds: 0, isRunning: true, activeEntryId: 'live' },
});
it('clips the repeated hour, unions concurrent timers, and counts booked amounts only in logged time', () => {
  const startTime = '2026-11-01T01:00:00-04:00';
  const endTime = '2026-11-01T01:00:00-05:00';
  const now = Date.parse(endTime) + 1800000;
  const event = { id: '1', startTime, endTime };
  const report = ownerTime(
    [
      task('Sam', [
        event,
        event,
        { id: 'missing', startTime },
        { id: 'manual', startTime: endTime, endTime, duration: 600, manual: true },
      ]),
      task('Sam', [{ id: 'live', startTime }]),
      task('Jay', [event]),
      {},
    ],
    Date.parse(startTime) + 1800000,
    now,
    now
  );
  expect(report).toMatchObject({
    active: 1,
    skipped: 1,
    loggedMs: 6000000,
    wallMs: 3600000,
    owners: [
      { id: 'Sam', loggedMs: 4200000, wallMs: 3600000 },
      { id: 'Jay', loggedMs: 1800000 },
    ],
  });
});
it('respects exclusive boundaries through the spring clock change', () => {
  const startTime = '2026-03-08T01:30:00-05:00',
    endTime = '2026-03-08T03:30:00-04:00';
  const end = Date.parse(endTime);
  const tasks = [task('Lee', [{ id: 't', startTime, endTime }])];
  expect(ownerTime(tasks, null, end, end).wallMs).toBe(3600000);
  expect(ownerTime(tasks, end, end + 1000, end + 1000).owners).toEqual([]);
});
