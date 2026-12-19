import { parseArgs } from 'node:util';
import { browserAccount, type AccountPlan } from '../storage/sqlite/browser-operator.js';

async function passwordFromStdin() {
  if (process.stdin.isTTY) throw new Error('Use protected stdin');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 74) throw new Error('Password too long');
    chunks.push(chunk);
  }
  const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(Buffer.concat(chunks))
    .replace(/\r?\n$/, '');
  if (/[\r\n]/.test(value)) throw new Error('Expected one line');
  return value;
}

try {
  const { values } = parseArgs({
    options: {
      database: { type: 'string' },
      action: { type: 'string' },
      user: { type: 'string' },
      login: { type: 'string' },
      'dry-run': { type: 'boolean' },
      confirm: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (
    !values.database ||
    !values.action ||
    !values.user ||
    !!values['dry-run'] === !!values.confirm
  )
    throw new Error('Missing options');
  const input = {
    databasePath: values.database,
    userId: values.user,
    action: values.action as AccountPlan['action'],
    login: values.login,
  };
  const result = await browserAccount(
    input,
    values.confirm
      ? {
          confirmation: values.confirm,
          password: values.action === 'revoke' ? undefined : await passwordFromStdin(),
        }
      : undefined
  );
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  // Parser errors may include arguments. Never echo them.
  console.error(
    error instanceof Error && error.message.startsWith('Revocation committed.')
      ? error.message
      : 'Account operation stopped. Check the offline database, eligibility, dry run and protected password input. Reconcile any failed revocation before startup. See docs/architecture/REMOTE-BROWSER-PASSWORD-SESSIONS.md.'
  );
  process.exitCode = 1;
}
