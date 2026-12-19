import { explainMove } from '../services/move-policy.js';
import { FileTransitionHooksConfigRepository } from '../storage/transition-hooks-config-repository.js';
import { validateTransition } from '../services/transition-hooks-service.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { IdentityService } from '../services/identity-service.js';
import { TaskService } from '../services/task-service.js';
import { TelemetryService } from '../services/telemetry-service.js';
import {
  createTestSqliteDatabase,
  type TestSqliteDatabase,
} from '../storage/sqlite/test-helpers.js';

describe('TaskService SQLite mode', () => {
  let fixture: TestSqliteDatabase;
  let service: TaskService;
  let testRoot: string;
  let tasksDir: string;
  let archiveDir: string;

  beforeEach(async () => {
    fixture = createTestSqliteDatabase();
    testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'veritas-task-service-sqlite-'));
    tasksDir = path.join(testRoot, 'tasks', 'active');
    archiveDir = path.join(testRoot, 'tasks', 'archive');

    service = new TaskService({
      storageType: 'sqlite',
      sqliteDatabase: fixture.database,
      tasksDir,
      archiveDir,
      telemetryService: new TelemetryService({
        telemetryDir: path.join(testRoot, 'telemetry'),
        config: { enabled: false },
      }),
    });
  });

  it('routes once to eligible recipients, excludes the author and clears inbox access on removal', async () => {
    const identities = new IdentityService({
      sqliteDatabase: fixture.database,
      audit: async () => {},
      activity: { logActivity: vi.fn().mockResolvedValue(undefined) },
    });
    const { workspace, user } = identities.ensureOwnerSetup({ displayName: 'Alex' });
    const actor = { userId: user.id, role: 'owner' as const };
    async function invite(role: 'reviewer' | 'member') {
      const invitation = await identities.createInvitation({ workspaceId: 'local', role }, actor);
      return (await identities.acceptInvitation({ token: invitation.token })).user.id;
    }
    const reviewerId = await invite('reviewer'),
      assigneeId = await invite('member');
    const assignment = {
      workspaceId: 'local',
      workspaceCreatedAt: workspace.createdAt,
      reviewerId,
      assigneeId,
      watcherIds: [user.id, assigneeId],
    };
    const task = await service.createTask({
      title: 'Private copy',
      project: 'Draft',
      assignment,
      createdBy: 'user:' + user.id,
    });
    const inbox = (id: string) => service.personalInbox(id, [])?.map((row) => row.kind);
    expect(inbox(reviewerId)).toEqual(['review']);
    expect(inbox(assigneeId)).toEqual(['handoff']);
    const post = (mentions: string[]) =>
      service.mutateTaskChildren(
        task.id,
        (t) => ({
          updatedBy: 'user:' + user.id,
          comments: [
            ...(t.comments ?? []),
            {
              id: 'c' + t.revision,
              author: 'Other',
              text: 'secret',
              timestamp: new Date().toISOString(),
            },
          ],
        }),
        { mentions }
      );
    await post([reviewerId, reviewerId, user.id]);
    expect(inbox(user.id)).toEqual([]);
    expect(inbox(reviewerId)).toEqual(['mention', 'review']);
    expect(inbox(assigneeId)).toEqual(['comment', 'handoff']);
    expect(service.personalInbox(reviewerId, ['Draft'])).toEqual([]);
    expect(JSON.stringify(service.personalInbox(reviewerId, []))).not.toMatch(
      /Private|secret|Other/
    );
    await expect(post(['foreign-user'])).rejects.toThrow(/unavailable/);
    expect((await service.getTask(task.id))?.comments).toHaveLength(1);
    fixture.database.close();
    fixture.database.open();
    expect(inbox(assigneeId)).toEqual(['comment', 'handoff']);
    await identities.removeMember('local', reviewerId, actor);
    expect(() => inbox(reviewerId)).toThrow(/access/);
    await expect(post([reviewerId])).rejects.toThrow(/unavailable/);
    await service.archiveTask(task.id);
    expect(inbox(assigneeId)).toEqual([]);
  });
  it('retains an active run until stopped before archive and never revives it on restore', async () => {
    const task = await service.createTask({ title: 'Release review' });
    const attempt = {
      id: 'attempt-a',
      status: 'running' as const,
      agent: 'codex',
      admissionReservationId: 'reservation-a',
    };
    await service.updateTask(task.id, { attempt, expectedRevision: 1 });
    await expect(service.archiveTask(task.id)).rejects.toThrow(/stop the active run/);
    expect((await service.getTask(task.id))?.attempt?.id).toBe(attempt.id);
    await service.updateTask(task.id, {
      attempt: { ...attempt, status: 'complete' },
      expectedRevision: 2,
    });
    await expect(service.updateTask(task.id, { attempt, expectedRevision: 2 })).rejects.toThrow(
      /has changed/
    );
    await service.archiveTask(task.id);
    expect((await service.restoreTask(task.id))?.attempt?.status).toBe('complete');
  });

  it('retains local calendar dates across unrelated edits and clears only on request', async () => {
    const task = await service.createTask({ title: 'Prepare handoff', dueDate: '2028-02-29' });
    expect((await service.getTask(task.id))?.dueDate).toBe('2028-02-29');
    await service.updateTask(task.id, { title: 'Handoff', dueDate: undefined });
    expect((await service.getTask(task.id))?.dueDate).toBe('2028-02-29');
    await expect(service.updateTask(task.id, { dueDate: '2027-02-29' })).rejects.toThrow(
      /calendar date/
    );
    expect((await service.getTask(task.id))?.revision).toBe(2);
    await service.updateTask(task.id, { dueDate: null });
    expect((await service.getTask(task.id))?.dueDate).toBeUndefined();
  });

  afterEach(async () => {
    service.dispose();
    fixture.cleanup();
    await fs.rm(testRoot, { recursive: true, force: true }).catch(() => {});
  });

  it('creates, lists, updates, and reorders tasks through SQLite persistence', async () => {
    const first = await service.createTask({
      title: 'First SQLite task',
      description: 'Stored in sqlite',
      type: 'feature',
      priority: 'high',
      project: 'veritas',
      sprint: 'v5',
    });
    const second = await service.createTask({ title: 'Second SQLite task' });

    const updated = await service.updateTask(first.id, {
      title: 'Updated SQLite task',
      position: 9,
      comments: [
        {
          id: 'comment-1',
          author: 'tester',
          text: 'SQLite comment',
          timestamp: new Date().toISOString(),
        },
      ],
    });

    expect(updated?.title).toBe('Updated SQLite task');
    expect(updated?.comments?.[0]?.text).toBe('SQLite comment');

    const reordered = await service.reorderTasks([second.id, first.id]);
    expect(reordered).toHaveLength(2);

    const tasks = await service.listTasks();
    expect(tasks.map((task) => task.id).sort()).toEqual([first.id, second.id].sort());

    await expect(fs.readdir(tasksDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('pages task history independently of new edits and redacts old text and identities', async () => {
    const task = await service.createTask({ title: 'Private draft', createdBy: 'user:private' });
    const other = await service.createTask({ title: 'Other task' });
    for (let i = 1; i <= 25; i++)
      await service.updateTask(task.id, {
        title: 'Draft ' + i,
        expectedRevision: i,
        updatedBy: 'user:private',
      });
    const first = await service.taskHistory(task.id, true);
    expect(first?.entries).toHaveLength(25);
    expect(first?.nextBefore).toBe(2);
    expect(first?.entries[0].fields).toContainEqual({
      field: 'title',
      before: 'Draft 24',
      after: 'Draft 25',
    });
    await service.updateTask(task.id, { title: 'New' });
    const last = await service.taskHistory(task.id, true, first?.nextBefore ?? undefined);
    expect(last?.entries.map((entry) => entry.revision)).toEqual([1]);
    expect(last?.nextBefore).toBeNull();
    const limited = await service.taskHistory(task.id, false, 3);
    expect(JSON.stringify(limited)).not.toMatch(/private|draft|Other task/i);
    expect(limited?.entries[0].fields).toContainEqual({ field: 'title', redacted: true });
    await service.archiveTask(other.id);
    expect(await service.taskHistory(other.id, true)).toBeNull();
  });

  it('commits one revision for competing writes and rejects replay after a lost response', async () => {
    const task = await service.createTask({ title: 'Original' });
    const edit = { title: 'Revised', expectedRevision: 1, updatedBy: 'user:alex' };
    const results = await Promise.allSettled([
      service.updateTask(task.id, edit),
      service.updateTask(task.id, edit),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(service.updateTask(task.id, edit)).rejects.toThrow(/has changed/);
    expect(await service.getTask(task.id)).toMatchObject({ title: 'Revised', revision: 2 });
    fixture.database.close();
    const db = fixture.database.open();
    const rows = db.prepare('SELECT * FROM task_changes ORDER BY sequence').all();
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      workspace_id: 'local',
      task_id: task.id,
      revision: 2,
      actor: 'user:alex',
      operation: 'update',
    });
    expect(JSON.parse(String(rows[1].fields_json))).toEqual([
      { field: 'title', before: 'Original', after: 'Revised' },
    ]);
    await service.archiveTask(task.id);
    await service.restoreTask(task.id);
    expect(db.prepare('SELECT count(*) AS n FROM task_changes').get()?.n).toBe(2);
    await service.deleteTask(task.id);
    expect(db.prepare('SELECT count(*) AS n FROM task_changes').get()?.n).toBe(0);
  });

  it('rolls the task back if the change record cannot commit', async () => {
    const task = await service.createTask({ title: 'Before' });
    const db = fixture.database.getConnection();
    db.exec(
      "CREATE TEMP TRIGGER fail_change BEFORE INSERT ON task_changes BEGIN SELECT RAISE(ABORT,'history unavailable'); END;"
    );
    await expect(
      service.updateTask(task.id, { title: 'After', expectedRevision: 1 })
    ).rejects.toThrow('history unavailable');
    expect(await service.getTask(task.id)).toMatchObject({ title: 'Before', revision: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM task_changes').get()?.n).toBe(1);
  });

  it('restores a single historical field while retaining later ownership and rejecting a stale preview', async () => {
    const identities = new IdentityService({
      sqliteDatabase: fixture.database,
      audit: async () => {},
      activity: { logActivity: vi.fn().mockResolvedValue(undefined) },
    });
    const { user, workspace } = identities.ensureOwnerSetup({ displayName: 'Alex' });
    const task = await service.createTask({ title: 'First' });
    await service.updateTask(task.id, { title: 'Second', expectedRevision: 1 });
    const change = (await service.taskHistory(task.id, true))?.entries[0].fields.find(
      (field) => field.field === 'title'
    );
    if (!change || change.redacted || !change.before) throw new Error('Expected title history');
    const assignment = {
      workspaceId: workspace.id,
      workspaceCreatedAt: workspace.createdAt,
      assigneeId: user.id,
    };
    await service.updateTask(task.id, { assignment, expectedRevision: 2 });
    await expect(
      service.updateTask(task.id, { title: change.before, expectedRevision: 2 })
    ).rejects.toThrow(/has changed/);
    const saved = await service.updateTask(task.id, { title: change.before, expectedRevision: 3 });
    expect(saved).toMatchObject({ revision: 4, title: 'First', assignment });
    expect((await service.taskHistory(task.id, true))?.entries[0].fields).toEqual([
      { field: 'title', before: 'Second', after: 'First' },
    ]);
  });

  it('keeps advisory checks light and consumes human acceptance on the gated move', async () => {
    const identities = new IdentityService({
      sqliteDatabase: fixture.database,
      audit: async () => {},
      activity: { logActivity: vi.fn().mockResolvedValue(undefined) },
    });
    const { workspace, user } = identities.ensureOwnerSetup({ displayName: 'Sam' });
    const assignment = {
      workspaceId: 'local',
      workspaceCreatedAt: workspace.createdAt,
      reviewerId: user.id,
    };
    const auth = {
      userId: user.id,
      role: 'admin' as const,
      actorType: 'user' as const,
      workspaceId: 'local',
      authMethod: 'session' as const,
      isLocalhost: true,
    };
    const config = vi
      .spyOn(FileTransitionHooksConfigRepository.prototype, 'read')
      .mockResolvedValue({
        enabled: true,
        rules: [
          {
            id: 'review',
            name: 'Review',
            enabled: true,
            from: '*',
            to: 'done',
            projects: ['Scoped'],
            actions: [],
            gates: [
              { id: 'human', name: 'Approval', type: 'require-human-approval', enabled: true },
              {
                id: 'proof',
                name: 'Proof',
                type: 'require-verified-output',
                enabled: true,
                advisory: true,
              },
            ],
          },
        ],
      });
    try {
      const plain = await service.createTask({ title: 'Plain' });
      expect((await service.updateTask(plain.id, { status: 'done' }))?.status).toBe('done');
      await expect(
        service.createTask({ title: 'Skip', status: 'done', project: 'Scoped' })
      ).rejects.toThrow(/reviewer/);
      const t = await service.createTask({ title: 'AI draft', project: 'Scoped', assignment });
      const attempt = { id: 'draft', agent: 'openclaw' as const, status: 'complete' as const };
      await service.updateTask(t.id, { attempt });
      await expect(
        service.updateTask(t.id, { status: 'done', project: 'Another' })
      ).rejects.toThrow(/reviewer/);
      await expect(
        service.updateTask(t.id, { status: 'done', review: { decision: 'approved' } })
      ).rejects.toThrow();
      const reviewed = await service.reviewWork(
        t.id,
        { action: 'review-work', decision: 'approved', expectedRevision: 2, attemptId: 'draft' },
        auth
      );
      if (!reviewed) throw Error('Review missing');
      const preview = await validateTransition(reviewed, reviewed.status, 'done');
      expect(preview.allowed).toBe(true);
      expect(preview.gateResults.map((g) => g.passed)).toEqual([true, false]);
      await expect(
        service.updateTask(t.id, { status: 'done', title: 'Rewritten' })
      ).rejects.toThrow(/reviewer/);
      const completed = await service.updateTask(t.id, { status: 'done' });
      expect(completed?.review).toBeUndefined();
      expect(completed?.reviewHistory).toHaveLength(1);
      await service.updateTask(t.id, { status: 'todo' });
      await expect(service.updateTask(t.id, { status: 'done' })).rejects.toThrow(/reviewer/);
    } finally {
      config.mockRestore();
    }
  });
  it('binds checklist exceptions to the assigned reviewer, policy, revision, expiry and move', async () => {
    const identities = new IdentityService({
      sqliteDatabase: fixture.database,
      audit: async () => {},
      activity: { logActivity: vi.fn().mockResolvedValue(undefined) },
    });
    const { workspace, user } = identities.ensureOwnerSetup({ displayName: 'Alex' });
    const actor = { userId: user.id, role: 'owner' as const };
    const invite = await identities.createInvitation(
      { workspaceId: 'local', role: 'reviewer' },
      actor
    );
    const reviewer = (await identities.acceptInvitation({ token: invite.token })).user;
    const assignment = {
      workspaceId: 'local',
      workspaceCreatedAt: workspace.createdAt,
      reviewerId: reviewer.id,
    };
    const task = await service.createTask({
      title: 'Review draft',
      assignment,
      startingChecks: ['Read copy'],
    });
    const auth = {
      userId: reviewer.id,
      role: 'read-only' as const,
      actorType: 'user' as const,
      workspaceId: 'local',
      authMethod: 'session' as const,
      isLocalhost: false,
    };

    const config = vi
      .spyOn(FileTransitionHooksConfigRepository.prototype, 'read')
      .mockResolvedValue({
        enabled: true,
        rules: [
          {
            id: 'quality',
            name: 'Move',
            enabled: true,
            from: '*',
            to: 'done',
            actions: [],
            gates: [
              {
                id: 'check',
                name: 'Checklist',
                enabled: true,
                type: 'require-verification-complete',
                waivable: true,
              },
              {
                id: 'proof',
                name: 'Proof',
                enabled: true,
                type: 'require-verified-output',
                waivable: true,
              },
            ],
          },
        ],
      });
    const grant = {
      action: 'grant-exception' as const,
      gateId: 'check',
      reason: 'Reviewed separately',
      minutes: 15,
      to: 'done',
      expectedRevision: 1,
    };
    const move = () => service.updateTask(task.id, { status: 'done' });
    try {
      await expect(
        service.decideException(task.id, grant, { ...auth, role: 'agent' })
      ).rejects.toThrow(/assigned/);
      await expect(
        service.decideException(task.id, { ...grant, gateId: 'proof' }, auth)
      ).rejects.toThrow(/unavailable/);
      const granted = await service.decideException(task.id, grant, auth);
      expect(
        (await service.previewMove(granted!, 'done')).failedGates.map((r) => r.gate.id)
      ).toEqual(['proof']);
      await expect(move()).rejects.toThrow(/verified output/);
      await expect(service.decideException(task.id, grant, auth)).rejects.toThrow(/changed/);
      const revoke = await service.decideException(
        task.id,
        { ...grant, action: 'revoke-exception', expectedRevision: 2 },
        auth
      );
      expect(revoke?.exceptionHistory?.map((e) => e.action)).toEqual([
        'grant-exception',
        'revoke-exception',
      ]);
      await expect(move()).rejects.toThrow(/verification steps/);
      config.mockResolvedValue({
        enabled: true,
        rules: [
          {
            id: 'quality',
            name: 'Move',
            enabled: true,
            from: '*',
            to: 'done',
            actions: [],
            gates: [
              {
                id: 'check',
                name: 'Checklist',
                enabled: true,
                type: 'require-verification-complete',
                waivable: true,
              },
            ],
          },
        ],
      });
      expect((await service.previewMove(granted!, 'done')).allowed).toBe(false);
      await service.decideException(task.id, { ...grant, expectedRevision: 3 }, auth);
      await expect(
        service.updateTask(task.id, { title: 'Edited', status: 'done' })
      ).rejects.toThrow(/verification steps/);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60 * 1000);
      try {
        await expect(move()).rejects.toThrow(/verification steps/);
      } finally {
        clock.mockRestore();
      }
      expect((await move())?.status).toBe('done');
      await service.updateTask(task.id, { status: 'todo' });
      await expect(move()).rejects.toThrow(/verification steps/);
      await service.decideException(task.id, { ...grant, expectedRevision: 6 }, auth);
      await identities.updateMemberRole('local', reviewer.id, 'read-only', actor);
      await expect(move()).rejects.toThrow(/verification steps/);
      expect((await service.getTask(task.id))?.exceptionHistory).toHaveLength(4);
    } finally {
      config.mockRestore();
    }
  });
  it('consumes a workspace review once and invalidates changed work, attempts and demoted reviewers', async () => {
    const identities = new IdentityService({
      sqliteDatabase: fixture.database,
      audit: async () => {},
      activity: { logActivity: vi.fn().mockResolvedValue(undefined) },
    });
    const { workspace, user } = identities.ensureOwnerSetup({ displayName: 'Alex' });
    const actor = { userId: user.id, role: 'owner' as const };
    const invite = await identities.createInvitation(
      { workspaceId: 'local', role: 'reviewer' },
      actor
    );
    const reviewer = (await identities.acceptInvitation({ token: invite.token })).user;
    const assignment = {
      workspaceId: 'local',
      workspaceCreatedAt: workspace.createdAt,
      reviewerId: reviewer.id,
    };
    const task = await service.createTask({ title: 'Review draft', assignment });
    const auth = {
      userId: reviewer.id,
      role: 'read-only' as const,
      actorType: 'user' as const,
      workspaceId: 'local',
      authMethod: 'session' as const,
      isLocalhost: false,
    };
    const decision = {
      action: 'review-work' as const,
      decision: 'approved' as const,
      expectedRevision: 1,
      attemptId: null,
    };
    const preview = await service.previewMove(task, 'done');
    for (const workspaceRole of ['agent', 'reviewer', 'member', 'admin'] as const) {
      const session = {
        ...auth,
        workspaceRole,
        userId: workspaceRole === 'reviewer' ? reviewer.id : user.id,
      };
      const policy = explainMove(session, preview, service.moveReviewer(task, session));
      expect(policy).toMatchObject({
        role: workspaceRole,
        source: 'Workspace role',
        move: workspaceRole === 'reviewer' ? 'denied' : 'allowed',
        canReview: workspaceRole === 'reviewer',
      });
    }
    expect(service.moveReviewer(task, { ...auth, role: 'agent' }).assigned).toBe(false);
    await expect(service.reviewWork(task.id, decision, { ...auth, role: 'agent' })).rejects.toThrow(
      /assigned/
    );
    await expect(
      service.reviewWork(task.id, decision, { ...auth, userId: user.id })
    ).rejects.toThrow(/assigned/);
    const both = await Promise.allSettled([
      service.reviewWork(task.id, decision, auth),
      service.reviewWork(task.id, decision, auth),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await service.getTask(task.id))?.reviewHistory).toHaveLength(1);
    await expect(
      service.reviewWork(task.id, { ...decision, expectedRevision: 2 }, auth)
    ).rejects.toThrow(/already/);
    const next = await service.updateTask(task.id, { description: 'Revised' });
    expect(next?.review).toBeUndefined();
    await expect(service.reviewWork(task.id, decision, auth)).rejects.toThrow(/changed/);
    const attempt = { id: 'run', agent: 'openclaw' as const, status: 'running' as const };
    await service.updateTask(task.id, { attempt });
    await expect(
      service.reviewWork(task.id, { ...decision, expectedRevision: 4 }, auth)
    ).rejects.toThrow(/changed/);
    const bound = {
      ...decision,
      expectedRevision: 4,
      attemptId: 'run',
      alternatives: 'Delay publication',
    };
    const result = await service.reviewWork(task.id, bound, auth);
    expect(result?.review?.human).toMatchObject({
      reviewerId: reviewer.id,
      attemptId: 'run',
      reviewedRevision: 4,
      alternatives: 'Delay publication',
      supersedesRevision: 1,
    });
    expect(result?.reviewHistory?.map((r) => r.reviewedRevision)).toEqual([1, 4]);
    expect(result?.status).toEqual(task.status);
    await identities.updateMemberRole('local', reviewer.id, 'read-only', actor);
    expect((await service.getTask(task.id))?.review).toBeUndefined();
    expect((await service.listTasks())[0]?.review).toBeUndefined();
    await expect(
      service.reviewWork(task.id, { ...bound, expectedRevision: 5 }, auth)
    ).rejects.toThrow(/assigned/);
    const replaced = await service.updateTask(task.id, {
      expectedRevision: 5,
      assignment: { ...assignment, reviewerId: user.id },
    });
    expect(replaced?.reviewHistory).toHaveLength(2);
    expect(replaced?.review).toBeUndefined();
  });
  it('keeps human assignment independent from a running attempt and rechecks roles', async () => {
    const identities = new IdentityService({
      sqliteDatabase: fixture.database,
      audit: async () => {},
      activity: { logActivity: vi.fn().mockResolvedValue(undefined) },
    });
    const { user, workspace } = identities.ensureOwnerSetup({ displayName: 'Alex' });
    const actor = { userId: user.id, role: 'owner' as const };
    const invite = async (role: 'reviewer' | 'member' | 'read-only' | 'agent') => {
      const invitation = await identities.createInvitation(
        { workspaceId: workspace.id, role, email: role + '@example.com' },
        actor
      );
      return (await identities.acceptInvitation({ token: invitation.token })).user.id;
    };
    const member = await invite('member');
    const reviewer = await invite('reviewer');
    const viewer = await invite('read-only');
    // Legacy agents can exist in imported membership records but cannot be invited as people.
    const legacy = await identities.createInvitation(
      { workspaceId: workspace.id, role: 'member' },
      actor
    );
    const agent = (await identities.acceptInvitation({ token: legacy.token })).user.id;
    fixture.database
      .getConnection()
      .prepare("UPDATE workspace_memberships SET role='agent' WHERE user_id=?")
      .run(agent);
    const scope = { workspaceId: workspace.id, workspaceCreatedAt: workspace.createdAt };
    const assignment = {
      ...scope,
      assigneeId: user.id,
      reviewerId: reviewer,
      watcherIds: [viewer],
    };
    const task = await service.createTask({ title: 'Review itinerary', assignment });
    const attempt = {
      id: 'running',
      agent: 'openclaw' as const,
      status: 'running' as const,
      started: new Date().toISOString(),
      sessionKey: 'fixture-only',
    };
    await service.updateTask(task.id, { attempt });
    const change = fixture.database
      .getConnection()
      .prepare('SELECT * FROM task_changes WHERE revision=2')
      .get();
    expect(change?.attempt_id).toBe('running');
    expect(change?.fields_json).not.toContain('fixture-only');
    expect(JSON.parse(String(change?.fields_json))).toContainEqual({
      field: 'attempt',
      redacted: true,
    });
    const next = { ...assignment, assigneeId: member };
    await expect(service.updateTask(task.id, { assignment: next })).rejects.toThrow(/revision/);
    const updated = await service.updateTask(task.id, { assignment: next, expectedRevision: 2 });
    expect(updated?.assignment).toEqual(next);
    expect(updated?.attempt).toEqual(attempt);
    await expect(
      service.updateTask(task.id, { assignment: null, expectedRevision: 2 })
    ).rejects.toThrow(/changed/);
    for (const patch of [
      { workspaceId: 'elsewhere' },
      { workspaceCreatedAt: 'old-store' },
      { assigneeId: reviewer },
      { assigneeId: agent },
      { reviewerId: viewer },
      { watcherIds: [agent] },
      { watcherIds: [viewer, viewer] },
    ]) {
      await expect(
        service.updateTask(task.id, { assignment: { ...next, ...patch }, expectedRevision: 3 })
      ).rejects.toThrow();
    }
    await identities.removeMember('local', member, actor);
    await expect(
      service.updateTask(task.id, { assignment: next, expectedRevision: 3 })
    ).rejects.toThrow(/eligible/);
    expect((await service.getTask(task.id))?.revision).toBe(3);
    await service.updateTask(task.id, { assignment: null, expectedRevision: 3 });
    const cleared = await service.getTask(task.id);
    expect(cleared?.assignment).toBeUndefined();
    expect(cleared?.attempt).toEqual(attempt);
  });

  it('patches the current attempt without overwriting a newer status', async () => {
    const task = await service.createTask({ title: 'SQLite OpenClaw task' });
    await service.updateTask(task.id, {
      attempt: {
        id: 'attempt_001',
        agent: 'openclaw',
        status: 'complete',
        started: '2026-01-26T11:00:00.000Z',
        ended: '2026-01-26T11:01:00.000Z',
      },
    });

    const patched = await service.patchTaskAttempt(task.id, 'attempt_001', {
      sessionKey: 'agent:main:subagent:child-123',
    });

    expect(patched?.attempt).toMatchObject({
      id: 'attempt_001',
      status: 'complete',
      ended: '2026-01-26T11:01:00.000Z',
      sessionKey: 'agent:main:subagent:child-123',
    });
  });

  it('round-trips provider runtime manifests in current and historical attempts', async () => {
    const task = await service.createTask({ title: 'SQLite manifest-backed attempt' });
    const manifest = providerRuntimeManifestFixture();
    const attempt = {
      id: 'attempt_manifest',
      agent: 'codex',
      status: 'complete' as const,
      provider: 'codex-cli',
      providerRuntimeManifest: manifest,
    };

    await service.updateTask(task.id, { attempt, attempts: [attempt] });
    const reloaded = await service.getTask(task.id);

    expect(reloaded?.attempt?.providerRuntimeManifest).toEqual(manifest);
    expect(reloaded?.attempts?.[0]?.providerRuntimeManifest?.digest).toBe(manifest.digest);
  });

  it('checks the archive preview and keeps earlier edits after a concurrent restore', async () => {
    const task = await service.createTask({ title: 'First' });
    await service.updateTask(task.id, { title: 'Second' });
    const history = await service.taskHistory(task.id, true);
    await service.archiveTask(task.id);
    const archived = await service.getArchivedTask(task.id);
    await expect(
      service.restoreTask(task.id, { updated: 'stale', status: 'todo' })
    ).rejects.toThrow(/changed/);
    const move = () =>
      service.restoreTask(task.id, { updated: archived?.updated ?? '', status: 'todo' });
    const results = await Promise.all([move(), move()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await service.taskHistory(task.id, true))?.entries).toEqual(history?.entries);
    expect(await service.getTask(task.id)).toMatchObject({ status: 'todo', title: 'Second' });
  });

  it('archives, lists archived tasks, restores, and deletes without task files', async () => {
    const task = await service.createTask({ title: 'Archive SQLite task' });
    const deletedAt = new Date().toISOString();
    const purgeAfter = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    expect(
      await service.archiveTask(task.id, {
        deletedAt,
        deletedBy: 'service:test',
        purgeAfter,
      })
    ).toBe(true);
    expect(await service.getTask(task.id)).toBeNull();

    const archived = await service.listArchivedTasks();
    expect(archived.map((archivedTask) => archivedTask.id)).toEqual([task.id]);
    expect(archived[0]).toMatchObject({ deletedAt, deletedBy: 'service:test', purgeAfter });

    const restored = await service.restoreTask(task.id);
    expect(restored?.id).toBe(task.id);
    expect(restored?.status).toBe('done');
    expect(restored?.deletedAt).toBeUndefined();
    expect(restored?.deletedBy).toBeUndefined();
    expect(restored?.purgeAfter).toBeUndefined();
    expect(await service.listArchivedTasks()).toEqual([]);

    expect(await service.deleteTask(task.id)).toBe(true);
    expect(await service.getTask(task.id)).toBeNull();
    await expect(fs.readdir(archiveDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('enforces expired and invalid restore windows in SQLite mode', async () => {
    const expired = await service.createTask({ title: 'Expired SQLite restore' });
    expect(
      await service.archiveTask(expired.id, {
        deletedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
        deletedBy: 'service:test',
        purgeAfter: new Date(Date.now() - 1000).toISOString(),
      })
    ).toBe(true);
    expect(await service.restoreTask(expired.id)).toBeNull();

    const invalid = await service.createTask({ title: 'Invalid SQLite restore' });
    expect(
      await service.archiveTask(invalid.id, {
        deletedAt: new Date().toISOString(),
        deletedBy: 'service:test',
        purgeAfter: 'not-a-date',
      })
    ).toBe(true);
    expect(await service.restoreTask(invalid.id)).toBeNull();
  });
});

function providerRuntimeManifestFixture() {
  return {
    schemaVersion: 'provider-runtime-manifest/v1' as const,
    probeRevision: 1 as const,
    provider: 'codex-cli',
    adapter: 'codex-cli',
    protocolVersion: 'codex-exec-json/v1',
    providerVersion: 'codex-cli 0.144.0',
    models: ['gpt-5.5'],
    capabilities: [
      {
        id: 'run.start',
        state: 'supported' as const,
        source: 'contract-test' as const,
        reason: 'Fixture launch support.',
      },
    ],
    probe: {
      state: 'ready' as const,
      probedAt: '2026-07-16T00:00:00.000Z',
      source: 'codex --version',
      diagnostics: [],
    },
    digest: `sha256:${'a'.repeat(64)}`,
  };
}
