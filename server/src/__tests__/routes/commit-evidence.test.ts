import { it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rename, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import * as tasks from '../../services/task-service.js';
import { getConfigService } from '../../services/config-service.js';
import { resolveEvidence, githubOrigin } from '../../services/commit-evidence.js';
import { errorHandler } from '../../middleware/error-handler.js';

it('verifies local commit evidence, rejects remote writes and preserves unlink history without the repository', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vk-evidence-'));
  const repo = join(root, 'repo');
  const service = new tasks.TaskService({
    tasksDir: join(root, 'active'),
    archiveDir: join(root, 'archive'),
  });
  try {
    await mkdir(repo);
    const committedAt = '2026-01-02T12:30:45-04:30';
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: repo,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          HOME: root,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_COMMITTER_DATE: committedAt,
        },
      }).trim();
    git('init', '-q');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.org',
      'commit',
      '-qm',
      'test',
      '--allow-empty'
    );
    const id = git('rev-parse', 'HEAD');
    expect(await resolveEvidence(repo, id)).toEqual({ id, committedAt });
    await expect(resolveEvidence(repo, git('rev-parse', 'HEAD^{tree}'))).rejects.toThrow(
      /Cannot verify/
    );
    await expect(resolveEvidence(repo, '0000000000000')).rejects.toThrow(/Cannot verify/);
    expect(githubOrigin('https://user:secret@github.com/a/b')).toBeUndefined();
    git('remote', 'add', 'origin', 'git@github.com:example/project.git');
    vi.spyOn(tasks, 'getTaskService').mockReturnValue(service);
    const config = getConfigService();
    vi.spyOn(config, 'getConfig').mockResolvedValue({
      repos: [{ name: 'sample', path: repo, defaultBranch: 'main' }],
    } as Awaited<ReturnType<typeof config.getConfig>>);
    const { taskRoutes } = await import('../../routes/tasks.js');
    const task = await service.createTask({ title: 'Review', type: 'code' });
    await service.updateTask(task.id, { git: { repo: 'sample' } });
    const app = express();
    let local = false;
    app.use(express.json(), (req, _res, next) => {
      Object.assign(req, {
        auth: {
          role: 'admin',
          installationOwner: true,
          isLocalhost: false,
          userId: 'tester',
          actorType: 'user',
        },
      });
      next();
    });
    app.use('/tasks', taskRoutes);
    app.use(errorHandler);
    const send = (action: string, revision: number) =>
      request(app)
        .post('/tasks/' + task.id + '/commits')
        .set('Host', local ? 'localhost' : 'remote.example.org')
        .set('x-resource-revision', String(revision))
        .send(action === 'link' ? { action, id: id.slice(0, 10), repo: 'sample' } : { action, id });
    await send('link', 2).expect(403);
    local = true;
    const result = await send('link', 2).expect(200);
    expect(result.body.status).toBe('todo');
    expect(result.body.commitEvidence[0]).toMatchObject({
      id,
      committedAt,
      githubRepo: 'example/project',
    });
    expect(result.text).not.toContain(root);
    await rename(repo, join(root, 'moved'));
    await expect(resolveEvidence(repo, id)).rejects.toThrow(/Cannot verify/);
    await send('unlink', 2).expect(409);
    await send('unlink', 3).expect(200);
    expect((await service.getTask(task.id))?.commitEvidence?.[0].unlinked?.actor).toContain(
      'tester'
    );
  } finally {
    vi.restoreAllMocks();
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
