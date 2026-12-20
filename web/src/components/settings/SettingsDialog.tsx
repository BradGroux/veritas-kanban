import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect } from 'react';
import { clientAllowsLocalAgentControls } from '@/lib/client-policy';
import {
  preferences,
  comparePreferences,
  encodePreferences,
  decodePreferences,
  type Preferences,
} from './transfer';
import {
  resetFeatureSettingsWrites,
  getFeatureSettingsWrites,
} from '@/lib/feature-settings-writes';
import { UiModal as Modal, OverlayFooter } from '@/components/ui/UiOverlay';
import { UiPill, UiAction, UiIconAction } from '@/components/ui/UiVocabulary';
import { useState, useRef, useCallback, lazy, Suspense, useEffect, useMemo } from 'react';
import { useView } from '@/contexts/ViewContext';
import { ConnectionDiagnostics } from './ConnectionDiagnostics';
import { Button, Group, Menu, Select, Skeleton, Stack, Text } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import { useFeatureSettings, useDebouncedFeatureUpdate } from '@/hooks/useFeatureSettings';
import { useIdentity } from '@/hooks/useIdentity';
import { useToast } from '@/hooks/useToast';
import { MoreHorizontal, Download, Upload, RotateCcw } from 'lucide-react';
import { DEFAULT_FEATURE_SETTINGS } from '@veritas-kanban/shared';

import { SettingsActionGroup, SettingsErrorBoundary } from './shared';
import { SettingsSearch } from './SettingsSearch';
import {
  parseSettingsSupportHash,
  SETTINGS_SECTION_DESCRIPTIONS,
  settingsSupportHash,
  type SettingsSearchEntry,
} from './settings-search-index';
import { ErrorBoundary } from '@/components/shared/ErrorBoundary';

// Lazy-load tab components
const LazyGeneralTab = lazy(() =>
  import('./tabs/GeneralTab').then((m) => ({ default: m.GeneralTab }))
);
const LazyBoardTab = lazy(() => import('./tabs/BoardTab').then((m) => ({ default: m.BoardTab })));
const LazyTasksTab = lazy(() => import('./tabs/TasksTab').then((m) => ({ default: m.TasksTab })));
const LazyAgentsTab = lazy(() =>
  import('./tabs/AgentsTab').then((m) => ({ default: m.AgentsTab }))
);
const LazyDataTab = lazy(() => import('./tabs/DataTab').then((m) => ({ default: m.DataTab })));
const LazyNotificationsTab = lazy(() =>
  import('./tabs/NotificationsTab').then((m) => ({ default: m.NotificationsTab }))
);
const LazyManageTab = lazy(() =>
  import('./tabs/ManageTab').then((m) => ({ default: m.ManageTab }))
);
const LazySecurityTab = lazy(() =>
  import('./tabs/SecurityTab').then((m) => ({ default: m.SecurityTab }))
);
const LazyDelegationTab = lazy(() =>
  import('./tabs/DelegationTab').then((m) => ({ default: m.DelegationTab }))
);
const LazyToolPoliciesTab = lazy(() =>
  import('./tabs/ToolPoliciesTab').then((m) => ({ default: m.ToolPoliciesTab }))
);
const LazyEnforcementTab = lazy(() =>
  import('./tabs/EnforcementTab').then((m) => ({ default: m.EnforcementTab }))
);
const LazySharedResourcesTab = lazy(() =>
  import('./tabs/SharedResourcesTab').then((m) => ({ default: m.SharedResourcesTab }))
);
const LazyDocFreshnessTab = lazy(() =>
  import('./tabs/DocFreshnessTab').then((m) => ({ default: m.DocFreshnessTab }))
);
const LazyMultiUserTab = lazy(() =>
  import('./tabs/MultiUserTab').then((m) => ({ default: m.MultiUserTab }))
);
const LazyMaintenanceTab = lazy(() =>
  import('./tabs/MaintenanceTab').then((m) => ({ default: m.MaintenanceTab }))
);
const LazyWorkspaceCapabilitiesTab = lazy(() =>
  import('./tabs/WorkspaceCapabilitiesTab').then((m) => ({ default: m.WorkspaceCapabilitiesTab }))
);
const LazySchedulerTab = lazy(() =>
  import('./tabs/SchedulerTab').then((m) => ({ default: m.SchedulerTab }))
);
const LazyQueueMonitorsTab = lazy(() =>
  import('./tabs/QueueMonitorsTab').then((m) => ({ default: m.QueueMonitorsTab }))
);
const LazyReflectionTab = lazy(() =>
  import('./tabs/ReflectionTab').then((m) => ({ default: m.ReflectionTab }))
);
const LazyTrackersTab = lazy(() =>
  import('./tabs/TrackersTab').then((m) => ({ default: m.TrackersTab }))
);

// ============ Tab Skeleton ============

function TabSkeleton() {
  return (
    <Stack gap="md">
      <Skeleton height={24} width={128} radius="sm" />
      <Stack gap="sm">
        <Skeleton height={48} radius="md" />
        <Skeleton height={48} radius="md" />
        <Skeleton height={48} radius="md" />
      </Stack>
    </Stack>
  );
}

// ============ Tab Configuration ============

import {
  SETTINGS_NAVIGATION_GROUPS,
  TABS,
  canViewSection,
  canEditSection,
  settingsEntries,
  OPTIONAL_SECTIONS,
  type TabDef,
  type TabId,
} from './settings-directory';
export { SETTINGS_NAVIGATION_GROUPS } from './settings-directory';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTab?: string;
  defaultControl?: string;
  presentation?: 'modal' | 'window';
}

// ============ Main Settings Dialog ============

export function SettingsDialog(props: SettingsDialogProps) {
  const identity = useIdentity();
  const client = useQueryClient();
  const { authContext: auth, activeMembership: member, hasPermission: can } = identity;
  const unavailable =
    !!identity.error ||
    !!identity.isLoading ||
    !!(member && (member.status !== 'active' || member.disabledAt));
  const scope = JSON.stringify([
    auth?.userId,
    auth?.workspaceId,
    auth?.role,
    auth?.permissions,
    auth?.localAgentControls,
    identity.activeWorkspaceId,
    member?.role,
    member?.status,
    unavailable,
    can('admin:manage'),
    can('settings:write'),
    can('agent:read'),
    can('settings:read'),
    can('workspace:members'),
  ]);
  const [verified, verify] = useState(scope);
  const [changed, notify] = useState(false);
  useLayoutEffect(() => {
    if (verified === scope) return;
    resetFeatureSettingsWrites(client);
    client.removeQueries({ queryKey: ['identity', 'workspaces'] });
    client.removeQueries({ queryKey: ['settings', 'transition-hooks'] });
    void client.resetQueries({ queryKey: ['config'] });
    notify(true);
    verify(scope);
  }, [scope, verified, client]);
  // Unmount the previous forms before any new access level can see their
  // pending confirmation, token, password, or unsaved changes.
  if (scope !== verified) return null;
  return (
    <SettingsSurface {...props} key={verified} accessChanged={changed} unavailable={unavailable} />
  );
}

function SettingsSurface({
  unavailable,
  accessChanged,
  open,
  onOpenChange,
  defaultTab,
  defaultControl,
  presentation = 'modal',
}: SettingsDialogProps & { unavailable: boolean; accessChanged: boolean }) {
  const [activeTab, setActiveTab] = useState<TabId>('general');
  const [pendingFocus, setPendingFocus] = useState<{ section: string; controlId?: string } | null>(
    null
  );
  // Only mount the visible navigation: CSS-hidden controls are still counted
  // by the focus trap while a lazy tab has no controls of its own.
  const { ref: measure, width } = useElementSize<HTMLDivElement>();
  const showSidebar = width === 0 || width >= 760;
  const { setView, navigateToTask } = useView();
  const { hasPermission, authContext, workspaceLocked } = useIdentity();
  const local = clientAllowsLocalAgentControls(authContext);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { settings: currentSettings } = useFeatureSettings();
  const canReadSettings = !unavailable && hasPermission('settings:read');
  const canWriteSettings = canReadSettings && hasPermission('settings:write');
  const canUseTab = useCallback(
    (tab: TabDef) => !unavailable && canViewSection(tab, hasPermission, workspaceLocked),
    [hasPermission, unavailable, workspaceLocked]
  );
  const isBoardOnly = currentSettings.productMode?.selectedMode === 'board-only';
  const searchEntries = useMemo(
    () => (unavailable ? [] : settingsEntries(hasPermission, workspaceLocked)),
    [hasPermission, unavailable, workspaceLocked]
  );
  const [query, setQuery] = useState('');
  // Keep search text in this dialog only. History carries an opaque key, so a
  // support link never includes what someone typed into Settings.
  const sequence = useRef(0);
  const queries = useRef(new Map<string, string>());
  const navigate = useCallback(
    (section: TabId, controlId?: string, focus = false) => {
      const url = window.location.pathname + window.location.search;
      const target = settingsSupportHash(section, controlId);
      const current = parseSettingsSupportHash(window.location.hash);
      const origin =
        current?.section === activeTab ? window.location.hash : settingsSupportHash(activeTab);
      const key = String(++sequence.current);
      queries.current.set(key, query);
      if (queries.current.size > 50) queries.current.delete(queries.current.keys().next().value!);
      window.history.replaceState({ ...window.history.state, settingsKey: key }, '', url + origin);
      if (origin !== target || query)
        window.history.pushState(
          { ...window.history.state, settingsKey: undefined },
          '',
          url + target
        );
      setQuery('');
      setActiveTab(section);
      if (focus) setPendingFocus({ section, controlId });
    },
    [query, activeTab]
  );
  const selectSearchEntry = (entry: SettingsSearchEntry) =>
    navigate(entry.section as TabId, entry.controlId, true);
  useEffect(() => {
    if (!open) {
      queries.current.clear();
      setQuery('');
      return;
    }
    const restore = () => {
      const link = parseSettingsSupportHash(window.location.hash);
      const tab = TABS.find((t) => t.id === link?.section);
      if (!tab || !canUseTab(tab)) return;
      const text = queries.current.get(window.history.state?.settingsKey) ?? '';
      setQuery(text);
      setActiveTab(tab.id);
      const control = searchEntries.find(
        (e) => e.section === tab.id && e.controlId === link?.control
      );
      setPendingFocus(text ? null : { section: tab.id, controlId: control?.controlId });
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [open, canUseTab, searchEntries]);

  const mobileTabOptions = useMemo(
    () =>
      SETTINGS_NAVIGATION_GROUPS.map((group) => ({
        group: group.label,
        items: group.tabs.map((tab) => ({
          value: tab.id,
          label: tab.label + (isBoardOnly && OPTIONAL_SECTIONS.has(tab.id) ? ' (optional)' : ''),
          disabled: !canUseTab(tab),
        })),
      })),
    [canUseTab, isBoardOnly]
  );

  // Set active tab when defaultTab changes
  useEffect(() => {
    const requestedTab = TABS.find((t) => t.id === defaultTab);
    if (requestedTab && canUseTab(requestedTab)) {
      if (queries.current.get(window.history.state?.settingsKey)) return;
      setActiveTab(defaultTab as TabId);
      const target = searchEntries.find(
        (entry) => entry.section === defaultTab && entry.controlId === defaultControl
      );
      setPendingFocus({ section: requestedTab.id, controlId: target?.controlId });
    }
  }, [canUseTab, defaultTab, defaultControl, open, searchEntries]);

  useEffect(() => {
    const currentTab = TABS.find((tab) => tab.id === activeTab);
    if (currentTab && !canUseTab(currentTab)) {
      setActiveTab(TABS.find(canUseTab)?.id ?? 'general');
    }
  }, [activeTab, canUseTab]);
  const {
    error: saveError,
    retry: retrySave,
    isPending: pendingSave,
  } = useDebouncedFeatureUpdate();
  const writer = getFeatureSettingsWrites(useQueryClient());
  const settingsFileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();
  const dialogContentRef = useRef<HTMLDivElement>(null);
  const settingsRoot = useCallback(
    (el: HTMLDivElement | null) => {
      dialogContentRef.current = el;
      measure(el);
    },
    [measure]
  );
  const contentAreaRef = useRef<HTMLDivElement>(null);
  const keyboardTabChange = useRef(false);
  const [transfer, setTransfer] = useState<{
    kind: 'Import' | 'Reset';
    before: Preferences;
    after: Preferences;
  }>();
  const [applying, setApplying] = useState(false);
  const diff = transfer ? comparePreferences(transfer.before, transfer.after) : null;
  const busy = !!pendingSave || !!saveError || applying;

  // Focus content area when switching tabs
  useEffect(() => {
    if (contentAreaRef.current) {
      if (queries.current.get(window.history.state?.settingsKey)) {
        dialogContentRef.current
          ?.querySelector<HTMLInputElement>('[aria-label="Search settings"]')
          ?.focus();
        return;
      }
      if (keyboardTabChange.current) {
        dialogContentRef.current?.querySelector<HTMLButtonElement>(`#tab-${activeTab}`)?.focus();
        keyboardTabChange.current = false;
      } else {
        contentAreaRef.current.focus();
      }
      contentAreaRef.current.scrollIntoView({ block: 'start' });
    }
  }, [activeTab]);

  useEffect(() => {
    if (!open || !pendingFocus || !contentAreaRef.current) return;
    if (pendingFocus.section !== activeTab) {
      setPendingFocus(null);
      return;
    }
    const root = contentAreaRef.current;
    const focusTarget = () => {
      const section = pendingFocus.controlId
        ? document.getElementById(pendingFocus.controlId)
        : root;
      if (!section || !root.contains(section)) return false;
      const target =
        section.id === 'scheduler-recurring'
          ? section
          : (section.querySelector<HTMLElement>(
              'summary, input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled), a[href]'
            ) ?? section);
      if (target === section) target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
      setPendingFocus(null);
      return true;
    };
    if (focusTarget()) return;
    const observer = new MutationObserver(() => {
      if (focusTarget()) observer.disconnect();
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [activeTab, open, pendingFocus]);

  const handleExportSettings = () => {
    if (!canReadSettings) return;
    const blob = new Blob([encodePreferences(preferences(currentSettings))], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const date = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `veritas-kanban-settings-${date}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleImportSettings = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !canWriteSettings || busy) return;
    try {
      if (file.size > 32768) throw Error();
      const after = decodePreferences(await file.text());
      if (mounted.current)
        setTransfer({ kind: 'Import', before: preferences(currentSettings), after });
    } catch {
      toast({
        title: 'Import failed',
        description:
          'Choose a version 1 VERITAS preferences file up to 32 KB. Missing or unknown fields are rejected.',
        variant: 'destructive',
      });
    }
  };
  const reset = () => {
    if (canWriteSettings && !busy)
      setTransfer({
        kind: 'Reset',
        before: preferences(currentSettings),
        after: preferences(DEFAULT_FEATURE_SETTINGS),
      });
  };
  const applyTransfer = async () => {
    if (!canWriteSettings || busy || !transfer || !diff?.rows.length) return;
    setApplying(true);
    try {
      await writer.transfer(
        diff.patch,
        (latest) =>
          mounted.current &&
          comparePreferences(transfer.before, preferences(latest)).rows.length === 0
      );
      if (!mounted.current) return;
      setTransfer(undefined);
      toast({ title: transfer.kind + ' complete', description: 'Shared preferences saved.' });
    } catch (error) {
      if (mounted.current)
        toast({
          title: transfer.kind + ' failed',
          description: error instanceof Error ? error.message : 'Could not save preferences.',
          variant: 'destructive',
        });
    } finally {
      if (mounted.current) setApplying(false);
    }
  };

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const availableTabs = TABS.filter(canUseTab);
      if (!availableTabs.length) return;
      const currentIndex = availableTabs.findIndex((t) => t.id === activeTab);
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        keyboardTabChange.current = true;
        const next = (currentIndex + 1) % availableTabs.length;
        navigate(availableTabs[next].id);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        keyboardTabChange.current = true;
        const prev = (currentIndex - 1 + availableTabs.length) % availableTabs.length;
        navigate(availableTabs[prev].id);
      }
    },
    [activeTab, canUseTab, navigate]
  );

  const current = TABS.find((t) => t.id === activeTab);
  const visible = !!current && canUseTab(current);
  const editable = canEditSection(activeTab, hasPermission, local, workspaceLocked);
  const mixed = [
    'general',
    'multi-user',
    'workspace-capabilities',
    'scheduler',
    'queue-monitors',
    'reflections',
  ].includes(activeTab);
  const renderTab = () => {
    return (
      <Suspense fallback={<TabSkeleton />}>
        {activeTab === 'general' && (
          <SettingsErrorBoundary tabName="General">
            <ConnectionDiagnostics
              openTask={
                !unavailable && hasPermission('task:read')
                  ? (id) => {
                      if (presentation === 'window') {
                        window.location.href = 'veritas://task/' + encodeURIComponent(id);
                        return;
                      }
                      onOpenChange(false);
                      navigateToTask(id);
                    }
                  : undefined
              }
            />
            <LazyGeneralTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'board' && (
          <SettingsErrorBoundary tabName="Board">
            <LazyBoardTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'tasks' && (
          <SettingsErrorBoundary tabName="Tasks">
            <LazyTasksTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'agents' && (
          <SettingsErrorBoundary tabName="Agents">
            <LazyAgentsTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'data' && (
          <SettingsErrorBoundary tabName="Data">
            <LazyDataTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'notifications' && (
          <SettingsErrorBoundary tabName="Notifications">
            <LazyNotificationsTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'security' && (
          <SettingsErrorBoundary tabName="Security">
            <LazySecurityTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'multi-user' && (
          <SettingsErrorBoundary tabName="Multi-user">
            <LazyMultiUserTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'workspace-capabilities' && (
          <SettingsErrorBoundary tabName="Workspaces">
            <LazyWorkspaceCapabilitiesTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'scheduler' && (
          <SettingsErrorBoundary tabName="Scheduler">
            <LazySchedulerTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'queue-monitors' && (
          <SettingsErrorBoundary tabName="Queues">
            <LazyQueueMonitorsTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'reflections' && (
          <SettingsErrorBoundary tabName="Reflections">
            <LazyReflectionTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'trackers' && (
          <SettingsErrorBoundary tabName="Trackers">
            <LazyTrackersTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'delegation' && (
          <SettingsErrorBoundary tabName="Delegation">
            <LazyDelegationTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'tool-policies' && (
          <SettingsErrorBoundary tabName="Tool Policies">
            <Button
              variant="light"
              onClick={() => {
                onOpenChange(false);
                setView('policies');
              }}
            >
              Policy details
            </Button>
            <LazyToolPoliciesTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'enforcement' && (
          <SettingsErrorBoundary tabName="Enforcement">
            <LazyEnforcementTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'shared-resources' && (
          <SettingsErrorBoundary tabName="Shared Resources">
            <LazySharedResourcesTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'doc-freshness' && (
          <SettingsErrorBoundary tabName="Doc Freshness">
            <LazyDocFreshnessTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'manage' && (
          <SettingsErrorBoundary tabName="Manage">
            <LazyManageTab />
          </SettingsErrorBoundary>
        )}
        {activeTab === 'maintenance' && (
          <SettingsErrorBoundary tabName="Maintenance">
            <LazyMaintenanceTab />
          </SettingsErrorBoundary>
        )}
      </Suspense>
    );
  };

  const title = (
    <Group gap="xs" wrap="nowrap">
      <span>Settings</span>
      {isBoardOnly && <UiPill>Board Only</UiPill>}
      {saveError && (
        <Group gap="xs" role="alert">
          <Text size="xs" c="red">
            Changes not saved.
          </Text>
          <UiAction variant="quiet" onClick={retrySave}>
            Retry
          </UiAction>
        </Group>
      )}
    </Group>
  );
  const content = (
    <>
      <ErrorBoundary level="section">
        <div ref={settingsRoot} className="settings-dialog flex h-full min-h-0">
          <input
            ref={settingsFileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleImportSettings}
            className="hidden"
            tabIndex={-1}
            aria-label="Import settings file"
          />
          {showSidebar && (
            <div className="flex min-h-0 w-56 shrink-0 flex-col border-r bg-muted/25 py-4">
              <div className="px-4 pb-3">
                <Text size="xs" c="dimmed" mt={4}>
                  Workspace preferences and controls.
                </Text>
              </div>
              <nav
                className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pr-1"
                role="tablist"
                aria-orientation="vertical"
                onKeyDown={handleKeyDown}
              >
                <Stack gap="sm">
                  {SETTINGS_NAVIGATION_GROUPS.map((group) => (
                    <div
                      key={group.id}
                      role="group"
                      aria-labelledby={`settings-group-${group.id}`}
                      data-settings-nav-group={group.id}
                    >
                      <Text
                        id={`settings-group-${group.id}`}
                        size="xs"
                        c="dimmed"
                        fw={600}
                        tt="uppercase"
                        px="xs"
                        mb={3}
                      >
                        {group.label}
                      </Text>
                      <Stack gap={2}>
                        {group.tabs.map((tab) => {
                          const Icon = tab.icon;
                          const allowed = canUseTab(tab);
                          const active = activeTab === tab.id;
                          return (
                            <UiAction
                              variant="quiet"
                              className="settings-nav-action"
                              key={tab.id}
                              id={`tab-${tab.id}`}
                              type="button"
                              role="tab"
                              aria-label={tab.label}
                              data-optional={
                                isBoardOnly && OPTIONAL_SECTIONS.has(tab.id) ? 'true' : undefined
                              }
                              aria-selected={active}
                              aria-controls="settings-tab-content"
                              tabIndex={active ? 0 : -1}
                              onClick={() => navigate(tab.id)}
                              disabled={!allowed}
                              title={
                                allowed
                                  ? `${tab.label}: ${SETTINGS_SECTION_DESCRIPTIONS[tab.id]}`
                                  : 'Unavailable. Ask your administrator for access.'
                              }
                              fullWidth
                              justify="flex-start"
                              leftSection={<Icon className="h-4 w-4 flex-shrink-0" />}
                            >
                              <span className="min-w-0 whitespace-normal text-left">
                                {tab.label}
                                {!allowed && <small className="ml-1">Unavailable</small>}
                                {isBoardOnly && OPTIONAL_SECTIONS.has(tab.id) && (
                                  <small className="ml-1 text-muted-foreground">Optional</small>
                                )}
                              </span>
                            </UiAction>
                          );
                        })}
                      </Stack>
                    </div>
                  ))}
                </Stack>
              </nav>

              {/* Import/Export/Reset */}
              <Stack gap="sm" className="mt-auto shrink-0 border-t px-3 pt-3 pb-6">
                <Text size="xs" c="dimmed">
                  Transfer shared board display, task defaults and Markdown preferences only.
                  Credentials and tasks stay here.
                </Text>
                <SettingsActionGroup label="Transfer">
                  <UiAction
                    variant="quiet"
                    type="button"
                    disabled={!canReadSettings || busy}
                    onClick={handleExportSettings}
                    aria-label="Export settings as JSON file"
                    fullWidth
                    justify="flex-start"
                    leftSection={
                      <Download className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                    }
                  >
                    Export Settings
                  </UiAction>
                  <UiAction
                    variant="quiet"
                    type="button"
                    onClick={() => settingsFileInputRef.current?.click()}
                    disabled={!canWriteSettings || busy}
                    aria-label="Import settings from JSON file"
                    fullWidth
                    justify="flex-start"
                    leftSection={
                      <Upload className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                    }
                  >
                    Import Settings
                  </UiAction>
                </SettingsActionGroup>
                <SettingsActionGroup label="Danger zone" tone="danger">
                  <UiAction
                    variant="quiet"
                    type="button"
                    disabled={!canWriteSettings || busy}
                    fullWidth
                    justify="flex-start"
                    leftSection={<RotateCcw className="h-3.5 w-3.5 flex-shrink-0" />}
                    onClick={reset}
                  >
                    Reset preferences
                  </UiAction>
                </SettingsActionGroup>
              </Stack>
            </div>
          )}

          {/* Content */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <div className="shrink-0 border-b px-4 py-3">
              <SettingsSearch
                entries={searchEntries}
                query={query}
                setQuery={setQuery}
                boardOnly={isBoardOnly}
                onSelect={selectSearchEntry}
              />
            </div>
            {!showSidebar && (
              <div
                data-settings-mobile-header
                className="flex items-center gap-2 shrink-0 border-b px-4 py-3"
              >
                <Select
                  value={activeTab}
                  onChange={(value) => {
                    if (value) navigate(value as TabId);
                  }}
                  data={mobileTabOptions}
                  aria-label="Select settings section"
                  size="sm"
                  checkIconPosition="right"
                  className="min-w-0 flex-1 w-full"
                  styles={{ input: { minHeight: '2.75rem' } }}
                />
                <Menu position="bottom-end" withinPortal>
                  <Menu.Target>
                    <UiIconAction aria-label="Settings actions">
                      <MoreHorizontal className="h-4 w-4" />
                    </UiIconAction>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Label>Transfer</Menu.Label>
                    <Menu.Item
                      leftSection={<Download size={16} />}
                      disabled={!canReadSettings || busy}
                      onClick={handleExportSettings}
                    >
                      Export Settings
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<Upload size={16} />}
                      disabled={!canWriteSettings || busy}
                      onClick={() => settingsFileInputRef.current?.click()}
                    >
                      Import Settings
                    </Menu.Item>
                    <Menu.Divider />
                    <Menu.Label>Danger zone</Menu.Label>
                    <Menu.Item
                      color="red"
                      leftSection={<RotateCcw size={16} />}
                      disabled={!canWriteSettings || busy}
                      onClick={reset}
                    >
                      Reset preferences
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              </div>
            )}
            <div className="vk-overlay-scroll" data-settings-content-scroll>
              <div
                id="settings-tab-content"
                ref={contentAreaRef}
                className="w-full rounded-md focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
                role="tabpanel"
                tabIndex={-1}
                aria-labelledby={showSidebar ? `tab-${activeTab}` : undefined}
                aria-label={
                  showSidebar ? undefined : TABS.find((tab) => tab.id === activeTab)?.label
                }
              >
                {accessChanged && (
                  <Text role="status" mb="sm" size="sm">
                    Access changed. Settings were refreshed and unsaved edits were discarded. Ask
                    your workspace owner about your role.
                  </Text>
                )}
                {!visible ? (
                  <Text role="alert">
                    Settings unavailable. Reconnect or ask your administrator to restore access.
                  </Text>
                ) : (
                  <>
                    {!editable && activeTab !== 'general' && (
                      <Text size="sm" mb="sm" c="dimmed">
                        View only. Ask your administrator for edit access
                        {!local && ['agents', 'security'].includes(activeTab)
                          ? ' from an authorized local session'
                          : ''}
                        .
                      </Text>
                    )}
                    {mixed || editable ? (
                      renderTab()
                    ) : (
                      <fieldset disabled className="min-w-0">
                        {renderTab()}
                      </fieldset>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </ErrorBoundary>
      <Modal
        variant="confirm"
        compound
        opened={!!transfer && canWriteSettings && open}
        onClose={() => {
          if (!applying) setTransfer(undefined);
        }}
        title={transfer?.kind + ' shared preferences?'}
        centered
      >
        <Stack gap="sm" className="vk-overlay-scroll">
          <Text size="sm">
            These changes affect everyone on this server. Tasks, restore points, credentials,
            automation and personal overrides stay unchanged.
          </Text>
          <Text size="sm" c="dimmed">
            To undo, export your current preferences before applying, then import that file.
          </Text>
          {diff?.rows.length ? (
            <ul className="space-y-2 text-sm">
              {diff.rows.map((row) => (
                <li key={row.label}>
                  <strong>{row.label}</strong> · {row.before} → {row.after}
                </li>
              ))}
            </ul>
          ) : (
            <Text>No preferences would change.</Text>
          )}
        </Stack>
        <OverlayFooter>
          <UiAction
            variant="quiet"
            data-autofocus
            disabled={applying}
            onClick={() => setTransfer(undefined)}
          >
            Cancel
          </UiAction>
          <UiAction variant="quiet" disabled={busy} onClick={handleExportSettings}>
            Export current
          </UiAction>
          <UiAction
            variant="destructive"
            disabled={busy || !diff?.rows.length}
            onClick={() => void applyTransfer()}
          >
            Confirm {transfer?.kind?.toLowerCase()}
          </UiAction>
        </OverlayFooter>
      </Modal>
    </>
  );
  if (presentation === 'window')
    return (
      <main
        data-settings-window
        className="flex h-dvh flex-col bg-background text-foreground"
        aria-label="Settings"
      >
        <header className="shrink-0 border-b px-4 py-3">{title}</header>
        <div className="min-h-0 flex-1">{content}</div>
      </main>
    );
  return (
    <Modal
      variant="authoring"
      destination="settings"
      compound
      opened={open}
      onClose={() => onOpenChange(false)}
      title={title}
      centered
      trapFocus
      returnFocus
      closeButtonProps={{ 'aria-label': 'Close settings' }}
      classNames={{
        content: 'settings-dialog-content h-dvh',
        header: 'settings-dialog-header',
        body: 'settings-dialog-body',
      }}
    >
      {content}
    </Modal>
  );
}
