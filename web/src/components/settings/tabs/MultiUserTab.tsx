import { UiModal as Modal } from '@/components/ui/UiOverlay';
import { TeamServerEntry } from './TeamServerEntry';
import {
  UiPill,
  UiIconAction,
  UiAction,
  semanticToneForLegacyColor,
} from '@/components/ui/UiVocabulary';
import { SettingsGroup } from '@/components/settings/shared/SettingsLayout';
import { useMemo, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { Button, Group, Tabs, Checkbox, Select, TextInput } from '@mantine/core';
import {
  AlertTriangle,
  CheckCircle2,
  Clipboard,
  KeyRound,
  MailPlus,
  QrCode,
  RefreshCw,
  Shield,
  Trash2,
} from 'lucide-react';
import { useToast } from '@/hooks/useToast';
import {
  SCOPED_API_TOKEN_PERMISSIONS,
  WORKSPACE_ROLES,
  useCreateWorkspaceApiToken,
  useCreateWorkspaceInvitation,
  useCreateWorkspacePairingCode,
  useIdentity,
  useRemoveWorkspaceMember,
  useResendWorkspaceInvitation,
  useRevokeWorkspaceApiToken,
  useRevokeWorkspaceDeviceSession,
  useRevokeWorkspaceInvitation,
  useRotateWorkspaceApiToken,
  useTestWorkspaceDeviceSession,
  useUpdateWorkspaceMemberRole,
  useWorkspaceApiTokens,
  useWorkspaceDeviceSessions,
  useWorkspaceInvitations,
  useWorkspaceMembers,
  type WorkspaceRole,
} from '@/hooks/useIdentity';
import type { ClientAuthPermission } from '@veritas-kanban/shared';
import type {
  ApiTokenSummary,
  CreateInvitationResult,
  CreatePairingCodeResult,
  DeviceSessionSummary,
  WorkspaceInvitation,
  WorkspaceMembership,
} from '@/lib/api/identity';
import { SettingsLocalNav, SettingsPage, SettingsSection } from '../shared';

const ROLE_LABELS: Record<WorkspaceRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  reviewer: 'Reviewer',
  'read-only': 'Read-only',
  agent: 'Agent',
};

const DEVICE_TYPE_OPTIONS = [
  { value: 'desktop', label: 'Desktop' },
  { value: 'mobile', label: 'Mobile' },
  { value: 'tablet', label: 'Tablet' },
  { value: 'browser', label: 'Browser' },
  { value: 'pwa', label: 'PWA' },
  { value: 'cli', label: 'CLI' },
];

const DEVICE_CLIENT_MODE_OPTIONS = [
  { value: 'mobile-pwa', label: 'Mobile PWA' },
  { value: 'browser', label: 'Browser' },
  { value: 'desktop-remote', label: 'Desktop remote' },
  { value: 'desktop-local', label: 'Desktop local' },
  { value: 'cli', label: 'CLI' },
];

const DEVICE_CAPABILITY_OPTIONS = [
  { value: 'workspace:read', label: 'Workspace read' },
  { value: 'task:read', label: 'Task read' },
  { value: 'task:write', label: 'Task write' },
  { value: 'comment:write', label: 'Comment write' },
  { value: 'workflow:read', label: 'Workflow read' },
  { value: 'workflow:execute', label: 'Workflow execute' },
  { value: 'notification:read', label: 'Notifications' },
  { value: 'agent:run:scoped', label: 'Scoped agent run' },
  { value: 'desktop:remote', label: 'Desktop remote' },
  { value: 'desktop:local', label: 'Desktop local' },
];

const DEVICE_CAPABILITIES_BY_MODE: Record<string, string[]> = {
  'desktop-remote': [
    'workspace:read',
    'task:read',
    'task:write',
    'comment:write',
    'workflow:execute',
    'notification:read',
    'agent:run:scoped',
    'desktop:remote',
  ],
  'desktop-local': [
    'workspace:read',
    'task:read',
    'task:write',
    'comment:write',
    'workflow:execute',
    'notification:read',
    'agent:run:scoped',
    'desktop:local',
  ],
  cli: ['workspace:read', 'task:read', 'task:write', 'workflow:execute', 'agent:run:scoped'],
  browser: ['workspace:read', 'task:read', 'comment:write', 'workflow:read'],
  'mobile-pwa': [
    'workspace:read',
    'task:read',
    'task:write',
    'comment:write',
    'workflow:read',
    'notification:read',
  ],
};

const MOBILE_UNSAFE_SCOPES = new Set<ClientAuthPermission>([
  'admin:manage',
  'agent:write',
  'settings:write',
  'policy:write',
  'backup:write',
]);

function formatDate(value: string | null | undefined) {
  if (!value) return 'Never';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}

function invitationStatus(invitation: WorkspaceInvitation) {
  if (invitation.acceptedAt)
    return { label: 'Accepted', color: 'green', variant: 'light' as const };
  if (invitation.revokedAt) return { label: 'Revoked', color: 'red', variant: 'light' as const };
  if (Date.parse(invitation.expiresAt) <= Date.now()) {
    return { label: 'Expired', color: 'gray', variant: 'outline' as const };
  }
  return { label: 'Pending', color: 'yellow', variant: 'light' as const };
}

function tokenStatus(token: ApiTokenSummary) {
  if (token.revokedAt) return { label: 'Revoked', color: 'red', variant: 'light' as const };
  if (token.expiresAt && Date.parse(token.expiresAt) <= Date.now()) {
    return { label: 'Expired', color: 'gray', variant: 'outline' as const };
  }
  return { label: 'Active', color: 'green', variant: 'light' as const };
}

function deviceSessionStatus(session: DeviceSessionSummary) {
  if (session.revokedAt || session.connectionState === 'revoked') {
    return { label: 'Revoked', color: 'red', variant: 'light' as const };
  }
  if (Date.parse(session.expiresAt) <= Date.now() || session.connectionState === 'expired') {
    return { label: 'Expired', color: 'gray', variant: 'outline' as const };
  }
  if (session.connectionState === 'auth_failed') {
    return { label: 'Auth failed', color: 'red', variant: 'outline' as const };
  }
  if (session.connectionState === 'reconnecting') {
    return { label: 'Reconnecting', color: 'yellow', variant: 'light' as const };
  }
  if (session.connectionState === 'unreachable') {
    return { label: 'Unreachable', color: 'yellow', variant: 'outline' as const };
  }
  return { label: 'Connected', color: 'green', variant: 'light' as const };
}

function memberName(member: WorkspaceMembership) {
  return member.user?.displayName ?? member.userId;
}

function permissionLabel(permission: ClientAuthPermission) {
  return permission.replace(':', ' ');
}

function PermissionEmptyState({ message }: { message: string }) {
  return (
    <SettingsGroup empty className="flex items-start gap-2 text-sm text-muted-foreground">
      <Shield className="mt-0.5 h-4 w-4" aria-hidden="true" />
      <span>{message}</span>
    </SettingsGroup>
  );
}

function TeamSections({
  standalone,
  children,
}: {
  standalone: boolean;
  children: ReactElement<{ id: string; title: string }>[];
}) {
  const items = children.map(({ props: { id, title } }) => ({
    id,
    label: id === 'multi-user-devices' ? 'Devices' : title,
  }));
  if (standalone)
    return (
      <Tabs defaultValue={items[0].id} keepMounted={false}>
        <Tabs.List aria-label="Team workspace sections">
          {items.map((item) => (
            <Tabs.Tab key={item.id} value={item.id}>
              {item.label}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {children.map((section) => (
          <Tabs.Panel key={section.props.id} value={section.props.id}>
            {section}
          </Tabs.Panel>
        ))}
      </Tabs>
    );
  return (
    <SettingsPage
      title="Multi-user"
      description="Manage workspace membership, invitations, trusted devices, and scoped API access."
    >
      <SettingsLocalNav label="Multi-user settings sections" items={items} />
      {children}
    </SettingsPage>
  );
}

export function MultiUserTab({ standalone = false }: { standalone?: boolean } = {}) {
  const {
    activeMembership,
    activeWorkspace,
    authContext,
    canManageMembers,
    error,
    hasPermission,
    isLoading,
    profile,
    switchWorkspace,
    workspaces,
    workspaceLocked,
  } = useIdentity();
  const { toast } = useToast();
  const [confirmation, setConfirmation] = useState<{
    member: WorkspaceMembership;
    role?: WorkspaceRole;
  } | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>('member');
  const [inviteExpiresAt, setInviteExpiresAt] = useState('');
  const [createdToken, setCreatedToken] = useState<CreateInvitationResult | null>(null);
  const [apiTokenName, setApiTokenName] = useState('');
  const [apiTokenExpiresAt, setApiTokenExpiresAt] = useState('');
  const [apiTokenScopes, setApiTokenScopes] = useState<ClientAuthPermission[]>([
    'workspace:read',
    'task:read',
  ]);
  const [createdApiTokenSecret, setCreatedApiTokenSecret] = useState<string | null>(null);
  const [deviceName, setDeviceName] = useState('');
  const [deviceType, setDeviceType] = useState('pwa');
  const [deviceClientMode, setDeviceClientMode] = useState('mobile-pwa');
  const [deviceRole, setDeviceRole] = useState<WorkspaceRole>('member');
  const [deviceSessionExpiresAt, setDeviceSessionExpiresAt] = useState('');
  const [deviceScopes, setDeviceScopes] = useState<ClientAuthPermission[]>([
    'workspace:read',
    'task:read',
    'task:write',
    'comment:write',
  ]);
  const [deviceCapabilities, setDeviceCapabilities] = useState<string[]>([
    'workspace:read',
    'task:read',
    'task:write',
    'comment:write',
  ]);
  const [createdPairingCode, setCreatedPairingCode] = useState<CreatePairingCodeResult | null>(
    null
  );

  const workspaceId = activeWorkspace?.id ?? null;
  const isSharedWorkspace = activeWorkspace?.mode === 'shared';
  const canManageApiTokens = hasPermission('admin:manage');
  const canManageDeviceSessions = hasPermission('admin:manage');
  const membersQuery = useWorkspaceMembers(workspaceId);
  const invitationsQuery = useWorkspaceInvitations(workspaceId, canManageMembers);
  const apiTokensQuery = useWorkspaceApiTokens(workspaceId, canManageApiTokens);
  const deviceSessionsQuery = useWorkspaceDeviceSessions(workspaceId, canManageDeviceSessions);
  const createInvitation = useCreateWorkspaceInvitation(workspaceId);
  const createApiToken = useCreateWorkspaceApiToken(workspaceId);
  const createPairingCode = useCreateWorkspacePairingCode(workspaceId);
  const updateMemberRole = useUpdateWorkspaceMemberRole(workspaceId);
  const removeMember = useRemoveWorkspaceMember(workspaceId);
  const resendInvitation = useResendWorkspaceInvitation(workspaceId);
  const revokeInvitation = useRevokeWorkspaceInvitation(workspaceId);
  const revokeApiToken = useRevokeWorkspaceApiToken(workspaceId);
  const revokeDeviceSession = useRevokeWorkspaceDeviceSession(workspaceId);
  const testDeviceSession = useTestWorkspaceDeviceSession(workspaceId);
  const rotateApiToken = useRotateWorkspaceApiToken(workspaceId);

  const roleOptions = useMemo(
    () =>
      activeMembership?.role === 'owner'
        ? WORKSPACE_ROLES
        : WORKSPACE_ROLES.filter((role) => role !== 'owner'),
    [activeMembership?.role]
  );
  const roleSelectData = useMemo(
    () => roleOptions.map((role) => ({ value: role, label: ROLE_LABELS[role] })),
    [roleOptions]
  );
  const invitationRoleOptions = roleSelectData.filter((item) => item.value !== 'agent');
  const invitationRole =
    invitationRoleOptions.find((item) => item.value === inviteRole)?.value ?? 'member';
  const invitationBusy =
    createInvitation.isPending || resendInvitation.isPending || revokeInvitation.isPending;
  const displayedInvitation =
    createdToken?.invitation.workspaceId === workspaceId ? createdToken : null;
  const workspaceSelectData = useMemo(
    () =>
      workspaces.map(({ workspace, membership }) => ({
        value: workspace.id,
        label: `${workspace.name} (${membership.role})`,
      })),
    [workspaces]
  );

  const members = membersQuery.data ?? [];
  const invitations = invitationsQuery.data ?? [];
  const apiTokens = apiTokensQuery.data ?? [];
  const deviceSessions = deviceSessionsQuery.data ?? [];
  const selectableTokenScopes = useMemo(
    () => SCOPED_API_TOKEN_PERMISSIONS.filter((permission) => hasPermission(permission)),
    [hasPermission]
  );
  const selectableDeviceScopes = useMemo(
    () =>
      selectableTokenScopes.filter(
        (permission) =>
          deviceClientMode === 'desktop-remote' || !MOBILE_UNSAFE_SCOPES.has(permission)
      ),
    [deviceClientMode, selectableTokenScopes]
  );
  const selectableDeviceCapabilities = useMemo(() => {
    const allowed = new Set(DEVICE_CAPABILITIES_BY_MODE[deviceClientMode] ?? []);
    return DEVICE_CAPABILITY_OPTIONS.filter((capability) => allowed.has(capability.value));
  }, [deviceClientMode]);

  const handleCreateInvitation = async (event: FormEvent) => {
    event.preventDefault();
    const email = inviteEmail.trim();
    if (!workspaceId || invitationBusy || (isSharedWorkspace && !email)) return;
    setCreatedToken(null);

    try {
      const result = await createInvitation.mutateAsync({
        email: email || undefined,
        role: invitationRole,
        expiresAt: inviteExpiresAt ? new Date(inviteExpiresAt).toISOString() : undefined,
      });
      setCreatedToken(result);
      setInviteEmail('');
      setInviteExpiresAt('');
      toast({
        title: 'Invitation created',
        description: result.invitation.email ?? 'One-time invitation token is ready.',
      });
    } catch (err) {
      toast({
        title: 'Invitation failed',
        description: err instanceof Error ? err.message : 'Unable to create invitation.',
        duration: Infinity,
      });
    } finally {
      createInvitation.reset();
    }
  };

  const handleResendInvitation = async (invitation: WorkspaceInvitation) => {
    setCreatedToken(null);
    try {
      const result = await resendInvitation.mutateAsync(invitation.id);
      setCreatedToken(result);
      toast({
        title: 'Replacement invitation code created',
        description: result.invitation.email ?? undefined,
      });
    } catch (err) {
      toast({
        title: 'Resend failed',
        description: err instanceof Error ? err.message : 'Unable to resend invitation.',
        duration: Infinity,
      });
    } finally {
      resendInvitation.reset();
    }
  };

  const handleCopyToken = async () => {
    if (!displayedInvitation || !navigator.clipboard) return;
    await navigator.clipboard.writeText(displayedInvitation.token);
    toast({ title: 'Invitation code copied', duration: 2500 });
  };

  const handleCreateApiToken = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    setCreatedApiTokenSecret(null);

    try {
      const result = await createApiToken.mutateAsync({
        name: apiTokenName.trim(),
        scopes: apiTokenScopes,
        expiresAt: apiTokenExpiresAt ? new Date(apiTokenExpiresAt).toISOString() : null,
      });
      setCreatedApiTokenSecret(result.secret);
      setApiTokenName('');
      setApiTokenExpiresAt('');
      toast({ title: 'API token created', description: result.token.name });
    } catch (err) {
      toast({
        title: 'API token failed',
        description: err instanceof Error ? err.message : 'Unable to create API token.',
        duration: Infinity,
      });
    }
  };

  const handleToggleApiScope = (permission: ClientAuthPermission, checked: boolean) => {
    setApiTokenScopes((current) =>
      checked
        ? [...new Set([...current, permission])]
        : current.filter((scope) => scope !== permission)
    );
  };

  const handleCopyApiToken = async () => {
    if (!createdApiTokenSecret || !navigator.clipboard) return;
    await navigator.clipboard.writeText(createdApiTokenSecret);
    toast({ title: 'API token copied', duration: 2500 });
  };

  const handleCreatePairingCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    setCreatedPairingCode(null);

    try {
      const result = await createPairingCode.mutateAsync({
        deviceName: deviceName.trim(),
        deviceType,
        clientMode: deviceClientMode,
        capabilities: deviceCapabilities,
        scopes: deviceScopes,
        role: deviceRole,
        sessionExpiresAt: deviceSessionExpiresAt
          ? new Date(deviceSessionExpiresAt).toISOString()
          : null,
      });
      setCreatedPairingCode(result);
      setDeviceName('');
      setDeviceSessionExpiresAt('');
      toast({ title: 'Pairing code created', description: result.pairing.deviceName });
    } catch (err) {
      toast({
        title: 'Pairing failed',
        description: err instanceof Error ? err.message : 'Unable to create pairing code.',
        duration: Infinity,
      });
    }
  };

  const handleDeviceModeChange = (mode: string) => {
    setDeviceClientMode(mode);
    setDeviceCapabilities((DEVICE_CAPABILITIES_BY_MODE[mode] ?? []).slice(0, 4));
    if (mode !== 'desktop-remote') {
      setDeviceScopes((current) => current.filter((scope) => !MOBILE_UNSAFE_SCOPES.has(scope)));
    }
  };

  const handleToggleDeviceScope = (permission: ClientAuthPermission, checked: boolean) => {
    setDeviceScopes((current) =>
      checked
        ? [...new Set([...current, permission])]
        : current.filter((scope) => scope !== permission)
    );
  };

  const handleToggleDeviceCapability = (capability: string, checked: boolean) => {
    setDeviceCapabilities((current) =>
      checked
        ? [...new Set([...current, capability])]
        : current.filter((item) => item !== capability)
    );
  };

  const handleCopyPairingCode = async () => {
    if (!createdPairingCode || !navigator.clipboard) return;
    await navigator.clipboard.writeText(createdPairingCode.code);
    toast({ title: 'Pairing code copied', duration: 2500 });
  };

  const handleCopyPairingLink = async () => {
    if (!createdPairingCode || !navigator.clipboard) return;
    await navigator.clipboard.writeText(createdPairingCode.link);
    toast({ title: 'Pairing link copied', duration: 2500 });
  };

  const handleRoleChange = async (member: WorkspaceMembership, role: WorkspaceRole) => {
    try {
      await updateMemberRole.mutateAsync({
        userId: member.userId,
        role,
        expectedRole: member.role,
      });
      toast({ title: 'Role updated', description: `${memberName(member)} is now ${role}.` });
    } catch (err) {
      void membersQuery.refetch();
      toast({
        title: 'Role update failed',
        description: err instanceof Error ? err.message : 'Unable to update member role.',
        duration: Infinity,
      });
    }
  };

  const handleRemoveMember = async (member: WorkspaceMembership) => {
    try {
      await removeMember.mutateAsync(member);
      toast({ title: 'Member removed', description: memberName(member) });
    } catch (err) {
      void membersQuery.refetch();
      toast({
        title: 'Remove failed',
        description: err instanceof Error ? err.message : 'Unable to remove member.',
        duration: Infinity,
      });
    }
  };

  const handleRevokeInvitation = async (invitation: WorkspaceInvitation) => {
    try {
      await revokeInvitation.mutateAsync(invitation.id);
      setCreatedToken((current) => (current?.invitation.id === invitation.id ? null : current));
      toast({ title: 'Invitation revoked', description: invitation.email ?? invitation.id });
    } catch (err) {
      toast({
        title: 'Revoke failed',
        description: err instanceof Error ? err.message : 'Unable to revoke invitation.',
        duration: Infinity,
      });
    }
  };

  const handleRevokeApiToken = async (token: ApiTokenSummary) => {
    try {
      await revokeApiToken.mutateAsync(token.id);
      toast({ title: 'API token revoked', description: token.name });
    } catch (err) {
      toast({
        title: 'Revoke failed',
        description: err instanceof Error ? err.message : 'Unable to revoke API token.',
        duration: Infinity,
      });
    }
  };

  const handleRotateApiToken = async (token: ApiTokenSummary) => {
    try {
      const result = await rotateApiToken.mutateAsync(token.id);
      setCreatedApiTokenSecret(result.secret);
      toast({ title: 'API token rotated', description: token.name });
    } catch (err) {
      toast({
        title: 'Rotate failed',
        description: err instanceof Error ? err.message : 'Unable to rotate API token.',
        duration: Infinity,
      });
    }
  };

  const handleRevokeDeviceSession = async (session: DeviceSessionSummary) => {
    try {
      await revokeDeviceSession.mutateAsync(session.id);
      toast({ title: 'Device session revoked', description: session.deviceName });
    } catch (err) {
      toast({
        title: 'Revoke failed',
        description: err instanceof Error ? err.message : 'Unable to revoke device session.',
        duration: Infinity,
      });
    }
  };

  const handleTestDeviceSession = async (session: DeviceSessionSummary) => {
    try {
      const result = await testDeviceSession.mutateAsync(session.id);
      toast({
        title: result.allowed ? 'Device session ready' : 'Device session blocked',
        description: `${session.deviceName}: ${result.reason}`,
      });
    } catch (err) {
      toast({
        title: 'Device test failed',
        description: err instanceof Error ? err.message : 'Unable to test device session.',
        duration: Infinity,
      });
    }
  };

  if (isLoading) {
    return <div className="text-sm text-muted-foreground">Loading workspace access...</div>;
  }

  if (error) {
    return (
      <>
        {' '}
        <TeamServerEntry />
        <SettingsGroup className="flex items-start gap-2 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 text-destructive" aria-hidden="true" />
          <div>
            <div className="font-medium text-destructive">Unable to load identity data</div>
            <div className="text-muted-foreground">{error.message}</div>
          </div>
        </SettingsGroup>
      </>
    );
  }

  if (!activeWorkspace || !activeMembership) {
    return (
      <>
        <TeamServerEntry />
        <PermissionEmptyState message="No active workspace membership is available." />
      </>
    );
  }

  return (
    <TeamSections standalone={standalone}>
      <SettingsSection
        id="multi-user-workspace"
        title="Workspace"
        description="Review your access or open a separate team server."
      >
        <TeamServerEntry />
        <SettingsGroup className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <div className="truncate font-medium">{activeWorkspace.name}</div>
              <UiPill className="capitalize">{activeMembership.role}</UiPill>
              <UiPill className="capitalize">{activeWorkspace.mode}</UiPill>
            </div>
            <div className="text-sm text-muted-foreground">
              {activeWorkspace.description ?? 'Workspace access is active.'}
            </div>
          </div>
          {!workspaceLocked && workspaceSelectData.length > 1 && (
            <Select
              data={workspaceSelectData}
              value={activeWorkspace.id}
              onChange={(value) => {
                if (value) {
                  setCreatedToken(null);
                  void switchWorkspace(value);
                }
              }}
              aria-label="Active workspace"
              className="w-full sm:w-56"
              size="sm"
              radius="md"
            />
          )}
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        id="multi-user-members"
        title="Members"
        description="Review workspace members and manage their roles."
      >
        <details className="mb-3 text-sm">
          <summary className="cursor-pointer font-medium">What can each role do?</summary>
          <ul className="mt-2 space-y-1 text-muted-foreground">
            <li>
              <strong>Owner</strong> manages members and can grant ownership. Keep at least one
              active owner.
            </li>
            <li>
              <strong>Admin</strong> manages members and invitations except ownership.
            </li>
            <li>
              <strong>Member</strong> edits tasks, comments and work products.
            </li>
            <li>
              <strong>Reviewer</strong> reads work and comments on it.
            </li>
            <li>
              <strong>Read-only</strong> views work and reports.
            </li>
          </ul>
          <p className="mt-2">Agents use separate device or API credentials.</p>
        </details>
        <Modal
          opened={!!confirmation}
          onClose={() => setConfirmation(null)}
          title={confirmation?.role ? 'Change workspace role?' : 'Remove workspace access?'}
          centered
        >
          {confirmation && (
            <>
              <p>
                {memberName(confirmation.member)}{' '}
                {confirmation.role
                  ? 'will change from ' +
                    ROLE_LABELS[confirmation.member.role] +
                    ' to ' +
                    ROLE_LABELS[confirmation.role]
                  : 'will lose access to ' + activeWorkspace.name}
                . Their live connection will close.
              </p>
              <Group justify="end" mt="md">
                <Button variant="default" onClick={() => setConfirmation(null)}>
                  Cancel
                </Button>
                <Button
                  color={confirmation.role ? undefined : 'red'}
                  onClick={() => {
                    const { member, role } = confirmation;
                    setConfirmation(null);
                    if (role) void handleRoleChange(member, role);
                    else void handleRemoveMember(member);
                  }}
                >
                  {confirmation.role ? 'Change role' : 'Remove access'}
                </Button>
              </Group>
            </>
          )}
        </Modal>
        {membersQuery.isLoading ? (
          <div className="text-sm text-muted-foreground">Loading members...</div>
        ) : members.length === 0 ? (
          <PermissionEmptyState message="No active members were returned for this workspace." />
        ) : (
          <SettingsGroup className="overflow-hidden">
            <table className="w-full text-sm">
              <thead className="hidden bg-muted/50 text-xs uppercase text-muted-foreground sm:table-header-group">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Member</th>
                  <th className="px-3 py-2 text-left font-medium">Role</th>
                  <th className="px-3 py-2 text-left font-medium">Joined</th>
                  <th className="px-3 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => {
                  const isSelf = member.userId === profile?.user.id;
                  const canEditMember =
                    canManageMembers &&
                    !isSelf &&
                    !updateMemberRole.isPending &&
                    !removeMember.isPending &&
                    (activeMembership.role === 'owner' || member.role !== 'owner');
                  return (
                    <tr key={member.userId} className="grid gap-3 border-t p-3 sm:table-row sm:p-0">
                      <td className="sm:px-3 sm:py-2">
                        <div className="font-medium">{memberName(member)}</div>
                        <div className="text-xs text-muted-foreground">
                          {member.user?.email ?? member.userId}
                        </div>
                      </td>
                      <td className="flex items-center justify-between gap-3 sm:table-cell sm:px-3 sm:py-2">
                        <span className="text-xs font-medium uppercase text-muted-foreground sm:hidden">
                          Role
                        </span>
                        <Select
                          data={
                            canEditMember && member.role !== 'agent'
                              ? roleSelectData.filter((item) => item.value !== 'agent')
                              : [{ value: member.role, label: ROLE_LABELS[member.role] }]
                          }
                          value={member.role}
                          onChange={(role) => {
                            if (role && role !== member.role) {
                              setConfirmation({ member, role: role as WorkspaceRole });
                            }
                          }}
                          disabled={!canEditMember || member.role === 'agent'}
                          aria-label={`Role for ${memberName(member)}`}
                          className="w-40 sm:w-36"
                          size="xs"
                          radius="md"
                        />
                      </td>
                      <td className="flex items-center justify-between gap-3 text-muted-foreground sm:table-cell sm:px-3 sm:py-2">
                        <span className="text-xs font-medium uppercase sm:hidden">Joined</span>
                        <span>{formatDate(member.joinedAt)}</span>
                      </td>
                      <td className="flex justify-end sm:table-cell sm:px-3 sm:py-2 sm:text-right">
                        <UiIconAction
                          variant="destructive"
                          type="button"
                          onClick={() => setConfirmation({ member })}
                          disabled={!canEditMember || isSelf}
                          aria-label={`Remove ${memberName(member)}`}
                          title={
                            isSelf
                              ? 'Cannot remove your own active session'
                              : canEditMember
                                ? 'Remove member'
                                : 'Owner or admin permission required'
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </UiIconAction>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </SettingsGroup>
        )}
      </SettingsSection>

      <SettingsSection
        id="multi-user-invitations"
        title="Invitations"
        description="Invite people into this workspace and manage pending access."
      >
        {!canManageMembers ? (
          <PermissionEmptyState message="Owner or admin permission is required to view and send invitations." />
        ) : (
          <div className="space-y-3">
            {isSharedWorkspace && (
              <p className="text-sm text-muted-foreground">
                Share the one-time code privately with the recipient. Veritas sends no email. The
                recipient gives the code privately to the server operator, who independently
                verifies their identity and email before redeeming it with the offline{' '}
                <code>team-invitation</code> command using the exact recipient email. The operator
                can use an existing verified identity or create a new one, then enroll the member
                with <code>browser-account</code> so they can sign in.
              </p>
            )}
            <form
              className="settings-form grid gap-3 sm:grid-cols-2"
              onSubmit={handleCreateInvitation}
            >
              <TextInput
                className="sm:col-span-2"
                id="invite-email"
                type="email"
                label={isSharedWorkspace ? 'Recipient email' : 'Email'}
                required={isSharedWorkspace}
                value={inviteEmail}
                onChange={(event) => setInviteEmail(event.target.value)}
                placeholder="person@example.com"
                size="sm"
                radius="md"
              />
              <Select
                data={invitationRoleOptions}
                label="Role"
                value={invitationRole}
                onChange={(role) => {
                  if (role) {
                    setInviteRole(role as WorkspaceRole);
                  }
                }}
                aria-label="Invitation role"
                size="sm"
                radius="md"
              />
              <TextInput
                id="invite-expires"
                type="datetime-local"
                label="Expires"
                value={inviteExpiresAt}
                onChange={(event) => setInviteExpiresAt(event.target.value)}
                size="sm"
                radius="md"
              />
              <div className="flex items-end sm:col-span-2 sm:justify-end">
                <UiAction
                  variant="primary"
                  type="submit"
                  disabled={invitationBusy || (isSharedWorkspace && !inviteEmail.trim())}
                  className="w-full sm:w-auto"
                  leftSection={<MailPlus className="h-4 w-4" aria-hidden="true" />}
                >
                  {isSharedWorkspace ? 'Create invitation' : 'Send'}
                </UiAction>
              </div>
            </form>

            {displayedInvitation && (
              <SettingsGroup className="grid gap-2">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden="true" />
                  {isSharedWorkspace ? 'One-time invitation code' : 'One-time invitation token'}
                </div>
                {isSharedWorkspace && (
                  <p className="text-xs text-muted-foreground">
                    {displayedInvitation.invitation.email} · Expires{' '}
                    {formatDate(displayedInvitation.invitation.expiresAt)}
                  </p>
                )}
                <div className="flex gap-2">
                  <TextInput
                    value={displayedInvitation.token}
                    aria-label={isSharedWorkspace ? 'Invitation code' : 'Invitation token'}
                    readOnly
                    className="flex-1"
                    classNames={{ input: 'font-mono text-xs' }}
                    size="sm"
                    radius="md"
                  />
                  <UiIconAction
                    variant="secondary"
                    type="button"
                    onClick={() => void handleCopyToken()}
                    aria-label={
                      isSharedWorkspace ? 'Copy invitation code' : 'Copy invitation token'
                    }
                  >
                    <Clipboard className="h-4 w-4" aria-hidden="true" />
                  </UiIconAction>
                </div>
                {isSharedWorkspace && (
                  <div>
                    <UiAction variant="quiet" type="button" onClick={() => setCreatedToken(null)}>
                      Hide code
                    </UiAction>
                  </div>
                )}
              </SettingsGroup>
            )}

            {invitationsQuery.isLoading ? (
              <div className="text-sm text-muted-foreground">Loading invitations...</div>
            ) : invitationsQuery.isError ? (
              <p role="alert" className="text-sm text-muted-foreground">
                Unable to load invitations.
              </p>
            ) : invitations.length === 0 ? (
              <PermissionEmptyState message="No invitations have been created for this workspace." />
            ) : (
              <div className="space-y-2">
                {invitations.map((invitation) => {
                  const status = invitationStatus(invitation);
                  const canManageInvitation =
                    invitation.role !== 'owner' || activeMembership.role === 'owner';
                  const canRevoke =
                    canManageInvitation &&
                    (status.label === 'Pending' ||
                      (isSharedWorkspace && status.label === 'Expired'));
                  const canResend =
                    isSharedWorkspace &&
                    canManageInvitation &&
                    invitation.role !== 'agent' &&
                    !!invitation.email &&
                    (status.label === 'Pending' || status.label === 'Expired');
                  const recipient = invitation.email ?? invitation.id;
                  return (
                    <SettingsGroup
                      key={invitation.id}
                      className="flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium">
                            {invitation.email ?? invitation.id}
                          </span>
                          <UiPill kind="status" tone={semanticToneForLegacyColor(status.color)}>
                            {status.label}
                          </UiPill>
                          <UiPill>{ROLE_LABELS[invitation.role]}</UiPill>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Expires {formatDate(invitation.expiresAt)}
                        </div>
                      </div>
                      <div className="flex flex-wrap justify-end gap-2">
                        {canResend && (
                          <UiAction
                            variant="secondary"
                            type="button"
                            onClick={() => void handleResendInvitation(invitation)}
                            disabled={invitationBusy}
                            aria-label={`Resend invitation for ${recipient}`}
                            title="Generate a replacement code and invalidate the previous code"
                          >
                            Resend
                          </UiAction>
                        )}
                        <UiAction
                          variant="destructive"
                          type="button"
                          onClick={() => void handleRevokeInvitation(invitation)}
                          disabled={!canRevoke || invitationBusy}
                          aria-label={`Revoke invitation for ${recipient}`}
                        >
                          Revoke
                        </UiAction>
                      </div>
                    </SettingsGroup>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        id="multi-user-devices"
        title="Trusted Devices"
        description="Pair devices with explicit capabilities, scopes, roles, and expiration."
        tone="advanced"
      >
        {!canManageDeviceSessions ? (
          <PermissionEmptyState message="Owner or admin permission is required to pair and revoke trusted devices." />
        ) : (
          <div className="space-y-3">
            <form className="settings-form grid gap-3" onSubmit={handleCreatePairingCode}>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <TextInput
                  id="device-name"
                  label="Device"
                  value={deviceName}
                  onChange={(event) => setDeviceName(event.target.value)}
                  placeholder="Brad's phone"
                  size="sm"
                  radius="md"
                />
                <Select
                  data={DEVICE_TYPE_OPTIONS}
                  label="Type"
                  value={deviceType}
                  onChange={(value) => {
                    if (value) setDeviceType(value);
                  }}
                  aria-label="Device type"
                  size="sm"
                  radius="md"
                />
                <Select
                  data={DEVICE_CLIENT_MODE_OPTIONS}
                  label="Mode"
                  value={deviceClientMode}
                  onChange={(value) => {
                    if (value) handleDeviceModeChange(value);
                  }}
                  aria-label="Device client mode"
                  size="sm"
                  radius="md"
                />
                <Select
                  data={roleSelectData}
                  label="Role"
                  value={deviceRole}
                  onChange={(role) => {
                    if (role) setDeviceRole(role as WorkspaceRole);
                  }}
                  aria-label="Device role"
                  size="sm"
                  radius="md"
                />
              </div>
              <TextInput
                id="device-session-expires"
                type="datetime-local"
                label="Session expires"
                value={deviceSessionExpiresAt}
                onChange={(event) => setDeviceSessionExpiresAt(event.target.value)}
                size="sm"
                radius="md"
              />
              <div className="grid gap-2">
                <div className="text-sm font-medium">Capabilities</div>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {selectableDeviceCapabilities.map((capability) => (
                    <SettingsGroup
                      key={capability.value}
                      className="flex items-center gap-2 px-2.5 py-2 text-xs"
                    >
                      <Checkbox
                        checked={deviceCapabilities.includes(capability.value)}
                        onChange={(event) =>
                          handleToggleDeviceCapability(
                            capability.value,
                            event.currentTarget.checked
                          )
                        }
                        label={<span>{capability.label}</span>}
                        radius="sm"
                      />
                    </SettingsGroup>
                  ))}
                </div>
              </div>
              <div className="grid gap-2">
                <div className="text-sm font-medium">Scopes</div>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {selectableDeviceScopes.map((permission) => (
                    <SettingsGroup
                      key={permission}
                      className="flex items-center gap-2 px-2.5 py-2 text-xs"
                    >
                      <Checkbox
                        checked={deviceScopes.includes(permission)}
                        onChange={(event) =>
                          handleToggleDeviceScope(permission, event.currentTarget.checked)
                        }
                        label={<span className="font-mono">{permissionLabel(permission)}</span>}
                        radius="sm"
                      />
                    </SettingsGroup>
                  ))}
                </div>
              </div>
              <div className="flex justify-end">
                <UiAction
                  variant="primary"
                  type="submit"
                  disabled={
                    createPairingCode.isPending ||
                    deviceName.trim().length === 0 ||
                    deviceScopes.length === 0
                  }
                  className="w-full sm:w-auto"
                  leftSection={<QrCode className="h-4 w-4" aria-hidden="true" />}
                >
                  Pair
                </UiAction>
              </div>
            </form>

            {createdPairingCode && (
              <SettingsGroup className="grid gap-3">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden="true" />
                  One-time pairing code
                </div>
                <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                  <TextInput
                    value={createdPairingCode.code}
                    readOnly
                    classNames={{ input: 'font-mono text-sm tracking-normal' }}
                    size="sm"
                    radius="md"
                    aria-label="Pairing code"
                  />
                  <UiIconAction
                    variant="secondary"
                    type="button"
                    onClick={() => void handleCopyPairingCode()}
                    aria-label="Copy pairing code"
                  >
                    <Clipboard className="h-4 w-4" aria-hidden="true" />
                  </UiIconAction>
                </div>
                <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                  <TextInput
                    value={createdPairingCode.link}
                    readOnly
                    classNames={{ input: 'font-mono text-xs tracking-normal' }}
                    size="sm"
                    radius="md"
                    aria-label="Pairing link"
                  />
                  <UiIconAction
                    variant="secondary"
                    type="button"
                    onClick={() => void handleCopyPairingLink()}
                    aria-label="Copy pairing link"
                  >
                    <Clipboard className="h-4 w-4" aria-hidden="true" />
                  </UiIconAction>
                </div>
                <div className="text-xs text-muted-foreground">
                  Expires {formatDate(createdPairingCode.pairing.expiresAt)}
                </div>
              </SettingsGroup>
            )}

            {deviceSessionsQuery.isLoading ? (
              <div className="text-sm text-muted-foreground">Loading trusted devices...</div>
            ) : deviceSessions.length === 0 ? (
              <PermissionEmptyState message="No trusted device sessions have been paired for this workspace." />
            ) : (
              <div className="space-y-2">
                {deviceSessions.map((session) => {
                  const status = deviceSessionStatus(session);
                  const canRevoke = status.label !== 'Revoked' && status.label !== 'Expired';
                  return (
                    <SettingsGroup key={session.id}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-medium">{session.deviceName}</span>
                            <UiPill kind="status" tone={semanticToneForLegacyColor(status.color)}>
                              {status.label}
                            </UiPill>
                            <UiPill>{ROLE_LABELS[session.role]}</UiPill>
                            <UiPill className="font-mono">{session.tokenPrefix}...</UiPill>
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {session.clientMode} · Last seen {formatDate(session.lastSeenAt)} ·
                            Expires {formatDate(session.expiresAt)}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            Client {session.clientId} · Device {session.deviceId}
                          </div>
                          {(session.stateReason ||
                            session.degradedReason ||
                            session.lastAuthFailure) && (
                            <div className="text-xs text-muted-foreground">
                              {session.degradedReason ??
                                session.lastAuthFailure ??
                                session.stateReason}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <UiIconAction
                            variant="quiet"
                            type="button"
                            onClick={() => void handleTestDeviceSession(session)}
                            disabled={!canRevoke || testDeviceSession.isPending}
                            aria-label={`Test ${session.deviceName}`}
                            title="Test device session"
                          >
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          </UiIconAction>
                          <UiIconAction
                            variant="destructive"
                            type="button"
                            onClick={() => void handleRevokeDeviceSession(session)}
                            disabled={!canRevoke || revokeDeviceSession.isPending}
                            aria-label={`Revoke ${session.deviceName}`}
                            title="Revoke device session"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </UiIconAction>
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {session.capabilities.map((capability) => (
                          <UiPill key={capability} className="font-mono text-[11px]">
                            {capability}
                          </UiPill>
                        ))}
                        {session.scopes.map((scope) => (
                          <UiPill key={scope} className="font-mono text-[11px]">
                            {scope}
                          </UiPill>
                        ))}
                      </div>
                    </SettingsGroup>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        id="multi-user-api-access"
        title="API Access"
        description="Review the current authentication context and manage scoped API tokens."
        tone="advanced"
      >
        <SettingsGroup className="space-y-3">
          <div className="grid gap-2 text-sm sm:grid-cols-3">
            <div>
              <div className="text-xs uppercase text-muted-foreground">Auth method</div>
              <div className="font-medium">{authContext?.authMethod ?? 'unknown'}</div>
            </div>
            <div>
              <div className="text-xs uppercase text-muted-foreground">Actor</div>
              <div className="font-medium">{authContext?.actorType ?? 'unknown'}</div>
            </div>
            <div>
              <div className="text-xs uppercase text-muted-foreground">Token</div>
              <div className="font-medium">{authContext?.tokenName ?? 'session'}</div>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(authContext?.permissions ?? []).slice(0, 10).map((permission) => (
              <UiPill key={permission} className="font-mono text-[11px]">
                {permission}
              </UiPill>
            ))}
            {(authContext?.permissions?.length ?? 0) > 10 && (
              <UiPill>+{(authContext?.permissions?.length ?? 0) - 10}</UiPill>
            )}
          </div>
          {!canManageApiTokens ? (
            <PermissionEmptyState message="Owner or admin permission is required to create and manage scoped API tokens." />
          ) : (
            <div className="space-y-3">
              <form className="settings-form grid gap-3" onSubmit={handleCreateApiToken}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput
                    id="api-token-name"
                    label="Name"
                    value={apiTokenName}
                    onChange={(event) => setApiTokenName(event.target.value)}
                    placeholder="Automation worker"
                    size="sm"
                    radius="md"
                  />
                  <TextInput
                    id="api-token-expires"
                    type="datetime-local"
                    label="Expires"
                    value={apiTokenExpiresAt}
                    onChange={(event) => setApiTokenExpiresAt(event.target.value)}
                    size="sm"
                    radius="md"
                  />
                </div>
                <div className="grid gap-2">
                  <div className="text-sm font-medium">Scopes</div>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {selectableTokenScopes.map((permission) => {
                      return (
                        <SettingsGroup
                          key={permission}
                          className="flex items-center gap-2 px-2.5 py-2 text-xs"
                        >
                          <Checkbox
                            checked={apiTokenScopes.includes(permission)}
                            onChange={(event) =>
                              handleToggleApiScope(permission, event.currentTarget.checked)
                            }
                            label={<span className="font-mono">{permissionLabel(permission)}</span>}
                            radius="sm"
                          />
                        </SettingsGroup>
                      );
                    })}
                  </div>
                </div>
                <div className="flex justify-end">
                  <UiAction
                    variant="primary"
                    type="submit"
                    disabled={
                      createApiToken.isPending ||
                      apiTokenName.trim().length === 0 ||
                      apiTokenScopes.length === 0
                    }
                    className="w-full sm:w-auto"
                    leftSection={<KeyRound className="h-4 w-4" aria-hidden="true" />}
                  >
                    Create
                  </UiAction>
                </div>
              </form>

              {createdApiTokenSecret && (
                <SettingsGroup className="grid gap-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden="true" />
                    One-time API token
                  </div>
                  <div className="flex gap-2">
                    <TextInput
                      value={createdApiTokenSecret}
                      readOnly
                      className="flex-1"
                      classNames={{ input: 'font-mono text-xs' }}
                      size="sm"
                      radius="md"
                    />
                    <UiIconAction
                      variant="secondary"
                      type="button"
                      onClick={() => void handleCopyApiToken()}
                      aria-label="Copy API token"
                    >
                      <Clipboard className="h-4 w-4" aria-hidden="true" />
                    </UiIconAction>
                  </div>
                </SettingsGroup>
              )}

              {apiTokensQuery.isLoading ? (
                <div className="text-sm text-muted-foreground">Loading API tokens...</div>
              ) : apiTokens.length === 0 ? (
                <PermissionEmptyState message="No scoped API tokens have been created for this workspace." />
              ) : (
                <div className="space-y-2">
                  {apiTokens.map((token) => {
                    const status = tokenStatus(token);
                    const isActive = status.label === 'Active';
                    return (
                      <SettingsGroup key={token.id}>
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate font-medium">{token.name}</span>
                              <UiPill kind="status" tone={semanticToneForLegacyColor(status.color)}>
                                {status.label}
                              </UiPill>
                              <UiPill className="font-mono">{token.tokenPrefix}...</UiPill>
                            </div>
                            <div className="text-xs text-muted-foreground">
                              Created {formatDate(token.createdAt)} · Last used{' '}
                              {formatDate(token.lastUsedAt)} · Expires {formatDate(token.expiresAt)}
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            <UiIconAction
                              variant="quiet"
                              type="button"
                              onClick={() => void handleRotateApiToken(token)}
                              disabled={rotateApiToken.isPending}
                              aria-label={`Rotate ${token.name}`}
                              title="Rotate token"
                            >
                              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                            </UiIconAction>
                            <UiIconAction
                              variant="destructive"
                              type="button"
                              onClick={() => void handleRevokeApiToken(token)}
                              disabled={!isActive || revokeApiToken.isPending}
                              aria-label={`Revoke ${token.name}`}
                              title="Revoke token"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </UiIconAction>
                          </div>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {token.scopes.map((scope) => (
                            <UiPill key={scope} className="font-mono text-[11px]">
                              {scope}
                            </UiPill>
                          ))}
                        </div>
                      </SettingsGroup>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </SettingsGroup>
      </SettingsSection>
    </TeamSections>
  );
}
