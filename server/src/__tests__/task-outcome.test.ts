import { it, expect } from 'vitest';
import path from 'node:path';
import { TaskService } from '../services/task-service.js';
import { reviseOutcome } from '../services/task-outcome.js';
import { workLinks } from '../services/work-links.js';
import { createTestSqliteDatabase } from '../storage/sqlite/test-helpers.js';
import { nextBoardCheck } from '@veritas-kanban/shared';

it.each(['file', 'sqlite'] as const)(
  'keeps evidence on the original goal and reopens only affected checks in %s',
  async (storageType) => {
    const f = createTestSqliteDatabase();
    const service = new TaskService({
      storageType,
      sqliteDatabase: storageType === 'sqlite' ? f.database : undefined,
      tasksDir: path.join(f.rootDir, 'tasks'),
      archiveDir: path.join(f.rootDir, 'archive'),
    });
    try {
      const other = await service.createTask({ title: 'Update FAQ' });
      const task = await service.createTask({ title: 'Draft announcement' });
      const def = {
        objective: 'Customers understand the change',
        relatedTaskIds: [other.id],
        checks: [{ description: 'Human review' }, { description: 'Link test' }],
      };
      await service.mutateTaskChildren(task.id, (t) => reviseOutcome(t, def), {
        expectedRevision: task.revision,
      });
      await expect(
        service.mutateTaskChildren(task.id, (t) => reviseOutcome(t, def), {
          expectedRevision: task.revision,
        })
      ).rejects.toThrow(/changed/);
      const checked = await service.mutateTaskChildren(task.id, (t) => ({
        verificationSteps: t.verificationSteps?.map((s) => ({
          ...s,
          checked: true,
          checkedAt: '2026-01-01T00:00:00Z',
        })),
      }));
      if (!checked?.verificationSteps) throw new Error('Checks missing');
      const [a, b] = checked.verificationSteps;
      await service.mutateTaskChildren(task.id, (t) =>
        reviseOutcome(t, { ...def, checks: [a, { ...b, description: 'Test the new link' }] })
      );
      const current = await service.getTask(task.id);
      if (!current) throw new Error('Missing task');
      expect(current.attempt).toBeUndefined();
      expect(current.outcome?.previous[0]).toMatchObject({ revision: 1, checks: [a, b] });
      expect(current.verificationSteps?.[0].checked).toBe(true);
      expect(nextBoardCheck(current)).toBe('Test the new link');
      expect(current.verificationSteps?.[1]).toMatchObject({
        id: b.id,
        checked: false,
        needsRecheck: true,
      });
      const all = await service.listTasks();
      expect(workLinks(all, other.id).links).toContainEqual(
        expect.objectContaining({ kind: 'supports', targetId: task.id })
      );
      expect(workLinks([current], task.id).links.some((l) => l.kind === 'requirement')).toBe(false);
      expect(() => reviseOutcome(current, { ...def, checks: [a, a] })).toThrow(/unique/);
      const changed = await service.mutateTaskChildren(task.id, (t) =>
        reviseOutcome(t, { ...def, objective: 'Change the audience', checks: [a, b] })
      );
      expect(changed?.verificationSteps?.every((s) => !s.checked && s.needsRecheck)).toBe(true);
    } finally {
      service.dispose();
      f.cleanup();
    }
  }
);
