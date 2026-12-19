import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { arch, hostname, platform } from 'node:os';
import type {
  AgentBudgetState,
  CompletionResult,
  RunSupervisorBindings,
  RunSupervisorControlHandle,
  RunSupervisorRecoveryOperation,
  RunSupervisorRecoveryReasonCode,
  RunSupervisorRecord,
  RunHandoff,
  RunSupervisorTerminalState,
} from '@veritas-kanban/shared';
import { RUN_SUPERVISOR_SCHEMA_VERSION } from '@veritas-kanban/shared';
import { ConflictError, NotFoundError } from '../middleware/error-handler.js';
import { RunSupervisorRecordSchema } from '../schemas/run-supervisor-schemas.js';
import type { RunSupervisorRepository } from '../storage/interfaces.js';
import { FileRunSupervisorRepository } from '../storage/run-supervisor-repository.js';
import { getStorage, getStorageTypeFromEnv } from '../storage/index.js';
import { removeRunSandboxDirectory } from '../utils/filesystem-sandbox-runtime.js';

const DEFAULT_LEASE_MS = 15_000;
const DEFAULT_HEARTBEAT_MS = 5_000;
const MAX_CAS_ATTEMPTS = 8;
const PROCESS_STOP_GRACE_MS = 5_000;
const PROCESS_STOP_POLL_MS = 100;

export interface RegisterRunSupervisorInput {
  onLeaseLost?: () => void;
  workspaceId?: string;
  taskId: string;
  attemptId: string;
  provider: RunSupervisorBindings['provider'];
  adapter: string;
  providerVersion?: string;
  providerRuntimeManifestDigest: string;
  taskEnvelopeDigest: string;
  runLaunchManifestDigest: string;
  worktreePath: string;
  worktreeManifestId?: string;
  worktreeLeaseId?: string;
  recoveryOperations: RunSupervisorRecoveryOperation[];
  budget?: AgentBudgetState;
  controlKind?: 'in-process' | 'remote-session';
  sessionId?: string;
  threadId?: string;
  sandbox?: {
    rootPath: string;
    policyHash: string;
  };
}

export interface RunSupervisorCheckpoint {
  finalizingAttempt?: string;
  lastEventSequence?: number;
  budget?: AgentBudgetState;
  sessionId?: string;
  threadId?: string;
}

export interface RunSupervisorRecoveryBindings {
  /** Adapter-owned observation; invoked only after durable ownership checks pass. */
  sessionProbe?: (record: RunSupervisorRecord) => Promise<boolean>;
  provider: RunSupervisorBindings['provider'];
  adapter: string;
  providerRuntimeManifestDigest: string;
  taskEnvelopeDigest: string;
  runLaunchManifestDigest: string;
  worktreePath: string;
  worktreeManifestId?: string;
  worktreeLeaseId?: string;
}

export interface RunSupervisorRecoveryResult {
  outcome: 'reattached' | 'recovery-required' | 'lease-held' | 'terminal';
  record: RunSupervisorRecord;
  recovery?: RunSupervisorRecord['recovery'];
}

export interface ProcessProbeResult {
  alive: boolean;
  startToken?: string;
}

export interface RunSupervisorServiceOptions {
  repository?: RunSupervisorRepository;
  now?: () => Date;
  hostId?: string;
  ownerId?: string;
  processId?: number;
  leaseMs?: number;
  heartbeatMs?: number;
  processProbe?: (pid: number) => ProcessProbeResult;
  signalProcess?: (pid: number, processGroupId: number | undefined, signal: NodeJS.Signals) => void;
  sessionProbe?: (record: RunSupervisorRecord) => Promise<boolean>;
  sandboxCleanup?: (rootPath: string) => Promise<void>;
}

let fileRepository: FileRunSupervisorRepository | undefined;

function defaultRepository(): RunSupervisorRepository {
  if (getStorageTypeFromEnv() === 'sqlite') return getStorage().runSupervisors;
  fileRepository ??= new FileRunSupervisorRepository();
  return fileRepository;
}

export class SupervisorOwnershipChanged extends ConflictError {}
function displaySession(lease: RunSupervisorRecord['lease']) {
  return createHash('sha256')
    .update(JSON.stringify([lease.ownerId, lease.acquiredAt]))
    .digest('hex')
    .slice(0, 12);
}
function handoffStatus(record: RunSupervisorRecord, now: Date) {
  const last = record.handoffs?.at(-1);
  if (!last) return;
  const action = last.events.at(-1)!.action;
  if (
    (action === 'requested' || action === 'approved') &&
    Date.parse(last.expiresAt) <= now.getTime()
  )
    return 'expired';
  return action;
}
function appendHandoff(
  record: RunSupervisorRecord,
  action: RunHandoff['events'][number]['action'],
  actor: string,
  now: Date
) {
  const entries = record.handoffs ?? [];
  const last = entries.at(-1);
  if (!last) return;
  const event = last.events.at(-1)?.action;
  if (event !== 'requested' && event !== 'approved') return entries;
  const next = handoffStatus(record, now) === 'expired' ? 'expired' : action;
  return [
    ...entries.slice(0, -1),
    { ...last, events: [...last.events, { action: next, actor, at: now.toISOString() }] },
  ];
}

export class RunSupervisorService {
  readonly hostId: string;
  readonly ownerId: string;
  private readonly repositoryOverride?: RunSupervisorRepository;
  private readonly now: () => Date;
  private readonly processId: number;
  private readonly leaseMs: number;
  private readonly heartbeatMs: number;
  private readonly processProbe: (pid: number) => ProcessProbeResult;
  private readonly signalProcess: (
    pid: number,
    processGroupId: number | undefined,
    signal: NodeJS.Signals
  ) => void;
  private readonly sessionProbe?: (record: RunSupervisorRecord) => Promise<boolean>;
  private readonly sandboxCleanup: (rootPath: string) => Promise<void>;
  private readonly leaseListeners = new Map<string, () => void>();
  private readonly heartbeatTimers = new Map<string, NodeJS.Timeout>();

  constructor(options: RunSupervisorServiceOptions = {}) {
    this.repositoryOverride = options.repository;
    this.now = options.now ?? (() => new Date());
    this.processId = options.processId ?? process.pid;
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.hostId = normalizeHostId(options.hostId ?? defaultHostId());
    this.ownerId =
      options.ownerId ?? `runsupervisor-${this.processId}-${randomUUID().replaceAll('-', '')}`;
    this.processProbe = options.processProbe ?? defaultProcessProbe;
    this.signalProcess = options.signalProcess ?? signalProcessGroup;
    this.sessionProbe = options.sessionProbe;
    this.sandboxCleanup = options.sandboxCleanup ?? removeRunSandboxDirectory;
  }

  private get repository(): RunSupervisorRepository {
    return this.repositoryOverride ?? defaultRepository();
  }

  async register(input: RegisterRunSupervisorInput): Promise<RunSupervisorRecord> {
    const workspaceId = input.workspaceId?.trim() || 'local';
    const id = supervisorIdFor(workspaceId, input.taskId, input.attemptId);
    const now = this.now();
    const bindings: RunSupervisorBindings = {
      provider: input.provider,
      adapter: input.adapter,
      providerVersion: input.providerVersion,
      providerRuntimeManifestDigest: input.providerRuntimeManifestDigest,
      taskEnvelopeDigest: input.taskEnvelopeDigest,
      runLaunchManifestDigest: input.runLaunchManifestDigest,
      worktreePath: input.worktreePath,
      worktreeManifestId: input.worktreeManifestId,
      worktreeLeaseId: input.worktreeLeaseId,
      worktreeFingerprint: fingerprintWorktree({
        worktreePath: input.worktreePath,
        worktreeManifestId: input.worktreeManifestId,
        worktreeLeaseId: input.worktreeLeaseId,
        taskEnvelopeDigest: input.taskEnvelopeDigest,
      }),
      ...(input.sandbox ? { sandbox: { ...input.sandbox } } : {}),
    };
    if (
      input.provider === 'pi-rpc' &&
      (!input.sessionId ||
        input.controlKind !== 'in-process' ||
        input.recoveryOperations.some((op) => op !== 'status' && op !== 'stop'))
    )
      throw new ConflictError('Pi requires a fresh in-process session.');
    const existing = await this.repository.get(id);
    if (existing) {
      if (input.provider === 'pi-rpc')
        throw new ConflictError(
          'Pi attempt already reserved. Reconnect to its owner or verify termination before a new attempt.'
        );
      if (!sameBindings(existing.bindings, bindings)) {
        throw new ConflictError(
          'Run supervisor identity was reused with changed launch bindings.',
          {
            supervisorId: id,
            attemptId: input.attemptId,
          }
        );
      }
      if (!isTerminal(existing.state)) this.startHeartbeat(existing.id);
      return existing;
    }
    const control: RunSupervisorControlHandle =
      input.controlKind === 'remote-session' && input.sessionId
        ? {
            kind: 'remote-session',
            hostId: this.hostId,
            sessionId: input.sessionId,
            threadId: input.threadId,
          }
        : {
            kind: 'in-process',
            hostId: this.hostId,
            ...(input.provider === 'pi-rpc' ? { sessionId: input.sessionId } : {}),
          };
    const record = RunSupervisorRecordSchema.parse({
      schemaVersion: RUN_SUPERVISOR_SCHEMA_VERSION,
      id,
      workspaceId,
      taskId: input.taskId,
      attemptId: input.attemptId,
      state: 'launching',
      revision: 1,
      bindings,
      control,
      recoveryOperations: [...new Set(input.recoveryOperations)].sort(),
      ...(input.sandbox ? { sandboxCleanup: { state: 'pending' } } : {}),
      budget: input.budget,
      lastEventSequence: 0,
      lease: this.newLease(now),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    const created = await this.repository.create(record);
    if (input.onLeaseLost) this.leaseListeners.set(created.id, input.onLeaseLost);
    this.startHeartbeat(created.id);
    return created;
  }

  async get(id: string): Promise<RunSupervisorRecord> {
    const record = await this.repository.get(id);
    if (!record) throw new NotFoundError('Run supervisor record not found.');
    return record;
  }

  async findByAttempt(
    workspaceId: string,
    taskId: string,
    attemptId: string
  ): Promise<RunSupervisorRecord | null> {
    return (
      (
        await this.repository.list({
          workspaceId,
          taskId,
          attemptId,
        })
      )[0] ?? null
    );
  }

  async attachLocalProcess(
    id: string,
    pid: number,
    processGroupId?: number
  ): Promise<RunSupervisorRecord> {
    const identity = this.processProbe(pid);
    if (!identity.alive) {
      await this.requireRecovery(
        id,
        'process-not-found',
        'The provider process exited before its durable control handle was attached.',
        'Inspect the run log and launch a new attempt after confirming no descendant process remains.'
      );
      throw new ConflictError('Provider process exited before supervisor attachment.', {
        supervisorId: id,
        pid,
      });
    }
    return this.mutate(id, (current, now) => ({
      ...current,
      state: 'running',
      control: {
        kind: 'local-process',
        hostId: this.hostId,
        pid,
        processGroupId,
        startToken: identity.startToken,
      },
      lease: this.refreshLease(current.lease, now),
      updatedAt: now.toISOString(),
      recovery: undefined,
    }));
  }

  async attachRemoteSession(
    id: string,
    sessionId: string,
    threadId?: string
  ): Promise<RunSupervisorRecord> {
    return this.mutate(id, (current, now) => ({
      ...current,
      state: 'running',
      control: {
        kind: 'remote-session',
        hostId: this.hostId,
        sessionId,
        threadId,
      },
      lease: this.refreshLease(current.lease, now),
      updatedAt: now.toISOString(),
      recovery: undefined,
    }));
  }

  async checkpoint(id: string, checkpoint: RunSupervisorCheckpoint): Promise<RunSupervisorRecord> {
    return this.mutate(id, (current, now) => {
      if (
        current.lease.ownerId !== this.ownerId ||
        (checkpoint.finalizingAttempt && current.attemptId !== checkpoint.finalizingAttempt)
      )
        throw new SupervisorOwnershipChanged('Execution ownership changed before checkpoint.');
      if (isTerminal(current.state)) return current;
      const control =
        (current.control.kind === 'remote-session' || current.control.kind === 'local-process') &&
        checkpoint.sessionId
          ? {
              ...current.control,
              sessionId: checkpoint.sessionId,
              threadId: checkpoint.threadId ?? current.control.threadId,
            }
          : current.control;
      return {
        ...current,
        ...(checkpoint.finalizingAttempt && current.control.kind === 'local-process'
          ? { finalizing: true }
          : {}),
        state: current.state === 'launching' ? 'running' : current.state,
        control,
        budget: checkpoint.budget ?? current.budget,
        lastEventSequence: Math.max(
          current.lastEventSequence,
          checkpoint.lastEventSequence ?? current.lastEventSequence
        ),
        lease: this.refreshLease(current.lease, now),
        updatedAt: now.toISOString(),
      };
    });
  }

  async heartbeat(id: string): Promise<RunSupervisorRecord> {
    return this.mutate(id, (current, now) => ({
      ...current,
      lease: this.refreshLease(current.lease, now),
      updatedAt: now.toISOString(),
    }));
  }

  handoffView(record: RunSupervisorRecord) {
    const now = this.now();
    const last = record.handoffs?.at(-1);
    const supported =
      record.control.kind === 'local-process' &&
      Boolean(record.control.startToken) &&
      record.control.hostId === this.hostId;
    return {
      holder: displaySession(record.lease),
      supported,
      active:
        supported &&
        !record.finalizing &&
        ['running', 'reattached'].includes(record.state) &&
        record.lease.ownerId === this.ownerId &&
        Date.parse(record.lease.expiresAt) > now.getTime(),
      request: last
        ? {
            id: last.id,
            requester: last.requester,
            state: handoffStatus(record, now),
            expiresAt: last.expiresAt,
          }
        : undefined,
    };
  }

  async handoff(
    id: string,
    attemptId: string,
    command: {
      action: 'request' | 'approve' | 'cancel' | 'deny';
      actor: string;
      requestId?: string;
      holder: string;
    }
  ) {
    const updated = await this.mutate(id, (current, now) => {
      const view = this.handoffView(current);
      if (
        current.attemptId !== attemptId ||
        !view.active ||
        view.holder !== command.holder ||
        !this.isLocalProcessAlive(current)
      )
        throw new ConflictError('This execution session is no longer available.');
      const last = view.request;
      const pending = last?.state === 'requested' || last?.state === 'approved';
      if (command.action === 'request') {
        if (pending || command.requestId) throw new ConflictError('A handoff is already pending.');
        const history = appendHandoff(current, 'expired', 'system', now) ?? [];
        if (history.length >= 64)
          throw new ConflictError('Handoff history is full for this attempt.');
        const entry: RunHandoff = {
          id: randomUUID(),
          holder: view.holder,
          requester: command.actor,
          expiresAt: new Date(now.getTime() + 600000).toISOString(),
          events: [{ action: 'requested', actor: command.actor, at: now.toISOString() }],
        };
        return { ...current, handoffs: [...history, entry], updatedAt: now.toISOString() };
      }
      if (
        !pending ||
        last.id !== command.requestId ||
        (command.action === 'cancel' && last.requester !== command.actor) ||
        (command.action === 'approve' && last.state !== 'requested')
      )
        throw new ConflictError('The handoff request changed or expired.');
      const action = { approve: 'approved', cancel: 'cancelled', deny: 'denied' } as const;
      return {
        ...current,
        handoffs: appendHandoff(current, action[command.action], command.actor, now),
        updatedAt: now.toISOString(),
      };
    });
    return this.handoffView(updated);
  }

  async recover(
    id: string,
    bindings: RunSupervisorRecoveryBindings
  ): Promise<RunSupervisorRecoveryResult> {
    const current = await this.get(id);
    if (isTerminal(current.state)) {
      if (!matchesRecoveryBindings(current.bindings, bindings)) {
        return {
          outcome: 'recovery-required',
          record: current,
          recovery: {
            code: 'binding-mismatch',
            detail:
              'The terminal supervisor does not match the persisted provider, launch, task, or worktree bindings.',
            nextAction:
              'Do not apply this completion. Inspect the immutable attempt and supervisor evidence, then resolve the task manually.',
            recordedAt: this.now().toISOString(),
          },
        };
      }
      return { outcome: 'terminal', record: await this.cleanupTerminalSandbox(current) };
    }
    // A planned handoff never detaches a running supervisor or replays a prompt.
    // Only a verified surviving process can be adopted, on its original host.
    const now = this.now();
    if (
      !current.finalizing &&
      handoffStatus(current, now) === 'approved' &&
      current.lease.ownerId !== this.ownerId
    ) {
      if (current.lease.hostId !== this.hostId || this.processProbe(current.lease.processId).alive)
        return { outcome: 'lease-held', record: current };
      if (
        current.handoffs?.at(-1)?.holder === displaySession(current.lease) &&
        matchesRecoveryBindings(current.bindings, bindings) &&
        this.isLocalProcessAlive(current)
      ) {
        const lease = this.newLease(now);
        const next = RunSupervisorRecordSchema.parse({
          ...current,
          state: 'reattached',
          lease,
          recovery: undefined,
          revision: current.revision + 1,
          updatedAt: now.toISOString(),
          handoffs: appendHandoff(current, 'accepted', displaySession(lease), now),
        });
        const result = await this.repository.compareAndSet({
          id,
          expectedRevision: current.revision,
          next,
        });
        if (!result.updated || !result.record)
          return { outcome: 'lease-held', record: await this.get(id) };
        this.startHeartbeat(id);
        return { outcome: 'reattached', record: result.record };
      }
    }
    const claimed = await this.claimRecoveryLease(current);
    if (!claimed) return { outcome: 'lease-held', record: await this.get(id) };
    const record = await this.get(id);
    if (!matchesRecoveryBindings(record.bindings, bindings)) {
      const recoveryRequired = await this.requireRecovery(
        id,
        'binding-mismatch',
        'The persisted provider, launch manifest, task envelope, or worktree binding changed.',
        'Do not resume this process. Inspect the recovery record, terminate the original handle if safe, and launch a new attempt.'
      );
      return { outcome: 'recovery-required', record: recoveryRequired };
    }
    if (record.control.kind === 'local-process') {
      if (record.control.hostId !== this.hostId) {
        return this.recoveryRequiredResult(
          id,
          'foreign-host',
          'The local provider process belongs to another host identity.',
          'Recover the run on its original host or verify termination there before launching again.'
        );
      }
      const probe = this.processProbe(record.control.pid);
      if (!probe.alive) {
        return this.recoveryRequiredResult(
          id,
          'process-not-found',
          'The persisted provider process is no longer running.',
          'Review the durable event cursor and run log, then retry from a new attempt.'
        );
      }
      if (!record.control.startToken || !probe.startToken) {
        return this.recoveryRequiredResult(
          id,
          'process-identity-unverifiable',
          'The provider process is alive but its start identity cannot be verified.',
          'Terminate the exact process group after manual verification, then launch a new attempt.'
        );
      }
      if (record.control.startToken !== probe.startToken) {
        return this.recoveryRequiredResult(
          id,
          'process-identity-mismatch',
          'The persisted process ID was reused by a different operating-system process.',
          'Do not signal the reused process. Launch a new attempt after reviewing the old run evidence.'
        );
      }
      const reattached = await this.mutate(id, (candidate, now) => ({
        ...candidate,
        state: 'reattached',
        lease: this.refreshLease(candidate.lease, now),
        recovery: undefined,
        updatedAt: now.toISOString(),
      }));
      this.startHeartbeat(id);
      return { outcome: 'reattached', record: reattached };
    }
    if (record.control.kind === 'remote-session') {
      if (
        !record.recoveryOperations.includes('reattach') &&
        !record.recoveryOperations.includes('resume')
      ) {
        return this.recoveryRequiredResult(
          id,
          'adapter-reattach-unsupported',
          'The provider adapter does not declare a durable session recovery operation.',
          'Leave the remote session untouched, inspect it in the provider, and launch a new attempt only after its state is known.'
        );
      }
      const probe = bindings.sessionProbe ?? this.sessionProbe;
      const reachable = probe ? await probe(record) : false;
      if (!reachable) {
        return this.recoveryRequiredResult(
          id,
          'session-unreachable',
          'The persisted provider session could not be reached through its adapter.',
          'Restore provider connectivity and retry recovery, or verify the remote session before launching new work.'
        );
      }
      const reattached = await this.mutate(id, (candidate, now) => ({
        ...candidate,
        state: 'reattached',
        lease: this.refreshLease(candidate.lease, now),
        recovery: undefined,
        updatedAt: now.toISOString(),
      }));
      this.startHeartbeat(id);
      return { outcome: 'reattached', record: reattached };
    }
    return this.recoveryRequiredResult(
      id,
      'in-process-state-lost',
      'The provider used process-local state without a durable process or session handle.',
      record.bindings.provider === 'pi-rpc'
        ? 'Confirm Pi stopped on the original host before a fresh attempt. Do not replay this prompt.'
        : 'Record the attempt as interrupted and start a new attempt from the last durable event cursor.'
    );
  }

  async requireRecovery(
    id: string,
    code: RunSupervisorRecoveryReasonCode,
    detail: string,
    nextAction: string
  ): Promise<RunSupervisorRecord> {
    this.stopHeartbeat(id, true);
    return this.mutate(id, (current, now) => {
      if (
        (current.control.kind === 'local-process' || current.bindings.provider === 'pi-rpc') &&
        current.lease.ownerId !== this.ownerId
      )
        throw new SupervisorOwnershipChanged('Execution ownership changed before recovery.');
      return isTerminal(current.state)
        ? current
        : {
            ...current,
            state: 'recovery-required',
            recovery: { code, detail, nextAction, recordedAt: now.toISOString() },
            updatedAt: now.toISOString(),
          };
    });
  }

  async markTerminal(
    id: string,
    state: RunSupervisorTerminalState,
    summary: string,
    idempotencyKey?: string,
    completionResult?: CompletionResult
  ): Promise<RunSupervisorRecord> {
    this.stopHeartbeat(id);
    const terminal = await this.mutate(id, (current, now) => {
      if (current.control.kind === 'local-process' && current.lease.ownerId !== this.ownerId)
        throw new SupervisorOwnershipChanged('Execution ownership changed before completion.');
      if (
        current.bindings.provider === 'pi-rpc' &&
        (current.lease.ownerId !== this.ownerId || current.state === 'recovery-required')
      )
        throw new SupervisorOwnershipChanged('Pi attempt is no longer owned by this worker.');
      if (isTerminal(current.state)) {
        if (
          current.state === state &&
          (!idempotencyKey || current.terminal?.idempotencyKey === idempotencyKey)
        ) {
          return current;
        }
        throw new ConflictError('A different terminal state already owns the run supervisor.', {
          supervisorId: id,
          currentState: current.state,
          requestedState: state,
        });
      }
      return {
        ...current,
        state,
        handoffs: appendHandoff(current, 'finished', 'system', now),
        terminal: {
          state,
          summary,
          idempotencyKey,
          completionResult,
          recordedAt: now.toISOString(),
        },
        updatedAt: now.toISOString(),
      };
    });
    return this.cleanupTerminalSandbox(terminal);
  }

  async stopLocalProcess(id: string): Promise<void> {
    const record = await this.get(id);
    if (record.lease.ownerId !== this.ownerId || isTerminal(record.state))
      throw new ConflictError('Execution ownership changed before stop.');
    if (record.control.kind !== 'local-process') {
      throw new ConflictError('Run supervisor does not own a local provider process.', {
        supervisorId: id,
        controlKind: record.control.kind,
      });
    }
    if (record.control.hostId !== this.hostId) {
      throw new ConflictError('Run supervisor cannot signal a process on another host.', {
        supervisorId: id,
      });
    }
    const before = this.processProbe(record.control.pid);
    if (!before.alive) return;
    if (
      !record.control.startToken ||
      !before.startToken ||
      record.control.startToken !== before.startToken
    ) {
      throw new ConflictError('Provider process identity no longer matches the durable handle.', {
        supervisorId: id,
        pid: record.control.pid,
      });
    }
    this.signalProcess(record.control.pid, record.control.processGroupId, 'SIGTERM');
    const deadline = Date.now() + PROCESS_STOP_GRACE_MS;
    while (Date.now() < deadline) {
      if (!this.processProbe(record.control.pid).alive) return;
      await delay(PROCESS_STOP_POLL_MS);
    }
    const current = await this.get(id);
    if (
      current.lease.ownerId !== this.ownerId ||
      isTerminal(current.state) ||
      !this.isLocalProcessAlive(record)
    )
      return;
    this.signalProcess(record.control.pid, record.control.processGroupId, 'SIGKILL');
  }

  isLocalProcessAlive(record: RunSupervisorRecord): boolean {
    if (record.control.kind !== 'local-process' || record.control.hostId !== this.hostId)
      return false;
    const probe = this.processProbe(record.control.pid);
    return (
      probe.alive &&
      Boolean(record.control.startToken) &&
      Boolean(probe.startToken) &&
      record.control.startToken === probe.startToken
    );
  }

  dispose(): void {
    for (const id of this.heartbeatTimers.keys()) this.stopHeartbeat(id, true);
  }

  private async recoveryRequiredResult(
    id: string,
    code: RunSupervisorRecoveryReasonCode,
    detail: string,
    nextAction: string
  ): Promise<RunSupervisorRecoveryResult> {
    return {
      outcome: 'recovery-required',
      record: await this.requireRecovery(id, code, detail, nextAction),
    };
  }

  private async cleanupTerminalSandbox(record: RunSupervisorRecord): Promise<RunSupervisorRecord> {
    const sandbox = record.bindings.sandbox;
    if (!sandbox || record.sandboxCleanup?.state === 'complete') return record;
    try {
      await this.sandboxCleanup(sandbox.rootPath);
      return this.mutate(record.id, (current, now) => ({
        ...current,
        sandboxCleanup: {
          state: 'complete',
          recordedAt: now.toISOString(),
        },
        updatedAt: now.toISOString(),
      }));
    } catch (error) {
      const detail = (
        error instanceof Error ? error.message : 'Filesystem sandbox cleanup failed.'
      ).slice(0, 1_000);
      return this.mutate(record.id, (current, now) => ({
        ...current,
        sandboxCleanup: {
          state: 'failed',
          detail,
          recordedAt: now.toISOString(),
        },
        updatedAt: now.toISOString(),
      }));
    }
  }

  private async claimRecoveryLease(record: RunSupervisorRecord): Promise<boolean> {
    if (
      record.bindings.provider === 'pi-rpc' &&
      (record.lease.hostId !== this.hostId || this.leaseListeners.has(record.id))
    )
      return false;
    if (record.lease.ownerId === this.ownerId) return true;
    const now = this.now();
    const leaseActive = Date.parse(record.lease.expiresAt) > now.getTime();
    const ownerAlive =
      (leaseActive ||
        record.bindings.provider === 'pi-rpc' ||
        record.finalizing ||
        Boolean(record.handoffs?.length)) &&
      record.lease.hostId === this.hostId &&
      this.processProbe(record.lease.processId).alive;
    const foreignLeaseActive = record.lease.hostId !== this.hostId && leaseActive;
    if (ownerAlive || foreignLeaseActive) return false;
    const next = RunSupervisorRecordSchema.parse({
      ...record,
      state: 'recovering',
      finalizing: undefined,
      handoffs: appendHandoff(record, 'recovered', 'recovery', now),
      revision: record.revision + 1,
      lease: this.newLease(now),
      updatedAt: now.toISOString(),
    });
    const result = await this.repository.compareAndSet({
      id: record.id,
      expectedRevision: record.revision,
      next,
    });
    return result.updated;
  }

  private startHeartbeat(id: string): void {
    if (this.heartbeatTimers.has(id)) return;
    const timer = setInterval(() => {
      void this.heartbeat(id).catch(() => this.stopHeartbeat(id, true));
    }, this.heartbeatMs);
    timer.unref();
    this.heartbeatTimers.set(id, timer);
  }

  private stopHeartbeat(id: string, lost = false): void {
    const listener = this.leaseListeners.get(id);
    this.leaseListeners.delete(id);
    if (lost) listener?.();
    const timer = this.heartbeatTimers.get(id);
    if (timer) clearInterval(timer);
    this.heartbeatTimers.delete(id);
  }

  private async mutate(
    id: string,
    transform: (current: RunSupervisorRecord, now: Date) => Omit<RunSupervisorRecord, 'revision'>
  ): Promise<RunSupervisorRecord> {
    let current = await this.get(id);
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
      const transformed = transform(current, this.now());
      if (transformed === current) return current;
      const next = RunSupervisorRecordSchema.parse({
        ...transformed,
        revision: current.revision + 1,
      });
      const result = await this.repository.compareAndSet({
        id,
        expectedRevision: current.revision,
        next,
      });
      if (result.updated && result.record) return result.record;
      if (result.reason === 'not-found')
        throw new NotFoundError('Run supervisor record not found.');
      if (result.reason === 'invalid-revision') {
        throw new ConflictError('Run supervisor compare-and-set revision was invalid.', {
          supervisorId: id,
        });
      }
      current = result.record ?? (await this.get(id));
    }
    throw new ConflictError('Run supervisor compare-and-set retry budget was exhausted.', {
      supervisorId: id,
    });
  }

  private newLease(now: Date) {
    const timestamp = now.toISOString();
    return {
      ownerId: this.ownerId,
      hostId: this.hostId,
      processId: this.processId,
      acquiredAt: timestamp,
      heartbeatAt: timestamp,
      expiresAt: new Date(now.getTime() + this.leaseMs).toISOString(),
    };
  }

  private refreshLease(lease: RunSupervisorRecord['lease'], now: Date) {
    if (lease.ownerId !== this.ownerId) {
      throw new ConflictError('Run supervisor lease is owned by another process.', {
        leaseOwnerId: lease.ownerId,
      });
    }
    return {
      ...lease,
      heartbeatAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.leaseMs).toISOString(),
    };
  }
}

export function fingerprintWorktree(input: {
  worktreePath: string;
  worktreeManifestId?: string;
  worktreeLeaseId?: string;
  taskEnvelopeDigest: string;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        input.worktreePath,
        input.worktreeManifestId ?? null,
        input.worktreeLeaseId ?? null,
        input.taskEnvelopeDigest,
      ])
    )
    .digest('hex');
}

export function signalProcessGroup(
  pid: number,
  processGroupId: number | undefined,
  signal: NodeJS.Signals
): void {
  const target = process.platform === 'win32' || !processGroupId ? pid : -Math.abs(processGroupId);
  try {
    process.kill(target, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

function defaultProcessProbe(pid: number): ProcessProbeResult {
  try {
    process.kill(pid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return { alive: false };
    if (code !== 'EPERM') return { alive: false };
  }
  return { alive: true, startToken: processStartToken(pid) };
}

function processStartToken(pid: number): string | undefined {
  if (process.platform === 'win32') return undefined;
  try {
    const output = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 1_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return output || undefined;
  } catch {
    return undefined;
  }
}

function defaultHostId(): string {
  const configured = process.env.VERITAS_RUN_HOST_ID?.trim();
  return createHash('sha256')
    .update(configured || `${hostname()}\0${platform()}\0${arch()}`)
    .digest('hex');
}

function normalizeHostId(value: string): string {
  return /^[a-f0-9]{64}$/.test(value) ? value : createHash('sha256').update(value).digest('hex');
}

function supervisorIdFor(workspaceId: string, taskId: string, attemptId: string): string {
  return `runsupervisor_${createHash('sha256')
    .update(`${workspaceId}:${taskId}:${attemptId}`)
    .digest('base64url')
    .slice(0, 20)}`;
}

function sameBindings(left: RunSupervisorBindings, right: RunSupervisorBindings): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function matchesRecoveryBindings(
  persisted: RunSupervisorBindings,
  current: RunSupervisorRecoveryBindings
): boolean {
  return (
    persisted.provider === current.provider &&
    persisted.adapter === current.adapter &&
    persisted.providerRuntimeManifestDigest === current.providerRuntimeManifestDigest &&
    persisted.taskEnvelopeDigest === current.taskEnvelopeDigest &&
    persisted.runLaunchManifestDigest === current.runLaunchManifestDigest &&
    persisted.worktreePath === current.worktreePath &&
    persisted.worktreeManifestId === current.worktreeManifestId &&
    persisted.worktreeLeaseId === current.worktreeLeaseId &&
    persisted.worktreeFingerprint === fingerprintWorktree(current)
  );
}

function isTerminal(state: RunSupervisorRecord['state']): state is RunSupervisorTerminalState {
  return ['completed', 'failed', 'interrupted', 'cancelled'].includes(state);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let instance: RunSupervisorService | undefined;

export function getRunSupervisorService(): RunSupervisorService {
  instance ??= new RunSupervisorService();
  return instance;
}

export function resetRunSupervisorServiceForTests(): void {
  instance?.dispose();
  instance = undefined;
  fileRepository = undefined;
}
