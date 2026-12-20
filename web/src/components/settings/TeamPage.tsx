import { PrimaryPageShell } from '@/components/layout/PrimaryPageShell';
import { useIdentity } from '@/hooks/useIdentity';
import type { ViewComponentProps } from '@/lib/views';
import { MultiUserTab } from './tabs/MultiUserTab';

export default function TeamPage({ onBack }: ViewComponentProps) {
  const {
    activeMembership: member,
    activeWorkspaceId,
    authContext: auth,
    hasPermission,
    isLoading,
    error,
  } = useIdentity();
  const allowed =
    !error &&
    hasPermission('workspace:read') &&
    (!member || (member.status === 'active' && !member.disabledAt));
  // Discard drafts and one-time secrets when the user, workspace or permissions change.
  const scope = JSON.stringify([
    auth?.userId,
    auth?.workspaceId,
    auth?.role,
    auth?.permissions,
    activeWorkspaceId,
    member?.role,
    hasPermission('workspace:members'),
    hasPermission('admin:manage'),
  ]);
  return (
    <PrimaryPageShell title="Team workspaces" onBack={onBack}>
      {isLoading ? (
        <p role="status">Checking access…</p>
      ) : allowed ? (
        <MultiUserTab key={scope} standalone />
      ) : (
        <p role="alert">Team workspaces unavailable.</p>
      )}
    </PrimaryPageShell>
  );
}
