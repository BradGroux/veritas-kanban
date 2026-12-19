import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConflictError } from '../middleware/error-handler.js';
import { lstat, mkdtemp, readdir, realpath, rm } from '../storage/fs-helpers.js';
import { piRuntimeIdentity } from './pi-boundary.js';
import { checkLocalPi, piEnvironment, piIsolationFlags } from './pi-readiness.js';
import { runPiPrompt } from './pi-rpc-run.js';
import { piStdio } from './pi-stdio.js';

export const PI_HELPER_MODELS = ['gpt-6-luna', 'gpt-6.2-sol'] as const;
type PiHelperModel = (typeof PI_HELPER_MODELS)[number];
interface PiHelperScope {
  caller: string;
  taskId: string;
}
interface PiHelperConfirmation extends PiHelperScope {
  model: PiHelperModel;
  prompt: string;
  expiresAt: number;
  expiry: ReturnType<typeof setTimeout>;
}

export type PiHelperEvent =
  | { type: 'progress'; stage: 'checking' | 'started' | 'agent_end' }
  | { type: 'usage'; input: number; output: number }
  | { type: 'result'; text: string }
  | { type: 'error'; message: string };
type Terminal = Extract<PiHelperEvent, { type: 'result' | 'error' }>;

const CONFIRMATION_TTL = 120_000;
const MAX_CONFIRMATIONS = 32;
const AUTH_SETUP = 'Sign in to Pi with ChatGPT using a dedicated Pi agent directory.';
const PI_SETUP = 'Pi helper requires the local Homebrew Pi 1.10.0 runtime.';
const PI_FAILED = 'Pi could not complete the request. Check your ChatGPT login and model access.';
const PI_CLEANUP_FAILED = 'Pi cleanup could not be confirmed. Restart the local installation.';

async function approvedAgentDirectory() {
  const directory = join(homedir(), '.pi', 'agent');
  const uid = process.getuid?.();
  const dir = await lstat(directory);
  if (
    uid === undefined ||
    !dir.isDirectory() ||
    dir.uid !== uid ||
    (dir.mode & 0o022) !== 0 ||
    (await realpath(directory)) !== directory
  )
    return;

  const entries = await readdir(directory);
  if (!entries.includes('auth.json')) return;
  for (const name of entries) {
    if (name !== 'auth.json' && name !== 'models-store.json') return;
    const file = await lstat(join(directory, name));
    if (
      !file.isFile() ||
      file.nlink !== 1 ||
      file.uid !== uid ||
      (file.mode & (name === 'auth.json' ? 0o077 : 0o022)) !== 0
    )
      return;
  }
  return directory;
}

export class PiHelper {
  private readonly confirmations = new Map<string, PiHelperConfirmation>();
  private running = false;
  private cleanupUnconfirmed = false;

  preview(scope: PiHelperScope, model: PiHelperModel, prompt: string) {
    if (this.confirmations.size >= MAX_CONFIRMATIONS) {
      throw new ConflictError('Too many pending Pi previews. Wait for a preview to expire.');
    }
    const confirmation = randomUUID();
    const expiry = setTimeout(() => this.confirmations.delete(confirmation), CONFIRMATION_TTL);
    expiry.unref();
    this.confirmations.set(confirmation, {
      ...scope,
      model,
      prompt,
      expiresAt: Date.now() + CONFIRMATION_TTL,
      expiry,
    });
    return { confirmation, prompt, model };
  }

  async run(
    scope: PiHelperScope,
    confirmation: string,
    signal: AbortSignal,
    emit: (event: PiHelperEvent) => void
  ) {
    const pending = this.confirmations.get(confirmation);
    if (
      !pending ||
      pending.expiresAt <= Date.now() ||
      pending.caller !== scope.caller ||
      pending.taskId !== scope.taskId
    )
      throw new ConflictError(
        'Pi confirmation expired or is unavailable. Review the prompt again.'
      );

    this.confirmations.delete(confirmation);
    clearTimeout(pending.expiry);
    if (signal.aborted) return;
    if (this.cleanupUnconfirmed) throw new ConflictError(PI_CLEANUP_FAILED);
    if (this.running)
      throw new ConflictError(
        'A Pi helper run is already active. Review the prompt again after it finishes.'
      );

    this.running = true;
    try {
      emit({ type: 'progress', stage: 'checking' });
      const terminal = await this.execute(pending, signal, emit);
      if (terminal && !signal.aborted) emit(terminal);
    } finally {
      this.running = false;
    }
  }

  private async execute(
    pending: PiHelperConfirmation,
    signal: AbortSignal,
    emit: (event: PiHelperEvent) => void
  ): Promise<Terminal | undefined> {
    const agentDir = await approvedAgentDirectory().catch(() => undefined);
    if (!agentDir) return { type: 'error', message: AUTH_SETUP };
    if (signal.aborted) return;
    const readiness = await checkLocalPi().catch(() => undefined);
    if (readiness?.version !== '1.10.0' || readiness.protocol !== 'compatible')
      return { type: 'error', message: PI_SETUP };
    if (signal.aborted) return;
    const runtime = await piRuntimeIdentity().catch(() => undefined);
    if (!runtime) return { type: 'error', message: PI_SETUP };
    if (signal.aborted) return;

    let cwd: string | undefined;
    let transport: ReturnType<typeof piStdio> | undefined;
    let terminal: Terminal | undefined;
    try {
      cwd = await mkdtemp(join(tmpdir(), 'vk-pi-helper-'));
      if (signal.aborted) return;
      if ((await approvedAgentDirectory().catch(() => undefined)) !== agentDir)
        return { type: 'error', message: AUTH_SETUP };
      if (signal.aborted) return;
      transport = piStdio(
        spawn(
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
            pending.model,
          ],
          {
            cwd,
            env: { ...piEnvironment(cwd), PI_CODING_AGENT_DIR: agentDir },
            stdio: 'pipe',
            shell: false,
          }
        )
      );
      const stop = new AbortController();
      let started = false;
      let ended = false;
      let usage: Extract<PiHelperEvent, { type: 'usage' }> | undefined;
      const claim = await runPiPrompt(
        transport,
        { content: pending.prompt },
        ({ kind, payload }) => {
          if (signal.aborted) return;
          if (kind === 'usage.updated') {
            // runPiPrompt validates these counts before emitting.
            usage = {
              type: 'usage',
              input: payload.input as number,
              output: payload.output as number,
            };
            return;
          }
          if (kind === 'message.assistant') return;
          if (kind === 'progress' && payload.stage === 'started' && !started) {
            started = true;
            emit({ type: 'progress', stage: 'started' });
            return;
          }
          if (kind === 'progress' && payload.stage === 'agent_end' && !ended) {
            ended = true;
            emit({ type: 'progress', stage: 'agent_end' });
            return;
          }
          stop.abort();
        },
        60_000,
        AbortSignal.any([signal, stop.signal])
      );
      if (usage && !signal.aborted && !stop.signal.aborted) emit(usage);
      terminal =
        claim.status === 'success' && claim.summary && !stop.signal.aborted
          ? { type: 'result', text: claim.summary }
          : { type: 'error', message: PI_FAILED };
    } catch {
      terminal = { type: 'error', message: PI_FAILED };
    } finally {
      if (transport) {
        transport.close();
        if (!(await transport.stopped)) {
          this.cleanupUnconfirmed = true;
          terminal = { type: 'error', message: PI_CLEANUP_FAILED };
        }
      }
      if (cwd) {
        try {
          await rm(cwd, { recursive: true, force: true });
        } catch {
          terminal = { type: 'error', message: 'Pi could not remove its temporary directory.' };
        }
      }
    }
    return terminal;
  }
}
