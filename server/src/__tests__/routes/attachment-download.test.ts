import express from 'express';
import request from 'supertest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

const { getTask } = vi.hoisted(() => ({ getTask: vi.fn() }));
vi.mock('../../services/task-service.js', () => ({ getTaskService: () => ({ getTask }) }));
vi.mock('../../services/text-extraction-service.js', () => ({
  getTextExtractionService: () => ({}),
}));

it('downloads a task attachment beneath a hidden data root', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'vk-download-'));
  const root = path.join(temp, '.workspace');
  const directory = path.join(root, 'tasks', 'attachments', 'task_test');
  vi.stubEnv('DATA_DIR', root);
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'att_test.txt'), 'fixture bytes');
    getTask.mockResolvedValue({
      attachments: [
        {
          id: 'att_test',
          filename: 'att_test.txt',
          originalName: 'Notes.txt',
          mimeType: 'text/plain',
        },
      ],
    });
    const { default: router } = await import('../../routes/attachments.js');
    const app = express().use('/tasks', router);
    const response = await request(app).get('/tasks/task_test/attachments/att_test/download');
    expect(response.status).toBe(200);
    expect(response.text).toBe('fixture bytes');
    expect(response.headers['content-disposition']).toContain('Notes.txt');
  } finally {
    vi.unstubAllEnvs();
    await rm(temp, { recursive: true, force: true });
  }
});
