import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest, AuthContext } from './auth.js';
import { ForbiddenError, UnauthorizedError } from './error-handler.js';

const LOCAL_AGENT_CAPABILITIES = new Set([
  'desktop:local',
  'agent:run:local',
  'agent:run:unrestricted',
  'local-agent:run',
]);

export function authAllowsLocalAgentControls(auth: Partial<AuthContext> | undefined): boolean {
  if (!auth || auth.workspaceRole) return false;
  if (auth.installationOwner) return true;
  if (auth.role === 'admin' && auth.isLocalhost && !auth.apiTokenId && !auth.deviceSessionId)
    return true;
  return auth.capabilities?.some((capability) => LOCAL_AGENT_CAPABILITIES.has(capability)) ?? false;
}

export function requireLocalAgentCapability(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void {
  if (!req.auth) {
    return next(new UnauthorizedError());
  }

  if (!authAllowsLocalAgentControls(req.auth)) {
    return next(
      new ForbiddenError('Local agent controls are disabled for this session', {
        requiredCapabilities: [...LOCAL_AGENT_CAPABILITIES],
        clientMode: req.auth.clientMode ?? 'remote',
        authMethod: req.auth.authMethod,
      })
    );
  }

  next();
}
