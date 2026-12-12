// Focused controls for the k6 acceptance criteria, using only an owned loopback server.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import test from 'node:test';
import { setTimeout } from 'node:timers';
import { URL } from 'node:url';
import { promisify } from 'node:util';

const { WebSocketServer } = createRequire(new URL('../server/package.json', import.meta.url))('ws');

test('WS acceptance distinguishes a handshake, unrelated traffic and a dropped socket from delivery', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-ws-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, 'probe.js');
  await writeFile(join(dir, 'config.json'), '{}');
  await writeFile(
    script,
    `
    import { options as stress } from ${JSON.stringify(new URL('./k6/ws-stress.js', import.meta.url).href)};
    import { createTaskProbe } from ${JSON.stringify(new URL('./k6/ws-delivery.js', import.meta.url).href)};
    const probe = createTaskProbe('');
    export const options = {
      vus: 1, iterations: 1,
      thresholds: { ...stress.thresholds, ws_sessions_completed: ['count==1'] }
    };
    export default function () { probe(750); }
  `
  );

  for (const mode of ['handshake', 'unrelated', 'delivered', 'dropped', 'cleanup']) {
    await t.test(mode, async (subtest) => {
      let creates = 0;
      let deletes = 0;
      const server = createServer((req, res) => {
        req.resume();
        if (req.method === 'POST' && req.url === '/api/v1/tasks') {
          creates++;
          res.writeHead(201).end(JSON.stringify({ id: 'mine' }));
          const [client] = sockets.clients;
          client.send(
            JSON.stringify({ type: 'task:changed', changeType: 'created', taskId: 'other' })
          );
          client.send(
            JSON.stringify({ type: 'task:changed', changeType: 'updated', taskId: 'mine' })
          );
          if (mode !== 'unrelated') {
            client.send(
              JSON.stringify({ type: 'task:changed', changeType: 'created', taskId: 'mine' })
            );
          }
          if (mode === 'dropped') setTimeout(() => client.terminate(), 100);
        } else if (req.method === 'DELETE' && req.url === '/api/v1/tasks/mine') {
          deletes++;
          res.writeHead(mode === 'cleanup' ? 500 : 204).end();
        } else {
          res.writeHead(404).end();
        }
      });
      const sockets = new WebSocketServer({ server, path: '/ws' });
      sockets.on('connection', (socket) => {
        socket.on('message', (data) => {
          if (mode !== 'handshake' && JSON.parse(data).type === 'subscribe:tasks') {
            socket.send(JSON.stringify({ type: 'tasks:subscribed' }));
          }
        });
      });
      await new Promise((resolve, reject) =>
        server.once('error', reject).listen(0, '127.0.0.1', resolve)
      );
      subtest.after(() => {
        for (const client of sockets.clients) client.terminate();
        sockets.close();
        server.close();
      });
      const host = '127.0.0.1:' + server.address().port;
      const summary = join(dir, mode + '.json');
      const code = await promisify(execFile)(
        'k6',
        ['run', '-q', '--config', join(dir, 'config.json'), '--summary-export', summary, script],
        {
          env: {
            PATH: env.PATH,
            HOME: dir,
            K6_NO_USAGE_REPORT: 'true',
            BASE_URL: 'http://' + host,
            WS_URL: 'ws://' + host + '/ws',
          },
          timeout: 15000,
        }
      ).then(
        () => 0,
        (error) => {
          if (error.code !== 99) throw error;
          return error.code;
        }
      );
      const { metrics } = JSON.parse(await readFile(summary, 'utf8'));
      assert.equal(code, mode === 'delivered' ? 0 : 99);
      assert.equal(metrics.ws_sessions_completed.count, 1);
      assert.equal(
        metrics.ws_event_delivered.value,
        ['handshake', 'unrelated'].includes(mode) ? 0 : 1
      );
      assert.equal(metrics.ws_errors.value, mode === 'dropped' ? 1 : 0);
      assert.equal(metrics.checks.value, mode === 'cleanup' ? 0.5 : 1);
      assert.equal(creates, mode === 'handshake' ? 0 : 1);
      assert.equal(deletes, creates);
    });
  }
});
