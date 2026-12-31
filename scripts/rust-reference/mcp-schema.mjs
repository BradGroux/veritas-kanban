// Read the actual tool definitions from the bundled reference client.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { start, credentials } from '../../standalone/test/support.js';
process.chdir(fileURLToPath(new URL('../../standalone/', import.meta.url)));
delete process.env.VERITAS_TEST_NATIVE;
const host = await start();
try {
  const run = (args, input) =>
    execFileSync(process.execPath, ['vk.js', ...args], {
      input,
      encoding: 'utf8',
      env: { PORT: new URL(host.url).port, VERITAS_LINK_SESSION: join(host.dir, 'session') },
    });
  run(['api', 'setup', '--stdin'], JSON.stringify(credentials));
  const input =
    [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
    ]
      .map((item) => JSON.stringify({ jsonrpc: '2.0', ...item }))
      .join('\n') + '\n';
  const result = run(['mcp', '--tasks', '--assignments'], input)
    .trim()
    .split('\n')
    .map((row) => JSON.parse(row));
  const schema = result[1].result.tools;
  assert.equal(schema.length, 6);
  const file = new URL('../../crates/veritas-cli/src/client/tools.json', import.meta.url);
  if (process.argv[2] === '--write') await writeFile(file, JSON.stringify(schema, null, 2) + '\n');
  assert.deepEqual(JSON.parse(await readFile(file)), schema);
  console.log('Verified all six reference MCP tool definitions.');
} finally {
  await host.close();
}
