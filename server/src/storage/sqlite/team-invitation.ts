import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { offlineTeamDatabase } from './browser-operator.js';
import { SqliteAuditRepository } from './audit-policy-repositories.js';
import { SqliteIdentityRepository } from './identity-repository.js';

const recipient = z
  .object({
    databasePath: z.string().min(1),
    email: z.string().trim().email().max(254).toLowerCase(),
    userId: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}$/)
      .refine((value) => value.toLowerCase() !== 'local-user'),
  })
  .strict();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

// The operator checks the person independently. A code alone cannot
// identify or reactivate a user. No password or session is issued here.
export function teamInvitation(input: z.input<typeof recipient>, code: string, confirm?: string) {
  const plan = recipient.parse(input);
  if (!/^[a-f0-9]{64}$/.test(code)) throw new Error('Invalid invitation');
  const path = resolve(plan.databasePath);
  const { stat, database } = offlineTeamDatabase(path);
  try {
    const db = database.open();
    database.assertCurrentSchema();
    const identities = new SqliteIdentityRepository(database);
    const audit = new SqliteAuditRepository(database);
    if (
      db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get() ||
      db.prepare('SELECT 1 FROM pending_revocation_audits').get() ||
      !audit.verify().valid
    )
      throw new Error('Review team storage');
    function inspect() {
      const workspace = identities.getWorkspace('local');
      const invitation = identities.getInvitationByTokenHash(hash(code));
      if (
        workspace?.mode !== 'shared' ||
        workspace.archivedAt ||
        db.prepare("SELECT 1 FROM workspaces WHERE id<>'local'").get() ||
        !invitation ||
        invitation.workspaceId !== 'local' ||
        invitation.email !== plan.email ||
        invitation.role === 'agent' ||
        invitation.acceptedAt ||
        invitation.revokedAt ||
        !(Date.parse(invitation.expiresAt) > Date.now())
      )
        throw new Error('Inactive or mismatched invitation');
      const inviter = identities.getMembership('local', invitation.invitedBy);
      const manager = identities.getUser(invitation.invitedBy);
      if (
        !manager ||
        manager.disabledAt ||
        inviter?.status !== 'active' ||
        inviter.disabledAt ||
        !['owner', 'admin'].includes(inviter.role) ||
        (invitation.role === 'owner' && inviter.role !== 'owner')
      )
        throw new Error('Invitation issuer is no longer eligible');
      const user = identities.getUser(plan.userId);
      const matches = db.prepare('SELECT id FROM users WHERE lower(email)=?').all(plan.email);
      if (
        user
          ? user.disabledAt !== null || matches.length !== 1 || matches[0].id !== user.id
          : matches.length !== 0
      )
        throw new Error('Identity mismatch');
      if (
        identities.getMembership('local', plan.userId) ||
        db.prepare('SELECT 1 FROM user_password_credentials WHERE user_id=?').get(plan.userId)
      )
        throw new Error('Review existing or revoked access');
      return {
        workspace: workspace.name,
        workspaceId: workspace.id,
        invitationId: invitation.id,
        role: invitation.role,
        invitedBy: invitation.invitedBy,
        expiresAt: invitation.expiresAt,
        userId: plan.userId,
        email: plan.email,
        identity: user ? 'existing' : 'new',
        createdAt: user?.createdAt ?? null,
      };
    }
    const digest = (info: ReturnType<typeof inspect>) =>
      hash(JSON.stringify([realpathSync(path), stat.dev, stat.ino, info]));
    const info = inspect();
    const confirmation = digest(info);
    if (confirm === undefined) return { info, confirmation };
    if (confirm !== confirmation) throw new Error('Review the invitation again');
    const backup = database.retainOperatorBackup();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (digest(inspect()) !== confirm) throw new Error('Review changed');
      const now = new Date().toISOString();
      if (info.identity === 'new')
        db.prepare('INSERT INTO users(id,display_name,email) VALUES(?,?,?)').run(
          plan.userId,
          plan.userId,
          plan.email
        );
      db.prepare(
        "INSERT INTO workspace_memberships(workspace_id,user_id,role,invited_by,status,joined_at) VALUES('local',?,?,?,'active',?)"
      ).run(plan.userId, info.role, info.invitedBy, now);
      if (
        db
          .prepare(
            'UPDATE workspace_invitations SET accepted_by=?,accepted_at=? WHERE id=? AND revoked_at IS NULL AND accepted_at IS NULL'
          )
          .run(plan.userId, now, info.invitationId).changes !== 1
      )
        throw new Error('Invitation changed');
      audit.append({
        timestamp: now,
        action: 'identity.invitation.accept',
        actor: 'operator',
        resource: plan.userId,
        details: {
          workspaceId: 'local',
          invitationId: info.invitationId,
          role: info.role,
          identity: info.identity,
        },
      });
      db.exec('COMMIT');
      return { info, backup, accepted: true };
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    database.close();
  }
}
