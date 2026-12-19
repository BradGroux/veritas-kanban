import { describe, expect, it, vi } from 'vitest';
import { createTestSqliteDatabase } from '../storage/sqlite/test-helpers.js';
import { SqliteIdentityRepository } from '../storage/sqlite/identity-repository.js';
import { IdentityService, type IdentityActor } from '../services/identity-service.js';
import { ForbiddenError, ValidationError } from '../middleware/error-handler.js';

function createService() {
  const fixture = createTestSqliteDatabase();
  fixture.database.open();
  const repository = new SqliteIdentityRepository(fixture.database);
  const audit = vi.fn().mockResolvedValue(undefined);
  const activity = { logActivity: vi.fn().mockResolvedValue(undefined) };
  const service = new IdentityService({ repository, audit, activity });
  const owner = service.ensureOwnerSetup({ displayName: 'Owner' });

  return {
    fixture,
    repository,
    service,
    audit,
    activity,
    ownerActor: {
      userId: owner.user.id,
      role: 'owner',
      displayName: owner.user.displayName,
    } satisfies IdentityActor,
  };
}

describe('IdentityService', () => {
  it('keeps missing identities and foreign workspace IDs out of the local profile', () => {
    const { fixture, service, ownerActor } = createService();
    try {
      expect(() => service.getProfile({ ...ownerActor, userId: 'missing' })).toThrow(
        'User not found'
      );
      expect(service.resolveActiveMembership(ownerActor.userId, 'other')).toBeNull();
      expect(() => service.switchWorkspace('other', ownerActor)).toThrow('No active membership');
      expect(service.resolveActiveMembership(ownerActor.userId, 'local')?.membership.role).toBe(
        'owner'
      );
      expect(service.resolveFederatedSession(ownerActor.userId, 'local')).toBeNull();
    } finally {
      fixture.cleanup();
    }
  });
  it('never repurposes an existing account or consumes the invitation on a mismatch', async () => {
    const { fixture, service, repository, ownerActor } = createService();
    try {
      const invite = await service.createInvitation(
        { workspaceId: 'local', email: 'new@example.com', role: 'member' },
        ownerActor
      );
      await expect(
        service.acceptInvitation({ token: invite.token, email: 'other@example.com' })
      ).rejects.toThrow('matching recipient');
      const accepted = await service.acceptInvitation({ token: invite.token });
      await service.removeMember('local', accepted.user.id, ownerActor);
      const repeat = await service.createInvitation(
        { workspaceId: 'local', email: 'NEW@example.com', role: 'admin' },
        ownerActor
      );
      await expect(service.acceptInvitation({ token: repeat.token })).rejects.toThrow(
        'matching recipient'
      );
      expect(repository.getMembership('local', accepted.user.id)?.status).toBe('removed');
    } finally {
      fixture.cleanup();
    }
  });
  it('links a verified external identity to an existing user without changing membership roles', async () => {
    const { fixture, service, repository, ownerActor } = createService();

    try {
      const invitation = await service.createInvitation(
        { workspaceId: 'local', email: 'member@example.com', role: 'reviewer' },
        ownerActor
      );
      const accepted = await service.acceptInvitation({ token: invitation.token });

      const resolved = service.resolveExternalIdentity(
        {
          issuer: 'https://auth.openai.com',
          clientId: 'oaiapp_test',
          subject: 'acct_123',
          email: 'member@example.com',
          emailVerified: true,
          displayName: 'OpenAI Member',
          avatarUrl: null,
        },
        { userId: accepted.user.id, workspaceId: 'local' }
      );

      expect(resolved.user.id).toBe(accepted.user.id);
      expect(resolved.membership.role).toBe('reviewer');
      expect(repository.getMembership('local', accepted.user.id)?.role).toBe('reviewer');
      expect(resolved.user.authSubject).toBe(
        JSON.stringify(['https://auth.openai.com', 'oaiapp_test', 'acct_123'])
      );
    } finally {
      fixture.cleanup();
    }
  });

  it('does not create or link an account from an unverified external email', () => {
    const { fixture, service } = createService();

    try {
      expect(() =>
        service.resolveExternalIdentity({
          issuer: 'https://auth.openai.com',
          clientId: 'oaiapp_test',
          subject: 'acct_unverified',
          email: 'owner@example.com',
          emailVerified: false,
          displayName: 'Unverified User',
          avatarUrl: null,
        })
      ).toThrow(ForbiddenError);
    } finally {
      fixture.cleanup();
    }
  });

  it('does not treat a verified matching email as proof of account ownership', () => {
    const { fixture, service } = createService();

    try {
      expect(() =>
        service.resolveExternalIdentity({
          issuer: 'https://auth.openai.com',
          clientId: 'oaiapp_test',
          subject: 'acct_unlinked',
          email: 'owner@example.com',
          emailVerified: true,
          displayName: 'Unlinked User',
          avatarUrl: null,
        })
      ).toThrow(ForbiddenError);
    } finally {
      fixture.cleanup();
    }
  });

  it('lets owner/admin create invitations and records audit and activity entries', async () => {
    const { fixture, service, audit, activity, ownerActor } = createService();

    try {
      const result = await service.createInvitation(
        {
          workspaceId: 'local',
          email: 'member@example.com',
          role: 'member',
        },
        ownerActor
      );

      expect(result.token).toHaveLength(64);
      expect(result.invitation.email).toBe('member@example.com');
      expect(result.invitation.tokenHash).not.toBe(result.token);
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'identity.invitation.create',
          resource: 'local',
        })
      );
      expect(activity.logActivity).toHaveBeenCalledWith(
        'membership_updated',
        'workspace:local',
        'Workspace local',
        expect.objectContaining({ action: 'identity.invitation.create' })
      );
    } finally {
      fixture.cleanup();
    }
  });

  it('rejects member and read-only membership management', async () => {
    const { fixture, service, ownerActor } = createService();

    try {
      const invitation = await service.createInvitation(
        {
          workspaceId: 'local',
          email: 'member@example.com',
          role: 'member',
        },
        ownerActor
      );
      const accepted = await service.acceptInvitation({
        token: invitation.token,
        displayName: 'Member',
      });

      await expect(
        service.createInvitation(
          {
            workspaceId: 'local',
            email: 'blocked@example.com',
            role: 'member',
          },
          {
            userId: accepted.user.id,
            role: 'member',
            displayName: 'Member',
          }
        )
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        service.createInvitation(
          {
            workspaceId: 'local',
            email: 'blocked@example.com',
            role: 'read-only',
          },
          {
            userId: accepted.user.id,
            role: 'read-only',
            displayName: 'Member',
          }
        )
      ).rejects.toBeInstanceOf(ForbiddenError);
    } finally {
      fixture.cleanup();
    }
  });

  it('accepts invitations into active memberships and blocks expired tokens', async () => {
    const { fixture, service, ownerActor } = createService();

    try {
      const active = await service.createInvitation(
        {
          workspaceId: 'local',
          email: 'reviewer@example.com',
          role: 'reviewer',
        },
        ownerActor
      );
      const accepted = await service.acceptInvitation({
        token: active.token,
        displayName: 'Reviewer',
      });
      const expired = await service.createInvitation(
        {
          workspaceId: 'local',
          email: 'old@example.com',
          role: 'member',
          expiresAt: '2000-01-01T00:00:00.000Z',
        },
        ownerActor
      );

      expect(accepted.membership.role).toBe('reviewer');
      expect(accepted.invitation.acceptedAt).toBeTruthy();
      await expect(
        service.acceptInvitation({
          token: expired.token,
          displayName: 'Old Invite',
        })
      ).rejects.toBeInstanceOf(ValidationError);
    } finally {
      fixture.cleanup();
    }
  });

  it('uses the current membership to protect owner grants even with stale owner context', async () => {
    const { fixture, service, ownerActor } = createService();
    try {
      const invitation = await service.createInvitation(
        { workspaceId: 'local', role: 'admin' },
        ownerActor
      );
      const admin = await service.acceptInvitation({ token: invitation.token });
      const stale = { userId: admin.user.id, role: 'owner' as const };
      await expect(
        service.createInvitation({ workspaceId: 'local', role: 'owner' }, stale)
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        service.updateMemberRole('local', ownerActor.userId, 'member', stale)
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(service.removeMember('local', ownerActor.userId, stale)).rejects.toBeInstanceOf(
        ForbiddenError
      );
    } finally {
      fixture.cleanup();
    }
  });

  it('rechecks managers and confirmed roles, and keeps agent credentials separate', async () => {
    const { fixture, service, ownerActor, audit } = createService();
    try {
      await expect(
        service.createInvitation({ workspaceId: 'local', role: 'agent' }, ownerActor)
      ).rejects.toThrow(/credentials/);
      const invite = await service.createInvitation(
        { workspaceId: 'local', role: 'admin' },
        ownerActor
      );
      const { user } = await service.acceptInvitation({ token: invite.token });
      const manager = { userId: user.id, role: 'admin' as const };
      await expect(service.updateMemberRole('local', user.id, 'owner', manager)).rejects.toThrow(
        /owners/
      );
      await expect(service.updateMemberRole('local', user.id, 'agent', ownerActor)).rejects.toThrow(
        /credentials/
      );
      await service.updateMemberRole('local', user.id, 'reviewer', ownerActor, 'admin');
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({
            actorId: ownerActor.userId,
            previousRole: 'admin',
            role: 'reviewer',
          }),
        })
      );
      await expect(service.removeMember('local', user.id, ownerActor, 'admin')).rejects.toThrow(
        /Role changed/
      );
      await expect(service.updateMemberRole('local', user.id, 'member', manager)).rejects.toThrow(
        /manage members/
      );
      expect(service.resolveActiveMembership(user.id, 'local')?.membership.role).toBe('reviewer');
      await service.removeMember('local', user.id, ownerActor, 'reviewer');
      expect(service.resolveActiveMembership(user.id, 'local')).toBeNull();
    } finally {
      fixture.cleanup();
    }
  });
  it('protects the last owner from demotion or removal', async () => {
    const { fixture, service, ownerActor } = createService();

    try {
      await expect(
        service.updateMemberRole('local', ownerActor.userId, 'admin', ownerActor)
      ).rejects.toBeInstanceOf(ValidationError);
      await expect(
        service.removeMember('local', ownerActor.userId, ownerActor)
      ).rejects.toBeInstanceOf(ValidationError);
    } finally {
      fixture.cleanup();
    }
  });
});
