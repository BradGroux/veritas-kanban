import { parseArgs } from 'node:util';
import { passwordFromStdin } from './password-stdin.js';
import { teamInvitation } from '../storage/sqlite/team-invitation.js';
try {
  const { values } = parseArgs({
    options: {
      database: { type: 'string' },
      user: { type: 'string' },
      email: { type: 'string' },
      'dry-run': { type: 'boolean' },
      confirm: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (!values.database || !values.user || !values.email || !!values['dry-run'] === !!values.confirm)
    throw new Error('Missing options');
  console.log(
    JSON.stringify(
      teamInvitation(
        { databasePath: values.database, email: values.email, userId: values.user },
        await passwordFromStdin(),
        values.confirm
      ),
      null,
      2
    )
  );
} catch {
  console.error(
    'Invitation stopped. Verify the recipient, code, role and expiry with the operator. Stop writers and repeat the preview before confirming.'
  );
  process.exitCode = 1;
}
