import { useQueryClient } from '@tanstack/react-query';
import { getFeatureSettingsWrites } from '@/lib/feature-settings-writes';
import { ProjectSwitcher } from '@/components/projects/ProjectSwitcher';
import { desktopTaskLink } from '@/lib/desktop-task-links';
import { desktopSettingsBridge } from '@/lib/desktop-settings';
import { SystemHealthBar } from './SystemHealthBar';
import { parseSettingsSupportHash } from '@/components/settings/settings-search-index';
import { flushSync } from 'react-dom';
import { ActionIcon, Box, Button, Container, Divider, Group } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import {
  Bell,
  Plus,
  Settings,
  Search,
  Sun,
  Moon,
  Users,
  MessageSquare,
  PanelRight,
  PanelRightClose,
  RefreshCw,
} from 'lucide-react';
// ActivitySidebar removed — merged into ActivityFeed (GH-66)
// ArchiveSidebar removed — replaced with full-page ArchivePage
import { NavigationDrawer } from './NavigationDrawer';
import { VIEW_ICONS } from './WorkspaceNavigation';
import { UserMenu } from './UserMenu';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';
import { VERITAS_BRAND_NAME, VeritasBrand } from './VeritasBrand';
import { WebSocketIndicator } from '@/components/shared/WebSocketIndicator';
import { lazy, Suspense, useState, useCallback, useEffect, type MouseEvent } from 'react';
import { useKeyboard } from '@/hooks/useKeyboard';
import { useView } from '@/contexts/ViewContext';

import { useTheme } from '@/hooks/useTheme';
import { useIdentity } from '@/hooks/useIdentity';
import type { SearchCollection } from '@/lib/api';
import { NAVIGATION_VIEWS } from '@/lib/views';
import { cn } from '@/lib/utils';
import { useDesktopShell } from './DesktopShellContext';

const CreateTaskDialog = lazy(() =>
  import('@/components/task/CreateTaskDialog').then((mod) => ({
    default: mod.CreateTaskDialog,
  }))
);

const InboxDrawer = lazy(() => import('./InboxDrawer'));
const SettingsDialog = lazy(() =>
  import('@/components/settings/SettingsDialog').then((mod) => ({
    default: mod.SettingsDialog,
  }))
);

const ChatPanel = lazy(() =>
  import('@/components/chat/ChatPanel').then((mod) => ({
    default: mod.ChatPanel,
  }))
);

const SquadChatPanel = lazy(() =>
  import('@/components/chat/SquadChatPanel').then((mod) => ({
    default: mod.SquadChatPanel,
  }))
);

const SearchDialog = lazy(() =>
  import('@/components/search').then((mod) => ({
    default: mod.SearchDialog,
  }))
);

type LazyPanel = 'chat' | 'create' | 'search' | 'settings' | 'squadChat';

interface SearchPreset {
  query?: string;
  collections?: SearchCollection[];
}

const PRIMARY_NAVIGATION_VIEW_IDS = new Set<string>(['home', 'activity', 'playbooks']);

const PRIMARY_NAVIGATION_VIEWS = NAVIGATION_VIEWS.filter((item) =>
  PRIMARY_NAVIGATION_VIEW_IDS.has(item.view)
);

type NavigationItem = (typeof NAVIGATION_VIEWS)[number];

export function Header({
  onOpenDiagnostics,
  onOpenCommandCenter,
  onOpenAbout,
  onOpenGuide,
}: {
  onOpenAbout?: () => void;
  onOpenGuide?: () => void;
  onOpenDiagnostics?: () => void;
  onOpenCommandCenter?: () => void;
} = {}) {
  const writer = getFeatureSettingsWrites(useQueryClient());
  const [initialTemplateId, setInitialTemplateId] = useState<string>();
  const [createOpen, setCreateOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<string | undefined>();
  const [settingsControl, setSettingsControl] = useState<string | undefined>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchPreset, setSearchPreset] = useState<SearchPreset | undefined>();
  // activityOpen removed — sidebar merged into feed (GH-66)
  // archiveOpen removed — archive is now a full page view
  const [chatOpen, setChatOpen] = useState(false);
  const [squadChatOpen, setSquadChatOpen] = useState(false);
  const [loadedPanels, setLoadedPanels] = useState<Set<LazyPanel>>(() => new Set());
  const isCompactHeader = useMediaQuery('(max-width: 767px)', undefined, {
    getInitialValueInEffect: false,
  });
  const compactLabels = useMediaQuery('(max-width: 1199px)', undefined, {
    getInitialValueInEffect: false,
  });
  const { setOpenCreateDialog, setOpenChatPanel } = useKeyboard();
  const { view, setView, navigateToTask } = useView();

  const { theme, setTheme } = useTheme();
  const { hasPermission, workspaceLocked } = useIdentity();
  const canCreateTask = hasPermission('task:write');
  const canOpenSettings =
    hasPermission('settings:read') ||
    hasPermission('admin:manage') ||
    hasPermission('workspace:read');
  const {
    isDesktopClient,
    hasSidebar,
    resetDesktopLayout,
    rightRailOpen,
    bottomPanel,
    setRightRailOpen,
    openBottomPanel,
    toggleBottomPanel,
  } = useDesktopShell();
  const usesWorkbenchChat = hasSidebar;
  const boardChatActive = usesWorkbenchChat && bottomPanel === 'board-chat';
  const squadChatActive = usesWorkbenchChat && bottomPanel === 'squad-chat';
  const boardChatAction = !usesWorkbenchChat
    ? 'Open Board Chat'
    : boardChatActive
      ? 'Close Board Chat'
      : bottomPanel
        ? 'Switch to Board Chat'
        : 'Open Board Chat';
  const squadChatAction = !usesWorkbenchChat
    ? 'Open Squad Chat'
    : squadChatActive
      ? 'Close Squad Chat'
      : bottomPanel
        ? 'Switch to Squad Chat'
        : 'Open Squad Chat';

  const toggleView = useCallback(
    (nextView: NavigationItem['view']) => setView(view === nextView ? 'board' : nextView),
    [setView, view]
  );

  const markPanelLoaded = useCallback((panel: LazyPanel) => {
    setLoadedPanels((current) => {
      if (current.has(panel)) return current;

      const next = new Set(current);
      next.add(panel);
      return next;
    });
  }, []);

  const openCreateDialog = useCallback(() => {
    markPanelLoaded('create');
    setCreateOpen(true);
  }, [markPanelLoaded]);

  const openChatPanel = useCallback(() => {
    if (hasSidebar) {
      openBottomPanel('board-chat');
      return;
    }
    markPanelLoaded('chat');
    setChatOpen(true);
  }, [hasSidebar, markPanelLoaded, openBottomPanel]);

  const toggleChatPanel = useCallback(() => {
    if (usesWorkbenchChat) {
      toggleBottomPanel('board-chat');
      return;
    }
    openChatPanel();
  }, [openChatPanel, toggleBottomPanel, usesWorkbenchChat]);

  const openSearchDialog = useCallback(
    (preset?: SearchPreset) => {
      markPanelLoaded('search');
      setSearchPreset(preset);
      setSearchOpen(true);
    },
    [markPanelLoaded]
  );

  const openSquadChatPanel = useCallback(() => {
    if (hasSidebar) {
      openBottomPanel('squad-chat');
      return;
    }
    markPanelLoaded('squadChat');
    setSquadChatOpen(true);
  }, [hasSidebar, markPanelLoaded, openBottomPanel]);

  useEffect(() => {
    const open = (event: Event) => {
      if ((event as CustomEvent).detail === 'squad') openSquadChatPanel();
      else openChatPanel();
    };
    window.addEventListener('veritas:open-chat', open);
    return () => window.removeEventListener('veritas:open-chat', open);
  }, [openChatPanel, openSquadChatPanel]);
  const toggleSquadChatPanel = useCallback(() => {
    if (usesWorkbenchChat) {
      toggleBottomPanel('squad-chat');
      return;
    }
    openSquadChatPanel();
  }, [openSquadChatPanel, toggleBottomPanel, usesWorkbenchChat]);

  const openBrowserSettingsDialog = useCallback(
    (section?: string, control?: string) => {
      markPanelLoaded('settings');
      setSettingsControl(control);
      setSettingsTab(section);
      setSettingsOpen(true);
    },
    [markPanelLoaded]
  );

  const openSettingsDialog = openBrowserSettingsDialog;
  const openSecuritySettings = useCallback(
    () => openSettingsDialog('security'),
    [openSettingsDialog]
  );
  const openIdentitySettings = useCallback(() => {
    window.dispatchEvent(new CustomEvent('veritas:leave-page'));
    setView('team');
  }, [setView]);

  const renderNavigationAction = (item: NavigationItem) => {
    const Icon = VIEW_ICONS[item.icon];

    return (
      <ActionIcon
        key={item.view}
        variant={view === item.view ? 'light' : 'subtle'}
        color={view === item.view ? 'veritas' : 'gray'}
        size={32}
        onClick={() => toggleView(item.view)}
        aria-label={item.label}
        aria-pressed={view === item.view}
        title={item.title ?? item.label}
        className="shrink-0"
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
      </ActionIcon>
    );
  };

  useEffect(() => {
    const handleOpenSettings = (event: Event) => {
      const detail = (event as CustomEvent<{ section?: string; control?: string }>).detail;
      openSettingsDialog(detail?.section, detail?.control);
    };

    const openSupportLink = () => {
      const target = parseSettingsSupportHash(window.location.hash);
      if (target) openSettingsDialog(target.section, target.control);
    };
    openSupportLink();
    window.addEventListener('hashchange', openSupportLink);
    window.addEventListener('veritas:open-settings', handleOpenSettings);
    return () => {
      window.removeEventListener('hashchange', openSupportLink);
      window.removeEventListener('veritas:open-settings', handleOpenSettings);
    };
  }, [openSettingsDialog]);

  useEffect(() => {
    const handleOpenSearch = (event: Event) => {
      const detail = (event as CustomEvent<SearchPreset>).detail;
      openSearchDialog(detail);
    };

    window.addEventListener('veritas:open-search', handleOpenSearch);
    return () => window.removeEventListener('veritas:open-search', handleOpenSearch);
  }, [openSearchDialog]);

  // The only native command subscriber lives in the authenticated, mounted shell.
  useEffect(() => {
    const desktop = desktopSettingsBridge();
    return desktop?.onMenuCommand?.((request) => {
      const { command } = request;
      if (command === 'open-settings' && request.payload?.flushPending === true) {
        return writer.settle().then(
          () => ({ accepted: true }),
          () => {
            openSettingsDialog();
            return { accepted: false, message: 'Retry the failed save in Settings.' };
          }
        );
      }
      try {
        const link = desktopTaskLink(request);
        if (link) {
          if (!hasPermission('task:read'))
            return {
              accepted: false,
              message: 'Task read permission is required to open this link.',
            };
          flushSync(() => navigateToTask(link.taskId, link.target));
          return { accepted: true };
        }
      } catch (error) {
        return {
          accepted: false,
          message: error instanceof Error ? error.message : 'The linked task is unavailable.',
        };
      }
      let action: (() => void) | undefined;
      let message = 'This command is not available in this workspace.';
      switch (command) {
        case 'new-task':
          if (canCreateTask) action = openCreateDialog;
          else message = 'Task write permission is required to create a task.';
          break;
        case 'open-settings':
          if (canOpenSettings)
            action = () =>
              openBrowserSettingsDialog(
                typeof request.payload?.section === 'string' ? request.payload.section : undefined,
                typeof request.payload?.control === 'string' ? request.payload.control : undefined
              );
          else message = 'Settings read permission is required to open Settings.';
          break;
        case 'open-search':
          action = () => window.dispatchEvent(new CustomEvent('veritas:quick-find'));
          break;
        case 'open-command-center':
          action = onOpenCommandCenter;
          break;
        case 'reset-layout':
          action = resetDesktopLayout;
          break;
        case 'open-onboarding':
        case 'show-diagnostics':
        case 'communication-health':
          action = onOpenDiagnostics;
          break;
        case 'import-data':
        case 'export-data':
        case 'create-backup':
        case 'create-debug-bundle':
          if (canOpenSettings && hasPermission('backup:read'))
            action = () => openBrowserSettingsDialog('maintenance');
          else message = 'Settings and backup read permission are required to open Maintenance.';
          break;
        case 'test-squad-webhook':
          if (canOpenSettings) action = () => openBrowserSettingsDialog('notifications');
          else message = 'Open Notifications in Settings to configure and test external delivery.';
          break;
      }
      if (!action) return { accepted: false, message };
      flushSync(action);
      return { accepted: true };
    });
  }, [
    writer,
    openSettingsDialog,
    navigateToTask,
    canCreateTask,
    canOpenSettings,
    hasPermission,
    openCreateDialog,
    openBrowserSettingsDialog,
    openSearchDialog,
    onOpenCommandCenter,
    onOpenDiagnostics,
    resetDesktopLayout,
  ]);

  const handleChromeDoubleClick = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (!isDesktopClient) return;
      const target = event.target as HTMLElement;
      if (
        target.closest(
          'button, a, input, textarea, select, [role="button"], [role="combobox"], .desktop-no-drag'
        )
      ) {
        return;
      }
      void (
        window as Window & {
          veritasDesktop?: { performTitlebarAction?: () => Promise<{ maximized: boolean }> };
        }
      ).veritasDesktop?.performTitlebarAction?.();
    },
    [isDesktopClient]
  );

  // Register the create dialog and chat panel openers with keyboard context (refs, no useEffect needed)
  setOpenCreateDialog((id) => {
    if (!canCreateTask || createOpen) return;
    setInitialTemplateId(id);
    openCreateDialog();
  });
  setOpenChatPanel(openChatPanel);

  return (
    <Box
      component="header"
      className="desktop-app-header sticky top-0 z-50 border-b border-border bg-card"
      role="banner"
    >
      <Container fluid px={{ base: 'xs', sm: 'md' }}>
        <Group
          component="nav"
          aria-label="Main navigation"
          h={58}
          justify="space-between"
          wrap="nowrap"
          className="desktop-window-drag min-w-0"
          onDoubleClick={handleChromeDoubleClick}
        >
          <Group gap="sm" wrap="nowrap" miw={0} className="desktop-header-leading min-w-0 flex-1">
            {(!hasSidebar || isDesktopClient) && (
              <Box
                component="button"
                type="button"
                className={cn(
                  'desktop-no-drag flex shrink-0 items-center justify-center rounded-md transition-colors',
                  isDesktopClient ? 'size-8 hover:bg-muted' : 'hover:opacity-80'
                )}
                onClick={isDesktopClient ? () => window.location.reload() : onOpenAbout}
                aria-label={isDesktopClient ? 'Refresh page' : `About ${VERITAS_BRAND_NAME}`}
                title={isDesktopClient ? 'Refresh page' : 'About VERITAS'}
              >
                {isDesktopClient ? (
                  <RefreshCw className="size-4 text-muted-foreground" aria-hidden="true" />
                ) : (
                  <VeritasBrand decorative wordmarkClassName="hidden lg:grid" />
                )}
              </Box>
            )}{' '}
            {!isCompactHeader && !workspaceLocked && (
              <>
                <Divider orientation="vertical" className="h-5 border-border" aria-hidden="true" />
                <WorkspaceSwitcher openTeam={openIdentitySettings} />
                <Divider
                  orientation="vertical"
                  className="hidden h-5 border-border lg:block"
                  aria-hidden="true"
                />
              </>
            )}
            <ProjectSwitcher />
            <WebSocketIndicator />
            <SystemHealthBar />
          </Group>

          <Group
            gap={6}
            wrap="nowrap"
            role="toolbar"
            aria-label="Board actions"
            className="min-w-0 shrink-0"
          >
            {isDesktopClient && view === 'board' && (
              <Group
                gap={4}
                wrap="nowrap"
                role="group"
                aria-label="Desktop layout controls"
                className="desktop-no-drag"
              >
                <ActionIcon
                  variant={rightRailOpen ? 'light' : 'subtle'}
                  color={rightRailOpen ? 'veritas' : 'gray'}
                  size={32}
                  onClick={() => setRightRailOpen(!rightRailOpen)}
                  aria-label={rightRailOpen ? 'Collapse right sidebar' : 'Expand right sidebar'}
                  aria-controls="board-right-sidebar"
                  aria-expanded={rightRailOpen}
                  title={rightRailOpen ? 'Collapse right sidebar' : 'Expand right sidebar'}
                >
                  {rightRailOpen ? (
                    <PanelRightClose className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <PanelRight className="h-4 w-4" aria-hidden="true" />
                  )}
                </ActionIcon>
              </Group>
            )}
            {(!isCompactHeader || hasSidebar) && hasPermission('task:read') && (
              <ActionIcon
                variant="subtle"
                color="gray"
                size={32}
                aria-label="Notifications"
                title="Notifications"
                aria-expanded={inboxOpen}
                onClick={() => setInboxOpen(true)}
              >
                <Bell className="size-4" aria-hidden />
              </ActionIcon>
            )}
            {inboxOpen && (
              <Suspense fallback={null}>
                <InboxDrawer close={() => setInboxOpen(false)} />
              </Suspense>
            )}
            {compactLabels ? (
              <ActionIcon
                variant="filled"
                color="veritas"
                size={32}
                onClick={openCreateDialog}
                disabled={!canCreateTask}
                aria-label="New Task"
                data-overlay-focus-key="header-create-task"
                title={canCreateTask ? 'New Task' : 'Task write permission required'}
                className="shrink-0"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </ActionIcon>
            ) : (
              <Button
                variant="filled"
                size="sm"
                leftSection={<Plus className="h-4 w-4" aria-hidden="true" />}
                onClick={openCreateDialog}
                disabled={!canCreateTask}
                title={canCreateTask ? 'New Task' : 'Task write permission required'}
                data-overlay-focus-key="header-create-task"
                className="shrink-0"
              >
                New Task
              </Button>
            )}
            {!hasSidebar && (
              <div className="hidden xl:block">
                <Group gap={4} wrap="nowrap">
                  {PRIMARY_NAVIGATION_VIEWS.map(renderNavigationAction)}
                </Group>
              </div>
            )}
            {!hasSidebar && (
              <NavigationDrawer
                openCommands={onOpenCommandCenter}
                openGuide={onOpenGuide}
                openAbout={onOpenAbout}
                openBoardChat={openChatPanel}
                openSquadChat={openSquadChatPanel}
                openSettings={canOpenSettings ? openSettingsDialog : undefined}
              />
            )}
            {!hasSidebar && (
              <>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size={34}
                  aria-label="Quick find"
                  data-overlay-focus-key="sidebar-quick-find"
                  data-overlay-focus-fallback
                  title="Quick find (⌘K)"
                  onClick={() => window.dispatchEvent(new CustomEvent('veritas:quick-find'))}
                >
                  <Search size={17} />
                </ActionIcon>{' '}
                {!isCompactHeader && (
                  <Group gap={4} wrap="nowrap" role="group" aria-label="Chat controls">
                    <ActionIcon
                      variant={boardChatActive ? 'light' : 'subtle'}
                      color={boardChatActive ? 'veritas' : 'gray'}
                      size={32}
                      onClick={toggleChatPanel}
                      aria-label={boardChatAction}
                      data-overlay-focus-key="header-board-chat"
                      aria-pressed={boardChatActive}
                      aria-controls={boardChatActive ? 'workbench-right-dock' : undefined}
                      title={boardChatAction}
                    >
                      <MessageSquare className="h-4 w-4" aria-hidden="true" />
                    </ActionIcon>
                    <ActionIcon
                      variant={squadChatActive ? 'light' : 'subtle'}
                      color={squadChatActive ? 'veritas' : 'gray'}
                      size={32}
                      onClick={toggleSquadChatPanel}
                      aria-label={squadChatAction}
                      data-overlay-focus-key="header-squad-chat"
                      aria-pressed={squadChatActive}
                      aria-controls={squadChatActive ? 'workbench-right-dock' : undefined}
                      title={squadChatAction}
                    >
                      <Users className="h-4 w-4" aria-hidden="true" />
                    </ActionIcon>
                  </Group>
                )}
                {!isCompactHeader && (
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size={32}
                    onClick={() => openSettingsDialog()}
                    disabled={!canOpenSettings}
                    aria-label="Settings"
                    data-overlay-focus-key="sidebar-settings"
                    title={canOpenSettings ? 'Settings' : 'Settings permission required'}
                  >
                    <Settings className="h-4 w-4" aria-hidden="true" />
                  </ActionIcon>
                )}
              </>
            )}{' '}
            {!isCompactHeader && (
              <ActionIcon
                variant="subtle"
                color="gray"
                size={32}
                onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                aria-label="Toggle theme"
                title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              >
                {theme === 'light' ? (
                  <Moon className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Sun className="h-4 w-4" aria-hidden="true" />
                )}
              </ActionIcon>
            )}
            <UserMenu
              compact={compactLabels}
              onOpenSecuritySettings={openSecuritySettings}
              onOpenIdentitySettings={openIdentitySettings}
            />
          </Group>
        </Group>
      </Container>

      <Suspense fallback={null}>
        {loadedPanels.has('create') && (
          <CreateTaskDialog
            open={createOpen}
            initialTemplateId={initialTemplateId}
            onOpenChange={(open) => {
              setCreateOpen(open);
              if (!open) setInitialTemplateId(undefined);
            }}
          />
        )}
        {loadedPanels.has('settings') && (
          <SettingsDialog
            open={settingsOpen}
            onOpenChange={(open) => {
              setSettingsOpen(open);
              if (!open) {
                setSettingsTab(undefined);
                setSettingsControl(undefined);
                if (parseSettingsSupportHash(window.location.hash))
                  window.history.replaceState(
                    window.history.state,
                    '',
                    `${window.location.pathname}${window.location.search}`
                  );
              }
            }}
            defaultTab={settingsTab}
            defaultControl={settingsControl}
          />
        )}
        {loadedPanels.has('chat') && <ChatPanel open={chatOpen} onOpenChange={setChatOpen} />}
        {loadedPanels.has('squadChat') && (
          <SquadChatPanel open={squadChatOpen} onOpenChange={setSquadChatOpen} />
        )}
        {loadedPanels.has('search') && (
          <SearchDialog
            open={searchOpen}
            onOpenChange={setSearchOpen}
            onTaskOpen={navigateToTask}
            onViewOpen={setView}
            onSettingsOpen={openSettingsDialog}
            initialQuery={searchPreset?.query}
            initialCollections={searchPreset?.collections}
          />
        )}
      </Suspense>
    </Box>
  );
}
