// An ephemeral loopback server, separate from all user workspaces.
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { start, credentials } from '../../standalone/test/support.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { storage } from '../../standalone/store.js';
const app = resolve('dist/VERITAS.app/Contents/MacOS/VeritasMac');
process.chdir('../standalone');
const calls = [];
const provider = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  calls.push(JSON.parse(raw).messages.at(-1).content);
  res.end(JSON.stringify({ choices: [{ message: { content: 'Mac provider reply' } }] }));
}).listen(0, '127.0.0.1');
await once(provider, 'listening');
provider.unref();
const server = await start({
  VERITAS_HARNESS_URL: 'http://127.0.0.1:' + provider.address().port + '/v1/chat/completions',
});
try {
  await server.stop();
  const db = storage(server.dir);
  try {
    await db.auth('setup', credentials);
  } finally {
    db.close();
  }
  await server.restart();
  const { stdout } = await promisify(execFile)(app, ['--verify'], {
    timeout: 30000,
    env: {
      ...process.env,
      VK_VERIFY_PORT: new URL(server.url).port,
      VK_FIXTURE_USER: credentials.username,
      VK_FIXTURE_PASSWORD: credentials.password,
    },
  });
  console.log(stdout.trim());
  assert.deepEqual(calls, ['Mac agent check']);
} finally {
  provider.close();
  await server.close();
}
