import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  authorizePermission,
  type AuthenticatedRequest,
  type AuthContext,
} from '../../middleware/auth.js';
import { requireLocalAgentCapability } from '../../middleware/local-agent-capability.js';
import { configAccess, settingsAccess } from '../../routes/v1/permissions.js';
import { workspacePermissions } from '../../middleware/workspace-permissions.js';
import { errorHandler } from '../../middleware/error-handler.js';

function fixture(auth: Partial<AuthContext>) {
  const app = express();
  app.use((req: AuthenticatedRequest, _res, next) => {
    req.auth = auth as AuthContext;
    next();
  });
  app.patch('/settings/features', settingsAccess, (_req, res) => res.sendStatus(204));
  app.put('/config/default-agent', requireLocalAgentCapability, configAccess, (_req, res) =>
    res.sendStatus(204)
  );
  app.get(
    '/identity/workspaces/local/api-tokens',
    authorizePermission('admin:manage'),
    (_req, res) => res.sendStatus(204)
  );
  app.use(errorHandler);
  return request(app);
}
describe('Settings HTTP authority', () => {
  it.each(['owner', 'admin', 'member', 'reviewer', 'read-only', 'agent'] as const)(
    'keeps %s workspace authority separate from installation controls',
    async (workspaceRole) => {
      const client = fixture({
        workspaceRole,
        role: 'read-only',
        isLocalhost: true,
        permissions: workspacePermissions(workspaceRole),
      });
      expect((await client.patch('/settings/features')).status).toBe(403);
      expect((await client.put('/config/default-agent')).status).toBe(403);
      expect((await client.get('/identity/workspaces/local/api-tokens')).status).toBe(403);
    }
  );
  it('checks local execution separately from administrative permissions', async () => {
    const admin = fixture({ role: 'admin', permissions: ['*'], isLocalhost: false });
    expect((await admin.patch('/settings/features')).status).toBe(204);
    expect((await admin.get('/identity/workspaces/local/api-tokens')).status).toBe(204);
    expect((await admin.put('/config/default-agent')).status).toBe(403);
    const local = fixture({ role: 'admin', permissions: ['*'], isLocalhost: true });
    expect((await local.put('/config/default-agent')).status).toBe(204);
    const agent = fixture({
      role: 'agent',
      permissions: ['settings:write', 'admin:manage'],
      capabilities: ['local-agent:run'],
    });
    expect((await agent.put('/config/default-agent')).status).toBe(403);
    expect((await agent.get('/identity/workspaces/local/api-tokens')).status).toBe(403);
  });
});
