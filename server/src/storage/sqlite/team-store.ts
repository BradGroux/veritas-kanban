import { SqliteAuditRepository } from './audit-policy-repositories.js';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { browserAccount } from './browser-operator.js';
import { normalizeLogin } from './browser-sessions.js';
import { SqliteDatabase } from './database.js';
import { SHARED_STORE_MIGRATIONS, SHARED_WORKSPACE_SEED } from './migrations.js';

const spec = z
  .object({
    parent: z.string().min(1),
    server: z.string().url(),
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\p{Cc}]+$/u),
    owner: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}$/)
      .refine((v) => v.toLowerCase() !== 'local-user'),
    login: z.string(),
  })
  .strict();
export type TeamSpec = z.input<typeof spec>;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function privateDirectory(path: string) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
    throw new Error('Use an operator-owned private directory with mode 0700');
}
const runtime = '.veritas-kanban';
function initialize(parent: string, root: string, plan: TeamSpec) {
  const staging = mkdtempSync(join(parent, '.team-setup-'));
  const dir = join(staging, runtime);
  mkdirSync(dir, { mode: 0o700 });
  const database = new SqliteDatabase({
    databasePath: join(dir, 'veritas.db'),
    migrations: SHARED_STORE_MIGRATIONS,
  });
  try {
    const db = database.open();
    if (
      db.prepare("UPDATE workspaces SET name=?,mode='shared' WHERE id='local'").run(plan.name)
        .changes !== 1 ||
      db.prepare('SELECT 1 FROM users UNION ALL SELECT 1 FROM workspace_memberships').get()
    )
      throw new Error('Expected an empty shared workspace');
  } finally {
    database.close();
  }
  writeFileSync(join(dir, '.shared-store'), JSON.stringify(plan), { flag: 'wx', mode: 0o600 });
  writeFileSync(join(dir, 'security.json'), JSON.stringify({ authEnabled: true }), {
    flag: 'wx',
    mode: 0o600,
  });
  renameSync(staging, root);
}

// This is a local operator command. It never contacts the target origin or
// discovers databases by searching the personal installation.
export async function provisionTeam(
  input: TeamSpec,
  apply?: { confirmation: string; password: string },
  purpose: 'operator' | 'startup' = 'operator'
) {
  if (purpose === 'startup' && apply) throw new Error('Startup cannot provision a team');
  const plan = spec.parse(input);
  const url = new URL(plan.server);
  if (
    url.protocol !== 'https:' ||
    !(plan.server === url.origin || plan.server === url.origin + '/') ||
    url.hostname.endsWith('.')
  )
    throw new Error('Use the exact HTTPS team origin');
  plan.server = url.origin;
  plan.login = normalizeLogin(plan.login);
  privateDirectory(plan.parent);
  plan.parent = realpathSync(plan.parent);
  const root = join(plan.parent, 'team-' + hash(plan.server).slice(0, 24));
  const dir = join(root, runtime);
  const databasePath = join(dir, 'veritas.db');
  const confirmation = hash(JSON.stringify(plan));
  if (apply && confirmation !== apply.confirmation) throw new Error('Review the target again');
  if (!existsSync(root)) {
    if (!apply) return { plan, root, confirmation, state: 'new' };
    initialize(plan.parent, root, plan);
  }
  privateDirectory(root);
  privateDirectory(dir);
  const marker = join(dir, '.shared-store');
  if (!lstatSync(marker).isFile() || readFileSync(marker, 'utf8') !== JSON.stringify(plan))
    throw new Error('A different plan owns this target');
  const database = new SqliteDatabase({
    databasePath,
    applyMigrations: false,
    offlineOperator: true,
  });
  try {
    const db = database.open();
    database.assertCurrentSchema();
    if (
      db.prepare('PRAGMA foreign_key_check').get() ||
      // Startup must reach SqliteStorageProvider.initialize, which drains
      // durable denials before any listener is bound. Operator previews stay strict.
      (purpose !== 'startup' && db.prepare('SELECT 1 FROM pending_revocation_audits').get()) ||
      !new SqliteAuditRepository(database).verify().valid
    )
      throw new Error('Review team store integrity and audit delivery');
    if (
      db.prepare('SELECT name FROM schema_migrations WHERE version=2').get()?.name !==
        SHARED_WORKSPACE_SEED.name ||
      !db
        .prepare(
          "SELECT 1 FROM workspaces WHERE id='local' AND name=? AND mode='shared' AND archived_at IS NULL"
        )
        .get(plan.name)
    )
      throw new Error('Team store identity changed');
    if (
      db
        .prepare(
          `SELECT 1 FROM workspace_memberships m JOIN users u ON u.id=m.user_id JOIN user_password_credentials c ON c.user_id=u.id
      WHERE m.workspace_id='local' AND m.role='owner' AND m.status='active' AND m.disabled_at IS NULL AND u.disabled_at IS NULL AND u.id=? AND c.login_normalized=?
      AND EXISTS(SELECT 1 FROM audit_entries WHERE action='identity.credential.bootstrap' AND resource=u.id)`
        )
        .get(plan.owner, plan.login)
    )
      return { plan, root, state: 'existing' };
  } finally {
    database.close();
  }
  const account = {
    databasePath,
    userId: plan.owner,
    login: plan.login,
    action: 'create-owner' as const,
  };
  const reviewed = await browserAccount(account);
  if (!apply) return { plan, root, confirmation, state: 'awaiting-owner' };
  const result = await browserAccount(account, {
    confirmation: reviewed.confirmation!,
    password: apply.password,
  });
  return { plan, root, backup: result.backup, state: 'created' };
}
