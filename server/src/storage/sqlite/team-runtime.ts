import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { isIP } from 'node:net';
import type { Env } from '../../config/env.js';
import { provisionTeam } from './team-store.js';

// Run before importing any route or service that can open an installation.
export async function verifyTeamRuntime(env: Env) {
  const root = env.DATA_DIR;
  const host = env.HOST;
  if (!root || !host) throw new Error('Missing team data root or proxy binding');
  if (!isAbsolute(root) || !isIP(host) || ['0.0.0.0', '::'].includes(host))
    throw new Error('Set an absolute team root and a protected bind address');
  const dir = join(root, '.veritas-kanban');
  for (const name of ['.shared-store', 'security.json', 'veritas.db']) {
    const stat = lstatSync(join(dir, name));
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0
    )
      throw new Error('Private team files required');
  }
  const plan = JSON.parse(readFileSync(join(dir, '.shared-store'), 'utf8'));
  if (plan.server !== env.VERITAS_PUBLIC_ORIGIN)
    throw new Error('Team HTTPS origin differs from provisioning');
  const review = await provisionTeam(plan, undefined, 'startup');
  if (review.root !== realpathSync(root) || review.state !== 'existing')
    throw new Error('Review the team owner and store offline before startup');
}
