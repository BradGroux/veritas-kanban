import { PiAttemptService } from '../services/pi-attempt-service.js';
import { RunSupervisorService } from '../services/run-supervisor-service.js';
import { FileRunSupervisorRepository } from '../storage/run-supervisor-repository.js';
import { spawn } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, readdir, rm } from '../storage/fs-helpers.js';
import { piEnvironment, piIsolationFlags } from '../services/pi-readiness.js';
import { piRuntimeIdentity } from '../services/pi-boundary.js';
import { piStdio } from '../services/pi-stdio.js';
import { runPiPrompt, type PiTransport } from '../services/pi-rpc-run.js';
import { ProviderCompletionService } from '../services/provider-completion-service.js';
import type { ProviderMappedRunEvent } from '../services/provider-run-event-mappers.js';
import { describe, expect, it } from 'vitest';
import type { Task, TaskCommitPolicy } from '@veritas-kanban/shared';
import { providerRuntimeManifestFixture } from './fixtures/provider-runtime-manifest.js';
import {
  TaskEnvelopeService,
  type CompletionEvidenceSource,
  type TaskMemoryRetriever,
} from '../services/task-envelope-service.js';
import {
  renderPiTaskEnvelope,
  renderAcpStdioTaskEnvelope,
  renderClaudeCodeTaskEnvelope,
  renderCodexAppServerTaskEnvelope,
  renderCodexCliTaskEnvelope,
  renderCodexSdkTaskEnvelope,
  renderHermesTaskEnvelope,
  renderOpenClawTaskEnvelope,
} from '../services/provider-task-envelope-renderer.js';

const createdAt = '2026-07-23T21:00:00.000Z';
const evidenceSource: CompletionEvidenceSource = {
  captureLaunchBaseline: async (_worktreePath, capturedAt) => ({
    capturedAt,
    headSha: 'a'.repeat(40),
    dirty: false,
    files: [],
  }),
  captureCompletionEvidence: async ({ taskEnvelope, capturedAt }) => ({
    capturedAt,
    headSha: taskEnvelope.workspace.baseline.headSha,
    changedFiles: [],
    commits: [],
    artifacts: [],
    verification: [],
    sideEffects: [],
  }),
};

function task(provider: string): Task {
  return {
    id: 'task_transport',
    title: 'Ship the provider transport',
    description: 'Translate the immutable task contract without changing completion ownership.',
    type: 'code',
    status: 'todo',
    priority: 'high',
    project: 'veritas-kanban',
    created: createdAt,
    updated: createdAt,
    git: {
      repo: 'veritas-kanban',
      branch: `feat/${provider}-transport`,
      baseBranch: 'main',
      worktreePath: '/tmp/veritas-kanban-transport',
    },
    subtasks: [
      {
        id: 'transport-contract',
        title: 'Transport contract',
        completed: false,
        created: createdAt,
        acceptanceCriteria: ['The provider receives the persisted envelope.'],
      },
    ],
    verificationSteps: [
      {
        id: 'provider-snapshot',
        description: 'Run the provider transport snapshot.',
        checked: false,
      },
    ],
  };
}

async function envelope(
  provider: string,
  commitPolicy: TaskCommitPolicy,
  profileInstructions = 'Follow the release checklist.',
  memoryRetriever?: TaskMemoryRetriever
) {
  return new TaskEnvelopeService(evidenceSource, memoryRetriever).build({
    task: task(provider),
    attemptId: 'attempt_transport',
    createdAt,
    worktreePath: '/tmp/veritas-kanban-transport',
    providerRuntimeManifest: providerRuntimeManifestFixture({ provider }),
    commitPolicy,
    profileInstructions,
    networkAccessEnabled: provider !== 'pi-rpc',
  });
}

describe('provider task-envelope renderers', () => {
  it('renders accepted memory with durable reflection and source attribution', async () => {
    const taskEnvelope = await envelope('codex-cli', 'allowed', 'Follow the release checklist.', {
      retrieveForTask: async () => [
        {
          reflectionId: 'reflection_route_schema',
          sourceTaskId: 'task_source',
          sourceRunId: 'attempt_source',
          sourceEventIds: ['event_source'],
          category: 'team',
          summary: 'Read the current route schema before editing.',
          guidance: 'Inspect the schema and nearby tests first.',
          confidence: 0.91,
          relevanceScore: 0.84,
          retrievalCount: 3,
          retrievedAt: createdAt,
        },
      ],
    });

    const transport = renderCodexCliTaskEnvelope({ taskEnvelope });

    expect(transport.content).toContain('## Accepted Memory');
    expect(transport.content).toContain('### reflection_route_schema');
    expect(transport.content).toContain(
      'Source: task=task_source run=attempt_source events=event_source'
    );
    expect(transport.content).toContain('Guidance: Inspect the schema and nearby tests first.');
  });

  it('renders an OpenClaw gateway completion transport from a required-commit envelope', async () => {
    const taskEnvelope = await envelope('openclaw', 'required');

    const transport = renderOpenClawTaskEnvelope({
      taskEnvelope,
      profileInstructions: 'Follow the release checklist.',
      checkpoint: {
        step: 2,
        timestamp: '2026-07-23T20:45:00.000Z',
        resumeCount: 1,
        state: { next: 'dispatch' },
      },
    });

    expect(transport).toMatchObject({
      schemaVersion: 'provider-task-envelope-transport/v1',
      provider: 'openclaw',
      taskEnvelopeDigest: taskEnvelope.digest,
      callbackPosture: 'harness-owned',
      completionNormalization: 'harness',
    });
    expect(Object.isFrozen(transport)).toBe(true);
    expect(transport.content).toContain('Required: create at least one new commit');
    expect(transport.content).toContain('## Profile Instructions (agent profile)');
    expect(transport.content).toContain('## Resume Context (task checkpoint)');
    expect(transport.content).toContain(
      '- Launch HEAD: `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`'
    );
    expect(transport.content).toContain(
      '- Required `provider-output` `terminal-state`: Harness-verified provider terminal state from the native transport.'
    );
    expect(transport.content).toContain('veritas-openclaw-completion/v1');
    expect(transport.content).toContain('authenticated OpenClaw gateway connection');
    expect(transport.content).toContain('No Veritas credential or callback request is needed');
    expect(transport.content).toContain('Do not call the Veritas completion callback');
    expect(transport.content).not.toContain('/api/agents/task_transport/complete');
    expect(transport.content).not.toContain('curl -X POST');
    expect(transport.content).toMatchSnapshot();
  });

  it('renders a callback-free Codex CLI transport from a forbidden-commit envelope', async () => {
    const taskEnvelope = await envelope('codex-cli', 'forbidden');

    const transport = renderCodexCliTaskEnvelope({ taskEnvelope });

    expect(transport).toMatchObject({
      provider: 'codex-cli',
      taskEnvelopeDigest: taskEnvelope.digest,
      callbackPosture: 'harness-owned',
      completionNormalization: 'harness',
    });
    expect(transport.content).toContain(
      'Forbidden: do not create a commit. Leave permitted worktree changes uncommitted.'
    );
    expect(transport.content).toContain('## Completion (Codex CLI process)');
    expect(transport.content).toContain(
      'Return the final response through the process output captured by Veritas.'
    );
    expect(transport.content).not.toContain('/api/agents/task_transport/complete');
    expect(transport.content).toContain(
      'No native structured-output support is assumed; Veritas validates and normalizes process output.'
    );
    expect(transport.content).toMatchSnapshot();
  });

  it('renders a callback-free Codex SDK transport from an allowed-commit envelope', async () => {
    const taskEnvelope = await envelope('codex-sdk', 'allowed');

    const transport = renderCodexSdkTaskEnvelope({ taskEnvelope });

    expect(transport).toMatchObject({
      provider: 'codex-sdk',
      callbackPosture: 'harness-owned',
      completionNormalization: 'harness',
    });
    expect(transport.content).toContain(
      'Allowed: a commit is permitted, but successful completion does not require one.'
    );
    expect(transport.content).toContain('## Completion (Codex SDK stream)');
    expect(transport.content).toContain(
      'Return the final response through the SDK event stream captured by Veritas.'
    );
    expect(transport.content).not.toContain('/api/agents/task_transport/complete');
    expect(transport.content).toMatchSnapshot();
  });

  it('renders a callback-free Codex app-server transport', async () => {
    const taskEnvelope = await envelope('codex-app-server', 'required');

    const transport = renderCodexAppServerTaskEnvelope({ taskEnvelope });

    expect(transport).toMatchObject({
      provider: 'codex-app-server',
      callbackPosture: 'harness-owned',
      completionNormalization: 'harness',
    });
    expect(transport.content).toContain('## Completion (Codex app-server stream)');
    expect(transport.content).toContain(
      'Return the final response through the terminal turn/completed notification captured by Veritas.'
    );
    expect(transport.content).not.toContain('/api/agents/task_transport/complete');
    expect(transport.content).toMatchSnapshot();
  });

  it('renders a callback-free Claude Code stream transport', async () => {
    const taskEnvelope = await envelope('claude-code', 'required');

    const transport = renderClaudeCodeTaskEnvelope({ taskEnvelope });

    expect(transport).toMatchObject({
      provider: 'claude-code',
      callbackPosture: 'harness-owned',
      completionNormalization: 'harness',
    });
    expect(transport.content).toContain('## Completion (Claude Code stream)');
    expect(transport.content).toContain(
      'Return the final response through the terminal result record captured by Veritas.'
    );
    expect(transport.content).not.toContain('/api/agents/task_transport/complete');
    expect(transport.content).toMatchSnapshot();
  });

  it('renders a callback-free ACP session transport', async () => {
    const taskEnvelope = await envelope('acp-stdio', 'required');

    const transport = renderAcpStdioTaskEnvelope({ taskEnvelope });

    expect(transport).toMatchObject({
      provider: 'acp-stdio',
      callbackPosture: 'harness-owned',
      completionNormalization: 'harness',
    });
    expect(transport.content).toContain('## Completion (ACP session stream)');
    expect(transport.content).toContain(
      'Return the final response through ACP session/update and session/prompt records captured by Veritas.'
    );
    expect(transport.content).not.toContain('/api/agents/task_transport/complete');
  });

  it('renders a callback-free Hermes scripted transport', async () => {
    const taskEnvelope = await envelope('hermes-cli', 'required');

    const transport = renderHermesTaskEnvelope({ taskEnvelope });

    expect(transport).toMatchObject({
      provider: 'hermes-cli',
      callbackPosture: 'harness-owned',
      completionNormalization: 'harness',
    });
    expect(transport.content).toContain('## Completion (Hermes scripted process)');
    expect(transport.content).toContain(
      'Return the final response through scripted stdout captured by Veritas.'
    );
    expect(transport.content).not.toContain('/api/agents/task_transport/complete');
    expect(transport.content).toMatchSnapshot();
  });

  it('fails closed when the envelope identity does not match the selected transport', async () => {
    const taskEnvelope = await envelope('openclaw', 'allowed');

    expect(() => renderCodexCliTaskEnvelope({ taskEnvelope })).toThrow(
      'Task envelope transport mismatch: expected codex-cli, received provider openclaw with adapter openclaw'
    );
  });

  it('bounds profile instructions and checkpoint state', async () => {
    const oversizedProfile = 'p'.repeat(20_001);
    const taskEnvelope = await envelope('openclaw', 'allowed', oversizedProfile);
    const transport = renderOpenClawTaskEnvelope({
      taskEnvelope,
      profileInstructions: oversizedProfile,
      checkpoint: {
        step: 3,
        timestamp: createdAt,
        state: { payload: 's'.repeat(20_001) },
      },
    });

    expect(transport.content.match(/\[truncated by Veritas\]/g)).toHaveLength(2);
    expect(transport.content).not.toContain(oversizedProfile);
    const constraintsSection = transport.content
      .split('## Constraints\n\n')[1]
      ?.split('\n\n## Workspace')[0]
      ?.trim();
    expect(constraintsSection).toBe(
      '- Operate only inside the assigned worktree: /tmp/veritas-kanban-transport'
    );
  });
});

describe('Pi RPC transport', () => {
  // Explicit maintainer qualification only. No task dispatch, user files,
  // custom provider configuration or copied credentials.
  it.skipIf(process.env.VK_PI_CHATGPT_SMOKE !== '1')(
    'qualifies ChatGPT OAuth and missing credentials with real Pi RPC',
    async () => {
      const runtime = await piRuntimeIdentity();
      const agentDir = join(homedir(), '.pi', 'agent');
      const entries = await readdir(agentDir);
      expect(entries.every((name) => ['auth.json', 'models-store.json'].includes(name))).toBe(true);
      const taskEnvelope = await envelope(
        'pi-rpc',
        'forbidden',
        'Synthetic protocol check. Reply only with VK_PI_OK. Do not use tools or claim verification.'
      );
      const request = renderPiTaskEnvelope({ taskEnvelope });
      for (const authenticated of [false, true]) {
        const cwd = await mkdtemp(join(tmpdir(), 'vk-pi-rpc-'));
        try {
          const env = piEnvironment(cwd);
          if (authenticated) env.PI_CODING_AGENT_DIR = agentDir;
          const child = spawn(
            runtime.node,
            [
              runtime.path,
              '--mode',
              'rpc',
              ...piIsolationFlags,
              '--no-approve',
              '--provider',
              'openai-codex',
              '--model',
              'gpt-6-luna',
            ],
            { cwd, env, stdio: 'pipe', shell: false }
          );
          const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
          const events: string[] = [];
          try {
            const claim = await runPiPrompt(
              piStdio(child),
              request,
              (event) => events.push(event.kind),
              45000
            );
            if (!authenticated) {
              expect(claim.status).toBe('failed');
              expect(['Pi rejected the prompt', 'Pi settled without a complete answer']).toContain(
                claim.error
              );
              continue;
            }
            expect(claim.status, JSON.stringify([events, claim.error])).toBe('success');
            expect(claim.summary?.includes('VK_PI_OK')).toBe(true);
            expect(events).toContain('usage.updated');
            expect(events).not.toContain('tool.started');
            const result = await new ProviderCompletionService(evidenceSource).complete({
              task: task('pi-rpc'),
              taskEnvelope,
              claim,
            });
            expect(result.status).toBe('partial');
          } finally {
            const timer = setTimeout(() => child.kill('SIGKILL'), 1500);
            await exited;
            clearTimeout(timer);
          }
        } finally {
          await rm(cwd, { recursive: true, force: true });
        }
      }
    },
    110000
  );

  it('reserves before sending, cancels active work, rejects foreign sessions and never resends after restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vk-pi-restart-'));
    const file = join(root, 'runs.jsonl');
    const a = new RunSupervisorService({ repository: new FileRunSupervisorRepository(file) });
    const b = new RunSupervisorService({ repository: new FileRunSupervisorRepository(file) });
    try {
      const taskEnvelope = await envelope('pi-rpc', 'forbidden');
      const identity = {
        workspaceId: taskEnvelope.workspace.workspaceId,
        taskId: taskEnvelope.subject.id,
        attemptId: taskEnvelope.attempt.id,
        sessionId: 'pi-session',
      };
      const completion = new ProviderCompletionService(evidenceSource);
      const runs = new PiAttemptService(a, completion);
      const restarted = new PiAttemptService(b, completion);
      let opens = 0;
      let ready!: () => void;
      const started = new Promise<void>((r) => {
        ready = r;
      });
      let child!: ReturnType<typeof spawn>;
      const input = {
        task: task('pi-rpc'),
        taskEnvelope,
        sessionId: identity.sessionId,
        runLaunchManifestDigest: 'sha256:' + 'b'.repeat(64),
        record: () => ready(),
        timeoutMs: 5000,
        open: () => {
          opens++;
          const proc = spawn(
            process.execPath,
            [
              '-e',
              `
            process.on('SIGTERM',()=>{});
            setInterval(()=>{},1000);
            process.stdin.once('data',()=>console.log(JSON.stringify({type:'agent_start'})));
          `,
            ],
            { stdio: 'pipe', env: {} }
          );
          child = proc;
          return piStdio(proc);
        },
      };
      const running = runs.start(input);
      await started;
      const follower = runs.reconnect(identity);
      for (const k of Object.keys(identity)) {
        expect(() => runs.cancel({ ...identity, [k]: 'foreign' })).toThrow(/No matching/);
      }
      await expect(restarted.start({ ...input, sessionId: 'other' })).rejects.toThrow(/reserved/);
      const result = await runs.cancel(identity);
      expect(result.status).toBe('interrupted');
      expect(await running).toEqual(result);
      expect(await follower).toEqual(result);
      expect(child.signalCode).toBe('SIGKILL');
      expect(() => restarted.reconnect(identity)).toThrow(/original worker/);
      await expect(restarted.start(input)).rejects.toThrow(/reserved/);
      const durable = await b.findByAttempt(
        identity.workspaceId,
        identity.taskId,
        identity.attemptId
      );
      expect(durable?.state).toBe('cancelled');
      expect(durable?.terminal?.completionResult?.terminalSource).toBe('operator-interruption');
      expect(durable?.terminal?.completionResult?.digest).toBe(result.digest);
      await expect(b.markTerminal(durable!.id, 'completed', 'stale')).rejects.toThrow();
      expect(opens).toBe(1);
    } finally {
      a.dispose();
      b.dispose();
      await rm(root, { recursive: true, force: true });
    }
  }, 12000);
  it.each(['disconnect', 'timeout', 'unconfirmed'])(
    'handles Pi %s without accepting a late result',
    async (mode) => {
      const root = await mkdtemp(join(tmpdir(), 'vk-pi-stop-'));
      const supervisor = new RunSupervisorService({
        repository: new FileRunSupervisorRepository(join(root, 'runs.jsonl')),
      });
      try {
        const taskEnvelope = await envelope('pi-rpc', 'forbidden');
        const runs = new PiAttemptService(
          supervisor,
          new ProviderCompletionService(evidenceSource)
        );
        let late!: (line: string) => void;
        let lost!: () => void;
        const running = runs.start({
          task: task('pi-rpc'),
          taskEnvelope,
          sessionId: 'pi-active',
          runLaunchManifestDigest: 'sha256:' + 'c'.repeat(64),
          record: () => {},
          timeoutMs: 50,
          open: () => ({
            stopped: Promise.resolve(mode !== 'unconfirmed'),
            subscribe(line, closed) {
              late = line;
              lost = closed;
              return () => {};
            },
            send() {
              late(JSON.stringify({ type: 'agent_start' }));
              if (mode !== 'timeout') lost();
            },
            close() {},
          }),
        });
        if (mode === 'unconfirmed') await expect(running).rejects.toThrow(/termination/);
        else expect((await running).status).toBe('interrupted');
        late(JSON.stringify({ type: 'agent_settled', aborted: false }));
        const durable = await supervisor.findByAttempt(
          taskEnvelope.workspace.workspaceId,
          taskEnvelope.subject.id,
          taskEnvelope.attempt.id
        );
        expect(durable?.state).toBe(mode === 'unconfirmed' ? 'recovery-required' : 'interrupted');
      } finally {
        supervisor.dispose();
        await rm(root, { recursive: true, force: true });
      }
    }
  );
  it('admits only one simultaneous Pi sender for one durable attempt', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vk-pi-race-'));
    const supervisors = [0, 1].map(
      () =>
        new RunSupervisorService({
          repository: new FileRunSupervisorRepository(join(root, 'runs.jsonl')),
        })
    );
    try {
      const taskEnvelope = await envelope('pi-rpc', 'forbidden');
      let sends = 0;
      const outcomes = await Promise.allSettled(
        supervisors.map((s, i) =>
          new PiAttemptService(s, new ProviderCompletionService(evidenceSource)).start({
            task: task('pi-rpc'),
            taskEnvelope,
            sessionId: 'pi-' + i,
            runLaunchManifestDigest: 'sha256:' + 'c'.repeat(64),
            record: () => {},
            timeoutMs: 100,
            open: () => {
              const { transport } = controlled([
                { type: 'response', command: 'prompt', success: false },
              ]);
              return {
                ...transport,
                stopped: Promise.resolve(true),
                send(command) {
                  sends++;
                  transport.send(command);
                },
              };
            },
          })
        )
      );
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      expect(sends).toBe(1);
    } finally {
      supervisors.forEach((s) => s.dispose());
      await rm(root, { recursive: true, force: true });
    }
  });
  it('shuts down active Pi and fences late events after losing supervision', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vk-pi-lease-'));
    const supervisor = new RunSupervisorService({
      repository: new FileRunSupervisorRepository(join(root, 'runs.jsonl')),
    });
    try {
      const taskEnvelope = await envelope('pi-rpc', 'forbidden');
      const runs = new PiAttemptService(supervisor, new ProviderCompletionService(evidenceSource));
      let late!: (line: string) => void;
      let closed = false;
      let events = 0;
      const running = runs.start({
        task: task('pi-rpc'),
        taskEnvelope,
        sessionId: 'pi-active',
        runLaunchManifestDigest: 'sha256:' + 'c'.repeat(64),
        record: () => {
          events++;
        },
        timeoutMs: 1000,
        open: () => ({
          stopped: Promise.resolve(true),
          subscribe(line) {
            late = line;
            return () => {};
          },
          send() {
            late(JSON.stringify({ type: 'agent_start' }));
            supervisor.dispose();
          },
          close() {
            closed = true;
          },
        }),
      });
      await expect(running).rejects.toThrow(/ownership lost/);
      expect(closed).toBe(true);
      late(JSON.stringify({ type: 'agent_end' }));
      expect(events).toBe(1);
      const durable = await supervisor.findByAttempt(
        taskEnvelope.workspace.workspaceId,
        taskEnvelope.subject.id,
        taskEnvelope.attempt.id
      );
      expect(durable?.state).toBe('recovery-required');
    } finally {
      supervisor.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
  function controlled(frames: unknown[]) {
    let receive: ((json: string) => void) | undefined;
    let closed = false;
    const journal: ProviderMappedRunEvent[] = [];
    const transport: PiTransport = {
      subscribe(line) {
        receive = line;
        return () => {
          receive = undefined;
        };
      },
      send({ id, message }) {
        if (!receive || !message.includes('Ship the provider transport'))
          throw new Error('not ready');
        for (const f of frames) {
          if (!receive) break;
          receive(typeof f === 'string' ? f : JSON.stringify({ id, ...(f as object) }));
        }
      },
      close() {
        closed = true;
      },
    };
    return { transport, journal, closed: () => closed };
  }
  const ack = {
    type: 'response',
    command: 'prompt',
    success: true,
    data: { disposition: 'started' },
  };
  const start = { type: 'agent_start' },
    end = { type: 'agent_end' },
    settled = { type: 'agent_settled', aborted: false };
  const message = {
    type: 'message_end',
    message: {
      role: 'assistant',
      stopReason: 'stop',
      content: [{ type: 'text', text: 'Report Bearer abcdefghijk' }],
      usage: { input: 2, output: 3 },
    },
  };
  it('journals ordered activity across retry and compaction and waits for settlement and independent evidence', async () => {
    const taskEnvelope = await envelope('pi-rpc', 'forbidden');
    const request = renderPiTaskEnvelope({ taskEnvelope });
    const fixture = controlled([
      start,
      ack,
      { ...end, willRetry: true },
      { type: 'auto_retry_start', errorMessage: 'secret raw' },
      { type: 'auto_retry_end', success: true },
      { type: 'compaction_start' },
      { type: 'compaction_end', result: { summary: 'secret raw' }, willRetry: true },
      start,
      {
        type: 'tool_execution_start',
        toolCallId: 'call',
        toolName: 'read',
        args: { raw: 'secret raw' },
      },
      { type: 'tool_execution_end', toolCallId: 'call', isError: false, result: 'secret raw' },
      message,
      end,
      settled,
    ]);
    const claim = await runPiPrompt(
      fixture.transport,
      request,
      (e) => fixture.journal.push(e),
      500
    );
    expect(claim.status).toBe('success');
    expect(fixture.journal.map((e) => e.kind)).toEqual([
      'progress',
      'progress',
      'progress',
      'progress',
      'progress',
      'conversation.compacted',
      'progress',
      'tool.started',
      'tool.completed',
      'message.assistant',
      'usage.updated',
      'progress',
    ]);
    expect(JSON.stringify([claim, fixture.journal])).not.toMatch(/abcdefghijk|secret raw/);
    expect(fixture.closed()).toBe(true);
    const result = await new ProviderCompletionService(evidenceSource).complete({
      task: task('pi-rpc'),
      taskEnvelope,
      claim,
    });
    expect(result.status).toBe('partial');
    expect(result.verification.some((g) => g.status === 'unknown')).toBe(true);
  });
  it('fails closed on invalid replies and never treats agent_end alone as success', async () => {
    const request = renderPiTaskEnvelope({ taskEnvelope: await envelope('pi-rpc', 'forbidden') });
    for (const [frames, status] of [
      [[{ ...ack, data: { disposition: 'handled' } }], 'blocked'],
      [[{ ...ack, data: { disposition: 'queued' } }], 'blocked'],
      [[{ ...ack, id: 'other' }], 'failed'],
      [[{ ...ack, success: false, error: 'secret raw' }], 'failed'],
      [[ack, 'not json'], 'failed'],
      [[ack, start, message, end], 'interrupted'],
      [[ack, start, message, end, { ...settled, aborted: true }], 'interrupted'],
      [
        [ack, start, message, end, { type: 'compaction_end', errorMessage: 'secret raw' }, settled],
        'failed',
      ],
    ] as const) {
      const fixture = controlled([...frames]);
      const claim = await runPiPrompt(fixture.transport, request, () => {}, 25);
      expect(claim.status).toBe(status);
      expect(JSON.stringify(claim)).not.toContain('secret raw');
      expect(fixture.closed()).toBe(true);
    }
  });
});
