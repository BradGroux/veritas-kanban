import { it, expect, vi } from 'vitest';
import path from 'node:path';
import { TaskService } from '../services/task-service.js';
import { workLinks } from '../services/work-links.js';
import { createTestSqliteDatabase } from '../storage/sqlite/test-helpers.js';
import * as fs from '../storage/fs-helpers.js';

it.each(['file', 'sqlite'] as const)(
  'round trips links, handles retries and rolls back both ends in %s',
  async (storageType) => {
    const f = createTestSqliteDatabase();
    const service = new TaskService({
      storageType,
      sqliteDatabase: storageType === 'sqlite' ? f.database : undefined,
      tasksDir: path.join(f.rootDir, 'tasks'),
      archiveDir: path.join(f.rootDir, 'archive'),
    });
    try {
      const a = await service.createTask({ title: 'Draft' });
      const b = await service.createTask({ title: 'Review', blockedBy: [a.id] });
      const c = await service.createTask({ title: 'Send' });
      const links = async (id: string) => workLinks(await service.listTasks(), id).links;
      expect(await links(c.id)).toEqual([]);
      expect((await links(b.id))[0]?.id).toEqual((await links(a.id))[0]?.id);
      expect(workLinks([b], b.id).links).toEqual([]);
      await expect(service.addDependency(a.id, b.id, 'depends_on')).rejects.toThrow(/cycle/);
      if (storageType === 'file') {
        const write = fs.atomicWriteFile;
        vi.spyOn(fs, 'atomicWriteFile')
          .mockImplementationOnce(write)
          .mockRejectedValueOnce(new Error('paired failure'));
      } else {
        f.database
          .getConnection()
          .exec(
            "CREATE TRIGGER fail_link BEFORE INSERT ON task_changes WHEN NEW.task_id='" +
              b.id +
              "' BEGIN SELECT RAISE(ABORT,'paired failure'); END;"
          );
      }
      await expect(service.addDependency(c.id, b.id, 'depends_on')).rejects.toThrow(
        /paired failure/
      );
      vi.restoreAllMocks();
      if (storageType === 'sqlite') f.database.getConnection().exec('DROP TRIGGER fail_link');
      else await service.reloadTaskCache();
      expect(await links(c.id)).toEqual([]);
      expect((await service.getTask(c.id))?.revision).toEqual(c.revision);
      const outcomes = await Promise.allSettled([
        service.addDependency(c.id, b.id, 'depends_on'),
        service.addDependency(b.id, c.id, 'depends_on'),
      ]);
      expect(outcomes.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
      const saved = JSON.parse(JSON.stringify(await links(c.id)))[0];
      expect(saved.kind).toBe('depends_on');
      const revision = (await service.getTask(c.id))?.revision;
      await service.addDependency(c.id, b.id, 'depends_on');
      expect((await service.getTask(c.id))?.revision).toBe(revision);
      await service.removeDependency(c.id, b.id);
      await service.removeDependency(c.id, b.id);
      await service.addDependency(saved.taskId, saved.targetId, saved.kind);
      expect(await links(c.id)).toEqual([saved]);
      expect((await service.getTask(c.id))?.assignment).toBeUndefined();
      await service.archiveTask(b.id);
      expect(await links(c.id)).toEqual([]);
      await service.restoreTask(b.id);
      expect(await links(c.id)).toEqual([saved]);
      await service.deleteTask(b.id);
      expect(await links(c.id)).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      service.dispose();
      f.cleanup();
    }
  }
);
