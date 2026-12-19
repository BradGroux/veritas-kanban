import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { SqlitePortabilityService } from '../../services/sqlite-portability-service.js';
import { SqliteTaskRepository } from '../../storage/sqlite/task-repository.js';
import { createTestSqliteDatabase } from '../../storage/sqlite/test-helpers.js';

async function loopbackPort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  if (!address || typeof address === 'string') throw new Error('No loopback port');
  return address.port;
}

it('isolates files, live events and backups on two servers with identical task IDs', async () => {
  const children: ChildProcess[] = [];
  const sockets: WebSocket[] = [];
  const fixtures = [createTestSqliteDatabase(), createTestSqliteDatabase()];
  const id = 'task_shared_id';
  async function start(index: number, marker: string) {
    const { database, databasePath, rootDir } = fixtures[index];
    const now = new Date().toISOString();
    const folder = join(rootDir, 'tasks', 'attachments', id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'proof.txt'), marker);
    // Prevent startup from discovering a developer's personal checkout.
    writeFileSync(join(rootDir, 'pnpm-workspace.yaml'), 'packages: []');
    database.open();
    await new SqliteTaskRepository(database).create({
      id,
      title: marker,
      description: '',
      type: 'code',
      status: 'todo',
      priority: 'medium',
      created: now,
      updated: now,
      attachments: [
        {
          id: 'proof',
          filename: 'proof.txt',
          originalName: 'proof.txt',
          mimeType: 'text/plain',
          size: marker.length,
          uploaded: now,
        },
      ],
    });
    database.close();
    const port = await loopbackPort();
    const key = randomBytes(32).toString('hex');
    const child = spawn(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        fileURLToPath(new URL('../../index.ts', import.meta.url)),
      ],
      {
        cwd: rootDir,
        stdio: 'ignore',
        env: {
          HOME: rootDir,
          PATH: process.env.PATH,
          NODE_ENV: 'test',
          HOST: '127.0.0.1',
          PORT: String(port),
          VERITAS_STORAGE: 'sqlite',
          DATA_DIR: rootDir,
          VERITAS_SQLITE_PATH: databasePath,
          VERITAS_ADMIN_KEY: key,
          VERITAS_AUTH_ENABLED: 'true',
          VERITAS_DISABLE_WATCHERS: '1',
        },
      }
    );
    children.push(child);
    const base = '127.0.0.1:' + port;
    const api = (path: string, body?: object, credential = key) =>
      fetch('http://' + base + '/api/v1/tasks/' + id + path, {
        headers: { 'x-api-key': credential, 'Content-Type': 'application/json' },
        method: body ? 'PATCH' : 'GET',
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(4000),
      });
    await expect
      .poll(
        async () => {
          if (child.exitCode !== null) throw new Error('Fixture server failed to start');
          return (await api('').catch(() => null))?.status;
        },
        { timeout: 15000, interval: 100 }
      )
      .toBe(200);
    expect(await (await api('')).text()).toContain(marker);
    expect(await (await api('/attachments/proof/download')).text()).toBe(marker);
    expect((await api('?workspaceId=other')).status).toBe(403);
    expect((await api('', { workspaceId: 'other', title: 'ignored' })).status).toBe(403);
    const ws = new WebSocket('ws://' + base + '/ws', { headers: { 'x-api-key': key } });
    sockets.push(ws);
    const events: string[] = [];
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString());
      events.push(message.code ?? message.type);
    });
    await once(ws, 'open');
    for (const workspaceId of ['other', null, 'local'])
      ws.send(JSON.stringify({ type: 'subscribe:tasks', workspaceId }));
    await expect.poll(() => events.includes('tasks:subscribed')).toBe(true);
    expect(events.filter((x) => x === 'FORBIDDEN')).toHaveLength(2);
    return { key, api, events, marker, databasePath, rootDir };
  }
  try {
    const personal = await start(0, 'personal-example');
    const team = await start(1, 'team-example');
    for (const [store, peer] of [
      [personal, team],
      [team, personal],
    ]) {
      expect((await store.api('', undefined, peer.key)).status).toBe(401);
      expect(store.events).not.toContain('task:changed');
      expect((await store.api('', { title: store.marker + ' updated' })).status).toBe(200);
      await expect.poll(() => store.events.includes('task:changed')).toBe(true);
    }
    for (const store of [personal, team]) {
      expect(store.events.filter((x) => x === 'task:changed')).toHaveLength(1);
      const outputDir = join(store.rootDir, 'export');
      await new SqlitePortabilityService().exportSqliteBackup({
        sqlitePath: store.databasePath,
        outputDir,
      });
      const rows = JSON.parse(readFileSync(join(outputDir, 'data/sqlite/tasks.json'), 'utf8'));
      expect(rows.map((row: { title: string }) => row.title)).toEqual([store.marker + ' updated']);
    }
  } finally {
    for (const ws of sockets) ws.terminate();
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const done = once(child, 'exit');
        child.kill('SIGTERM');
        await Promise.race([done, delay(4000, undefined, { ref: false })]);
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
          await done;
        }
      })
    );
    for (const fixture of fixtures) fixture.cleanup();
  }
}, 45000);
