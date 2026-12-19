import { parseArgs } from 'node:util';
import { provisionTeam } from '../storage/sqlite/team-store.js';
import { passwordFromStdin } from './password-stdin.js';
try {
  const { values: v } = parseArgs({
    options: {
      parent: { type: 'string' },
      server: { type: 'string' },
      name: { type: 'string' },
      owner: { type: 'string' },
      login: { type: 'string' },
      'dry-run': { type: 'boolean' },
      confirm: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (!v.parent || !v.server || !v.name || !v.owner || !v.login || !!v['dry-run'] === !!v.confirm)
    throw new Error('Missing options');
  const result = await provisionTeam(
    { parent: v.parent, server: v.server, name: v.name, owner: v.owner, login: v.login },
    v.confirm ? { confirmation: v.confirm, password: await passwordFromStdin() } : undefined
  );
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error(
    'Team setup stopped. Verify the private parent directory, server address and account details. Repeat the dry run with writers stopped. Leave this store offline.'
  );
  process.exitCode = 1;
}
