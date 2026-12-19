import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const result = spawnSync(
  'docker',
  ['compose', '-f', 'demo/docker-compose.demo.yml', 'up', '--build', ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    env: { ...process.env, VERITAS_ADMIN_KEY: randomBytes(32).toString('hex') },
  }
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
