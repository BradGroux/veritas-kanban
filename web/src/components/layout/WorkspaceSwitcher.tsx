import { useLayoutEffect, useRef, useState } from 'react';
import { Badge, Group, Select, Text } from '@mantine/core';
import { Building2, Loader2 } from 'lucide-react';
import { useIdentity } from '@/hooks/useIdentity';

export function WorkspaceSwitcher({ openTeam }: { openTeam?: () => void } = {}) {
  const {
    activeWorkspace,
    activeMembership,
    activeWorkspaceId,
    workspaces,
    workspaceLocked,
    switchWorkspace,
    profile,
  } = useIdentity();
  const [isSwitching, setIsSwitching] = useState(false);

  const [failure, setFailure] = useState<string | null>(null);
  const pending = useRef<symbol | null>(null);

  // A different session or a switch in another window supersedes our feedback.
  useLayoutEffect(() => {
    setFailure(null);
    setIsSwitching(false);
    return () => {
      pending.current = null;
    };
  }, [activeWorkspaceId, profile?.user.id]);

  if (workspaceLocked) return null;

  if (workspaces.length === 0) {
    return (
      <div className="hidden md:flex items-center gap-2 text-xs text-muted-foreground">
        <Building2 className="h-4 w-4" aria-hidden="true" />
        Workspace unavailable
      </div>
    );
  }

  if (workspaces.length === 1 && openTeam) {
    return (
      <button
        type="button"
        onClick={openTeam}
        className="hidden md:flex max-w-[205px] flex-col text-left text-xs"
        title={window.location.origin}
        aria-label="Team workspaces and server"
      >
        <span className="max-w-full truncate font-medium">{activeWorkspace?.name}</span>
        <span className="max-w-full truncate text-muted-foreground">{window.location.host}</span>
      </button>
    );
  }

  const handleSwitch = async (workspaceId: string) => {
    if (workspaceId === activeWorkspaceId || pending.current) return;
    const request = Symbol();
    pending.current = request;
    setFailure(null);
    setIsSwitching(true);
    try {
      await switchWorkspace(workspaceId);
    } catch (error) {
      if (pending.current !== request) return;
      const denied =
        error instanceof Error &&
        (('code' in error && error.code === 'FORBIDDEN') ||
          ('status' in error && error.status === 403));
      setFailure(denied ? 'Access denied. Try again.' : 'Switch failed. Try again.');
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setIsSwitching(false);
      }
    }
  };

  const workspaceOptions = workspaces.map(({ workspace }) => ({
    value: workspace.id,
    label: workspace.name,
  }));
  const roleByWorkspaceId = new Map(
    workspaces.map(({ workspace, membership }) => [workspace.id, membership.role])
  );

  return (
    <div className="hidden md:flex items-center gap-2">
      <Select
        aria-label="Workspace"
        value={activeWorkspaceId ?? null}
        onChange={(workspaceId) => {
          if (workspaceId) void handleSwitch(workspaceId);
        }}
        data={workspaceOptions}
        placeholder={activeWorkspace?.name ?? 'Workspace'}
        readOnly={isSwitching}
        aria-busy={isSwitching}
        error={failure && <span role="alert">{failure}</span>}
        allowDeselect={false}
        checkIconPosition="right"
        className="w-[190px]"
        classNames={{
          input: 'h-8 bg-background/60 text-xs',
          dropdown: 'bg-popover text-popover-foreground',
          option: 'text-xs',
        }}
        leftSection={<Building2 className="h-4 w-4 text-muted-foreground" aria-hidden="true" />}
        rightSection={
          isSwitching ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : undefined
        }
        renderOption={({ option }) => (
          <Group gap="xs" justify="space-between" wrap="nowrap" className="w-full">
            <Text span size="xs" truncate>
              {option.label}
            </Text>
            <Text span size="xs" c="dimmed" className="capitalize">
              {roleByWorkspaceId.get(option.value)}
            </Text>
          </Group>
        )}
      />
      {activeMembership && (
        <Badge variant="light" color="gray" size="xs" className="hidden lg:inline-flex capitalize">
          {activeMembership.role}
        </Badge>
      )}
    </div>
  );
}
