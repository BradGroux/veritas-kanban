import type { MovePolicyPreview, TransitionValidationResult } from '@veritas-kanban/shared';
import { hasPermission, type AuthContext } from '../middleware/auth.js';

export function explainMove(
  auth: AuthContext | undefined,
  result: TransitionValidationResult,
  person: { reviewer: string | null; assigned: boolean }
): MovePolicyPreview {
  const review = result.failedGates.some((r) => r.gate.type === 'require-human-approval');
  return {
    source:
      auth?.apiTokenId || auth?.deviceSessionId || auth?.authMethod === 'api-key'
        ? 'Scoped credential'
        : auth?.workspaceRole
          ? 'Workspace role'
          : 'Installation role',
    role: auth?.workspaceRole ?? auth?.role ?? 'unknown',
    workspace: auth?.workspaceId ?? 'local',
    move: !hasPermission(auth, 'task:write')
      ? 'denied'
      : review
        ? 'review'
        : result.allowed
          ? 'allowed'
          : 'blocked',
    reviewer: person.reviewer,
    canReview: person.assigned && hasPermission(auth, 'comment:write'),
  };
}
