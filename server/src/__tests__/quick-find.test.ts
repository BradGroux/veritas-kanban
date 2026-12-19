import { test, expect } from 'vitest';
import type { Task } from '@veritas-kanban/shared';
import { findActiveTasks } from '../services/quick-find.js';
test('matches visible labels and current work without matching stale blockers', () => {
  const task = {
    id: 'case-11',
    title: 'Review brochure',
    description: 'Draft',
    type: 'copy',
    project: 'camp',
    lessonTags: ['spring'],
    status: 'blocked',
    blockedReason: { category: 'other', note: 'missing translation' },
    verificationSteps: [{ description: 'Ask for signoff', checked: false }],
    comments: [{ text: 'Alice sent notes' }],
  } as Task;
  const find = (q: string, overrides: Partial<Task> = {}) =>
    findActiveTasks(
      [{ ...task, ...overrides }],
      q,
      new Map([['camp', 'Customer outreach']]),
      new Map([['copy', 'Editorial']])
    );
  expect(find('notes spring customer case-11 editorial draft')).toHaveLength(1);
  expect(find('translation missing')[0].step).toBe('missing translation');
  expect(find('translation', { status: 'todo' })).toHaveLength(0);
  expect(find('signoff', { status: 'todo' })).toHaveLength(1);
  expect(find('signoff', { status: 'done' })).toHaveLength(0);
  expect(find('brochure', { project: 'hidden' })).toHaveLength(0);
  expect(find('brochure', { deletedAt: new Date().toISOString() })).toHaveLength(0);
});
