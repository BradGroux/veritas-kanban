import { randomUUID } from 'node:crypto';
import { ViewerRecords, monitorProgram, type Binding } from './rex-resume.js';
import { rexStatus } from './rex-status.js';
import { getRunApprovalBrokerService } from './run-approval-broker-service.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { z } from 'zod';
import type { Task } from '@veritas-kanban/shared';
import { access, mkdir, realpath, rm, executableAccess } from '../storage/fs-helpers.js';
import { ConflictError } from '../middleware/error-handler.js';
import { getTaskService } from './task-service.js';
import { WorkspaceCheckpointOwnershipService } from './workspace-checkpoint-ownership-service.js';
import { normalizeWorkspaceId } from './task-envelope-service.js';

const execute = promisify(execFile);
const id = (kind: string) =>
  z.string().regex(new RegExp('^' + kind + ':[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'));
const info = z.object({
  endpoint: z.string().startsWith('unix:///'),
  host_id: z.string().uuid(),
  instance_id: z.string().min(1),
  api_revision: z.number().int().min(37),
});
const sessions = z.object({
  sessions: z.array(z.object({ session_id: id('session'), label: z.string().optional() })).max(128),
});
const windowResult = z.object({
  window_id: id('window'),
  block_ids: z.array(id('block')).length(1),
});
const unavailable = () =>
  new ConflictError(
    'Rex viewer unavailable. Check the local Rex server, selected session and active worktree.'
  );
export class RexCli {
  constructor(
    private readonly socket?: string,
    private readonly home = homedir()
  ) {}
  async run(args: string[]) {
    const opts = this.socket ? ['-S', this.socket] : [];
    const { stdout } = await execute(
      '/opt/homebrew/bin/rex',
      [...opts, '--autostart=false', '--timeout', '3s', ...args],
      {
        shell: false,
        cwd: this.home,
        env: { HOME: this.home, PATH: '/usr/bin:/bin:/opt/homebrew/bin' },
        timeout: 4500,
        maxBuffer: 262144,
        encoding: 'utf8',
      }
    );
    return stdout;
  }
  async discover() {
    try {
      await access('/opt/homebrew/bin/node', executableAccess);
      const help = await this.run(['window', 'new', '--help']);
      if (!['--shell', '--session', '--cwd', '--focus', '--json'].every((s) => help.includes(s)))
        throw unavailable();
      const server = info.parse(JSON.parse(await this.run(['whoami', '--json'])));
      const list = sessions.parse(JSON.parse(await this.run(['session', 'ls', '--json'])));
      return {
        server,
        sessions: list.sessions.map((s) => ({
          id: s.session_id,
          label: (s.label || 'Rex').replace(/[^a-zA-Z0-9 ._-]/g, '').slice(0, 60),
        })),
      };
    } catch {
      throw unavailable();
    }
  }
}

type Selection = {
  taskId: string;
  attemptId: string;
  sessionId: string;
  origin: string;
  client: string;
};
export class RexViewer {
  private readonly resuming = new Set<string>();
  private readonly watchers = new Map<string, Binding | null>();
  constructor(
    private readonly cli = new RexCli(),
    private readonly task: (id: string) => Promise<Task | null> = (id) =>
      getTaskService().getTask(id),
    private readonly ownership: Pick<
      WorkspaceCheckpointOwnershipService,
      'verify'
    > = new WorkspaceCheckpointOwnershipService(),
    private readonly pending = (workspace: string, task: string, attempt: string) =>
      getRunApprovalBrokerService().hasPendingDecision(workspace, task, attempt),
    private readonly records = new ViewerRecords()
  ) {}
  async resume(request: Omit<Selection, 'sessionId'> & { viewerId: string }) {
    // Reserve before I/O so a later read cannot win the same resume request.
    const key = JSON.stringify([request.taskId, request.attemptId]);
    if (this.resuming.has(key)) throw unavailable();
    this.resuming.add(key);
    try {
      const saved = await this.records.load(request.taskId);
      if (
        saved.taskId !== request.taskId ||
        saved.attemptId !== request.attemptId ||
        saved.client !== request.client ||
        saved.origin !== request.origin ||
        saved.viewerId !== request.viewerId
      )
        throw unavailable();
      return await this.attach(saved, saved);
    } catch {
      throw unavailable();
    } finally {
      this.resuming.delete(key);
    }
  }
  private async inspect(input: Selection) {
    const task = await this.task(input.taskId);
    const attempt = task?.attempt;
    const envelope = attempt?.taskEnvelope;
    if (
      !task ||
      task.id !== input.taskId ||
      task.deletedAt ||
      !attempt ||
      attempt.id !== input.attemptId ||
      !envelope ||
      envelope.workspace.workspaceId !==
        normalizeWorkspaceId(task.project?.trim() || task.git?.repo || task.id)
    )
      throw unavailable();
    if (attempt.status !== 'running')
      return { state: attempt.status, workspaceId: envelope.workspace.workspaceId };
    const checked = await this.ownership.verify({
      taskId: task.id,
      attemptId: attempt.id,
      taskEnvelope: envelope,
    });
    if (
      checked.status !== 'verified' ||
      !Number.isFinite(Date.parse(checked.manifest.lease.expiresAt)) ||
      (await realpath(checked.manifest.path)) !== checked.manifest.path
    )
      throw unavailable();
    const workspace = envelope.workspace.workspaceId;
    const permission =
      (await this.pending(workspace, task.id, attempt.id)) ||
      (workspace !== 'local' && (await this.pending('local', task.id, attempt.id)));
    return {
      state: permission
        ? ('permission' as const)
        : task.status === 'blocked'
          ? ('blocked' as const)
          : ('running' as const),
      cwd: checked.manifest.path,
      workspaceId: envelope.workspace.workspaceId,
    };
  }
  async open(input: Selection) {
    return this.attach(input);
  }
  private async attach(input: Selection, saved?: Binding) {
    const key = JSON.stringify([input.taskId, input.attemptId]);
    if (this.watchers.has(key) || this.watchers.size >= 16) throw unavailable();
    this.watchers.set(key, null);
    const listener = createServer();
    let directory: string | undefined,
      client: Socket | undefined,
      timer: NodeJS.Timeout | undefined,
      binding: Binding | undefined,
      disposed = false;
    let ready: () => void = () => {};
    const connected = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const stop = () => {
      ready();
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      this.watchers.delete(key);
      client?.end();
      listener.close();
      if (directory) void rm(directory, { recursive: true, force: true }).catch(() => undefined);
    };
    try {
      const { server, sessions } = await this.cli.discover();
      if (!sessions.some((s) => s.id === input.sessionId)) throw unavailable();
      const initial = await this.inspect(input);
      if (saved) {
        if (
          saved.hostId !== server.host_id ||
          saved.workspaceId !== initial.workspaceId ||
          initial.state === 'pending'
        )
          throw unavailable();
        const listing = z
          .object({
            session_id: id('session'),
            windows: z.array(
              z.object({
                window_id: id('window'),
                layers: z.array(z.object({ blocks: z.array(z.object({ block_id: id('block') })) })),
              })
            ),
          })
          .parse(JSON.parse(await this.cli.run(['window', 'ls', '-s', saved.sessionId, '--json'])));
        if (
          listing.session_id !== saved.sessionId ||
          !listing.windows.some(
            (w) =>
              w.window_id === saved.windowId &&
              w.layers.some((l) => l.blocks.some((b) => b.block_id === saved.blockId))
          )
        )
          throw unavailable();
      } else if (!initial.cwd) throw unavailable();
      const link = new URL('/', input.origin);
      link.searchParams.set('runTask', input.taskId);
      link.searchParams.set('attempt', input.attemptId);
      const viewerId = saved?.viewerId ?? randomUUID();
      const restoreLink = new URL(link);
      restoreLink.searchParams.set('rexViewer', viewerId);
      const target = '/tmp/vk-rex-' + viewerId;
      await mkdir(target, { mode: 0o700 });
      directory = target;
      const address = join(directory, 'monitor.sock');
      let previous = '';
      const tick = async () => {
        if (disposed || !binding || !client) return;
        try {
          const current = await this.inspect(input);
          if (disposed) return;
          if (
            current.workspaceId !== initial.workspaceId ||
            (current.cwd && current.cwd !== initial.cwd)
          )
            throw unavailable();
          if (current.state !== previous) {
            client.write(rexStatus(current.state, server.api_revision >= 57) + link.href + '\n');
            previous = current.state;
          }
          if (!current.cwd) return stop();
          timer = setTimeout(() => void tick(), 2000);
        } catch {
          stop();
        }
      };
      listener.on('connection', (socket) => {
        if (client || disposed) {
          socket.destroy();
          return;
        }
        client = socket;
        socket.on('close', stop);
        socket.on('error', stop);
        socket.on('data', stop);
        ready();
      });
      await new Promise<void>((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(address, resolve);
      });
      const result = saved
        ? { window_id: saved.windowId, block_ids: [saved.blockId] }
        : windowResult.parse(
            JSON.parse(
              await this.cli.run([
                'window',
                'new',
                '-s',
                input.sessionId,
                'VERITAS',
                '--focus=false',
                '--shell=none',
                '-c',
                initial.cwd!,
                '--json',
                '--',
                '/usr/bin/env',
                '-u',
                'NODE_OPTIONS',
                '-u',
                'NODE_PATH',
                '/opt/homebrew/bin/node',
                '--no-addons',
                '--no-global-search-paths',
                '-e',
                monitorProgram,
                address,
                restoreLink.href,
                'initial',
              ])
            )
          );
      if (disposed) throw unavailable();
      binding = {
        ...input,
        viewerId,
        workspaceId: initial.workspaceId,
        hostId: server.host_id,
        instanceId: server.instance_id,
        windowId: result.window_id,
        blockId: result.block_ids[0]!,
      };
      this.watchers.set(key, binding);
      timer = setTimeout(stop, 4000);
      await connected;
      clearTimeout(timer);
      if (disposed || !client) throw unavailable();
      await this.records.save(binding);
      await tick();
      if (disposed && initial.cwd) throw unavailable();
      return binding;
    } catch {
      stop();
      throw unavailable();
    }
  }
}
