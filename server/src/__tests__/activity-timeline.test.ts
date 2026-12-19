import { it, expect } from 'vitest';
import { timeline } from '../services/activity-timeline.js';
import type { Activity } from '../services/activity-service.js';
it('pages equal timestamps once and drops revoked or hidden task history before filtering', () => {
  const events: Activity[] = Array.from({ length: 32 }, (_, i) => ({
    id: String(i),
    timestamp: '2026-01-01T01:00:00Z',
    type: 'task_updated',
    taskTitle: 'private old title',
    taskId: 'a',
    actor: i === 0 ? 'user:sam' : i === 1 ? 'agent:private-name' : 'system:internal',
  }));
  events.push(events[0], { ...events[0], taskId: 'hidden', id: 'other' });
  const names = new Map([['a', 'Current title']]);
  const list = (actor?: string, before?: string) =>
    timeline(events, [], names, () => 'Sam', actor, before);
  const first = list();
  expect(first.items).toHaveLength(30);
  events.reverse();
  const rest = list(undefined, first.next!);
  expect(new Set([...first.items, ...rest.items].map((e) => e.id)).size).toBe(32);
  expect(list('Human').items[0].actor.name).toBe('Sam');
  expect(list('Agent').items).toHaveLength(1);
  expect(list('System').items).toHaveLength(30);
  expect(JSON.stringify(first)).not.toMatch(/private|internal|hidden/);
  names.clear();
  expect(list().items).toEqual([]);
  expect(list().actors).toEqual([]);
  expect(list(undefined, first.next!).reset).toBe(true);
});
