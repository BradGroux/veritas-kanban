import type { WorkspaceRole } from '../storage/sqlite/identity-repository.js';
import type { AuthPermission } from './auth.js';
// Workspace membership is never an installation role, even for its owner.
export function workspacePermissions(role: WorkspaceRole): AuthPermission[] {
  const grants: AuthPermission[] = [
    'workspace:read',
    'task:read',
    'workflow:read',
    'work_product:read',
    'report:read',
  ];
  if (role === 'owner' || role === 'admin') grants.push('workspace:members');
  if (role === 'reviewer') grants.push('comment:write');
  if (['owner', 'admin', 'member', 'agent'].includes(role))
    grants.push('task:write', 'comment:write', 'work_product:write');
  return grants;
}
