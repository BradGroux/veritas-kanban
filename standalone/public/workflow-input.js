import { visibleTask } from './links.js';

// Project the current board record, never a webhook body or an agent transcript.
export function workflowInput(board, trigger, task, project) {
  if (!visibleTask(board, task) || task.p !== project || task.bin ||
      !['agent','webhook','task'].includes(trigger)) return;
  const notice = task.agentNotices?.at(-1);
  if (trigger === 'agent' && (!notice || notice.project !== project ||
      !['completed','failed'].includes(notice.status))) return;
  const units = (task.checks ?? []).filter(check => !check[1]).length;
  const ready = trigger === 'agent' ? notice.status === 'completed' : task.s === 2;
  return {title:task.title, units, ready};
}
