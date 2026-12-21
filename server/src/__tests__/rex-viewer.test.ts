import { ViewerRecords, monitorProgram } from '../services/rex-resume.js';
import { rexStatus, type ViewerState } from '../services/rex-status.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import type { Task, WorktreeManifest } from '@veritas-kanban/shared';
import { expect, it, vi } from 'vitest';
import { RexCli, RexViewer } from '../services/rex-viewer.js';

it('never starts a server or contacts an executor when Rex is unavailable', async () => {
  const cli = new RexCli();
  const run = vi.spyOn(cli, 'run').mockRejectedValue(new Error('missing'));
  const task = vi.fn();
  await expect(
    new RexViewer(cli, task, { verify: vi.fn() }).open({
      taskId: 'a',
      attemptId: 'one',
      sessionId: 'unavailable',
      client: 'test',
      origin: 'http://localhost',
    })
  ).rejects.toThrow('unavailable');
  expect(run).toHaveBeenCalledOnce();
  expect(task).not.toHaveBeenCalled();
});
it.runIf(process.env.VK_REX_QUALIFY === '1')(
  'opens two independent tabs in a disposable Rex server without reading terminal output',
  async () => {
    const root = await fs.realpath(await fs.mkdtemp('/tmp/vk-rex-test-'));
    const socket = 'unix://' + join(root, 'test.sock');
    const server = spawn(
      '/opt/homebrew/bin/rex',
      [
        'server',
        'run',
        '--listen',
        socket,
        '--state-dir',
        join(root, 'state'),
        '--restore=false',
        '--no-fs',
      ],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: '/usr/bin:/bin:/opt/homebrew/bin',
          TMPDIR: root,
          XDG_CONFIG_HOME: root,
          XDG_STATE_HOME: root,
        },
        stdio: 'ignore',
      }
    );
    const done = once(server, 'close');
    try {
      const cli = new RexCli(socket, root);
      await vi.waitFor(() => fs.access(join(root, 'test.sock')), { timeout: 3500 });
      const sessionId = JSON.parse(
        await cli.run(['new', 'fixture', '--shell=none', '--json', '--', '/bin/sleep', '30'])
      ).session_id;
      const tasks = new Map<string, Task>();
      for (const agent of ['codex', 'claude-code']) {
        const path = join(root, agent);
        await fs.mkdir(path);
        tasks.set(agent, {
          id: agent,
          project: 'demo',
          status: 'in-progress',
          attempt: {
            id: 'attempt-' + agent,
            agent,
            status: 'running',
            taskEnvelope: { workspace: { workspaceId: 'demo', worktreePath: path } },
          },
        } as Task);
      }
      const ownership = {
        verify: vi.fn(async ({ taskId }: { taskId: string }) => ({
          status: 'verified' as const,
          manifest: {
            path: join(root, taskId),
            lease: { expiresAt: new Date(Date.now() + 30000).toISOString() },
          } as WorktreeManifest,
        })),
      };
      const viewer = new RexViewer(
        cli,
        async (id) => tasks.get(id) ?? null,
        ownership,
        async (workspace, task, attempt) =>
          workspace === 'demo' && task === 'codex' && attempt === 'attempt-codex',
        new ViewerRecords(join(root, 'bindings'))
      );
      const select = (taskId: string) => ({
        taskId,
        attemptId: 'attempt-' + taskId,
        sessionId,
        client: 'test',
        origin: 'http://localhost:3001',
      });
      const [a, b] = await Promise.all([
        viewer.open(select('codex')),
        viewer.open(select('claude-code')),
      ]);
      expect(a.blockId).not.toBe(b.blockId);
      expect(a.windowId).not.toBe(b.windowId);
      expect(a.attemptId).toBe('attempt-codex');
      await expect(viewer.open(select('codex'))).rejects.toThrow('unavailable');
      await expect(viewer.open({ ...select('codex'), attemptId: 'stale' })).rejects.toThrow(
        'unavailable'
      );
      await expect(viewer.open({ ...select('other'), sessionId: 'missing' })).rejects.toThrow(
        'unavailable'
      );
      await cli.run(['window', 'close', '-s', sessionId, a.windowId]);
      const restarted = new RexViewer(
        cli,
        async (id) => tasks.get(id) ?? null,
        ownership,
        async () => false,
        new ViewerRecords(join(root, 'bindings'))
      );
      await expect(restarted.resume(a)).rejects.toThrow('unavailable');
      await expect(restarted.resume({ ...b, client: 'revoked' })).rejects.toThrow('unavailable');
      await expect(restarted.resume({ ...b, attemptId: 'other' })).rejects.toThrow('unavailable');
      const remaining = JSON.parse(
        await cli.run(['window', 'ls', '-s', sessionId, '--json'])
      ).windows.map((w: { window_id: string }) => w.window_id);
      expect(remaining).toContain(b.windowId);
      expect(remaining).not.toContain(a.windowId);
      expect([...tasks.values()].map((t) => t.attempt?.status)).toEqual(['running', 'running']);
    } finally {
      server.kill('SIGTERM');
      await done;
      await fs.rm(root, { force: true, recursive: true });
    }
  },
  20000
);

it('uses fixed status records and falls back to plain text for unsupported terminals', () => {
  for (const [state, expected] of [
    ['running', 'working'],
    ['complete', 'done'],
    ['permission', 'blocked:kind=permission'],
    ['blocked', 'blocked'],
    ['failed', 'error'],
  ] as const) {
    const report = rexStatus(state, true);
    expect(report).toContain(']7501;state=' + expected + ':msg=');
    expect(report.length).toBeLessThan(160);
    expect(rexStatus(state, false)).not.toContain('\x1b');
  }
  expect(rexStatus('secret\x1b]malformed' as ViewerState, true)).toBe(rexStatus('pending', true));
});

it('reconnects a stored completed attempt once and prints only a viewer resume command', async () => {
  const root = await fs.mkdtemp('/tmp/vk-viewer-state-');
  const records = new ViewerRecords(root);
  const uuid = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const saved = {
    taskId: 'a',
    attemptId: 'one',
    workspaceId: 'demo',
    origin: 'http://localhost',
    client: 'owner',
    sessionId: 'session:' + uuid,
    hostId: uuid,
    instanceId: 'old',
    windowId: 'window:' + uuid,
    blockId: 'block:' + uuid,
    viewerId: crypto.randomUUID(),
  };
  await records.save(saved);
  const cli = new RexCli();
  vi.spyOn(cli, 'discover').mockResolvedValue({
    server: { host_id: uuid, api_revision: 57, instance_id: 'new', endpoint: 'unix:///fixture' },
    sessions: [{ id: saved.sessionId, label: 'Test' }],
  });
  const list = vi.spyOn(cli, 'run').mockResolvedValue(
    JSON.stringify({
      session_id: saved.sessionId,
      windows: [{ window_id: saved.windowId, layers: [{ blocks: [{ block_id: saved.blockId }] }] }],
    })
  );
  const task = {
    id: 'a',
    project: 'demo',
    attempt: {
      id: 'one',
      status: 'complete',
      taskEnvelope: { workspace: { workspaceId: 'demo' } },
    },
  } as Task;
  const restarted = new RexViewer(
    cli,
    async () => task,
    { verify: vi.fn() },
    async () => false,
    records
  );
  const reads = vi.spyOn(records, 'load');
  const child = spawn(
    process.execPath,
    [
      '--no-addons',
      '--no-global-search-paths',
      '-e',
      monitorProgram,
      '/tmp/vk-rex-' + saved.viewerId + '/monitor.sock',
      'http://localhost/?runTask=a',
      'restore',
    ],
    { env: { OSC7577_TOKEN: 'synthetic-test-token-value' } }
  );
  const done = once(child, 'close');
  let output = '';
  child.stdout.on('data', (data) => {
    output += data;
  });
  try {
    const pending = restarted.resume(saved);
    await expect(restarted.resume(saved)).rejects.toThrow('unavailable');
    expect(reads).toHaveBeenCalledOnce();
    expect(await pending).toMatchObject({ attemptId: 'one', instanceId: 'new' });
    await done;
    expect(output).toContain('VERITAS · Finished');
    expect(output).not.toContain('synthetic-test-token-value');
    const argv = output
      .match(/:argv=([^:]+):mac=[a-f0-9]{64}/)?.[1]
      ?.split(',')
      .map((v) => Buffer.from(v, 'base64').toString());
    expect(argv?.[4]).toBe(monitorProgram);
    expect(argv?.at(-1)).toBe('restore');
    expect(list.mock.calls.map(([args]) => args.slice(0, 2))).toEqual([['window', 'ls']]);
  } finally {
    child.kill();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 10000);
