import { describe, expect, it, vi } from 'vitest';
import type { Task, TaskBoardMoveReceipt } from '@veritas-kanban/shared';
import { SqliteDatabase } from '../../storage/sqlite/database.js';
import { SqliteTaskRepository } from '../../storage/sqlite/task-repository.js';
import { createTestSqliteDatabase } from '../../storage/sqlite/test-helpers.js';

const receipt: TaskBoardMoveReceipt = {
  operationId: 'operation-1',
  sourceStatus: 'todo',
  sourcePosition: null,
  destinationStatus: 'in-progress',
  destinationIndex: 0,
  completedAt: '2026-10-03T08:00:00.000Z',
};

function task(id: string, updated: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    description: 'Synthetic pagination fixture',
    type: 'feature',
    status: 'todo',
    priority: 'medium',
    created: '2026-10-01T08:00:00.000Z',
    updated,
    ...overrides,
  };
}

describe('SQLite task pagination', () => {
  it('filters before slicing, keeps legacy tie order and finds pending receipts outside the page', async () => {
    const fixture = createTestSqliteDatabase();
    try {
      fixture.database.open();
      const repository = new SqliteTaskRepository(fixture.database);
      const timestamp = '2026-10-04T08:00:00.010Z';
      const selected = { project: 'launch', agent: 'Test Agent' };
      const first = task('task_z_first', timestamp, selected);
      const second = task('task_a_second', timestamp, {
        ...selected,
        lastBoardMove: { ...receipt, operationId: 'operation-2' },
      });
      const older = task('task_older', '2026-10-02T08:00:00.000Z', {
        ...selected,
        lastBoardMove: { ...receipt, auditCompletedAt: timestamp },
      });
      const newerUnmatched = task('task_newer_unmatched', '2026-10-05T08:00:00.000Z', {
        ...selected,
        status: 'blocked',
        lastBoardMove: receipt,
      });
      const archived = task('task_archived', timestamp, { ...selected, lastBoardMove: receipt });
      const backlog = task('task_backlog', timestamp, { ...selected, lastBoardMove: receipt });
      for (const row of [first, second, older, newerUnmatched, archived, backlog]) {
        await repository.create(row);
      }
      await repository.archive(archived.id);
      await repository.moveToBacklog(backlog.id);
      const matching = (await repository.findAll()).filter((row) => row.status === 'todo');
      expect(matching.map((row) => row.id)).toEqual([first.id, second.id, older.id]);

      const filters = {
        statuses: ['todo', 'in-progress'],
        priorities: ['high', 'medium'],
        types: ['feature'],
        ...selected,
      };
      expect(repository.findActivePage({ ...filters, offset: 1, limit: 1 })).toEqual({
        tasks: matching.slice(1, 2),
        total: 3,
        lastModified: timestamp,
        pendingBoardMoves: [newerUnmatched, second],
      });
      expect(repository.findActivePage({ ...filters, offset: Infinity, limit: 1 })).toEqual({
        tasks: [],
        total: 3,
        lastModified: timestamp,
        pendingBoardMoves: [newerUnmatched, second],
      });
      expect(
        repository.findActivePage({ ...filters, offset: 0, limit: 1, agent: 'test agent' })
      ).toEqual({
        tasks: [],
        total: 0,
        lastModified: undefined,
        pendingBoardMoves: [newerUnmatched, second],
      });
    } finally {
      fixture.cleanup();
    }
  });

  it('compares actual parsed dates for older timestamp formats', async () => {
    const fixture = createTestSqliteDatabase();
    try {
      fixture.database.open();
      const repository = new SqliteTaskRepository(fixture.database);
      const orderedFirst = task('task_ordered_first', '2026-10-02T01:00:00+03:00');
      const newest = task('task_newest', '', { created: '2026-10-02T00:00:00.000Z' });
      await repository.create(orderedFirst);
      await repository.create(newest);

      expect(repository.findActivePage({ offset: 0, limit: 1 })).toMatchObject({
        tasks: [orderedFirst],
        total: 2,
        lastModified: newest.created,
      });
    } finally {
      fixture.cleanup();
    }
  });

  it('reads count, page and receipts from the same snapshot during a concurrent write', async () => {
    const fixture = createTestSqliteDatabase();
    const writer = new SqliteDatabase({ databasePath: fixture.databasePath });
    try {
      fixture.database.open();
      const repository = new SqliteTaskRepository(fixture.database);
      const newest = task('task_newest', '2026-10-04T08:00:00.000Z');
      const pending = task('task_pending', '2026-10-03T08:00:00.000Z', { lastBoardMove: receipt });
      await repository.create(newest);
      await repository.create(pending);

      const archive = writer
        .open()
        .prepare("UPDATE tasks SET storage_state = 'archived' WHERE id IN (?, ?)");
      const reader = fixture.database.getConnection();
      const prepare = reader.prepare.bind(reader);
      const prepareSpy = vi.spyOn(reader, 'prepare').mockImplementation((sql) => {
        const statement = prepare(sql);
        if (sql.includes('COUNT(*) AS total')) {
          const get = statement.get.bind(statement);
          vi.spyOn(statement, 'get').mockImplementationOnce(() => {
            const row = get();
            expect(archive.run(newest.id, pending.id).changes).toBe(2);
            return row;
          });
        }
        return statement;
      });

      try {
        expect(repository.findActivePage({ offset: 0, limit: 1 })).toEqual({
          tasks: [newest],
          total: 2,
          lastModified: newest.updated,
          pendingBoardMoves: [pending],
        });
      } finally {
        prepareSpy.mockRestore();
      }
      expect(repository.findActivePage({ offset: 0, limit: 1 })).toEqual({
        tasks: [],
        total: 0,
        lastModified: undefined,
        pendingBoardMoves: [],
      });
    } finally {
      writer.close();
      fixture.cleanup();
    }
  });
});
