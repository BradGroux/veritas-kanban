import { expect, it } from 'vitest';
import { toBoardTask } from '@veritas-kanban/shared';
import { createMockTask } from './test-utils';
import { sortBoardList, sortLabels, type ListSort } from '@/lib/board-list';
import { boardProgress } from '@/lib/board-progress';

function row(id: string, title: string, status: string, name: string, checked: boolean) {
  const task = toBoardTask(
    createMockTask({
      id,
      title,
      status,
      verificationSteps: [{ id: 'check', description: 'Confirm launch', checked }],
    })
  );
  task.boardSummary.assigneeName = name;
  return task;
}

it.each(Object.keys(sortLabels) as ListSort['field'][])(
  'sorts %s both ways with stable ties',
  (field) => {
    const a = row('VK-2', 'Alpha', 'todo', 'Ada', false);
    const b = row('VK-10', 'Bravo', 'blocked', 'Zed', true);
    const c = { ...a };
    const tasks = [a, b, c];
    const sort = (descending: boolean) =>
      sortBoardList(tasks, { field, descending }, ['todo', 'blocked']);
    expect(sort(false)).toEqual([a, c, b]);
    expect(sort(true)).toEqual([b, a, c]);
    expect(sort(true)[1]).toBe(a);
    expect(tasks[1]).toBe(b);
  }
);

it('keeps dates and owner independent from approval and check state', () => {
  const task = row('VK-133', 'Launch', 'blocked', 'Alex', false);
  task.blockedReason = { category: 'waiting-on-feedback', note: 'Awaiting approval' };
  task.dueDate = '2026-08-02';
  expect(boardProgress(task, 'Feature')).toBe('Awaiting approval');
  task.status = 'in-progress';
  expect(boardProgress(task, 'Feature')).toBe('Confirm launch');
  expect(task.dueDate).toBe('2026-08-02');
  expect(task.boardSummary.assigneeName).toBe('Alex');
  expect(task.boardSummary.verificationTotal).toBe(1);
});
