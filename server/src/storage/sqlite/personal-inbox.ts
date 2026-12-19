import type { DatabaseSync } from 'node:sqlite';
import { isEligibleTaskPerson, type Task } from '@veritas-kanban/shared';
import { ForbiddenError, ValidationError } from '../../middleware/error-handler.js';

const active = `FROM workspace_memberships m JOIN users u ON u.id=m.user_id
JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id='local' AND m.user_id=?
AND m.status='active' AND m.disabled_at IS NULL AND u.disabled_at IS NULL
AND m.role<>'agent' AND w.archived_at IS NULL`;

// Called within the revision transaction. Never copy comment text or task content.
export function routeInbox(
  db: DatabaseSync,
  sequence: number | bigint,
  task: Task,
  previous: Task | null,
  actor: string,
  mentions: string[]
) {
  const assignment = task.assignment,
    prior = previous?.assignment;
  if (!assignment && !prior && !mentions.length) return;
  const epoch = db.prepare("SELECT created_at FROM workspaces WHERE id='local'").get()?.created_at;
  const local =
    assignment?.workspaceId === 'local' && assignment.workspaceCreatedAt === epoch
      ? assignment
      : null;
  const recipients = new Map<string, 'comment' | 'review' | 'handoff' | 'mention'>();
  const comment = (task.comments?.length ?? 0) > (previous?.comments?.length ?? 0);
  if (comment) {
    for (const id of local?.watcherIds ?? []) recipients.set(id, 'comment');
    if (local?.assigneeId) recipients.set(local.assigneeId, 'comment');
    if (local?.reviewerId) recipients.set(local.reviewerId, 'comment');
  }
  if (local?.assigneeId && local.assigneeId !== prior?.assigneeId)
    recipients.set(local.assigneeId, 'handoff');
  if (
    local?.reviewerId &&
    (local.reviewerId !== prior?.reviewerId || (previous?.review?.human && !task.review?.human))
  )
    recipients.set(local.reviewerId, 'review');
  if (comment) for (const id of mentions) recipients.set(id, 'mention');
  if (!recipients.size) return;
  const membership = db.prepare('SELECT m.role ' + active);
  const insert = db.prepare(
    "INSERT INTO personal_inbox(workspace_id,user_id,sequence,kind) VALUES('local',?,?,?)"
  );
  for (const [id, kind] of recipients) {
    const member = membership.get(id);
    if (
      !member ||
      !isEligibleTaskPerson(
        String(member.role),
        kind === 'review' ? 'reviewer' : kind === 'handoff' ? 'assignee' : 'watcher'
      )
    ) {
      if (kind === 'mention')
        throw new ValidationError('A mentioned member is unavailable. Refresh the people list.');
      continue;
    }
    if (actor.slice(actor.indexOf(':') + 1) === id) continue;
    insert.run(id, sequence, kind);
  }
}

export function inboxPage(db: DatabaseSync, userId: string, hidden: string[]) {
  if (!db.prepare('SELECT 1 ' + active).get(userId))
    throw new ForbiddenError('Workspace access required');
  return db
    .prepare(
      `
 SELECT c.sequence,c.task_id AS taskId,c.changed_at AS changedAt,i.kind
 FROM personal_inbox i JOIN task_changes c ON i.sequence=c.sequence AND i.workspace_id=c.workspace_id
 JOIN tasks t ON c.task_id=t.id AND t.workspace_id=i.workspace_id
 WHERE i.workspace_id='local' AND i.user_id=? AND t.storage_state='active' AND t.deleted_at IS NULL
 AND (t.project IS NULL OR t.project NOT IN (SELECT value FROM json_each(?)))
 AND (i.kind='mention' OR (
 json_extract(t.task_json,'$.assignment.workspaceId')='local'
 AND json_extract(t.task_json,'$.assignment.workspaceCreatedAt')=(SELECT created_at FROM workspaces WHERE id='local')
 AND CASE i.kind
 WHEN 'review' THEN json_extract(t.task_json,'$.assignment.reviewerId')=i.user_id
 WHEN 'handoff' THEN json_extract(t.task_json,'$.assignment.assigneeId')=i.user_id
 ELSE json_extract(t.task_json,'$.assignment.reviewerId')=i.user_id
 OR json_extract(t.task_json,'$.assignment.assigneeId')=i.user_id
 OR i.user_id IN (SELECT value FROM json_each(t.task_json,'$.assignment.watcherIds')) END
 ))
 ORDER BY c.sequence DESC LIMIT 100`
    )
    .all(userId, JSON.stringify(hidden));
}
