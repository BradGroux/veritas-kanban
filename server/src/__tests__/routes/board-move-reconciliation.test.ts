import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/broadcast-service.js', () => ({ broadcastTaskChange: vi.fn() }));
vi.mock('../../services/backlog-service.js', () => ({
  getBacklogService: () => ({
    getTaskIdentityDiagnostics: async () => ({
      hasConflicts: false,
      conflictCount: 0,
      conflicts: [],
    }),
  }),
}));

let root: string;
let dispose: (() => void) | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vk-board-audit-'));
  vi.stubEnv('DATA_DIR', root);
  vi.stubEnv('VERITAS_STORAGE', 'file');
});

afterEach(async () => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function openBoard() {
  dispose?.();
  vi.resetModules();
  const { taskRoutes } = await import('../../routes/tasks.js');
  const { getTaskService, disposeTaskService } = await import('../../services/task-service.js');
  const { activityService } = await import('../../services/activity-service.js');
  const { getTelemetryService } = await import('../../services/telemetry-service.js');
  const telemetry = getTelemetryService();
  const tasks = getTaskService();
  dispose = () => {
    disposeTaskService();
    activityService.dispose();
    telemetry.dispose();
  };
  const app = express().use('/tasks', taskRoutes);
  const list = () => request(app).get('/tasks').expect(200);
  return { tasks, activityService, telemetry, list };
}

const operationId = '00000000-0000-4000-8000-000000001784';

async function pendingMove({ tasks }: Awaited<ReturnType<typeof openBoard>>) {
  const task = await tasks.createTask({ title: 'Board audit fixture' });
  await tasks.moveTask(task.id, {
    operationId,
    expectedRevision: task.revision ?? 1,
    sourceStatus: 'todo',
    sourcePosition: null,
    destinationStatus: 'blocked',
    destinationIndex: 0,
    updatedBy: 'user:test',
  });
  return task.id;
}

describe('Board move audit reconciliation', () => {
  it('keeps overlapping lists coalesced until both projections settle and retries failures', async () => {
    const board = await openBoard();
    const id = await pendingMove(board);
    let release!: () => void;
    const delayed = new Promise<boolean>((resolve) => {
      release = () => resolve(true);
    });
    const telemetry = vi
      .spyOn(board.tasks, 'reconcileBoardMoveTelemetry')
      .mockReturnValueOnce(delayed);
    const activity = vi
      .spyOn(board.activityService, 'logActivityOnce')
      .mockRejectedValueOnce(new Error('write interrupted'));
    await board.list();
    await board.list();
    expect(activity).toHaveBeenCalledOnce();
    expect(telemetry).toHaveBeenCalledOnce();
    expect((await board.tasks.getTask(id))?.lastBoardMove?.auditCompletedAt).toBeUndefined();

    release();
    await board.list();
    await vi.waitFor(async () => {
      expect((await board.tasks.getTask(id))?.lastBoardMove?.auditCompletedAt).toBeTruthy();
    });
    await board.list();
    expect(activity).toHaveBeenCalledTimes(2);
    expect(telemetry).toHaveBeenCalledTimes(2);
  });

  it('does not retain completed operations across subsequent moves, deletion and restoration', async () => {
    const board = await openBoard();
    const id = await pendingMove(board);
    const pending = await board.tasks.getTask(id);
    if (!pending?.lastBoardMove) throw new Error('Missing pending receipt');
    const completed = {
      ...pending,
      lastBoardMove: { ...pending.lastBoardMove, auditCompletedAt: pending.updated },
    };
    const next = {
      ...completed,
      lastBoardMove: {
        ...completed.lastBoardMove,
        operationId: '00000000-0000-4000-8000-000000001785',
      },
    };
    // Simulate successive storage snapshots and then restore the original pending receipt.
    vi.spyOn(board.tasks, 'listTasks')
      .mockResolvedValueOnce([completed])
      .mockResolvedValueOnce([next])
      .mockResolvedValueOnce([]);
    const activity = vi.spyOn(board.activityService, 'logActivityOnce');
    await board.list();
    await board.list();
    await board.list();
    expect(activity).not.toHaveBeenCalled();
    await board.list();
    await vi.waitFor(async () => {
      expect((await board.tasks.getTask(id))?.lastBoardMove?.auditCompletedAt).toBeTruthy();
    });
    expect(activity).toHaveBeenCalledOnce();
  });

  it('repairs a missing completion receipt after restart without duplicating durable events', async () => {
    const first = await openBoard();
    const id = await pendingMove(first);
    const mark = vi.spyOn(first.tasks, 'markBoardMoveAuditComplete').mockResolvedValueOnce(null);
    await first.list();
    await vi.waitFor(() => expect(mark).toHaveBeenCalledWith(id, operationId));
    expect((await first.tasks.getTask(id))?.lastBoardMove?.auditCompletedAt).toBeUndefined();

    const restarted = await openBoard();
    await restarted.list();
    await vi.waitFor(async () => {
      expect((await restarted.tasks.getTask(id))?.lastBoardMove?.auditCompletedAt).toBeTruthy();
    });
    const activities = await restarted.activityService.getActivities(10, { taskId: id });
    expect(activities.filter((entry) => entry.details?.operationId === operationId)).toHaveLength(
      1
    );
    const events = await restarted.telemetry.getTaskEvents(id);
    expect(
      events.filter((event) => 'operationId' in event && event.operationId === operationId)
    ).toHaveLength(1);

    // Retention can remove old activity. Only the persisted receipt survives the next restart.
    await restarted.activityService.clearActivities();
    const reopened = await openBoard();
    const repair = vi.spyOn(reopened.activityService, 'logActivityOnce');
    await reopened.list();
    await reopened.list();
    expect((await reopened.tasks.getTask(id))?.lastBoardMove?.auditCompletedAt).toBeTruthy();
    expect(repair).not.toHaveBeenCalled();
  });
});
