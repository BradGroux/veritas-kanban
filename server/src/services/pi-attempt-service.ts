import type { CompletionResult, Task, TaskEnvelope } from '@veritas-kanban/shared';
import { ConflictError } from '../middleware/error-handler.js';
import { parseTaskEnvelope } from '../schemas/task-envelope-schemas.js';
import { runPiPrompt, type PiTransport } from './pi-rpc-run.js';
import type {
  ProviderCompletionService,
  ProviderTerminalClaim,
} from './provider-completion-service.js';
import { renderPiTaskEnvelope } from './provider-task-envelope-renderer.js';
import type { RunSupervisorService } from './run-supervisor-service.js';

interface Identity {
  workspaceId: string;
  taskId: string;
  attemptId: string;
  sessionId: string;
}
type Connection = PiTransport & { stopped: Promise<boolean> };
interface Start {
  task: Task;
  taskEnvelope: TaskEnvelope;
  runLaunchManifestDigest: string;
  sessionId: string;
  open: () => Connection;
  record: Parameters<typeof runPiPrompt>[2];
  timeoutMs?: number;
}

// Internal lifecycle for a fresh, non-persistent Pi RPC session. The authorized
// launcher owns process creation. Reconnecting only observes an existing promise.
export class PiAttemptService {
  private active = new Map<
    string,
    { controller: AbortController; result: Promise<CompletionResult> }
  >();
  constructor(
    private supervisor: RunSupervisorService,
    private completion: ProviderCompletionService
  ) {}
  private key(i: Identity) {
    return JSON.stringify([i.workspaceId, i.taskId, i.attemptId, i.sessionId]);
  }
  private current(i: Identity) {
    const entry = this.active.get(this.key(i));
    if (!entry)
      throw new ConflictError(
        'No matching active Pi session. Check the original worker and confirm it stopped before a new attempt.'
      );
    return entry;
  }
  reconnect(i: Identity) {
    return this.current(i).result;
  }
  cancel(i: Identity) {
    const entry = this.current(i);
    entry.controller.abort();
    return entry.result;
  }
  async start(input: Start) {
    const taskEnvelope = parseTaskEnvelope(input.taskEnvelope);
    const { workspace, subject, attempt, launchManifest } = taskEnvelope;
    if (input.task.id !== subject.id || input.sessionId.trim() !== input.sessionId)
      throw new ConflictError('Pi task or session mismatch.');
    const request = renderPiTaskEnvelope({ taskEnvelope });
    const identity = {
      workspaceId: workspace.workspaceId,
      taskId: subject.id,
      attemptId: attempt.id,
      sessionId: input.sessionId,
    };
    let lost = false;
    const controller = new AbortController();
    const reservation = await this.supervisor.register({
      ...identity,
      onLeaseLost: () => {
        lost = true;
        controller.abort();
      },
      provider: 'pi-rpc',
      adapter: 'pi-rpc',
      providerRuntimeManifestDigest: launchManifest.digest,
      runLaunchManifestDigest: input.runLaunchManifestDigest,
      taskEnvelopeDigest: taskEnvelope.digest,
      worktreePath: workspace.worktreePath,
      worktreeManifestId: workspace.worktreeManifestId,
      worktreeLeaseId: workspace.ownershipLeaseId,
      controlKind: 'in-process',
      recoveryOperations: ['status', 'stop'],
    });
    const key = this.key(identity);

    const result = Promise.resolve()
      .then(async () => {
        const owned = await this.supervisor.checkpoint(reservation.id, {});
        if (owned.state !== 'running') throw new ConflictError('Pi attempt is no longer active.');
        let claim: ProviderTerminalClaim;
        if (controller.signal.aborted) {
          claim = {
            terminalSource: 'operator-interruption',
            status: 'interrupted',
            error: 'Pi cancelled',
          };
        } else {
          const connection = input.open();
          claim = await runPiPrompt(
            connection,
            request,
            input.record,
            input.timeoutMs,
            controller.signal
          );
          if (!(await connection.stopped)) throw new Error('Pi termination unconfirmed');
        }
        if (lost) throw new ConflictError('Pi ownership lost');
        const completionResult = await this.completion.complete({
          task: input.task,
          taskEnvelope,
          claim,
        });
        const state =
          claim.terminalSource === 'operator-interruption'
            ? 'cancelled'
            : completionResult.status === 'success'
              ? 'completed'
              : completionResult.status === 'interrupted'
                ? 'interrupted'
                : 'failed';
        if (lost) throw new ConflictError('Pi ownership lost');
        await this.supervisor.markTerminal(
          reservation.id,
          state,
          completionResult.summary || 'Pi run ended',
          completionResult.idempotencyKey,
          completionResult
        );
        return completionResult;
      })
      .catch(async (error: unknown) => {
        await this.supervisor.requireRecovery(
          reservation.id,
          'in-process-state-lost',
          'Pi stopped without a confirmed result.',
          'Inspect the original worker and verify termination before a fresh attempt.'
        );
        throw error;
      })
      .finally(() => this.active.delete(key));
    this.active.set(key, { controller, result });
    return result;
  }
}
