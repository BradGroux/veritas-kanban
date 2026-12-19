import { routeInbox, inboxPage } from './personal-inbox.js';
import { taskFeed } from './task-feed.js';
import type {
  Attachment,
  Deliverable,
  Task,
  TaskRevisionPage,
  TaskRevisionEntry,
} from '@veritas-kanban/shared';
import { readTaskChanges, taskChanges } from '../task-change.js';
import { ConflictError, NotFoundError } from '../../middleware/error-handler.js';
import type { TaskRepository } from '../interfaces.js';
import type { SqliteDatabase } from './database.js';

export type TaskStorageState = 'active' | 'archived' | 'backlog';

interface TaskRow {
  task_json: string;
}

export interface SqliteTaskPageQuery {
  offset: number;
  limit: number;
  statuses?: string[];
  priorities?: string[];
  types?: string[];
  project?: string;
  agent?: string;
}

export interface SqliteTaskPage {
  tasks: Task[];
  total: number;
  lastModified: string | undefined;
  pendingBoardMoves: Task[];
}

const ACTIVE_TASKS = "workspace_id = 'local' AND storage_state = 'active' AND deleted_at IS NULL";
const TASK_ORDER = 'updated_at DESC, rowid ASC';
const TASK_TIMESTAMP = "COALESCE(NULLIF(updated_at, ''), created_at)";

export class SqliteTaskRepository implements TaskRepository {
  constructor(private readonly database: SqliteDatabase) {}

  async findAll(): Promise<Task[]> {
    return this.listByState('active');
  }

  findActivePage(query: SqliteTaskPageQuery): SqliteTaskPage {
    const conditions = [ACTIVE_TASKS];
    const values: string[] = [];
    for (const [column, options] of [
      ['status', query.statuses],
      ['priority', query.priorities],
      ['type', query.types],
    ] as const) {
      if (!options?.length) continue;
      conditions.push(`${column} IN (${options.map(() => '?').join(', ')})`);
      values.push(...options);
    }
    if (query.project) {
      conditions.push('project = ?');
      values.push(query.project);
    }
    if (query.agent) {
      conditions.push("json_extract(task_json, '$.agent') = ?");
      values.push(query.agent);
    }
    const where = conditions.join(' AND ');
    const db = this.database.getConnection();

    return this.transaction(() => {
      const metadata = db
        .prepare(
          `SELECT COUNT(*) AS total,
                  MAX(${TASK_TIMESTAMP}) AS newest,
                  MIN(COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', ${TASK_TIMESTAMP}) = ${TASK_TIMESTAMP}, 0))
                    AS canonical
           FROM tasks WHERE ${where}`
        )
        .get(...values) as { total: number; newest: string | null; canonical: number | null };

      let lastModified = metadata.newest ?? undefined;
      if (metadata.canonical === 0) {
        // Preserve Date comparison semantics for imported noncanonical timestamps.
        const timestamps = db
          .prepare(
            `SELECT ${TASK_TIMESTAMP} AS stamp FROM tasks WHERE ${where} ORDER BY ${TASK_ORDER}`
          )
          .iterate(...values) as Iterable<{ stamp: string }>;
        lastModified = undefined;
        for (const { stamp } of timestamps) {
          if (lastModified !== undefined && new Date(lastModified) > new Date(stamp)) continue;
          lastModified = stamp;
        }
      }

      const rows =
        query.offset < metadata.total
          ? (db
              .prepare(
                `SELECT task_json FROM tasks WHERE ${where} ORDER BY ${TASK_ORDER} LIMIT ? OFFSET ?`
              )
              .all(...values, query.limit, query.offset) as unknown as TaskRow[])
          : [];
      // A list read also repairs unfinished receipts outside the requested slice.
      const pendingRows = db
        .prepare(
          `SELECT id, task_json FROM tasks WHERE ${ACTIVE_TASKS}
           AND json_type(task_json, '$.lastBoardMove') = 'object'
           AND COALESCE(json_extract(task_json, '$.lastBoardMove.auditCompletedAt'), '') = ''
           ORDER BY ${TASK_ORDER}`
        )
        .all() as unknown as (TaskRow & { id: string })[];
      const tasks = rows.map((row) => this.parseTask(row));
      const tasksById = new Map(tasks.map((task) => [task.id, task]));
      const pendingBoardMoves = pendingRows.map(
        (row) => tasksById.get(row.id) ?? this.parseTask(row)
      );
      return { tasks, total: metadata.total, lastModified, pendingBoardMoves };
    }, 'DEFERRED');
  }

  async findById(id: string): Promise<Task | null> {
    return this.findByState(id, 'active');
  }

  async create(task: Task): Promise<Task> {
    this.save(task, 'active');
    return task;
  }

  async update(id: string, updates: Partial<Task>): Promise<Task> {
    const existing = await this.findById(id);
    if (!existing) {
      throw new Error(`Task not found: ${id}`);
    }

    const updated = {
      ...existing,
      ...updates,
      updated: updates.updated ?? new Date().toISOString(),
    };
    this.save(updated, 'active');
    return updated;
  }

  async delete(id: string): Promise<void> {
    const deleted = await this.deleteActive(id);
    if (!deleted) {
      throw new Error(`Task not found: ${id}`);
    }
  }

  async search(query: string): Promise<Task[]> {
    const trimmed = query.trim();
    if (!trimmed) {
      return this.findAll();
    }

    const db = this.database.getConnection();
    const likeQuery = `%${trimmed.toLowerCase()}%`;

    try {
      const ftsQuery = this.toFtsQuery(trimmed);
      const rows = db
        .prepare(
          `
            SELECT t.task_json
            FROM tasks t
            WHERE t.workspace_id = 'local'
              AND t.storage_state = 'active'
              AND t.deleted_at IS NULL
              AND (
                lower(t.id) LIKE ?
                OR t.id IN (
                  SELECT task_id
                  FROM task_search
                  WHERE task_search MATCH ?
                )
              )
            ORDER BY t.updated_at DESC
          `
        )
        .all(likeQuery, ftsQuery) as unknown as TaskRow[];

      return rows.map((row) => this.parseTask(row));
    } catch {
      const rows = db
        .prepare(
          `
            SELECT task_json
            FROM tasks
            WHERE workspace_id = 'local'
              AND storage_state = 'active'
              AND deleted_at IS NULL
              AND (
                lower(id) LIKE ?
                OR lower(title) LIKE ?
                OR lower(description) LIKE ?
              )
            ORDER BY updated_at DESC
          `
        )
        .all(likeQuery, likeQuery, likeQuery) as unknown as TaskRow[];

      return rows.map((row) => this.parseTask(row));
    }
  }

  async listArchived(): Promise<Task[]> {
    return this.listByState('archived');
  }

  async findArchivedById(id: string): Promise<Task | null> {
    return this.findByState(id, 'archived');
  }

  inbox(userId: string, hidden: string[]) {
    return this.transaction(
      () => inboxPage(this.database.getConnection(), userId, hidden),
      'DEFERRED'
    );
  }
  changePage(cursor: string, limit: number, hidden: string[]) {
    return this.transaction(
      () => taskFeed(this.database.getConnection(), cursor, limit, hidden),
      'DEFERRED'
    );
  }

  revisionPage(id: string, showValues: boolean, before?: number): TaskRevisionPage | null {
    return this.transaction(() => {
      const current = this.findByState(id, 'active');
      if (!current) return null;
      const rows = this.database
        .getConnection()
        .prepare(
          `
        SELECT revision,operation,changed_at,actor,attempt_id,fields_json FROM task_changes
        WHERE workspace_id='local' AND task_id=? AND revision < ?
        ORDER BY revision DESC LIMIT 26
      `
        )
        .all(id, before ?? Number.MAX_SAFE_INTEGER);
      const entries = rows.slice(0, 25).map((row): TaskRevisionEntry => ({
        revision: Number(row.revision),
        operation: row.operation === 'create' ? 'create' : 'update',
        changedAt: String(row.changed_at),
        actor: showValues ? String(row.actor) : 'hidden',
        attemptId: showValues && typeof row.attempt_id === 'string' ? row.attempt_id : null,
        fields: readTaskChanges(String(row.fields_json), showValues),
      }));
      return {
        storage: 'sqlite',
        currentRevision: current.revision ?? 1,
        entries,
        nextBefore: rows.length > 25 ? entries[24].revision : null,
      };
    }, 'DEFERRED');
  }

  /** Only service mutations create revisions. Imports, receipt repair and
   * archive moves use save() without inventing an edit or a previous value. */
  commitRevision(
    task: Task,
    previousRevision: number | null,
    actor: string,
    mentions: string[] = []
  ): Task {
    return this.transaction(() => {
      const db = this.database.getConnection();
      const previous = this.findByState(task.id, 'active');
      if (previousRevision === null) {
        if (db.prepare('SELECT 1 FROM tasks WHERE id=?').get(task.id))
          throw new ConflictError('Task already exists');
      } else if (!previous || (previous.revision ?? 1) !== previousRevision) {
        throw new ConflictError('Task changed before commit. Reload and retry.', {
          resourceType: 'task',
          resourceId: task.id,
          expectedRevision: previousRevision,
          currentRevision: previous?.revision ?? 1,
          current: previous,
        });
      }
      if (task.revision !== (previousRevision ?? 0) + 1)
        throw new Error('Invalid task revision sequence');
      const fields = taskChanges(previous, task);
      this.save(task, 'active');
      const change = db
        .prepare(
          `INSERT INTO task_changes(workspace_id,task_id,revision,operation,actor,attempt_id,changed_at,fields_json)
      VALUES('local',?,?,?,?,?,?,?)`
        )
        .run(
          task.id,
          task.revision,
          previous ? 'update' : 'create',
          actor,
          task.attempt?.id ?? previous?.attempt?.id ?? null,
          task.updated,
          JSON.stringify(fields)
        );
      routeInbox(db, change.lastInsertRowid, task, previous, actor, mentions);
      return task;
    });
  }

  async replaceActive(task: Task): Promise<Task> {
    this.save(task, 'active');
    return task;
  }

  async deleteActive(id: string): Promise<boolean> {
    const db = this.database.getConnection();
    const result = this.transaction(() => {
      if (!db.prepare(`SELECT 1 FROM tasks WHERE id=? AND ${ACTIVE_TASKS}`).get(id))
        return { changes: 0 };
      this.deleteArtifactRows(id);
      this.deleteSearchRow(id);
      return db
        .prepare(
          "DELETE FROM tasks WHERE workspace_id='local' AND id = ? AND storage_state = 'active';"
        )
        .run(id);
    });

    return result.changes > 0;
  }

  async archive(id: string, archivedTask?: Task): Promise<boolean> {
    const existing = await this.findById(id);
    if (!existing) {
      return false;
    }

    this.save(archivedTask ?? existing, 'archived', new Date().toISOString());
    return true;
  }

  async restore(id: string, status = 'done', expectedUpdated?: string): Promise<Task | null> {
    return this.transaction(() => {
      const existing = this.findByState(id, 'archived');
      if (!existing) return null;
      if (expectedUpdated && existing.updated !== expectedUpdated)
        throw new ConflictError('Archive changed. Refresh before restoring.');
      if (existing.purgeAfter && !(Date.parse(existing.purgeAfter) > Date.now())) return null;
      const restored = {
        ...existing,
        ...(existing.review?.human ? { review: undefined } : {}),
        status,
        revision: (existing.revision ?? 1) + 1,
        updated: new Date().toISOString(),
        deletedAt: undefined,
        deletedBy: undefined,
        purgeAfter: undefined,
      };
      this.save(restored, 'active', null);
      return restored;
    });
  }

  async listBacklog(): Promise<Task[]> {
    return this.listByState('backlog');
  }

  backlogStore() {
    return {
      getIdentityScanSources: () => [],
      listAll: () => this.listBacklog(),
      findById: async (id: string) => this.findByState(id, 'backlog'),
      create: async (task: Task) =>
        this.transaction(() => {
          if (this.database.getConnection().prepare('SELECT 1 FROM tasks WHERE id=?').get(task.id))
            throw new ConflictError('Task ID already exists');
          this.save(task, 'backlog');
          return task;
        }),
      update: async (id: string, updates: Partial<Task>) =>
        this.transaction(() => {
          const task = this.findByState(id, 'backlog');
          if (!task) throw new NotFoundError('Backlog task not found');
          const next = {
            ...task,
            ...updates,
            id,
            updated: new Date().toISOString(),
            revision: (task.revision ?? 1) + 1,
          };
          this.save(next, 'backlog');
          return next;
        }),
      delete: async (id: string) =>
        this.transaction(() => {
          if (!this.findByState(id, 'backlog')) return false;
          this.deleteArtifactRows(id);
          this.deleteSearchRow(id);
          return (
            this.database
              .getConnection()
              .prepare(
                "DELETE FROM tasks WHERE workspace_id='local' AND id=? AND storage_state='backlog'"
              )
              .run(id).changes > 0
          );
        }),
      moveToActive: async (id: string, _dir: string, status: string) =>
        this.promoteBacklog(id, status),
      moveFromActive: async (task: Task, _dir: string) =>
        this.moveToBacklog(task.id, task.revision ?? 1),
    };
  }

  async moveToBacklog(id: string, expectedRevision?: number): Promise<Task | null> {
    return this.transaction(() => {
      const task = this.findByState(id, 'active');
      if (!task) return null;
      if (expectedRevision !== undefined && (task.revision ?? 1) !== expectedRevision)
        throw new ConflictError('Task changed. Refresh before moving.');
      const next = {
        ...task,
        updated: new Date().toISOString(),
        revision: (task.revision ?? 1) + 1,
      };
      this.save(next, 'backlog');
      return next;
    });
  }

  async promoteBacklog(id: string, status = 'todo'): Promise<Task | null> {
    return this.transaction(() => {
      const task = this.findByState(id, 'backlog');
      if (!task) return null;
      const active = {
        ...task,
        ...(task.review?.human ? { review: undefined } : {}),
        status,
        updated: new Date().toISOString(),
        revision: (task.revision ?? 1) + 1,
      };
      this.save(active, 'active');
      return active;
    });
  }

  private listByState(state: TaskStorageState): Task[] {
    const rows = this.database
      .getConnection()
      .prepare(
        `
          SELECT task_json
          FROM tasks
          WHERE workspace_id = 'local'
            AND storage_state = ?
            AND deleted_at IS NULL
          ORDER BY updated_at DESC
        `
      )
      .all(state) as unknown as TaskRow[];

    return rows.map((row) => this.parseTask(row));
  }

  private findByState(id: string, state: TaskStorageState): Task | null {
    const row = this.database
      .getConnection()
      .prepare(
        `
          SELECT task_json
          FROM tasks
          WHERE workspace_id = 'local'
            AND id = ?
            AND storage_state = ?
            AND deleted_at IS NULL
        `
      )
      .get(id, state) as TaskRow | undefined;

    return row ? this.parseTask(row) : null;
  }

  private save(task: Task, state: TaskStorageState, archivedAt?: string | null): void {
    const db = this.database.getConnection();
    this.workspaceIdFor(task);
    const taskJson = JSON.stringify(task);
    const archivedValue = state === 'archived' ? (archivedAt ?? new Date().toISOString()) : null;

    this.transaction(() => {
      const result = db
        .prepare(
          `
          INSERT INTO tasks (
            id,
            workspace_id,
            storage_state,
            title,
            description,
            type,
            status,
            priority,
            project,
            sprint,
            position,
            task_json,
            created_at,
            updated_at,
            archived_at,
            deleted_at
          )
          VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
          ON CONFLICT(id) DO UPDATE SET
            storage_state = excluded.storage_state,
            title = excluded.title,
            description = excluded.description,
            type = excluded.type,
            status = excluded.status,
            priority = excluded.priority,
            project = excluded.project,
            sprint = excluded.sprint,
            position = excluded.position,
            task_json = excluded.task_json,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            archived_at = excluded.archived_at,
            deleted_at = NULL
          WHERE tasks.workspace_id=excluded.workspace_id
        `
        )
        .run(
          task.id,
          state,
          task.title,
          task.description ?? '',
          task.type,
          task.status,
          task.priority,
          task.project ?? null,
          task.sprint ?? null,
          task.position ?? null,
          taskJson,
          task.created,
          task.updated,
          archivedValue
        );

      if (result.changes !== 1) throw new Error('Unsupported task workspace');
      this.upsertSearchRow(task, state);
      this.syncArtifactRows(task);
    });
  }

  private syncArtifactRows(task: Task): void {
    this.deleteArtifactRows(task.id);

    const attachments = task.attachments ?? [];
    if (attachments.length > 0) {
      this.insertAttachmentRows(task, attachments);
    }

    const deliverables = task.deliverables ?? [];
    if (deliverables.length > 0) {
      this.insertDeliverableRows(task, deliverables);
    }
  }

  private insertAttachmentRows(task: Task, attachments: Attachment[]): void {
    const db = this.database.getConnection();
    const statement = db.prepare(
      `
        INSERT INTO task_attachments (
          id,
          workspace_id,
          task_id,
          filename,
          original_name,
          mime_type,
          size_bytes,
          sha256,
          storage_path,
          uploaded_at,
          uploaded_by,
          session_id,
          validation_status,
          validation_error,
          retention_status,
          cleanup_eligible,
          attachment_json,
          deleted_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `
    );

    for (const attachment of attachments) {
      statement.run(
        attachment.id,
        this.workspaceIdFor(task, attachment.workspaceId),
        task.id,
        attachment.filename,
        attachment.originalName,
        attachment.mimeType,
        attachment.size,
        attachment.sha256 ?? null,
        this.attachmentStoragePath(task.id, attachment),
        attachment.uploaded,
        attachment.uploadedBy ?? null,
        attachment.sessionId ?? null,
        attachment.validationStatus ?? 'unknown',
        attachment.validationError ?? null,
        attachment.retentionStatus ?? 'active',
        attachment.cleanupEligible === true ? 1 : 0,
        JSON.stringify(attachment)
      );
    }
  }

  private insertDeliverableRows(task: Task, deliverables: Deliverable[]): void {
    const db = this.database.getConnection();
    const statement = db.prepare(
      `
        INSERT INTO task_deliverables (
          id,
          workspace_id,
          task_id,
          title,
          type,
          status,
          path,
          agent,
          model,
          source_run_id,
          description,
          version_number,
          redaction_json,
          deliverable_json,
          created_at,
          updated_at,
          deleted_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `
    );

    for (const deliverable of deliverables) {
      statement.run(
        deliverable.id,
        this.workspaceIdFor(task, deliverable.workspaceId),
        task.id,
        deliverable.title,
        deliverable.type,
        deliverable.status,
        deliverable.path ?? null,
        deliverable.agent ?? null,
        deliverable.model ?? null,
        deliverable.sourceRunId ?? null,
        deliverable.description ?? null,
        this.deliverableVersion(deliverable),
        this.optionalJson(deliverable.redaction),
        JSON.stringify(deliverable),
        deliverable.created,
        deliverable.updated ?? null
      );
    }
  }

  private deleteArtifactRows(taskId: string): void {
    const db = this.database.getConnection();
    db.prepare("DELETE FROM task_deliverables WHERE workspace_id='local' AND task_id = ?;").run(
      taskId
    );
    db.prepare("DELETE FROM task_attachments WHERE workspace_id='local' AND task_id = ?;").run(
      taskId
    );
  }

  private upsertSearchRow(task: Task, state: TaskStorageState): void {
    this.deleteSearchRow(task.id);

    if (state !== 'active') {
      return;
    }

    this.database
      .getConnection()
      .prepare(
        `
          INSERT INTO task_search (task_id, title, description)
          VALUES (?, ?, ?)
        `
      )
      .run(task.id, task.title, task.description ?? '');
  }

  private deleteSearchRow(taskId: string): void {
    this.database.getConnection().prepare('DELETE FROM task_search WHERE task_id = ?;').run(taskId);
  }

  private parseTask(row: TaskRow): Task {
    return JSON.parse(row.task_json) as Task;
  }

  private workspaceIdFor(task: Task, explicitWorkspaceId?: string): string {
    const workspaceId = (task as Task & { workspaceId?: string }).workspaceId;
    if ([workspaceId, explicitWorkspaceId].some((id) => id !== undefined && id !== 'local'))
      throw new Error('Unsupported task workspace');
    return 'local';
  }

  private attachmentStoragePath(taskId: string, attachment: Attachment): string {
    if (attachment.storagePath && attachment.storagePath.trim().length > 0) {
      return attachment.storagePath;
    }

    const taskPathSegment = taskId.replace(/[^a-zA-Z0-9_-]/g, '');
    return ['tasks', 'attachments', taskPathSegment, attachment.filename].join('/');
  }

  private deliverableVersion(deliverable: Deliverable): number {
    return Number.isInteger(deliverable.version) && (deliverable.version ?? 0) > 0
      ? (deliverable.version as number)
      : 1;
  }

  private optionalJson(value: unknown): string | null {
    return value === undefined ? null : JSON.stringify(value);
  }

  private toFtsQuery(query: string): string {
    return query
      .split(/\s+/)
      .filter(Boolean)
      .map((term) => `"${term.replace(/"/g, '""')}"`)
      .join(' ');
  }

  private transaction<T>(callback: () => T, kind: 'IMMEDIATE' | 'DEFERRED' = 'IMMEDIATE'): T {
    const db = this.database.getConnection();
    if (db.isTransaction) return callback();

    try {
      db.exec(`BEGIN ${kind};`);
      const result = callback();
      db.exec('COMMIT;');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Preserve the original failure.
      }
      throw error;
    }
  }
}
