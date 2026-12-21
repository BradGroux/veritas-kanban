// An ephemeral loopback server, separate from all user workspaces.
import { start, credentials } from '../../standalone/test/support.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { storage } from '../../standalone/store.js';
const app = resolve('dist/VERITAS.app/Contents/MacOS/VeritasMac');
process.chdir('../standalone');
const server = await start();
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
} finally {
  await server.close();
}
