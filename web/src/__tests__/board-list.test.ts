import { expect, it } from 'vitest';
import { toBoardTask } from '@veritas-kanban/shared';
import { createMockTask } from './test-utils';
import { sortBoardList, columns, type ListSort } from '@/lib/board-list';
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

it.each(Object.keys(columns) as ListSort['field'][])(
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
it('keeps dated active work ahead of missing and closed deadlines and resolves ties by ID', () => {
  const dated = (id: string, dueDate?: string, status = 'todo') => ({
    ...row(id, id, status, '', false),
    dueDate,
  });
  const tasks = [
    dated('8', '2040-02-03'),
    dated('5', '2020-02-03'),
    dated('2', '2000-01-01', 'done'),
    dated('1'),
    dated('4', '2020-02-03'),
    dated('3', '2000-01-01', 'cancelled'),
  ];
  const sort = (descending: boolean) =>
    sortBoardList(tasks, { field: 'due', descending }, []).map((t) => t.id);
  expect(sort(false)).toEqual(['4', '5', '8', '1', '2', '3']);
  expect(sort(true)).toEqual(['8', '4', '5', '1', '2', '3']);
  expect(sortBoardList(tasks, { field: 'board', descending: false }, []).map((t) => t.id)).toEqual([
    '8',
    '5',
    '2',
    '1',
    '4',
    '3',
  ]);
});
it('reorders when a dependency outside the filtered rows clears', () => {
  const tasks = [row('2', 'B', 'todo', '', false), row('1', 'A', 'todo', '', false)];
  let pending = true;
  const sorted = () =>
    sortBoardList(
      tasks,
      { field: 'blocked', descending: false },
      [],
      (t) => pending && t.id === '2'
    );
  expect(sorted()[0].id).toBe('2');
  pending = false;
  expect(sorted()[0].id).toBe('1');
});
