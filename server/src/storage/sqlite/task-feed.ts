import type { DatabaseSync } from 'node:sqlite';
import { AppError, ValidationError } from '../../middleware/error-handler.js';

// A position is public metadata. Access is always resolved from the request.
export function taskFeed(db: DatabaseSync, cursor: string, limit: number, hidden: string[]) {
  const epoch = db.prepare("SELECT created_at FROM workspaces WHERE id='local'").get()?.created_at;
  if (!epoch) throw new AppError(503, 'Workspace unavailable');
  const scope = 'v1.local.' + Buffer.from(String(epoch)).toString('base64url') + '.';
  const high = Number(
    db.prepare("SELECT seq FROM sqlite_sequence WHERE name='task_changes'").get()?.seq ?? 0
  );
  const expired = () =>
    new AppError(
      410,
      'Reconcile active tasks and restart from a fresh position.',
      'CURSOR_EXPIRED'
    );
  if (cursor !== 'start' && cursor !== 'latest' && !cursor.startsWith(scope)) throw expired();
  const after =
    cursor === 'start' ? 0 : cursor === 'latest' ? high : Number(cursor.slice(scope.length));
  if (
    !Number.isSafeInteger(after) ||
    after < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new ValidationError('Invalid change page');
  if (after > high || high - after > 10000) throw expired();
  const rows = db
    .prepare(
      `
 SELECT c.sequence,c.task_id,c.revision,c.operation,c.changed_at,
 CASE WHEN c.actor LIKE 'user:%' THEN 'user' WHEN c.actor LIKE 'agent:%' THEN 'agent' ELSE 'other' END AS actor
 FROM task_changes c JOIN tasks t ON t.id=c.task_id AND t.workspace_id=c.workspace_id
 WHERE c.workspace_id='local' AND c.sequence>? AND t.storage_state='active' AND t.deleted_at IS NULL
 AND (t.project IS NULL OR t.project NOT IN (SELECT value FROM json_each(?)))
 ORDER BY c.sequence LIMIT ?`
    )
    .all(after, JSON.stringify(hidden), limit + 1);
  const events = rows.slice(0, limit).map((row) => ({
    sequence: Number(row.sequence),
    taskId: String(row.task_id),
    revision: Number(row.revision),
    operation: String(row.operation),
    changedAt: String(row.changed_at),
    actor: String(row.actor),
  }));
  const hasMore = rows.length > limit;
  const next = hasMore ? events[events.length - 1].sequence : high;
  return { version: 1, workspaceId: 'local', events, hasMore, nextCursor: scope + next };
}
