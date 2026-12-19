import 'dotenv/config';

import { validateEnv } from './config/env.js';
import { executeScheduledSqliteJournalMaintenance } from './storage/sqlite/journal-maintenance-service.js';
import { migrateLegacyRuntimeState } from './utils/migrate-legacy-runtime.js';

import { assertPersonalStartup } from './storage/sqlite/store-boundary.js';

import { verifyTeamRuntime } from './storage/sqlite/team-runtime.js';
const config = validateEnv();
if (config.VERITAS_BROWSER_PASSWORD_ENABLED === 'true') {
  await verifyTeamRuntime(config);
} else {
  assertPersonalStartup();
  if (await migrateLegacyRuntimeState()) assertPersonalStartup();
  await executeScheduledSqliteJournalMaintenance();
}
await import('./server.js');
