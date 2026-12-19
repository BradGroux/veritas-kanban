import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext, AuthenticatedRequest } from '../../middleware/auth.js';
import { errorHandler } from '../../middleware/error-handler.js';
import { PiHelper } from '../../services/pi-helper.js';

const {
  mockStartAgent,
  mockPreviewAgentLaunch,
  mockStopAgent,
  mockInterruptConversation,
  mockSendMessage,
  mockRewindWorkspaceCheckpoint,
  mockResumeConversation,
  mockFollowUpConversation,
  mockForkConversation,
  mockCompactConversation,
  mockArchiveConversation,
  mockCloseConversation,
  mockCompleteAgent,
  mockGetAgentStatus,
  mockAssertActiveRunControl,
  mockRecordBudgetUsage,
  mockGetRunEvents,
  mockGetTask,
  mockTelemetryEmit,
  mockScanWorkspaceTrust,
  mockRecordWorkspaceTrustDecision,
  mockRevokeWorkspaceTrustDecision,
  mockPiSpawn,
  mockPiReadiness,
  mockPiIdentity,
  mockPiEntries,
  mockPiRemove,
  mockResolveMembership,
} = vi.hoisted(() => ({
  mockStartAgent: vi.fn(),
  mockPreviewAgentLaunch: vi.fn(),
  mockStopAgent: vi.fn(),
  mockInterruptConversation: vi.fn(),
  mockSendMessage: vi.fn(),
  mockRewindWorkspaceCheckpoint: vi.fn(),
  mockResumeConversation: vi.fn(),
  mockFollowUpConversation: vi.fn(),
  mockForkConversation: vi.fn(),
  mockCompactConversation: vi.fn(),
  mockArchiveConversation: vi.fn(),
  mockCloseConversation: vi.fn(),
  mockCompleteAgent: vi.fn(),
  mockGetAgentStatus: vi.fn(),
  mockAssertActiveRunControl: vi.fn(),
  mockRecordBudgetUsage: vi.fn(),
  mockGetRunEvents: vi.fn(),
  mockGetTask: vi.fn(),
  mockTelemetryEmit: vi.fn(),
  mockScanWorkspaceTrust: vi.fn(),
  mockRecordWorkspaceTrustDecision: vi.fn(),
  mockRevokeWorkspaceTrustDecision: vi.fn(),
  mockPiSpawn: vi.fn(),
  mockPiReadiness: vi.fn(),
  mockPiIdentity: vi.fn(),
  mockPiEntries: vi.fn(),
  mockPiRemove: vi.fn(),
  mockResolveMembership: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: mockPiSpawn,
}));

vi.mock('../../services/pi-boundary.js', () => ({ piRuntimeIdentity: mockPiIdentity }));
vi.mock('../../services/pi-readiness.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/pi-readiness.js')>()),
  checkLocalPi: mockPiReadiness,
}));
vi.mock('../../services/identity-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/identity-service.js')>()),
  getIdentityService: () => ({ resolveActiveMembership: mockResolveMembership }),
}));

vi.mock('../../storage/fs-helpers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../storage/fs-helpers.js')>();
  const authDir = join(homedir(), '.pi', 'agent');
  return {
    ...actual,
    lstat: async (path: string) => ({
      uid: process.getuid?.(),
      mode: 0o600,
      nlink: 1,
      isDirectory: () => path === authDir,
      isFile: () => path === join(authDir, 'auth.json'),
    }),
    realpath: async (path: string) => path,
    readdir: mockPiEntries,
    mkdtemp: async () => '/private/synthetic-pi-helper',
    rm: mockPiRemove,
  };
});

vi.mock('../../services/clawdbot-agent-service.js', () => ({
  AgentReadinessError: class AgentReadinessError extends Error {
    constructor(
      public readiness: unknown,
      message = 'Task readiness override required'
    ) {
      super(message);
    }
  },
  clawdbotAgentService: {
    startAgent: mockStartAgent,
    previewAgentLaunch: mockPreviewAgentLaunch,
    stopAgent: mockStopAgent,
    interruptConversation: mockInterruptConversation,
    sendMessage: mockSendMessage,
    rewindWorkspaceCheckpoint: mockRewindWorkspaceCheckpoint,
    resumeConversation: mockResumeConversation,
    followUpConversation: mockFollowUpConversation,
    forkConversation: mockForkConversation,
    compactConversation: mockCompactConversation,
    archiveConversation: mockArchiveConversation,
    closeConversation: mockCloseConversation,
    completeAgent: mockCompleteAgent,
    getAgentStatus: mockGetAgentStatus,
    assertRunControl: vi.fn(),
    assertActiveRunControl: mockAssertActiveRunControl,
    recordBudgetUsage: mockRecordBudgetUsage,
    listPendingRequests: vi.fn(),
    listAttempts: vi.fn(),
    getAttemptLog: vi.fn(),
    getRunEvents: mockGetRunEvents,
  },
}));

vi.mock('../../services/task-service.js', () => ({
  getTaskService: () => ({ getTask: mockGetTask }),
}));

vi.mock('../../services/telemetry-service.js', () => ({
  getTelemetryService: () => ({ emit: mockTelemetryEmit }),
}));

vi.mock('../../services/workspace-execution-trust-service.js', () => ({
  getWorkspaceExecutionTrustService: () => ({
    scan: mockScanWorkspaceTrust,
    recordDecision: mockRecordWorkspaceTrustDecision,
    revoke: mockRevokeWorkspaceTrustDecision,
  }),
}));

import { agentRoutes } from '../../routes/agents.js';

function auth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    role: 'agent',
    isLocalhost: false,
    authMethod: 'device-session',
    permissions: ['agent:write'],
    clientMode: 'desktop-remote',
    capabilities: ['desktop:remote', 'agent:run:scoped'],
    ...overrides,
  };
}

function createApp(authContext: AuthContext | undefined) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthenticatedRequest).auth = authContext;
    next();
  });
  app.use('/api/agents', agentRoutes);
  app.use(errorHandler);
  return app;
}

describe('Pi helper', () => {
  const base = '/api/agents/task_pi/pi';
  const fixtureText = '  Synthetic prompt.\nKeep exact whitespace.  ';
  const model = 'gpt-6-luna';
  const owner = {
    role: 'admin',
    installationOwner: true,
    authMethod: 'session',
    authenticatedAt: '2026-12-01T12:00:00.000Z',
    isLocalhost: true,
    userId: 'local-user',
    workspaceId: 'local',
  } satisfies AuthContext;

  function usePi(
    reply?: (emit: (event: Record<string, unknown>) => void, promptId: string) => void
  ) {
    const sent = vi.fn();
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr: new PassThrough(),
      stdin: new Writable({
        write(chunk, _encoding, done) {
          const command = JSON.parse(String(chunk));
          sent(command);
          const emit = (event: Record<string, unknown>) =>
            stdout.write(JSON.stringify(event) + '\n');
          setImmediate(() => reply?.(emit, command.id));
          done();
        },
      }),
      kill: vi.fn(() => {
        child.emit('close');
        return true;
      }),
      exitCode: null,
      signalCode: null,
    });
    mockPiSpawn.mockReturnValue(child);
    return { child, sent };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('TRUST_PROXY', 'false');
    vi.stubEnv('VERITAS_REMOTE_MODE', 'false');
    vi.stubEnv('VERITAS_STORAGE', 'file');
    mockGetTask.mockImplementation(async (id) => ({ id, description: 'Synthetic private task' }));
    mockPiReadiness.mockResolvedValue({ version: '1.10.0', protocol: 'compatible' });
    mockPiIdentity.mockResolvedValue({ node: '/synthetic/node', path: '/synthetic/pi' });
    mockPiEntries.mockResolvedValue(['auth.json']);
  });

  afterEach(() => vi.unstubAllEnvs());

  it('previews the exact text and sends it once using the pinned isolated RPC launch', async () => {
    const { sent } = usePi((emit, id) => {
      emit({
        type: 'response',
        id,
        command: 'prompt',
        success: true,
        data: { disposition: 'started' },
      });
      emit({ type: 'agent_start' });
      emit({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Synthetic answer' }],
          stopReason: 'stop',
          usage: { input: 3, output: 5, cacheRead: 9 },
        },
      });
      emit({ type: 'agent_end' });
      emit({ type: 'agent_settled', aborted: false });
    });
    const app = createApp(owner);
    const preview = await request(app)
      .post(base + '/preview')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')

      .send({ model, text: fixtureText })
      .expect(200);
    const { confirmation } = preview.body;
    expect(preview.body).toEqual({ confirmation: expect.any(String), model, prompt: fixtureText });
    expect(preview.headers['cache-control']).toContain('no-store');
    expect(mockPiSpawn).not.toHaveBeenCalled();
    expect(mockPiReadiness).not.toHaveBeenCalled();

    const run = await request(app)
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')

      .send({ confirmation })
      .expect(200);
    expect(run.headers['content-type']).toContain('application/x-ndjson');
    expect(
      run.text
        .trim()
        .split('\n')
        .map((line: string) => JSON.parse(line))
    ).toEqual([
      { type: 'progress', stage: 'checking' },
      { type: 'progress', stage: 'started' },
      { type: 'progress', stage: 'agent_end' },
      { type: 'usage', input: 3, output: 5 },
      { type: 'result', text: 'Synthetic answer' },
    ]);
    expect(sent).toHaveBeenCalledExactlyOnceWith({
      type: 'prompt',
      id: expect.any(String),
      message: fixtureText,
    });
    expect(mockPiSpawn).toHaveBeenCalledExactlyOnceWith(
      '/synthetic/node',
      expect.arrayContaining([
        '/synthetic/pi',
        '--no-approve',
        '--no-tools',
        '--no-session',
        '--no-context-files',
        'openai-codex',
        model,
      ]),
      {
        cwd: '/private/synthetic-pi-helper',
        shell: false,
        stdio: 'pipe',
        env: {
          HOME: '/private/synthetic-pi-helper',
          TMPDIR: '/private/synthetic-pi-helper',
          PI_CODING_AGENT_DIR: join(homedir(), '.pi', 'agent'),
          PI_SKIP_VERSION_CHECK: '1',
          PI_OFFLINE: '1',
          PATH: expect.any(String),
        },
      }
    );
    expect(mockPiRemove).toHaveBeenCalledExactlyOnceWith('/private/synthetic-pi-helper', {
      recursive: true,
      force: true,
    });
    await request(app)
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')

      .send({ confirmation })
      .expect(409);
    expect(mockPiSpawn).toHaveBeenCalledTimes(1);
    expect(mockStartAgent).not.toHaveBeenCalled();
    expect(mockTelemetryEmit).not.toHaveBeenCalled();
  });

  it('rejects crossed callers, tasks, and origins and rechecks existing task and personal authority', async () => {
    const app = createApp({ ...owner, authMethod: 'disabled', installationOwner: false });
    const { body } = await request(app)
      .post(base + '/preview')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')

      .send({ model, text: fixtureText })
      .expect(200);
    const payload = { confirmation: body.confirmation };
    await request(app)
      .post(base + '/preview')
      .send({ model, text: fixtureText })
      .expect(403);
    await request(app)
      .post(base + '/preview')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3101')
      .send({ model, text: fixtureText })
      .expect(403);
    await request(app)
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')
      .set('Origin', 'http://localhost:3101')
      .send(payload)
      .expect(403);
    await request(app)
      .post('/api/agents/task_other/pi/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')

      .send(payload)
      .expect(409);
    await request(createApp(owner))
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')

      .send(payload)
      .expect(409);
    await request(app)
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')
      .set('X-Forwarded-For', '203.0.113.7')
      .send(payload)
      .expect(403);
    await request(createApp({ ...owner, workspaceRole: 'owner' }))
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')
      .send(payload)
      .expect(403);
    await request(createApp({ ...owner, authMethod: 'api-key' }))
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')
      .send(payload)
      .expect(403);
    await request(app)
      .post(base + '/preview')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')
      .send({ model, text: 'x'.repeat(4001) })
      .expect(400);

    vi.stubEnv('VERITAS_STORAGE', 'sqlite');
    mockResolveMembership.mockReturnValue({
      workspace: { mode: 'shared' },
      membership: { role: 'owner' },
    });
    await request(app)
      .post(base + '/preview')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')
      .send({ model, text: fixtureText })
      .expect(403);
    await request(app)
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')
      .send(payload)
      .expect(403);
    mockResolveMembership.mockReturnValue({
      workspace: { mode: 'local' },
      membership: { role: 'owner' },
    });
    mockGetTask.mockResolvedValue({ id: 'task_pi', deletedAt: '2026-12-01' });
    await request(app)
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')
      .send(payload)
      .expect(404);
    expect(mockPiReadiness).not.toHaveBeenCalled();
    expect(mockPiSpawn).not.toHaveBeenCalled();
  });

  it('terminates a retry, emits a safe error, and requires a fresh confirmation', async () => {
    const { child } = usePi((emit, id) => {
      emit({
        type: 'response',
        id,
        command: 'prompt',
        success: true,
        data: { disposition: 'started' },
      });
      emit({ type: 'agent_start' });
      emit({ type: 'auto_retry_start', errorMessage: 'Synthetic diagnostic detail' });
    });
    const app = createApp(owner);
    const { body } = await request(app)
      .post(base + '/preview')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')

      .send({ model, text: fixtureText })
      .expect(200);
    const response = await request(app)
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')

      .send({ confirmation: body.confirmation })
      .expect(200);
    expect(response.text).not.toContain('Synthetic diagnostic detail');
    expect(
      response.text
        .trim()
        .split('\n')
        .map((line: string) => JSON.parse(line))
        .at(-1)
    ).toEqual({
      type: 'error',
      message: 'Pi could not complete the request. Check your ChatGPT login and model access.',
    });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    await request(app)
      .post(base + '/run')
      .set('Host', 'localhost:3100')
      .set('Origin', 'http://localhost:3100')

      .send({ confirmation: body.confirmation })
      .expect(409);
    expect(mockPiSpawn).toHaveBeenCalledTimes(1);
  });

  it('leaves execution idle when Pi is missing', async () => {
    mockPiReadiness.mockResolvedValueOnce({ executable: 'missing' });
    const helper = new PiHelper();
    const scope = { caller: 'local', taskId: 'task_pi' };
    const review = helper.preview(scope, model, fixtureText);
    const emit = vi.fn();
    await helper.run(scope, review.confirmation, new AbortController().signal, emit);
    expect(emit).toHaveBeenLastCalledWith({
      type: 'error',
      message: expect.stringContaining('Pi 1.10.0'),
    });
    expect(mockPiSpawn).not.toHaveBeenCalled();
  });

  it('limits active runs, cleans up on cancellation, and rejects an expired confirmation', async () => {
    const { child } = usePi();
    const helper = new PiHelper();
    const scope = { caller: 'synthetic-owner', taskId: 'task_pi' };
    const signal = new AbortController();
    const first = helper.preview(scope, model, fixtureText);
    const second = helper.preview(scope, model, fixtureText);
    const expired = helper.preview(scope, model, fixtureText);
    const events = vi.fn();
    const running = helper.run(scope, first.confirmation, signal.signal, events);
    await expect(helper.run(scope, second.confirmation, signal.signal, events)).rejects.toThrow(
      'A Pi helper run is already active.'
    );
    await vi.waitFor(() => expect(mockPiSpawn).toHaveBeenCalledTimes(1));
    signal.abort();
    await running;
    expect(events).toHaveBeenCalledExactlyOnceWith({ type: 'progress', stage: 'checking' });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(mockPiRemove).toHaveBeenCalledTimes(1);
    await expect(helper.run(scope, second.confirmation, signal.signal, events)).rejects.toThrow(
      'Pi confirmation expired or is unavailable.'
    );
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_001);
    try {
      await expect(
        helper.run(scope, expired.confirmation, new AbortController().signal, events)
      ).rejects.toThrow('Pi confirmation expired or is unavailable.');
    } finally {
      now.mockRestore();
    }
    expect(mockPiSpawn).toHaveBeenCalledTimes(1);
  });
});

describe('agent local capability enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStartAgent.mockResolvedValue({ taskId: 'task_1', agent: 'codex', status: 'running' });
    mockPreviewAgentLaunch.mockResolvedValue({
      manifest: {
        digest: `sha256:${'a'.repeat(64)}`,
        enforcement: { enforceable: true, blockers: [] },
      },
    });
    mockStopAgent.mockResolvedValue(undefined);
    mockInterruptConversation.mockResolvedValue({
      action: 'interrupt',
      attemptId: 'attempt_1',
      delivered: true,
    });
    mockSendMessage.mockResolvedValue({ delivered: true, note: 'delivered' });
    mockRewindWorkspaceCheckpoint.mockResolvedValue({
      status: 'approval-required',
      approval: { id: 'approval_rewind_1', status: 'pending' },
    });
    mockResumeConversation.mockResolvedValue({
      taskId: 'task_1',
      attemptId: 'attempt_2',
      status: 'running',
    });
    mockFollowUpConversation.mockResolvedValue({
      taskId: 'task_1',
      attemptId: 'attempt_2',
      status: 'running',
    });
    mockForkConversation.mockResolvedValue({
      taskId: 'task_1',
      attemptId: 'attempt_2',
      status: 'running',
    });
    mockCompactConversation.mockResolvedValue({
      action: 'compact',
      attemptId: 'attempt_1',
      delivered: true,
    });
    mockArchiveConversation.mockResolvedValue({
      action: 'archive',
      attemptId: 'attempt_1',
      delivered: true,
    });
    mockCloseConversation.mockResolvedValue({
      action: 'close',
      attemptId: 'attempt_1',
      delivered: true,
    });
    mockCompleteAgent.mockResolvedValue(undefined);
    mockGetAgentStatus.mockReturnValue(null);
    mockAssertActiveRunControl.mockResolvedValue(undefined);
    mockRecordBudgetUsage.mockResolvedValue(undefined);
    mockGetRunEvents.mockResolvedValue({
      schemaVersion: 'run-event/v1',
      taskId: 'task_1',
      attemptId: 'attempt_1',
      events: [],
      nextCursor: 12,
      hasMore: false,
    });
    mockGetTask.mockResolvedValue({
      id: 'task_1',
      project: 'veritas',
      attempt: { id: 'attempt_1', agent: 'codex' },
      git: { worktreePath: '/tmp/task_1' },
    });
    mockTelemetryEmit.mockImplementation(async (event) => ({ id: 'event_1', ...event }));
    mockScanWorkspaceTrust.mockResolvedValue({
      inventory: { digest: `sha256:${'1'.repeat(64)}` },
    });
    mockRecordWorkspaceTrustDecision.mockResolvedValue({
      id: 'workspace-decision-1',
      mode: 'trusted',
    });
    mockRevokeWorkspaceTrustDecision.mockResolvedValue({
      id: 'workspace-decision-2',
      mode: 'revoked',
    });
  });

  it('requires local authority to view or change execution ownership', async () => {
    const app = createApp(auth());
    await request(app).get('/api/agents/task_1/handoff').expect(403);
    await request(app).post('/api/agents/task_1/handoff').send({}).expect(403);
    expect(mockGetTask).not.toHaveBeenCalled();
  });
  it('denies remote Rex discovery and viewer creation before accessing tasks', async () => {
    const app = createApp(auth());
    await request(app).get('/api/agents/task_1/rex').expect(403);
    await request(app).post('/api/agents/task_1/rex').send({}).expect(403);
    expect(mockGetTask).not.toHaveBeenCalled();
  });

  it('rejects remote sessions without a local-agent capability before starting agents', async () => {
    const response = await request(createApp(auth()))
      .post('/api/agents/task_1/start')
      .send({ agent: 'codex' });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      code: 'FORBIDDEN',
      message: 'Local agent controls are disabled for this session',
    });
    expect(mockStartAgent).not.toHaveBeenCalled();
  });

  it('allows local desktop sessions to start agents', async () => {
    const response = await request(
      createApp(auth({ clientMode: 'desktop-local', capabilities: ['desktop:local'] }))
    )
      .post('/api/agents/task_1/start')
      .send({ agent: 'codex', phase: 'implement' });

    expect(response.status).toBe(201);
    expect(mockStartAgent).toHaveBeenCalledWith('task_1', 'codex', {
      profileId: undefined,
      overrideReason: undefined,
      sandboxPresetId: undefined,
      budget: undefined,
      requiredRuntimeCapabilities: undefined,
      commitPolicy: undefined,
      phase: 'implement',
      parentAttemptId: undefined,
      admissionIdempotencyKey: undefined,
    });
  });

  it('validates and forwards the idempotency header before agent dispatch', async () => {
    const app = createApp(auth({ clientMode: 'desktop-local', capabilities: ['desktop:local'] }));
    const response = await request(app)
      .post('/api/agents/task_1/start')
      .set('X-Idempotency-Key', 'launch-request-123')
      .send({ agent: 'codex', idempotencyKey: 'body-request-456' });

    expect(response.status).toBe(201);
    expect(mockStartAgent).toHaveBeenCalledWith(
      'task_1',
      'codex',
      expect.objectContaining({ admissionIdempotencyKey: 'launch-request-123' })
    );

    const invalid = await request(app)
      .post('/api/agents/task_1/start')
      .set('X-Idempotency-Key', 'short')
      .send({ agent: 'codex' });
    expect(invalid.status).toBe(400);
    expect(mockStartAgent).toHaveBeenCalledTimes(1);
  });

  it('previews launch evidence without dispatching an agent', async () => {
    const app = createApp(auth({ clientMode: 'desktop-local', capabilities: ['desktop:local'] }));
    const response = await request(app)
      .post('/api/agents/task_1/launch-preview')
      .send({ agent: 'codex', phase: 'explore', parentAttemptId: 'attempt_parent' });

    expect(response.status).toBe(200);
    expect(response.body.manifest.digest).toBe(`sha256:${'a'.repeat(64)}`);
    expect(mockPreviewAgentLaunch).toHaveBeenCalledWith('task_1', 'codex', {
      profileId: undefined,
      overrideReason: undefined,
      sandboxPresetId: undefined,
      budget: undefined,
      requiredRuntimeCapabilities: undefined,
      commitPolicy: undefined,
      phase: 'explore',
      parentAttemptId: 'attempt_parent',
    });
    expect(mockStartAgent).not.toHaveBeenCalled();
  });

  it('requires local agent capability for launch preview', async () => {
    const response = await request(createApp(auth()))
      .post('/api/agents/task_1/launch-preview')
      .send({ agent: 'codex' });

    expect(response.status).toBe(403);
    expect(mockPreviewAgentLaunch).not.toHaveBeenCalled();
  });

  it('scans and mutates trust only for the task registered worktree', async () => {
    const app = createApp(
      auth({
        userId: 'operator_1',
        clientMode: 'desktop-local',
        capabilities: ['desktop:local'],
      })
    );
    const inventoryDigest = `sha256:${'1'.repeat(64)}`;

    const scan = await request(app).get('/api/agents/task_1/workspace-trust');
    expect(scan.status).toBe(200);
    expect(mockScanWorkspaceTrust).toHaveBeenCalledWith('/tmp/task_1');

    const decision = await request(app).post('/api/agents/task_1/workspace-trust/decisions').send({
      mode: 'trusted',
      inventoryDigest,
      reason: 'Reviewed exact inventory',
    });
    expect(decision.status).toBe(201);
    expect(mockRecordWorkspaceTrustDecision).toHaveBeenCalledWith(
      '/tmp/task_1',
      {
        mode: 'trusted',
        inventoryDigest,
        reason: 'Reviewed exact inventory',
      },
      'operator_1'
    );

    const revoke = await request(app).post('/api/agents/task_1/workspace-trust/revoke').send({
      inventoryDigest,
      reason: 'Authorization withdrawn',
    });
    expect(revoke.status).toBe(200);
    expect(mockRevokeWorkspaceTrustDecision).toHaveBeenCalledWith(
      '/tmp/task_1',
      {
        inventoryDigest,
        reason: 'Authorization withdrawn',
      },
      'operator_1'
    );
  });

  it('returns the same readiness validation evidence for preview as start', async () => {
    const { AgentReadinessError } = await import('../../services/clawdbot-agent-service.js');
    const readiness = {
      ready: false,
      missingRequired: [{ id: 'acceptance', label: 'Acceptance criteria' }],
    };
    mockPreviewAgentLaunch.mockRejectedValue(new AgentReadinessError(readiness));

    const response = await request(
      createApp(auth({ clientMode: 'desktop-local', capabilities: ['desktop:local'] }))
    )
      .post('/api/agents/task_1/launch-preview')
      .send({ agent: 'codex' });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { readiness },
    });
  });

  it('validates and forwards an explicit run commit policy', async () => {
    const app = createApp(auth({ clientMode: 'desktop-local', capabilities: ['desktop:local'] }));
    const response = await request(app)
      .post('/api/agents/task_1/start')
      .send({ agent: 'codex', commitPolicy: 'forbidden' });

    expect(response.status).toBe(201);
    expect(mockStartAgent).toHaveBeenCalledWith(
      'task_1',
      'codex',
      expect.objectContaining({ commitPolicy: 'forbidden' })
    );

    const invalid = await request(app)
      .post('/api/agents/task_1/start')
      .send({ agent: 'codex', commitPolicy: 'sometimes' });
    expect(invalid.status).toBe(400);
  });

  it('validates and forwards required runtime capabilities', async () => {
    const app = createApp(auth({ clientMode: 'desktop-local', capabilities: ['desktop:local'] }));
    const response = await request(app)
      .post('/api/agents/task_1/start')
      .send({ agent: 'codex', requiredRuntimeCapabilities: ['tool.mcp'] });

    expect(response.status).toBe(201);
    expect(mockStartAgent).toHaveBeenCalledWith(
      'task_1',
      'codex',
      expect.objectContaining({ requiredRuntimeCapabilities: ['tool.mcp'] })
    );

    const invalid = await request(app)
      .post('/api/agents/task_1/start')
      .send({ agent: 'codex', requiredRuntimeCapabilities: ['INVALID CAPABILITY'] });
    expect(invalid.status).toBe(400);
  });

  it('returns capability-derived controls with agent status', async () => {
    mockGetAgentStatus.mockReturnValue({
      taskId: 'task_1',
      attemptId: 'attempt_1',
      agent: 'codex',
      status: 'running',
      providerRuntimeManifest: { digest: 'sha256:fixture' },
      controls: {
        manifestDigest: 'sha256:fixture',
        controls: [
          {
            action: 'stop',
            capabilityId: 'run.stop',
            state: 'unsupported',
            available: false,
            advisory: false,
            reason: 'Provider cannot stop this run.',
          },
        ],
      },
    });

    const response = await request(createApp(auth())).get('/api/agents/task_1/status');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      running: true,
      controls: {
        controls: [expect.objectContaining({ action: 'stop', available: false })],
      },
    });
  });

  it('allows explicitly authorized remote sessions to stop agents', async () => {
    const response = await request(
      createApp(auth({ capabilities: ['desktop:remote', 'agent:run:local'] }))
    )
      .post('/api/agents/task_1/stop')
      .send({ attemptId: 'attempt_1' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ stopped: true });
    expect(mockStopAgent).toHaveBeenCalledWith('task_1', 'attempt_1');
  });

  it('requires active attempt provenance for stop and message controls', async () => {
    const app = createApp(auth({ clientMode: 'desktop-local', capabilities: ['desktop:local'] }));

    const missingStop = await request(app).post('/api/agents/task_1/stop').send({});
    const missingMessage = await request(app)
      .post('/api/agents/task_1/message')
      .send({ message: 'continue' });
    expect(missingStop.status).toBe(400);
    expect(missingMessage.status).toBe(400);
    expect(mockStopAgent).not.toHaveBeenCalled();
    expect(mockSendMessage).not.toHaveBeenCalled();

    const message = await request(app).post('/api/agents/task_1/message').send({
      attemptId: 'attempt_1',
      message: 'continue',
    });
    expect(message.status).toBe(200);
    expect(mockSendMessage).toHaveBeenCalledWith('task_1', 'continue', {
      actor: 'agent',
      source: 'agent-route',
      expectedAttemptId: 'attempt_1',
    });
  });

  it('exposes attributed provider-neutral conversation lifecycle routes', async () => {
    const app = createApp(
      auth({
        userId: 'operator_1',
        clientMode: 'desktop-local',
        capabilities: ['desktop:local'],
      })
    );

    const resume = await request(app)
      .post('/api/agents/task_1/conversation/resume')
      .set('X-Idempotency-Key', 'conversation-resume-123')
      .send({
        sourceAttemptId: 'attempt_parent',
        message: 'Continue from the durable provider history',
        commitPolicy: 'forbidden',
        phase: 'verify',
        idempotencyKey: 'body-conversation-resume-456',
      });
    expect(resume.status).toBe(201);
    expect(mockResumeConversation).toHaveBeenCalledWith(
      'task_1',
      'attempt_parent',
      'Continue from the durable provider history',
      expect.objectContaining({
        commitPolicy: 'forbidden',
        phase: 'verify',
        admissionIdempotencyKey: 'conversation-resume-123',
      })
    );

    const fork = await request(app).post('/api/agents/task_1/conversation/fork').send({
      sourceAttemptId: 'attempt_parent',
      message: 'Explore another branch',
      forkTurnId: 'turn_7',
      phase: 'explore',
    });
    expect(fork.status).toBe(201);
    expect(mockForkConversation).toHaveBeenCalledWith(
      'task_1',
      'attempt_parent',
      'Explore another branch',
      'turn_7',
      expect.objectContaining({ phase: 'explore' })
    );

    const invalidIdempotency = await request(app)
      .post('/api/agents/task_1/conversation/follow-up')
      .set('X-Idempotency-Key', 'short')
      .send({
        sourceAttemptId: 'attempt_parent',
        message: 'Retry this turn',
      });
    expect(invalidIdempotency.status).toBe(400);
    expect(mockFollowUpConversation).not.toHaveBeenCalled();

    const spoofedSteer = await request(app).post('/api/agents/task_1/conversation/steer').send({
      attemptId: 'attempt_1',
      message: 'Pretend another actor sent this',
      actor: 'spoofed-operator',
    });
    expect(spoofedSteer.status).toBe(400);

    const steer = await request(app).post('/api/agents/task_1/conversation/steer').send({
      attemptId: 'attempt_1',
      message: 'Use the narrow fix',
    });
    expect(steer.status).toBe(200);
    expect(mockSendMessage).toHaveBeenCalledWith('task_1', 'Use the narrow fix', {
      actor: 'operator_1',
      source: 'conversation-route',
      expectedAttemptId: 'attempt_1',
    });

    const compact = await request(app).post('/api/agents/task_1/conversation/compact').send({
      attemptId: 'attempt_1',
    });
    expect(compact.status).toBe(200);
    expect(mockCompactConversation).toHaveBeenCalledWith('task_1', 'attempt_1', 'operator_1');

    const interrupt = await request(app).post('/api/agents/task_1/conversation/interrupt').send({
      attemptId: 'attempt_1',
    });
    expect(interrupt.status).toBe(200);
    expect(mockInterruptConversation).toHaveBeenCalledWith('task_1', 'attempt_1', 'operator_1');
  });

  it('binds workspace rewind to local capability, active attempt, and idempotency key', async () => {
    const app = createApp(
      auth({
        userId: 'operator_1',
        clientMode: 'desktop-local',
        capabilities: ['desktop:local'],
      })
    );

    const response = await request(app)
      .post('/api/agents/task_1/workspace/checkpoints/rewind')
      .set('X-Idempotency-Key', 'rewind-request-123')
      .send({
        attemptId: 'attempt_1',
        targetCheckpointId: 'checkpoint_target',
        descendantCheckpointId: 'checkpoint_descendant',
        requestId: 'spoofed-request-id',
        resolutions: [
          { path: 'src/agent-change.ts', decision: 'accept' },
          { path: 'src/operator-change.ts', decision: 'leave-untouched' },
        ],
      });

    expect(response.status).toBe(202);
    expect(mockRewindWorkspaceCheckpoint).toHaveBeenCalledWith('task_1', {
      attemptId: 'attempt_1',
      targetCheckpointId: 'checkpoint_target',
      descendantCheckpointId: 'checkpoint_descendant',
      requestId: 'rewind-request-123',
      resolutions: [
        { path: 'src/agent-change.ts', decision: 'accept' },
        { path: 'src/operator-change.ts', decision: 'leave-untouched' },
      ],
    });
  });

  it('starts a fresh provider-neutral conversation with the operator prompt', async () => {
    const app = createApp(
      auth({
        clientMode: 'desktop-local',
        capabilities: ['desktop:local'],
      })
    );

    const response = await request(app)
      .post('/api/agents/task_1/conversation/fresh')
      .set('X-Idempotency-Key', 'conversation-fresh-123')
      .send({
        agent: 'codex',
        message: 'Start this task through ACP',
        phase: 'plan',
      });

    expect(response.status).toBe(201);
    expect(mockStartAgent).toHaveBeenCalledWith(
      'task_1',
      'codex',
      expect.objectContaining({
        phase: 'plan',
        admissionIdempotencyKey: 'conversation-fresh-123',
        conversation: {
          mode: 'fresh',
          intent: 'fresh',
          message: 'Start this task through ACP',
        },
      })
    );
  });

  it('requires and forwards completion attempt provenance', async () => {
    const app = createApp(auth());
    const digest = `sha256:${'a'.repeat(64)}`;

    const missing = await request(app).post('/api/agents/task_1/complete').send({ success: true });
    expect(missing.status).toBe(400);

    const response = await request(app).post('/api/agents/task_1/complete').send({
      attemptId: 'attempt_1',
      providerRuntimeManifestDigest: digest,
      success: true,
      summary: 'Done',
    });
    expect(response.status).toBe(200);
    expect(mockCompleteAgent).toHaveBeenCalledWith(
      'task_1',
      { success: true, summary: 'Done', error: undefined },
      {
        attemptId: 'attempt_1',
        providerRuntimeManifestDigest: digest,
        terminalSource: 'callback',
      }
    );

    const structured = await request(app)
      .post('/api/agents/task_1/complete')
      .send({
        attemptId: 'attempt_1',
        providerRuntimeManifestDigest: digest,
        status: 'blocked',
        summary: 'Waiting on an operator.',
        blockers: [
          {
            code: 'operator-input',
            summary: 'Operator input required',
            detail: 'Choose the release channel.',
            retryable: true,
          },
        ],
      });
    expect(structured.status).toBe(200);
    expect(mockCompleteAgent).toHaveBeenLastCalledWith(
      'task_1',
      expect.objectContaining({
        status: 'blocked',
        summary: 'Waiting on an operator.',
        blockers: [expect.objectContaining({ code: 'operator-input' })],
      }),
      {
        attemptId: 'attempt_1',
        providerRuntimeManifestDigest: digest,
        terminalSource: 'callback',
      }
    );

    const oversized = await request(app)
      .post('/api/agents/task_1/complete')
      .send({
        attemptId: 'attempt_1',
        providerRuntimeManifestDigest: digest,
        success: false,
        error: 'x'.repeat(20_001),
      });
    expect(oversized.status).toBe(400);
  });

  it('binds token budget mutation to the resolved active attempt', async () => {
    const app = createApp(auth());
    const missing = await request(app).post('/api/agents/task_1/tokens').send({
      inputTokens: 10,
      outputTokens: 5,
    });
    expect(missing.status).toBe(400);
    expect(mockRecordBudgetUsage).not.toHaveBeenCalled();

    const response = await request(app).post('/api/agents/task_1/tokens').send({
      attemptId: 'attempt_1',
      inputTokens: 10,
      outputTokens: 5,
    });

    expect(response.status).toBe(201);
    expect(mockAssertActiveRunControl).toHaveBeenCalledWith('task_1', 'token-usage', 'attempt_1');
    expect(mockRecordBudgetUsage).toHaveBeenCalledWith('task_1', 'attempt_1', {
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      costUsd: undefined,
    });
  });

  it('validates and forwards durable run-event replay cursors', async () => {
    const app = createApp(auth());
    const response = await request(app)
      .get('/api/agents/task_1/attempts/attempt_1/events')
      .query({ afterSequence: 12, limit: 50 });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      schemaVersion: 'run-event/v1',
      nextCursor: 12,
    });
    expect(mockGetRunEvents).toHaveBeenCalledWith('task_1', 'attempt_1', 12, 50);

    const invalid = await request(app)
      .get('/api/agents/task_1/attempts/attempt_1/events')
      .query({ afterSequence: -1 });
    expect(invalid.status).toBe(400);
  });
});
