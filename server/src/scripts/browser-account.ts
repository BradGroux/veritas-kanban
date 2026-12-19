import { parseArgs } from 'node:util';
import { browserAccount, type AccountPlan } from '../storage/sqlite/browser-operator.js';

import { passwordFromStdin } from './password-stdin.js';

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
