import { useState, type ReactNode } from 'react';
import { WorkspaceHost } from '@/components/ui/WorkspacePage';
import { UiOverlayProvider } from '@/components/ui/UiOverlay';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ViewProvider, useView } from '@/contexts/ViewContext';
import { KeyboardProvider } from '@/hooks/useKeyboard';
import { Header } from '@/components/layout/Header';
import { DesktopBottomPanel } from '@/components/layout/DesktopBottomPanel';
import { DesktopLeftSidebar } from '@/components/layout/DesktopLeftSidebar';
import { DesktopShellProvider } from '@/components/layout/DesktopShellContext';
import { UserMenu } from '@/components/layout/UserMenu';
import { WorkspaceSwitcher } from '@/components/layout/WorkspaceSwitcher';
import { WebSocketIndicator } from '@/components/shared/WebSocketIndicator';
import type { DesktopCommandDispatchRequest } from '@veritas-kanban/shared';
import { renderWithProviders } from './test-utils';

function Workspace({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  return (
    <UiOverlayProvider>
      <WorkspaceHost.Provider value={host}>
        {children}
        <main ref={setHost} />
      </WorkspaceHost.Provider>
    </UiOverlayProvider>
  );
}
function renderInWorkspace(children: ReactNode) {
  const view = renderWithProviders(<Workspace>{children}</Workspace>);
  // JSDOM lacks layout. Mark the session opener as visible for focus restoration.
  const trigger = screen.queryByRole('button', { name: 'Session menu' });
  if (trigger)
    vi.spyOn(trigger, 'getClientRects').mockReturnValue([
      new DOMRect(0, 0, 32, 32),
    ] as unknown as DOMRectList);
  return view;
}

const mocks = vi.hoisted(() => {
  const workspaces = [
    {
      workspace: {
        id: 'workspace-a',
        slug: 'veritas',
        name: 'Veritas',
        description: null,
        mode: 'local',
        createdBy: 'user-1',
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      membership: {
        workspaceId: 'workspace-a',
        userId: 'user-1',
        role: 'owner' as const,
        status: 'active',
        invitedBy: null,
        joinedAt: '2026-01-01T00:00:00Z',
        disabledAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    },
    {
      workspace: {
        id: 'workspace-b',
        slug: 'ops',
        name: 'Operations',
        description: null,
        mode: 'local',
        createdBy: 'user-1',
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      membership: {
        workspaceId: 'workspace-b',
        userId: 'user-1',
        role: 'admin' as const,
        status: 'active',
        invitedBy: null,
        joinedAt: '2026-01-01T00:00:00Z',
        disabledAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    },
  ];

  return {
    identity: {
      authContext: {
        authMethod: 'password',
        keyName: 'Local key',
        permissions: ['*'],
        role: 'owner',
        tokenName: 'Desktop session',
      },
      profile: {
        user: {
          id: 'user-1',
          displayName: 'Brad Groux',
          email: 'brad@example.com',
          handle: 'brad',
          authSubject: null,
          avatarUrl: null,
          disabledAt: null,
          lastSeenAt: null,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        workspaces,
      },
      workspaces,
      activeWorkspace: workspaces[0].workspace,
      activeMembership: workspaces[0].membership,
      activeWorkspaceId: 'workspace-a',
      isLoading: false,
      error: null,
      canManageMembers: true,
      hasPermission: vi.fn(() => true),
      switchWorkspace: vi.fn(),
    },
    logout: vi.fn(),
    setTheme: vi.fn(),
  };
});

vi.mock('@/hooks/useIdentity', () => ({
  useIdentity: () => mocks.identity,
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    status: {
      authenticated: true,
      sessionExpiry: '2030-01-01T00:00:00Z',
    },
    logout: mocks.logout,
  }),
}));

vi.mock('@/hooks/useBacklog', () => ({
  useBacklogCount: () => ({ data: 7 }),
}));

vi.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: 'dark',
    setTheme: mocks.setTheme,
  }),
}));

function renderHeaderChrome() {
  return renderWithProviders(
    <KeyboardProvider>
      <ViewProvider>
        <Header />
      </ViewProvider>
    </KeyboardProvider>
  );
}

function renderDesktopHeaderChrome(
  options: { withBottomPanel?: boolean; withLeftSidebar?: boolean } = {}
) {
  Object.defineProperty(window, 'veritasDesktop', {
    configurable: true,
    value: {
      performTitlebarAction: vi.fn(),
    },
  });
  document.documentElement.dataset.client = 'desktop';

  return renderWithProviders(
    <KeyboardProvider>
      <ViewProvider>
        <DesktopShellProvider>
          <Header />
          {options.withLeftSidebar && <DesktopLeftSidebar />}
          {options.withBottomPanel && <DesktopBottomPanel />}
        </DesktopShellProvider>
      </ViewProvider>
    </KeyboardProvider>
  );
}

describe('layout chrome Mantine migration', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        get length() {
          return storage.size;
        },
        clear: () => storage.clear(),
        getItem: (key: string) => storage.get(key) ?? null,
        key: (index: number) => Array.from(storage.keys())[index] ?? null,
        removeItem: (key: string) => storage.delete(key),
        setItem: (key: string, value: string) => storage.set(key, value),
      } satisfies Storage,
    });
    vi.clearAllMocks();
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1360 });
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.HTMLElement.prototype.scrollTo = vi.fn();
  });

  afterEach(() => {
    cleanup();
    delete (window as Window & { veritasDesktop?: unknown }).veritasDesktop;
    delete document.documentElement.dataset.client;
  });

  it('renders the header actions, workspace switcher, and user menu through direct Mantine controls', () => {
    const { container } = renderHeaderChrome();

    expect(screen.getByRole('banner')).toBeDefined();
    expect(screen.getByRole('toolbar', { name: 'Board actions' })).toBeDefined();
    expect(
      screen.getByRole('button', { name: 'About VERITAS from Digital Meld' }).textContent
    ).toContain('From Digital Meld');
    expect(screen.getByRole('button', { name: 'New Task' })).toBeDefined();
    expect(screen.getByRole('combobox', { name: 'Workspace' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Quick find' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Command palette' })).toBeNull();
    expect(container.querySelector('.mantine-Select-root')).toBeDefined();
    expect(container.querySelectorAll('.mantine-ActionIcon-root').length).toBeGreaterThanOrEqual(6);
    expect(container.querySelectorAll('.mantine-Button-root').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector('.mantine-Badge-root')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Playbooks' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Backlog' })).toBeNull();
    expect(container.querySelector('[data-slot="button"]')).toBeNull();
    expect(container.querySelector('[data-slot="badge"]')).toBeNull();
    expect(container.querySelector('[data-slot="select-trigger"]')).toBeNull();
  });

  it('keeps workspace switching wired while rendering a direct Mantine Select', async () => {
    const user = userEvent.setup();
    const { baseElement, container } = renderWithProviders(<WorkspaceSwitcher />);

    expect(screen.getByRole('combobox', { name: 'Workspace' })).toBeDefined();
    expect(container.querySelector('.mantine-Select-root')).toBeDefined();
    expect(container.querySelector('[data-slot="select-trigger"]')).toBeNull();
    expect(container.querySelector('[data-slot="badge"]')).toBeNull();

    await user.click(screen.getByRole('combobox', { name: 'Workspace' }));
    await user.click(await screen.findByText('Operations'));

    await waitFor(() => expect(mocks.identity.switchWorkspace).toHaveBeenCalledWith('workspace-b'));
    expect(baseElement.querySelector('.mantine-Combobox-dropdown')).toBeDefined();
  });

  it('announces a sanitized switch denial and allows a keyboard retry', async () => {
    const user = userEvent.setup();
    const identity = mocks.identity;
    identity.switchWorkspace
      .mockRejectedValueOnce(
        Object.assign(new Error('private server diagnostic'), { code: 'FORBIDDEN' })
      )
      .mockResolvedValueOnce(undefined);
    const view = renderWithProviders(<WorkspaceSwitcher />);
    const control = screen.getByRole('combobox', { name: 'Workspace' });
    await user.tab();
    expect(document.activeElement).toBe(control);
    await user.keyboard('{Enter}');
    await screen.findByText('Operations');
    await user.keyboard('{ArrowDown}{Enter}');
    expect((await screen.findByRole('alert')).textContent).toMatch(/access denied.*try again/i);
    expect(screen.queryByText(/private server/)).toBeNull();
    expect(screen.getByDisplayValue('Veritas')).toBe(control);
    expect(document.activeElement).toBe(control);

    await user.keyboard('{Enter}');
    await screen.findByText('Operations');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(identity.switchWorkspace.mock.calls).toEqual([['workspace-b'], ['workspace-b']]);
    expect(screen.queryByRole('alert')).toBeNull();
    const previous = identity.activeWorkspaceId;
    try {
      identity.activeWorkspaceId = 'workspace-b';
      view.rerender(<WorkspaceSwitcher />);
      expect(screen.getByDisplayValue('Operations')).toBe(control);
    } finally {
      identity.activeWorkspaceId = previous;
    }
  });

  it('ignores a late rejection after an external switch and keeps the newer feedback', async () => {
    const user = userEvent.setup();
    const identity = mocks.identity;
    const previous = identity.activeWorkspaceId;
    let rejectFirst!: (error: Error) => void;
    const pending = new Promise<void>((_, reject) => {
      rejectFirst = reject;
    });
    identity.switchWorkspace
      .mockReturnValueOnce(pending)
      .mockRejectedValueOnce(new Error('offline'));
    const view = renderWithProviders(<WorkspaceSwitcher />);
    try {
      const control = screen.getByRole('combobox', { name: 'Workspace' });
      await user.click(control);
      await user.click(await screen.findByText('Operations'));
      expect(control.getAttribute('aria-busy')).toBe('true');
      identity.activeWorkspaceId = 'workspace-b';
      view.rerender(<WorkspaceSwitcher />);
      await user.click(control);
      await user.click(await screen.findByText('Veritas'));
      expect((await screen.findByRole('alert')).textContent).toMatch(/switch failed/i);
      await act(async () => rejectFirst(Object.assign(new Error(), { code: 'FORBIDDEN' })));
      expect(screen.getByRole('alert').textContent).toMatch(/switch failed/i);
      expect(screen.getByDisplayValue('Operations')).toBe(control);
    } finally {
      identity.activeWorkspaceId = previous;
    }
  });

  it('opens account actions in the main workspace', async () => {
    const user = userEvent.setup();
    const onOpenSecuritySettings = vi.fn();
    const onOpenIdentitySettings = vi.fn();
    const { baseElement } = renderInWorkspace(
      <UserMenu
        onOpenSecuritySettings={onOpenSecuritySettings}
        onOpenIdentitySettings={onOpenIdentitySettings}
      />
    );

    await user.click(screen.getByTitle('Session menu'));

    expect(screen.getByText('Members & Permissions')).toBeDefined();
    expect(screen.getByText('Security Settings')).toBeDefined();
    expect(screen.getByText('Log Out')).toBeDefined();
    expect(baseElement.querySelector('.mantine-Popover-dropdown')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(baseElement.querySelectorAll('.mantine-Badge-root').length).toBeGreaterThanOrEqual(2);
    expect(baseElement.querySelector('.mantine-Kbd-root')).toBeDefined();
    expect(baseElement.querySelector('[data-slot="popover-content"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="button"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="badge"]')).toBeNull();

    await user.click(screen.getByText('Members & Permissions'));

    expect(onOpenIdentitySettings).toHaveBeenCalledOnce();
  });

  it('renders an icon-only session target for compact headers', () => {
    const { container } = renderInWorkspace(<UserMenu compact />);

    const sessionMenu = screen.getByRole('button', { name: 'Session menu' });
    expect(sessionMenu.className).toContain('mantine-ActionIcon-root');
    expect(container.querySelector('.mantine-Button-root')).toBeNull();
  });

  it.each([false, true])('dismisses the Session page with Escape (compact=%s)', async (compact) => {
    const user = userEvent.setup();
    renderInWorkspace(<UserMenu compact={compact} />);
    const trigger = screen.getByRole('button', { name: 'Session menu' });
    await user.click(trigger);
    expect(screen.getByRole('region', { name: 'Session' })).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Session' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(screen.queryByRole('region', { name: 'Session' })).toBeNull();
  });

  it('returns focus on Escape, allows outside focus and hands off account actions', async () => {
    const user = userEvent.setup();
    const onOpenSecuritySettings = vi.fn();
    const onOpenIdentitySettings = vi.fn();
    renderInWorkspace(
      <>
        <button>Outside</button>
        <UserMenu
          onOpenSecuritySettings={onOpenSecuritySettings}
          onOpenIdentitySettings={onOpenIdentitySettings}
        />
      </>
    );
    const trigger = screen.getByRole('button', { name: 'Session menu' });
    await user.click(trigger);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }));
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Members & Permissions' })
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Session' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    await user.click(trigger);
    await user.click(trigger);
    expect(screen.queryByRole('region', { name: 'Session' })).toBeNull();
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Outside' }));
    expect(screen.getByRole('region', { name: 'Session' })).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Outside' }));

    await user.click(trigger);
    for (const [name, callback] of [
      ['Security Settings', onOpenSecuritySettings],
      ['Members & Permissions', onOpenIdentitySettings],
    ] as const) {
      await user.click(trigger);
      await user.click(screen.getByRole('button', { name }));
      expect(callback).toHaveBeenCalledOnce();
      expect(screen.queryByRole('region', { name: 'Session' })).toBeNull();
    }
  });

  it('lets nested content consume Escape before dismissing the Session menu', async () => {
    const user = userEvent.setup();
    renderInWorkspace(<UserMenu />);
    await user.click(screen.getByRole('button', { name: 'Session menu' }));
    const item = screen.getByRole('button', { name: 'Members & Permissions' });
    item.addEventListener('keydown', (event) => event.preventDefault(), { once: true });
    item.focus();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('region', { name: 'Session' })).toBeDefined();
    expect(document.activeElement).toBe(item);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Session' })).toBeNull());
  });

  it('opens WebSocket status in the main workspace', async () => {
    const user = userEvent.setup();
    const { baseElement } = renderInWorkspace(<WebSocketIndicator />);

    await user.click(screen.getByRole('button', { name: 'WebSocket connected' }));

    expect(screen.getByRole('region', { name: 'Connection status' })).toBeDefined();
    expect(screen.getByText('Real-time sync active')).toBeDefined();
    expect(baseElement.querySelector('.mantine-Popover-dropdown')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(baseElement.querySelector('[data-slot="popover-content"]')).toBeNull();
  });

  it('renders route-valid desktop shell controls and distinct chat actions', () => {
    const { container } = renderDesktopHeaderChrome({ withLeftSidebar: true });

    const leftRail = screen.getByRole('button', { name: 'Collapse left sidebar' });
    const rightRail = screen.getByRole('button', { name: 'Expand right sidebar' });
    const boardChat = screen.getByRole('button', { name: 'Board Chat' });
    const squadChat = screen.getByRole('button', { name: 'Squad Chat' });

    expect(leftRail.closest('aside')?.id).toBe('desktop-navigation-sidebar');
    expect(leftRail.closest('header')).toBeNull();
    expect(leftRail.getAttribute('aria-controls')).toBe('desktop-navigation-sidebar');
    expect(leftRail.getAttribute('aria-expanded')).toBe('true');
    expect(rightRail.getAttribute('aria-controls')).toBe('board-right-sidebar');
    expect(rightRail.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Open chat dock' })).toBeNull();
    expect(boardChat.querySelector('.lucide-message-square')).toBeDefined();
    expect(squadChat.querySelector('.lucide-users')).toBeDefined();
    expect(container.querySelectorAll('.lucide-panel-right')).toHaveLength(1);
    expect(screen.getByRole('group', { name: 'Desktop layout controls' })).toBeDefined();
    expect(screen.queryByRole('group', { name: 'Chat controls' })).toBeNull();
    expect(
      within(screen.getByRole('banner')).queryByRole('button', {
        name: /Settings|Search|Quick find/,
      })
    ).toBeNull();

    const brand = screen.getByRole('img', { name: 'VERITAS from Digital Meld' });
    expect(brand.querySelector('img[src="/icons/pwa-icon-192.png"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh page' })).toBeDefined();
    expect(document.querySelector('header h1')).toBeNull();
  });

  it('preserves the sidebar mark, accessible shortcuts and active page through collapse', async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, '', '/drift');
    renderDesktopHeaderChrome({ withLeftSidebar: true });
    const sidebar = within(screen.getByRole('complementary', { name: 'Desktop navigation' }));
    const brand = sidebar.getByRole('img', { name: 'VERITAS from Digital Meld' });

    expect(brand.textContent).toContain('VERITAS');
    expect(brand.textContent).toContain('From Digital Meld');

    await user.click(screen.getByRole('button', { name: 'Collapse left sidebar' }));

    expect(brand.textContent).toBe('');
    expect(brand.querySelector('img[src="/icons/pwa-icon-192.png"]')).not.toBeNull();
    const activeView = sidebar.getByRole('button', { name: 'Drift Monitor' });
    expect(activeView.getAttribute('aria-current')).toBe('page');
    expect(activeView.textContent).toBe('');
    act(() => activeView.focus());
    expect(await screen.findByRole('tooltip', { name: 'Drift Monitor' })).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Expand left sidebar' }));

    expect(brand.textContent).toContain('From Digital Meld');
    expect(
      sidebar.getByRole('button', { name: 'Drift Monitor' }).getAttribute('aria-current')
    ).toBe('page');
  });

  it('preserves group choices across icon mode and exposes the report links', async () => {
    const user = userEvent.setup();
    renderDesktopHeaderChrome({ withLeftSidebar: true });
    const rail = within(screen.getByRole('complementary', { name: 'Desktop navigation' }));
    const button = (name: string) => rail.getByRole('button', { name });
    await user.click(button('Team'));
    expect(rail.queryByRole('button', { name: 'Board Chat' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Collapse left sidebar' }));
    expect(button('Board Chat').textContent).toBe('');
    await user.click(screen.getByRole('button', { name: 'Expand left sidebar' }));
    expect(button('Team').getAttribute('aria-expanded')).toBe('false');
    await user.click(button('More'));
    await user.click(button('Reports'));
    expect(button('Time Breakdowns')).toBeDefined();
    await user.click(button('Reports'));
    expect(rail.queryByRole('button', { name: 'Time Breakdowns' })).toBeNull();
  });

  it('opens Quick find and Settings from their collapsed sidebar shortcuts', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem('veritas.desktop.leftRailOpen', 'false');
    const openSearch = vi.fn();
    const openSettings = vi.fn();
    window.addEventListener('veritas:quick-find', openSearch);
    window.addEventListener('veritas:open-settings', openSettings);

    try {
      Object.defineProperty(window, 'veritasDesktop', {
        configurable: true,
        value: {},
      });
      renderWithProviders(
        <ViewProvider>
          <DesktopShellProvider>
            <KeyboardProvider>
              <DesktopLeftSidebar />
            </KeyboardProvider>
          </DesktopShellProvider>
        </ViewProvider>
      );
      const sidebar = within(screen.getByRole('complementary', { name: 'Desktop navigation' }));
      const quickFind = sidebar.getByRole('button', { name: 'Quick find' });
      const settings = sidebar.getByRole('button', { name: 'Settings' });

      expect(quickFind.textContent).toBe('');
      expect(settings.textContent).toBe('');
      await user.click(quickFind);
      await user.click(settings);
      expect(openSearch).toHaveBeenCalledOnce();
      expect(openSettings).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('veritas:quick-find', openSearch);
      window.removeEventListener('veritas:open-settings', openSettings);
    }
  });

  it('keeps Settings out of the sidebar when the current identity lacks access', () => {
    mocks.identity.hasPermission.mockImplementation(() => false);
    try {
      renderDesktopHeaderChrome({ withLeftSidebar: true });
      const sidebar = within(screen.getByRole('complementary', { name: 'Desktop navigation' }));
      expect(sidebar.queryByRole('button', { name: 'Settings' })).toBeNull();
      expect(sidebar.getByRole('button', { name: 'Quick find' })).toBeDefined();
    } finally {
      mocks.identity.hasPermission.mockImplementation(() => true);
    }
  });

  it('does not render the board right-rail action on routes without that rail', () => {
    window.history.replaceState({}, '', '/activity');
    const { container } = renderDesktopHeaderChrome({ withLeftSidebar: true });

    expect(screen.getByRole('button', { name: 'Collapse left sidebar' })).toBeDefined();
    expect(screen.queryByRole('button', { name: /right sidebar/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open chat dock' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Board Chat' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Squad Chat' })).toBeDefined();
    expect(container.querySelector('.lucide-panel-right')).toBeNull();
    expect(container.querySelector('.lucide-panel-right-close')).toBeNull();
  });

  it('sends titlebar double clicks only from the header background', () => {
    renderDesktopHeaderChrome();
    const action = (
      window as unknown as { veritasDesktop: { performTitlebarAction: ReturnType<typeof vi.fn> } }
    ).veritasDesktop.performTitlebarAction;
    fireEvent.doubleClick(screen.getByRole('button', { name: 'New Task' }));
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Notifications' }));
    const input = document.createElement('input');
    screen.getByRole('navigation', { name: 'Main navigation' }).append(input);
    fireEvent.doubleClick(input);
    expect(action).not.toHaveBeenCalled();
    input.remove();
    fireEvent.doubleClick(screen.getByRole('navigation', { name: 'Main navigation' }));
    expect(action).toHaveBeenCalledOnce();
  });

  it('uses the filled brand treatment with white text for the active desktop navigation item', () => {
    Object.defineProperty(window, 'veritasDesktop', {
      configurable: true,
      value: { performTitlebarAction: vi.fn() },
    });
    document.documentElement.dataset.client = 'desktop';
    window.history.replaceState({}, '', '/drift');

    renderWithProviders(
      <ViewProvider>
        <DesktopShellProvider>
          <KeyboardProvider>
            <DesktopLeftSidebar />
          </KeyboardProvider>
        </DesktopShellProvider>
      </ViewProvider>
    );

    const activeItem = screen.getByRole('button', { name: 'Drift Monitor' });
    expect(activeItem.getAttribute('aria-current')).toBe('page');
    expect(activeItem.className).toContain('bg-primary');
    expect(activeItem.className).toContain('text-white');
    expect(activeItem.className).not.toContain('bg-primary/15');
  });

  it('toggles and switches the sidebar chat controls with the right dock', async () => {
    const user = userEvent.setup();
    renderDesktopHeaderChrome({ withBottomPanel: true, withLeftSidebar: true });

    const openBoard = screen.getByRole('button', { name: 'Board Chat' });
    const openSquad = screen.getByRole('button', { name: 'Squad Chat' });
    expect(openBoard.getAttribute('aria-pressed')).toBe('false');
    expect(openSquad.getAttribute('aria-pressed')).toBe('false');

    await user.click(openBoard);
    const closeBoard = screen.getByRole('button', { name: 'Board Chat' });
    expect(closeBoard.getAttribute('aria-pressed')).toBe('true');
    expect(closeBoard.getAttribute('aria-controls')).toBe('workbench-right-dock');
    expect(closeBoard.querySelector('.lucide-message-square')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Squad Chat' })).toBeDefined();

    await user.click(closeBoard);
    expect(screen.getByRole('button', { name: 'Board Chat' })).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Board Chat' }));
    await user.click(screen.getByRole('button', { name: 'Squad Chat' }));
    const closeSquad = screen.getByRole('button', { name: 'Squad Chat' });
    expect(closeSquad.getAttribute('aria-pressed')).toBe('true');
    expect(closeSquad.getAttribute('aria-controls')).toBe('workbench-right-dock');
    expect(closeSquad.querySelector('.lucide-users')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Board Chat' })).toBeDefined();

    await user.click(closeSquad);
    await waitFor(() => {
      const board = screen.getByRole('button', { name: 'Board Chat' });
      const squad = screen.getByRole('button', { name: 'Squad Chat' });
      expect([board, squad]).toContain(document.activeElement);
    });

    await user.click(screen.getByRole('button', { name: 'Board Chat' }));
    const dock = screen.getByRole('region', { name: 'Workbench right dock' });
    expect(within(dock).queryByRole('radiogroup', { name: 'Dock position' })).toBeNull();
    await user.click(await within(dock).findByRole('button', { name: 'Close Board Chat panel' }));
    expect(screen.getByRole('button', { name: 'Board Chat' })).toBeDefined();
  });
});

type NativeReceipt = { accepted: boolean; message?: string };
function NativeNavigationProbe() {
  const navigation = useView();
  return (
    <output data-testid="native-task-target">
      {JSON.stringify({ id: navigation.pendingTaskId, target: navigation.pendingTaskTarget })}
    </output>
  );
}
function nativeHeader(showHeader = true, onOpenCommandCenter?: () => void) {
  return (
    <KeyboardProvider>
      <ViewProvider>
        {showHeader && <Header onOpenCommandCenter={onOpenCommandCenter} />}
        <NativeNavigationProbe />
      </ViewProvider>
    </KeyboardProvider>
  );
}

describe('authenticated Header native task link consumer', () => {
  let listener:
    | ((request: DesktopCommandDispatchRequest) => NativeReceipt | Promise<NativeReceipt>)
    | undefined;
  const taskId = 'task-native-link';
  const request = (tab = 'work-products'): DesktopCommandDispatchRequest => ({
    command: 'open-command-center',
    source: 'deep-link',
    payload: {
      deepLink: {
        resource: 'task',
        resourceId: taskId,
        params: { tab, attempt: 'attempt-1', event: 'event-1' },
      },
    },
  });
  beforeEach(() => {
    mocks.identity.hasPermission.mockReturnValue(true);
    listener = undefined;
    window.history.replaceState({}, '', '/');
    Object.defineProperty(window, 'veritasDesktop', {
      configurable: true,
      value: {
        onMenuCommand: (next: typeof listener) => {
          listener = next;
          return () => {
            if (listener === next) listener = undefined;
          };
        },
      },
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as Window & { veritasDesktop?: unknown }).veritasDesktop;
  });
  async function dispatch(value: DesktopCommandDispatchRequest) {
    if (!listener) throw new Error('Expected the authenticated Header subscription');
    const current = listener;
    let receipt: NativeReceipt | undefined;
    await act(async () => {
      receipt = await current(value);
    });
    return receipt;
  }
  it('consumes the task, section, attempt and event through shared task navigation', async () => {
    renderWithProviders(nativeHeader());
    expect(await dispatch(request('timeline'))).toEqual({ accepted: true });
    expect(JSON.parse(screen.getByTestId('native-task-target').textContent ?? '{}')).toEqual({
      id: taskId,
      target: { tab: 'timeline', timelineAttemptId: 'attempt-1', timelineEventId: 'event-1' },
    });
  });
  it.each(['forbidden', 'unsupported'] as const)(
    'refuses %s links without task navigation',
    async (failure) => {
      if (failure === 'forbidden') mocks.identity.hasPermission.mockReturnValue(false);
      renderWithProviders(nativeHeader());
      expect(
        await dispatch(request(failure === 'unsupported' ? 'unsupported' : 'work-products'))
      ).toMatchObject({ accepted: false, message: expect.any(String) });
      expect(
        JSON.parse(screen.getByTestId('native-task-target').textContent ?? '{}').id
      ).toBeNull();
    }
  );
  it('preserves the generic Command Center menu action', async () => {
    const open = vi.fn();
    renderWithProviders(nativeHeader(true, open));
    expect(await dispatch({ command: 'open-command-center', source: 'menu' })).toEqual({
      accepted: true,
    });
    expect(open).toHaveBeenCalledTimes(1);
  });
});
