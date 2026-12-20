import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { bypassAuth, deleteTask, seedTestTask } from './helpers/auth';

test('CLI reads the same task revision before and after a move preview', async ({ page }) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Check the Saturday hours' });
  const id = String(task.id);
  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', 'src/index.ts', ...args],
      {
        cwd: 'cli',
        env: {
          ...process.env,
          VK_API_URL: process.env.API_BASE_URL,
          VK_API_KEY: process.env.VERITAS_ADMIN_KEY,
        },
      }
    );
    return JSON.parse(stdout);
  };
  try {
    const before = await run('history', id);
    expect(before).toMatchObject({ taskId: id, revision: task.revision, items: expect.any(Array) });
    expect(await run('checks', id, 'done')).toMatchObject({
      taskId: id,
      revision: before.revision,
      target: 'done',
      policy: { move: expect.any(String) },
      checks: expect.any(Array),
    });
    expect(await run('history', id)).toEqual(before);
    await expect(run('history', '../tasks')).rejects.toMatchObject({ code: 1 });
    await expect(run('checks', id, 'done&to=todo')).rejects.toMatchObject({ code: 1 });
  } finally {
    await deleteTask(page, id);
  }
});
