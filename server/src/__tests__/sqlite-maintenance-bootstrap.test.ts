import { describe, expect, it, vi } from 'vitest';

const order = vi.hoisted(() => [] as string[]);

vi.mock('../config/env.js', () => ({
  validateEnv() {
    order.push('validate-env');
    return { VERITAS_BROWSER_PASSWORD_ENABLED: 'false' };
  },
}));

vi.mock('../storage/sqlite/journal-maintenance-service.js', () => ({
  async executeScheduledSqliteJournalMaintenance() {
    order.push('sqlite-maintenance');
  },
}));

vi.mock('../storage/sqlite/store-boundary.js', () => ({
  assertPersonalStartup: () => order.push('check-store'),
}));
vi.mock('../utils/migrate-legacy-runtime.js', () => ({
  migrateLegacyRuntimeState: async () => {
    order.push('migrate');
    return true;
  },
}));

vi.mock('../server.js', () => {
  order.push('server-import');
  return {};
});

describe('server bootstrap ordering', () => {
  it('executes scheduled SQLite maintenance before importing the application server', async () => {
    await import('../index.js');
    expect(order).toEqual([
      'validate-env',
      'check-store',
      'migrate',
      'check-store',
      'sqlite-maintenance',
      'server-import',
    ]);
  });
});
