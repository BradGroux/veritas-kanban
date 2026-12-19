import { it, expect } from 'vitest';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { TaskService } from '../services/task-service.js';
import { createTestSqliteDatabase } from '../storage/sqlite/test-helpers.js';
import type { IssueImport } from '../services/offline-import.js';

it.each(['file', 'sqlite'] as const)(
  'reviews and replays exports with selective rollback in %s',
  async (storageType) => {
    const fixture = createTestSqliteDatabase();
    const create = () =>
      new TaskService({
        storageType,
        sqliteDatabase: storageType === 'sqlite' ? fixture.database : undefined,
        tasksDir: path.join(fixture.rootDir, 'active'),
        archiveDir: path.join(fixture.rootDir, 'archive'),
      });
    let service = create();
    const run = (input: IssueImport, apply = true) =>
      service.importIssues(input, 'sam', apply, async () => []);
    try {
      const row = { externalId: '7', title: '<b>Newsletter</b>', row: 1 };
      const input: IssueImport = {
        project: 'one',
        batch: randomUUID(),
        origin: 'jira',
        rows: [row, { ...row, row: 2 }, { ...row, row: 3, title: '' }],
      };
      const preview = await run(input, false);
      expect(preview.rows.map((r) => r.result)).toEqual(['ready', 'duplicate', 'invalid']);
      expect(await service.listTasks()).toEqual([]);
      const [first, retry] = await Promise.all([run(input), run(input)]);
      expect(first.rows[0]?.result).toBe('created');
      expect(retry.rows[0]?.result).toBe('duplicate');
      const jira = first.rows[0]?.taskId ?? '';
      expect(await service.getTask(jira)).toMatchObject({
        title: 'Newsletter',
        project: 'one',
        importedIssue: { externalId: '7', origin: 'jira' },
      });
      const linear = { ...input, origin: 'linear' as const, batch: randomUUID() };
      expect((await run(linear)).rows[0]?.result).toBe('created');
      expect((await run(linear)).rows[0]?.result).toBe('duplicate');
      expect((await run({ ...input, batch: randomUUID(), project: 'two' })).rows[0]?.result).toBe(
        'created'
      );
      const gh: IssueImport = {
        ...input,
        origin: 'github',
        batch: randomUUID(),
        rows: [
          { ...row, repository: 'org/a' },
          { ...row, row: 2, repository: 'org/b' },
          { ...row, row: 3, repository: 'Org/A' },
        ],
      };
      const report = await run(gh);
      expect(report.rows.map((r) => r.result)).toEqual(['created', 'created', 'duplicate']);
      const [a, b] = report.rows.map((r) => r.taskId ?? '');
      service.dispose();
      service = create();
      expect((await service.getTask(a))?.importedIssue?.repository).toBe('org/a');
      await service.updateTask(a, { title: 'Edited' });
      expect((await service.undoIssueImport(gh.batch, 'eli', 'one')).archived).toEqual([]);
      expect(await service.undoIssueImport(gh.batch, 'sam', 'one')).toEqual({
        archived: [b],
        skipped: 1,
      });
      expect((await service.getTask(a))?.title).toBe('Edited');
      expect((await service.getArchivedTask(b))?.importedIssue?.repository).toBe('org/b');
      expect((await run(gh)).rows.every((r) => r.result === 'duplicate')).toBe(true);
      expect((await service.undoIssueImport(linear.batch, 'sam', 'one')).archived).toHaveLength(1);
      expect((await service.undoIssueImport(input.batch, 'sam', 'one')).archived).toEqual([jira]);
      expect(await service.listTasks()).toHaveLength(2);
    } finally {
      service.dispose();
      fixture.cleanup();
    }
  }
);
