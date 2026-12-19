import { workspacePermissions } from '../../middleware/workspace-permissions.js';
import { identityEndpointAccess } from '../../routes/v1/permissions.js';
import { authorizeWrite } from '../../middleware/auth.js';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedRequest } from '../../middleware/auth.js';
import { errorHandler } from '../../middleware/error-handler.js';
import { createIdentityRoutes } from '../../routes/identity.js';
import { ApiTokenService } from '../../services/api-token-service.js';
import { DeviceSessionService } from '../../services/device-session-service.js';
import { IdentityService } from '../../services/identity-service.js';
import { createTestSqliteDatabase } from '../../storage/sqlite/test-helpers.js';
import { SqliteApiTokenRepository } from '../../storage/sqlite/api-token-repository.js';
import { SqliteDeviceSessionRepository } from '../../storage/sqlite/device-session-repository.js';
import {
  SqliteIdentityRepository,
  type WorkspaceRole,
} from '../../storage/sqlite/identity-repository.js';

function createApp(
  role: 'admin' | 'agent' | 'read-only' = 'admin',
  workspaceRole?: WorkspaceRole,
  installationOwner = false
) {
  const fixture = createTestSqliteDatabase();
  fixture.database.open();
  const repository = new SqliteIdentityRepository(fixture.database);
  const tokenRepository = new SqliteApiTokenRepository(fixture.database);
  const deviceSessionRepository = new SqliteDeviceSessionRepository(fixture.database);
  const service = new IdentityService({
    repository,
    audit: vi.fn().mockResolvedValue(undefined),
    activity: { logActivity: vi.fn().mockResolvedValue(undefined) },
  });
  const apiTokenService = new ApiTokenService({
    identityRepository: repository,
    tokenRepository,
    audit: vi.fn().mockResolvedValue(undefined),
    activity: { logActivity: vi.fn().mockResolvedValue(undefined) },
  });
  const deviceSessionService = new DeviceSessionService({
    identityRepository: repository,
    sessionRepository: deviceSessionRepository,
    audit: vi.fn().mockResolvedValue(undefined),
    activity: { logActivity: vi.fn().mockResolvedValue(undefined) },
  });
  service.ensureOwnerSetup({ displayName: 'Owner' });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthenticatedRequest).auth = {
      role,
      workspaceRole,
      installationOwner,
      keyName: role,
      isLocalhost: false,
      userId: 'local-user',
      workspaceId: 'local',
      permissions: workspaceRole
        ? workspacePermissions(workspaceRole)
        : role === 'admin'
          ? ['*']
          : ['workspace:read'],
    };
    next();
  });
  app.use(
    '/identity',
    authorizeWrite,
    identityEndpointAccess,
    createIdentityRoutes(service, apiTokenService, deviceSessionService)
  );
  app.use(errorHandler);

  return { app, fixture, deviceSessionService };
}

describe('identity routes', () => {
  it('keeps a deleted owner membership absent across profile and credential reads', async () => {
    const { app, fixture } = createApp('admin', undefined, true);
    try {
      const db = fixture.database.getConnection();
      db.exec("DELETE FROM workspace_memberships WHERE user_id='local-user'");
      const profile = await request(app).get('/identity/profile').expect(200);
      expect(profile.body.workspaces).toEqual([]);
      await request(app).get('/identity/workspaces/local/api-tokens').expect(403);
      expect(
        db.prepare("SELECT 1 FROM workspace_memberships WHERE user_id='local-user'").get()
      ).toBeUndefined();
    } finally {
      fixture.cleanup();
    }
  });
  it('never restores removed membership through profile or credential reads', async () => {
    const { app, fixture } = createApp('admin', undefined, true);
    try {
      const repository = new SqliteIdentityRepository(fixture.database);
      repository.removeMembership('local', 'local-user');
      const result = await request(app).get('/identity/profile').expect(200);
      expect(result.body.workspaces).toEqual([]);
      await request(app).get('/identity/workspaces/local/api-tokens').expect(403);
      await request(app).get('/identity/workspaces/local/device-sessions').expect(403);
      expect(repository.getMembership('local', 'local-user')?.status).toBe('removed');
    } finally {
      fixture.cleanup();
    }
  });

  it.each(['admin', 'owner'] as const)(
    'allows workspace %s to manage invitations without installation permissions',
    async (workspaceRole) => {
      const { app, fixture } = createApp('read-only', workspaceRole);
      try {
        new SqliteIdentityRepository(fixture.database).updateMembershipRole(
          'local',
          'local-user',
          workspaceRole
        );
        const invitation = await request(app)
          .post('/identity/workspaces/local/invitations')
          .send({ role: 'member' })
          .expect(201);
        await request(app).get('/identity/workspaces/local/invitations').expect(200);
        await request(app)
          .post('/identity/invitations/' + invitation.body.invitation.id + '/revoke')
          .expect(200);
        await request(app).get('/identity/workspaces/local/api-tokens').expect(403);
        await request(app).post('/identity/workspaces/local/pairing-codes').send({}).expect(403);
        await request(app).get('/identity/workspaces/other/invitations').expect(403);
      } finally {
        fixture.cleanup();
      }
    }
  );

  it('preserves the current federated admin role when checking owner grants', async () => {
    const { app, fixture } = createApp('admin', 'admin');
    try {
      new SqliteIdentityRepository(fixture.database).updateMembershipRole(
        'local',
        'local-user',
        'admin'
      );
      await request(app)
        .post('/identity/workspaces/local/invitations')
        .send({ role: 'owner' })
        .expect(403);
    } finally {
      fixture.cleanup();
    }
  });

  it('returns profile and workspace memberships for the current user', async () => {
    const { app, fixture } = createApp();

    try {
      const response = await request(app).get('/identity/profile').expect(200);

      expect(response.body.user.id).toBe('local-user');
      expect(response.body.workspaces[0].workspace.id).toBe('local');
      expect(response.body.workspaces[0].membership.role).toBe('owner');
    } finally {
      fixture.cleanup();
    }
  });

  it('rotates shared invitations without disclosing hashes or admitting an HTTP recipient', async () => {
    const { app, fixture } = createApp('read-only', 'owner');
    try {
      fixture.database.open().exec("UPDATE workspaces SET mode='shared'");
      const base = '/identity/workspaces/local/invitations';
      await request(app).post(base).send({ role: 'member' }).expect(400);
      const created = await request(app)
        .post(base)
        .send({ role: 'member', email: 'new@example.org' })
        .expect(201);
      const resend = '/identity/invitations/' + created.body.invitation.id + '/resend';
      const next = await request(app).post(resend).send({}).expect(201);
      expect(next.body.token).not.toBe(created.body.token);
      expect(next.body.invitation.tokenHash).toBeUndefined();
      await request(app).post(resend).send({}).expect(400);
      const list = await request(app).get(base).expect(200);
      expect(list.text).not.toContain('tokenHash');
      expect(list.text).not.toContain(next.body.token);
      expect(
        list.body.find((i: { id: string }) => i.id === created.body.invitation.id).revokedAt
      ).toBeTruthy();
      await request(app)
        .post('/identity/invitations/accept')
        .send({ token: next.body.token, email: 'new@example.org' })
        .expect(403);
    } finally {
      fixture.cleanup();
    }
  });
  it('creates and accepts workspace invitations', async () => {
    const { app, fixture } = createApp();

    try {
      const invitation = await request(app)
        .post('/identity/workspaces/local/invitations')
        .send({ email: 'member@example.com', role: 'member' })
        .expect(201);
      const accepted = await request(app)
        .post('/identity/invitations/accept')
        .send({ token: invitation.body.token, displayName: 'Member' })
        .expect(201);

      expect(invitation.body.invitation.tokenHash).not.toBe(invitation.body.token);
      expect(accepted.body.membership.role).toBe('member');
    } finally {
      fixture.cleanup();
    }
  });

  it('keeps read-only callers out of membership mutations', async () => {
    const { app, fixture } = createApp('read-only');

    try {
      await request(app)
        .post('/identity/workspaces/local/invitations')
        .send({ email: 'member@example.com', role: 'member' })
        .expect(403);
    } finally {
      fixture.cleanup();
    }
  });

  it('creates, lists, rotates, and revokes scoped API tokens without exposing hashes', async () => {
    const { app, fixture } = createApp();

    try {
      const created = await request(app)
        .post('/identity/workspaces/local/api-tokens')
        .send({ name: 'CLI worker', scopes: ['workspace:read', 'task:read'] })
        .expect(201);

      expect(created.body.secret).toMatch(/^vk_pat_/);
      expect(created.body.token.name).toBe('CLI worker');
      expect(created.body.token.tokenHash).toBeUndefined();

      const listed = await request(app).get('/identity/workspaces/local/api-tokens').expect(200);
      expect(listed.body).toHaveLength(1);
      expect(listed.body[0].tokenHash).toBeUndefined();

      const rotated = await request(app)
        .post(`/identity/workspaces/local/api-tokens/${created.body.token.id}/rotate`)
        .send()
        .expect(201);
      expect(rotated.body.secret).toMatch(/^vk_pat_/);
      expect(rotated.body.secret).not.toBe(created.body.secret);

      const revoked = await request(app)
        .post(`/identity/workspaces/local/api-tokens/${rotated.body.token.id}/revoke`)
        .send()
        .expect(200);
      expect(revoked.body.revokedAt).toBeTruthy();
    } finally {
      fixture.cleanup();
    }
  });

  it.each(['admin', 'agent'] as const)(
    'keeps both pairing routes outside remote workspace %s grants',
    async (workspaceRole) => {
      const { app, fixture, deviceSessionService } = createApp(workspaceRole, workspaceRole);
      try {
        new SqliteIdentityRepository(fixture.database).updateMembershipRole(
          'local',
          'local-user',
          workspaceRole
        );
        const create = vi.spyOn(deviceSessionService, 'createPairingCode');
        for (const endpoint of ['device-pairing-codes', 'pairing-codes']) {
          for (const clientMode of ['desktop-local', 'cli', 'desktop-remote']) {
            await request(app)
              .post('/identity/workspaces/local/' + endpoint)
              .send({
                deviceName: 'Team device',
                clientMode,
                scopes: ['task:read'],
                capabilities: ['task:read'],
              })
              .expect(403);
          }
        }
        expect(create).not.toHaveBeenCalled();
      } finally {
        fixture.cleanup();
      }
    }
  );

  it('creates pairing codes and revokes device sessions without exposing hashes', async () => {
    const { app, fixture, deviceSessionService } = createApp('admin', undefined, true);

    try {
      const created = await request(app)
        .post('/identity/workspaces/local/device-pairing-codes')
        .send({
          deviceName: 'Brad phone',
          deviceType: 'pwa',
          clientId: 'route-mobile-client',
          clientMode: 'mobile-pwa',
          capabilities: ['workspace:read', 'task:read', 'task:write'],
          scopes: ['workspace:read', 'task:read', 'task:write'],
          role: 'member',
        })
        .expect(201);

      expect(created.body.code).toMatch(/^vk_pair_/);
      expect(created.body.pairing.codeHash).toBeUndefined();
      expect(created.body.link).toContain('veritas://pair?');

      const redeemed = await deviceSessionService.exchangePairingCode({
        code: created.body.code,
        clientId: created.body.payload.clientId,
        clientMode: created.body.payload.clientMode,
        capabilities: created.body.payload.capabilities,
        nonce: created.body.payload.nonce,
        signedAt: created.body.payload.signedAt,
        signature: created.body.payload.signature,
      });

      const listed = await request(app)
        .get('/identity/workspaces/local/device-sessions')
        .expect(200);
      expect(listed.body).toHaveLength(1);
      expect(listed.body[0].tokenHash).toBeUndefined();

      const revoked = await request(app)
        .post(`/identity/workspaces/local/device-sessions/${redeemed.session.id}/revoke`)
        .send()
        .expect(200);
      expect(revoked.body.revokedAt).toBeTruthy();
      expect(revoked.body.connectionState).toBe('revoked');

      const tested = await request(app)
        .post(`/identity/workspaces/local/device-sessions/${redeemed.session.id}/test`)
        .send()
        .expect(200);
      expect(tested.body.allowed).toBe(false);
      expect(tested.body.reason).toBe('revoked');
    } finally {
      fixture.cleanup();
    }
  });
});
