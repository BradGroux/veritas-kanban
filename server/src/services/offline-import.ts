import {
  type Task,
  type IssueRow,
  type ImportOrigin,
  type ImportReport,
  type ImportLine,
  issueError,
  issueKey,
} from '@veritas-kanban/shared';
import { stripHtml } from '../utils/sanitize.js';

export interface IssueImport {
  origin: ImportOrigin;
  project: string;
  rows: IssueRow[];
  batch: string;
}
export function planImport(input: IssueImport, tasks: Task[]): ImportReport {
  const known = new Set<string>();
  for (const task of tasks) if (task.importedIssue) known.add(issueKey(task.importedIssue));
  const { origin, project, batch } = input;
  const rows = input.rows.map((item): ImportLine => {
    const row = {
      ...item,
      title: stripHtml(item.title).replace(/\s+/g, ' ').trim(),
      externalId: item.externalId.trim(),
    };
    const error = issueError(origin, row);
    if (error) return { ...row, result: 'invalid', error };
    const key = issueKey({ ...row, origin, project });
    if (known.has(key)) return { ...row, result: 'duplicate' };
    known.add(key);
    return { ...row, result: 'ready' };
  });
  return { origin, project, batch, rows };
}

export function unchangedImport(task: Task, batch: string, actor: string) {
  return (
    task.importedIssue?.batch === batch &&
    task.importedIssue.actor === actor &&
    task.revision === 1 &&
    task.created === task.updated &&
    !task.attempt &&
    !task.attachments?.length &&
    !task.comments?.length
  );
}
