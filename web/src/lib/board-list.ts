import type { BoardTask, Task } from '@veritas-kanban/shared';

export const sortLabels = {
  id: 'ID',
  title: 'Title',
  stage: 'Stage',
  owner: 'Owner',
  checks: 'Checks',
};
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

export function sortBoardList(tasks: BoardItem[], sort: ListSort, stages: readonly string[]) {
  // Decorate once so a large list never scans a checklist on every comparison.
  const rows = tasks.map((task) => {
    switch (sort.field) {
      case 'checks': {
        const { complete, total } = checks(task);
        return { task, value: total ? complete / total : -1 };
      }
      case 'owner':
        return { task, value: task.boardSummary?.assigneeName ?? '' };
      case 'stage':
        return { task, value: stages.indexOf(task.status) };
      default:
        return { task, value: task[sort.field] };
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
