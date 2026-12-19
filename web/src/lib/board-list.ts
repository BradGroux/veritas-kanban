import type { BoardTask, Task } from '@veritas-kanban/shared';

export const columns = {
  id: 'ID',
  title: 'Title',
  stage: 'Stage',
  owner: 'Owner',
  checks: 'Checks',
};
export const orders = { board: 'Board order', blocked: 'Blocked first', due: 'Due soon' };
export const sortLabels = { ...columns, ...orders };
export type ListSort = { field: keyof typeof sortLabels; descending: boolean };
export type BoardItem = Task & { boardSummary?: BoardTask['boardSummary'] };
export function checks(task: BoardItem) {
  const summary = task.boardSummary;
  if (summary)
    return {
      complete: summary.verificationChecked + summary.subtaskCompleted,
      total: summary.verificationTotal + summary.subtaskTotal,
    };
  const steps = task.verificationSteps ?? [];
  const subtasks = task.subtasks ?? [];
  return {
    complete:
      steps.filter((step) => step.checked).length +
      subtasks.filter((step) => step.completed).length,
    total: steps.length + subtasks.length,
  };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sortBoardList(
  tasks: BoardItem[],
  sort: ListSort,
  stages: readonly string[],
  hasBlocker: (task: BoardItem) => boolean = () => false
) {
  if (sort.field === 'board') return [...tasks];
  if (sort.field === 'blocked' || sort.field === 'due') {
    const byDate = sort.field === 'due';
    const decorated = tasks.map((task) => {
      const active = task.status !== 'done' && task.status !== 'cancelled';
      const due = active && task.dueDate ? task.dueDate : null;
      const blocked = !byDate && active && (task.status === 'blocked' || hasBlocker(task));
      return { task, due, blocked };
    });
    decorated.sort((a, b) => {
      if (byDate && (!a.due || !b.due) && a.due !== b.due) return a.due ? -1 : 1;
      const diff = byDate
        ? (a.due ?? '').localeCompare(b.due ?? '')
        : Number(b.blocked) - Number(a.blocked);
      return (
        (sort.descending ? -diff : diff) ||
        collator.compare(a.task.id, b.task.id) ||
        a.task.id.localeCompare(b.task.id)
      );
    });
    return decorated.map((row) => row.task);
  }
  const field = sort.field;
  // Decorate once so a large list never scans a checklist on every comparison.
  const rows = tasks.map((task) => {
    switch (field) {
      case 'checks': {
        const { complete, total } = checks(task);
        return { task, value: total ? complete / total : -1 };
      }
      case 'owner':
        return { task, value: task.boardSummary?.assigneeName ?? '' };
      case 'stage':
        return { task, value: stages.indexOf(task.status) };
      default:
        return { task, value: task[field] };
    }
  });
  rows.sort((a, b) => {
    const delta =
      typeof a.value === 'number' && typeof b.value === 'number'
        ? a.value - b.value
        : collator.compare(String(a.value), String(b.value));
    return sort.descending ? -delta : delta;
  });
  return rows.map((row) => row.task);
}
