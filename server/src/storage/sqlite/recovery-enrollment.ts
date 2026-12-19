import type { DatabaseSync } from 'node:sqlite';

// A stopped backup is required for enrollment. Preserve unresolved evidence
// in the review copy rather than dispatching it under a different operator.
export function checkRecoveryEnrollment(db: DatabaseSync): string[] {
  const blockers: string[] = [];
  if (
    !db
      .prepare(
        `SELECT 1 FROM users u JOIN workspace_memberships m ON u.id=m.user_id
    JOIN workspaces w ON w.id=m.workspace_id
    WHERE u.id='local-user' AND u.disabled_at IS NULL AND w.id='local' AND w.archived_at IS NULL
    AND m.role='owner' AND m.status='active' AND m.disabled_at IS NULL`
      )
      .get()
  )
    blockers.push('no active installation owner');
  const checks = [
    ['admission_queue', "state IN ('queued','leased','requeued')"],
    ['admission_reservations', "state='active'"],
    ['run_approvals', "status='pending'"],
    ['run_supervisors', "state NOT IN ('completed','cancelled','failed','interrupted')"],
    ['workflow_runs', "status NOT IN ('completed','failed','cancelled')"],
    ['durable_goals', "state IN ('active','awaiting-approval')"],
    ['reflection_extraction_jobs', "state IN ('queued','leased')"],
    [
      'tasks',
      `json_extract(task_json,'$.attempt.status') IN ('running','pending','queued')
      OR json_extract(task_json,'$.attempt.runRetry.state') IN ('scheduled','launching')`,
    ],
  ] as const;
  for (const [table, condition] of checks) {
    if (db.prepare(`SELECT 1 FROM ${table} WHERE ${condition} LIMIT 1`).get()) blockers.push(table);
  }
  return blockers;
}

// Only called in a new, unpublished directory after all grants have been
// disabled. The normal local setup transaction creates the sole new membership.
export function prepareRecoveryEnrollment(db: DatabaseSync): void {
  db.exec(`
    DELETE FROM workspace_memberships WHERE workspace_id='local' AND user_id='local-user';
    UPDATE users SET display_name='Local User',email=NULL,handle=NULL,avatar_url=NULL,
      last_seen_at=NULL,disabled_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE id='local-user';
    DELETE FROM tool_server_discoveries;
    DELETE FROM tool_server_definitions;
  `);
}
