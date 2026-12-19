import { it, expect, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WorkflowService } from '../services/workflow-service.js';
import { WorkflowRunService } from '../services/workflow-run-service.js';
import { workflowAdmissionStub } from './helpers/workflow-admission-stub.js';
import { createTestSqliteDatabase } from '../storage/sqlite/test-helpers.js';
import { instructions } from '../services/playbook.js';

vi.mock('../services/governance-trace-service.js', () => ({
  getGovernanceTraceService: () => ({ record: async () => ({ id: 'test' }) }),
}));
vi.mock('../services/broadcast-service.js', () => ({
  broadcastRunApprovalChange: vi.fn(),
  broadcastWorkflowStatus: vi.fn(),
}));
vi.mock('../services/config-service.js', () => ({
  getConfigService: () => ({ getConfig: async () => ({}) }),
}));
vi.mock('../services/task-service.js', () => ({ getTaskService: () => ({}) }));

it.each(['file', 'sqlite'] as const)(
  'preserves a running playbook through concurrent publication, rollback and retirement on %s',
  async (storageType) => {
    const root = await mkdtemp(join(tmpdir(), 'vk-playbook-'));
    const fixture = storageType === 'sqlite' ? createTestSqliteDatabase() : null;
    const options = {
      workflowsDir: join(root, 'definitions'),
      storageType,
      sqliteDatabase: fixture?.database,
    };
    const service = new WorkflowService(options);
    const runs = new WorkflowRunService({
      ...options,
      runsDir: join(root, 'runs'),
      workflowService: service,
      admission: workflowAdmissionStub(),
      requestAdmissionQueueDrain: () => {},
    });
    try {
      const draft = {
        name: 'Proofread',
        steps: [
          { name: 'Review copy', proof: 'Approved PDF', responsibility: 'Editor' },
          { name: 'Confirm links' },
        ],
        reviewDate: '2028-02-29',
        owner: 'Editor',
        applicability: 'Newsletters',
        startConditions: 'Draft ready',
        review: 'Check links',
        escalation: 'Publisher',
        exceptions: 'Corrections',
      };
      const { id } = await service.createPlaybook(draft, 'owner', 'user:owner');
      expect(await runs.listRuns()).toEqual([]);
      expect((await service.loadACL(id))?.owner).toBe('owner');
      await expect(runs.startRun(id)).rejects.toThrow(/Publish/);
      const changes = await Promise.allSettled(
        ['first', 'second'].map((summary) =>
          service.editPlaybook(id, { expectedRevision: 1, action: 'publish', summary }, 'writer')
        )
      );
      expect(changes.filter((c) => c.status === 'fulfilled')).toHaveLength(1);
      expect(changes.filter((c) => c.status === 'rejected')).toHaveLength(1);
      const run = await runs.startRun(id, undefined, { 'playbook:manual': true });
      await vi.waitFor(async () => expect((await runs.getRun(run.id))?.status).toBe('blocked'));
      const newDraft = { name: 'Release', steps: [{ name: 'Publish' }] };
      await service.editPlaybook(
        id,
        { action: 'save', expectedRevision: 2, draft: newDraft },
        'writer'
      );
      expect((await service.loadWorkflow(id))?.name).toBe('Proofread');
      await service.editPlaybook(
        id,
        { action: 'publish', expectedRevision: 3, summary: 'New approach' },
        'writer'
      );
      expect((await service.loadWorkflow(id))?.name).toBe('Release');
      const current = (await runs.getRun(run.id))!.revision!;
      await expect(
        runs.approveGateStep(run.id, 'review-1', 'approver', undefined, current - 1)
      ).rejects.toThrow(/changed/);
      await expect(
        runs.rejectGateStep(run.id, 'review-1', 'approver', current - 1)
      ).rejects.toThrow(/changed/);
      await runs.approveGateStep(run.id, 'review-1', 'approver', undefined, current);
      await vi.waitFor(async () =>
        expect((await runs.getRun(run.id))?.context._gateBlock).toMatchObject({
          stepId: 'review-2',
        })
      );
      const restored = await service.editPlaybook(
        id,
        { action: 'rollback', expectedRevision: 4, summary: 'Restore review', version: 1 },
        'owner'
      );
      expect(restored.versions[2]).toMatchObject({
        instructions: draft,
        restoredFrom: 1,
        author: 'owner',
        version: 3,
      });
      expect(restored.versions[1].instructions).toEqual(newDraft);
      await service.editPlaybook(id, { action: 'retire', expectedRevision: 5 }, 'owner');
      await expect(runs.startRun(id)).rejects.toThrow(/Retired/);
      await expect(service.deleteWorkflow(id)).rejects.toThrow(/Retire/);
      expect((await service.loadWorkflow(id, 1))?.steps).toHaveLength(2);
      const imported = await service.createPlaybook(
        JSON.parse(JSON.stringify(restored.versions[0].instructions)),
        'other',
        'other'
      );
      expect(imported.playbook).toEqual({ revision: 1, draft, versions: [] });
      expect(instructions.safeParse({ ...draft, schedule: { enabled: true } }).success).toBe(false);
      await runs.approveGateStep(run.id, 'review-2', 'approver');
      await vi.waitFor(async () => expect((await runs.getRun(run.id))?.status).toBe('completed'));
    } finally {
      runs.dispose();
      service.dispose();
      fixture?.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  }
);
