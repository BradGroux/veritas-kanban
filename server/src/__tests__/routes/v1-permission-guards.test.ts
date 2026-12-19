import { describe, it, expect, vi } from 'vitest';
import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest, AuthPermission } from '../../middleware/auth.js';
import {
  activityAccess,
  admissionAccess,
  agentPermissionAccess,
  agentRegistryAccess,
  agentRoutingAccess,
  agentTaskAccess,
  diffAccess,
  integrationsAccess,
  maintenanceAccess,
  policyAccess,
  previewAccess,
  scoringAccess,
  searchAccess,
  settingsAccess,
  sandboxPolicyAccess,
  taskAccess,
  taskCommentAccess,
  workflowAccess,
  schedulerAccess,
  runTerminalAccess,
  toolControlPlaneAccess,
  adminAccess,
  configAccess,
} from '../../routes/v1/permissions.js';

type AccessGuard = (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;

function mockRequest(
  method: string,
  path: string,
  role: 'admin' | 'agent' | 'read-only' = 'agent',
  permissions?: AuthPermission[]
): AuthenticatedRequest {
  return {
    method,
    path,
    auth: { role, isLocalhost: false, permissions },
  } as unknown as AuthenticatedRequest;
}

function executionRequest(path: string, permission: AuthPermission) {
  const req = mockRequest('POST', path, 'agent', [permission]);
  if (req.auth) req.auth.capabilities = ['local-agent:run'];
  return req;
}

function mockResponse(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;
}

function runGuard(handler: AccessGuard, req: AuthenticatedRequest) {
  const res = mockResponse();
  const next = vi.fn() as NextFunction;
  handler(req, res, next);
  return { res, next };
}

describe('v1 REST permission guard presets', () => {
  it('allows the agent role through the task-write guard used by GitHub PR routes', () => {
    expect(runGuard(taskAccess, mockRequest('POST', '/pr', 'agent')).next).toHaveBeenCalled();
  });

  it('allows admission inspection but reserves future mutations for administrators', () => {
    expect(
      runGuard(admissionAccess, mockRequest('GET', '/', 'agent', ['agent:read'])).next
    ).toHaveBeenCalled();

    const mutation = runGuard(admissionAccess, mockRequest('POST', '/', 'agent', ['agent:read']));
    expect(mutation.next).not.toHaveBeenCalled();
    expect(mutation.res.status).toHaveBeenCalledWith(403);
    expect(mutation.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['admin:manage'] }),
      })
    );
  });

  it('blocks read-only callers from task, settings, workflow, comment, and approval mutations', () => {
    const blockedMutations: Array<{
      guard: AccessGuard;
      method: string;
      path: string;
      required: string;
    }> = [
      { guard: taskAccess, method: 'POST', path: '/', required: 'task:write' },
      { guard: settingsAccess, method: 'PATCH', path: '/features', required: 'settings:write' },
      { guard: workflowAccess, method: 'POST', path: '/', required: 'workflow:write' },
      {
        guard: taskCommentAccess,
        method: 'POST',
        path: '/task_20260531_readonly/comments',
        required: 'comment:write',
      },
      {
        guard: agentPermissionAccess,
        method: 'POST',
        path: '/approvals',
        required: 'task:write',
      },
    ];

    for (const mutation of blockedMutations) {
      const { res, next } = runGuard(
        mutation.guard,
        mockRequest(mutation.method, mutation.path, 'read-only')
      );

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({
            required: [mutation.required],
            currentRole: 'read-only',
          }),
        })
      );
    }
  });

  it('blocks agent keys from settings mutations at the route boundary', () => {
    const { res, next } = runGuard(settingsAccess, mockRequest('PATCH', '/features'));

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'FORBIDDEN',
        details: expect.objectContaining({
          required: ['settings:write'],
          currentRole: 'agent',
        }),
      })
    );
  });

  it('allows Buzz diagnostics to settings readers and guards Buzz mutations', () => {
    expect(
      runGuard(
        integrationsAccess,
        mockRequest('GET', '/communication/adapters/buzz-default/health', 'read-only', [
          'settings:read',
        ])
      ).next
    ).toHaveBeenCalled();
    expect(
      runGuard(
        integrationsAccess,
        mockRequest('GET', '/communication/adapters/buzz-default/buzz/channels', 'read-only', [
          'settings:read',
        ])
      ).next
    ).toHaveBeenCalled();

    for (const [method, path] of [
      ['PUT', '/communication/adapters/buzz-default'],
      ['POST', '/communication/adapters/buzz-default/test'],
      ['POST', '/communication/adapters/buzz-default/disconnect'],
      [
        'PUT',
        '/communication/adapters/buzz-default/buzz/channels/123e4567-e89b-42d3-a456-426614174000',
      ],
      ['POST', '/communication/adapters/buzz-default/send'],
    ]) {
      const { res, next } = runGuard(
        integrationsAccess,
        mockRequest(method, path, 'read-only', ['settings:read'])
      );
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({ required: ['settings:write'] }),
        })
      );
    }
  });

  it('requires admin permission for destructive telemetry maintenance routes', () => {
    const { res, next } = runGuard(activityAccess, mockRequest('DELETE', '/'));

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({
          required: ['admin:manage'],
          currentRole: 'agent',
        }),
      })
    );
  });

  it('requires write permission for SQLite journal preview and admin for apply and revoke', () => {
    const preview = runGuard(
      maintenanceAccess,
      mockRequest('POST', '/sqlite/journal/preview', 'read-only', ['backup:read'])
    );
    expect(preview.next).not.toHaveBeenCalled();
    expect(preview.res.status).toHaveBeenCalledWith(403);
    expect(preview.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['backup:write'] }),
      })
    );

    for (const path of ['/sqlite/journal/apply', '/sqlite/journal/override/revoke']) {
      const { res, next } = runGuard(maintenanceAccess, mockRequest('POST', path));
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({ required: ['admin:manage'] }),
        })
      );
    }
  });

  it('keeps read-like search POSTs available while guarding index refresh', () => {
    expect(runGuard(searchAccess, mockRequest('POST', '/')).next).toHaveBeenCalled();

    const { res, next } = runGuard(searchAccess, mockRequest('POST', '/index/refresh'));
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['settings:write'] }),
      })
    );
  });

  it('keeps policy evaluation available to agent keys without opening policy mutations', () => {
    expect(runGuard(policyAccess, mockRequest('POST', '/evaluate')).next).toHaveBeenCalled();

    const { res, next } = runGuard(policyAccess, mockRequest('POST', '/'));
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['policy:read'] }),
      })
    );
  });

  it('keeps sandbox policy validation read-like while guarding preset mutations', () => {
    expect(runGuard(sandboxPolicyAccess, mockRequest('POST', '/validate')).next).toHaveBeenCalled();

    const { res, next } = runGuard(sandboxPolicyAccess, mockRequest('POST', '/'));
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['policy:write'] }),
      })
    );
  });

  it.each(['admin', 'agent'] as const)(
    'denies execution and installation actions to %s without installation authority',
    (role) => {
      const cases: [AccessGuard, string, AuthPermission][] = [
        [workflowAccess, '/workflow-1/runs', 'workflow:execute'],
        [workflowAccess, '/runs/example/resume', 'workflow:execute'],
        [workflowAccess, '/runs/example/steps/step/approve', 'workflow:execute'],
        [schedulerAccess, '/due/run', 'workflow:execute'],
        [runTerminalAccess, '/terminal/execute', 'agent:write'],
        [toolControlPlaneAccess, '/call', 'agent:write'],
        [adminAccess, '/credentials', 'admin:manage'],
        [configAccess, '/agents', 'settings:write'],
        [diffAccess, '/task_1/codex-review', 'workflow:execute'],
      ];
      for (const [guard, path, permission] of cases) {
        const req = mockRequest('POST', path, role, [permission]);
        if (req.auth && role === 'admin')
          Object.assign(req.auth, {
            workspaceRole: 'admin',
            isLocalhost: true,
            capabilities: ['desktop:local'],
          });
        const result = runGuard(guard, req);
        expect(result.next, path).not.toHaveBeenCalled();
        expect(result.res.status, path).toHaveBeenCalledWith(403);
      }
    }
  );

  it('separates workflow execution from workflow authoring permissions', () => {
    expect(
      runGuard(workflowAccess, executionRequest('/workflow-1/runs', 'workflow:execute')).next
    ).toHaveBeenCalled();
    expect(
      runGuard(workflowAccess, executionRequest('/workflow-1/dry-run', 'workflow:execute')).next
    ).toHaveBeenCalled();

    const { res, next } = runGuard(workflowAccess, mockRequest('POST', '/'));
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['workflow:write'] }),
      })
    );
  });

  it('requires workflow execution before Codex review can launch from diff routes', () => {
    expect(runGuard(diffAccess, mockRequest('GET', '/task_1')).next).toHaveBeenCalled();
    expect(
      runGuard(diffAccess, executionRequest('/task_1/codex-review', 'workflow:execute')).next
    ).toHaveBeenCalled();

    const readOnlyReview = runGuard(
      diffAccess,
      mockRequest('POST', '/task_1/codex-review', 'read-only')
    );
    expect(readOnlyReview.next).not.toHaveBeenCalled();
    expect(readOnlyReview.res.status).toHaveBeenCalledWith(403);
    expect(readOnlyReview.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['workflow:execute'] }),
      })
    );

    const genericMutation = runGuard(diffAccess, mockRequest('POST', '/task_1/other', 'read-only'));
    expect(genericMutation.next).not.toHaveBeenCalled();
    expect(genericMutation.res.status).toHaveBeenCalledWith(403);
    expect(genericMutation.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['task:write'] }),
      })
    );
  });

  it('keeps agent self-service reads and checks narrow while guarding privileged writes', () => {
    expect(runGuard(agentPermissionAccess, mockRequest('POST', '/check')).next).toHaveBeenCalled();
    expect(
      runGuard(agentPermissionAccess, mockRequest('POST', '/approvals')).next
    ).toHaveBeenCalled();
    expect(runGuard(agentRoutingAccess, mockRequest('POST', '/route')).next).toHaveBeenCalled();
    expect(
      runGuard(agentRoutingAccess, mockRequest('POST', '/hosts/preview')).next
    ).toHaveBeenCalled();

    expect(
      runGuard(agentRoutingAccess, executionRequest('/task_1/start', 'agent:write')).next
    ).toHaveBeenCalled();
    expect(
      runGuard(agentTaskAccess, executionRequest('/task_1/stop', 'agent:write')).next
    ).toHaveBeenCalled();

    const missingAgentWrite = runGuard(agentTaskAccess, mockRequest('POST', '/task_1/start'));
    expect(missingAgentWrite.next).not.toHaveBeenCalled();
    expect(missingAgentWrite.res.status).toHaveBeenCalledWith(403);
    expect(missingAgentWrite.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['agent:write'] }),
      })
    );

    const readOnlyApproval = runGuard(
      agentPermissionAccess,
      mockRequest('POST', '/approvals', 'read-only')
    );
    expect(readOnlyApproval.next).not.toHaveBeenCalled();
    expect(readOnlyApproval.res.status).toHaveBeenCalledWith(403);
    expect(readOnlyApproval.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['task:write'] }),
      })
    );

    const readOnlyRegistration = runGuard(
      agentRegistryAccess,
      mockRequest('POST', '/', 'read-only')
    );
    expect(readOnlyRegistration.next).not.toHaveBeenCalled();
    expect(readOnlyRegistration.res.status).toHaveBeenCalledWith(403);
    expect(readOnlyRegistration.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['telemetry:write'] }),
      })
    );

    const agentApprovalReview = runGuard(
      agentPermissionAccess,
      mockRequest('POST', '/approvals/a1')
    );
    expect(agentApprovalReview.next).not.toHaveBeenCalled();
    expect(agentApprovalReview.res.status).toHaveBeenCalledWith(403);
    expect(agentApprovalReview.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['admin:manage'] }),
      })
    );

    const routingConfigUpdate = runGuard(agentRoutingAccess, mockRequest('PUT', '/routing'));
    expect(routingConfigUpdate.next).not.toHaveBeenCalled();
    expect(routingConfigUpdate.res.status).toHaveBeenCalledWith(403);
    expect(routingConfigUpdate.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['admin:manage'] }),
      })
    );
  });

  it('requires admin permission before preview routes can start local processes', () => {
    expect(runGuard(previewAccess, mockRequest('GET', '/task_1')).next).toHaveBeenCalled();

    const startAsAgent = runGuard(previewAccess, mockRequest('POST', '/task_1/start'));
    expect(startAsAgent.next).not.toHaveBeenCalled();
    expect(startAsAgent.res.status).toHaveBeenCalledWith(403);
    expect(startAsAgent.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['admin:manage'] }),
      })
    );

    expect(
      runGuard(previewAccess, mockRequest('POST', '/task_1/start', 'admin')).next
    ).toHaveBeenCalled();
  });

  it('keeps scoring evaluation read-like while guarding scoring profile mutations', () => {
    expect(runGuard(scoringAccess, mockRequest('POST', '/evaluate')).next).toHaveBeenCalled();

    const { res, next } = runGuard(scoringAccess, mockRequest('POST', '/profiles'));
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['settings:write'] }),
      })
    );
  });

  it('keeps Buzz definition preview read-only while guarding materialization', () => {
    expect(
      runGuard(
        integrationsAccess,
        mockRequest(
          'POST',
          '/communication/adapters/buzz-default/buzz/definitions/preview',
          'read-only',
          ['settings:read']
        )
      ).next
    ).toHaveBeenCalled();

    const imported = runGuard(
      integrationsAccess,
      mockRequest(
        'POST',
        '/communication/adapters/buzz-default/buzz/definitions/import',
        'read-only',
        ['settings:read']
      )
    );
    expect(imported.next).not.toHaveBeenCalled();
    expect(imported.res.status).toHaveBeenCalledWith(403);
    expect(imported.res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ required: ['settings:write'] }),
      })
    );
  });
});
