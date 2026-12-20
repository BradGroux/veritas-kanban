import { preferences, encodePreferences, decodePreferences } from '@/components/settings/transfer';
import { DEFAULT_FEATURE_SETTINGS } from '@veritas-kanban/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { SETTINGS_NAVIGATION_GROUPS, SettingsDialog } from '@/components/settings/SettingsDialog';
import { renderWithProviders } from './test-utils';

const mocks = vi.hoisted(() => ({
  debouncedUpdate: vi.fn(),
  importSettings: vi.fn(),
  retrySave: vi.fn(),
  saveError: null as Error | null,
  hasPermission: vi.fn(),
  toast: vi.fn(),
  productMode: { selectedMode: 'advanced' as string },
  showSidebar: true,
}));

vi.mock('@mantine/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mantine/hooks')>()),
  useElementSize: () => ({ ref: () => {}, width: mocks.showSidebar ? 960 : 480 }),
}));

vi.mock('@/lib/feature-settings-writes', () => ({
  getFeatureSettingsWrites: () => ({ transfer: mocks.importSettings }),
  resetFeatureSettingsWrites: vi.fn(),
}));
vi.mock('@/hooks/useFeatureSettings', () => ({
  useFeatureSettings: () => ({
    settings: {
      general: { humanDisplayName: 'Human' },
      board: {},
      tasks: {},
      agents: {},
      telemetry: {},
      notifications: {},
      markdown: {},
      docFreshness: {},
      archive: {},
      sharedResources: {},
      productMode: mocks.productMode,
    },
  }),
  useUpdateFeatureSettings: () => ({ mutateAsync: mocks.importSettings }),
  useDebouncedFeatureUpdate: () => ({
    debouncedUpdate: mocks.debouncedUpdate,
    error: mocks.saveError,
    retry: mocks.retrySave,
  }),
}));

vi.mock('@/hooks/useIdentity', () => ({
  useIdentity: () => ({ hasPermission: mocks.hasPermission }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('@/components/settings/tabs/GeneralTab', () => ({
  GeneralTab: () => (
    <div>
      General settings loaded
      <section id="general-appearance">
        <input aria-label="Fixture theme" />
      </section>
      <section id="general-default-agent">
        <button>Fixture default agent</button>
      </section>
    </div>
  ),
}));

vi.mock('@/components/settings/tabs/BoardTab', () => ({
  BoardTab: () => <div>Board settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/TasksTab', () => ({
  TasksTab: () => <div>Tasks settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/AgentsTab', () => ({
  AgentsTab: () => <div>Agents settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/DataTab', () => ({
  DataTab: () => <div>Data settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/NotificationsTab', () => ({
  NotificationsTab: () => <div>Notifications settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/ManageTab', () => ({
  ManageTab: () => <div>Manage settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/SecurityTab', () => ({
  SecurityTab: () => <div>Security settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/DelegationTab', () => ({
  DelegationTab: () => <div>Delegation settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/ToolPoliciesTab', () => ({
  ToolPoliciesTab: () => <div>Tool policies settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/EnforcementTab', () => ({
  EnforcementTab: () => <div>Enforcement settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/ReflectionTab', () => ({
  ReflectionTab: () => <div>Reflection settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/SharedResourcesTab', () => ({
  SharedResourcesTab: () => <div>Shared resources settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/DocFreshnessTab', () => ({
  DocFreshnessTab: () => <div>Doc freshness settings loaded</div>,
}));

vi.mock('@/components/settings/tabs/MultiUserTab', () => ({
  MultiUserTab: () => <div>Multi-user settings loaded</div>,
}));

describe('SettingsDialog Mantine shell', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    mocks.saveError = null;
    mocks.hasPermission.mockReturnValue(true);
    mocks.productMode.selectedMode = 'advanced';
    mocks.showSidebar = true;
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('announces import completion only after persistence and reports failed saves', async () => {
    let resolveSave: () => void = () => {
      throw new Error('Save was not started');
    };
    mocks.importSettings.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        })
    );
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);
    const file = {
      text: async () => {
        const data = preferences(DEFAULT_FEATURE_SETTINGS);
        data.tasks.autoSaveDelayMs = 1300;
        return encodePreferences(data);
      },
    };
    fireEvent.change(screen.getByLabelText('Import settings file'), { target: { files: [file] } });
    const confirm = await screen.findByRole('button', { name: 'Confirm import' });
    expect(mocks.importSettings).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.importSettings).toHaveBeenCalledTimes(1));
    expect(mocks.toast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Import complete' })
    );
    resolveSave();
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Import complete' })
      )
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Confirm import' })).toBeNull()
    );
    mocks.toast.mockClear();
    mocks.importSettings.mockRejectedValueOnce(new Error('Save unavailable'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fireEvent.change(screen.getByLabelText('Import settings file'), { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm import' }));
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Import failed', description: 'Save unavailable' })
      )
    );
    expect(mocks.toast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Import complete' })
    );
  });

  it('round trips typed preferences without sensitive fields and rejects unknown keys', () => {
    const current = structuredClone(DEFAULT_FEATURE_SETTINGS);
    current.notifications.webhookUrl = 'https://invalid.example/private';
    current.general.humanDisplayName = 'private';
    const encoded = encodePreferences(preferences(current));
    expect(encoded).not.toContain('private');
    expect(decodePreferences(encoded)).toEqual(preferences(current));
    const bad = JSON.parse(encoded);
    bad.settings.board.savedViews = [];
    expect(() => decodePreferences(JSON.stringify(bad))).toThrow();
    expect(() => decodePreferences(encoded.replace('"version": 1', '"version": 2'))).toThrow();
  });
  it('blocks a read-only import before parsing the file', async () => {
    mocks.hasPermission.mockImplementation((p: string) => p !== 'settings:write');
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);
    const file = { text: vi.fn() };
    fireEvent.change(screen.getByLabelText('Import settings file'), { target: { files: [file] } });
    expect(file.text).not.toHaveBeenCalled();
    expect(mocks.importSettings).not.toHaveBeenCalled();
  });
  it('renders shared Settings as a modeless native surface', () => {
    renderWithProviders(<SettingsDialog open presentation="window" onOpenChange={vi.fn()} />);
    expect(screen.getByRole('main', { name: 'Settings' })).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Search settings' })).toBeDefined();
  });

  it('finds an existing appearance control and focuses it through keyboard selection', async () => {
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);
    const input = screen.getByRole('combobox', { name: 'Search settings' });
    input.focus();
    fireEvent.change(input, { target: { value: 'theme' } });
    expect(screen.getByRole('option', { name: /Theme and appearance/ })).toBeDefined();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText('Fixture theme'))
    );
    expect(window.location.hash).toBe('#settings/general/general-appearance');
  });

  it('keeps focus in search for empty results and filters permission-restricted controls', () => {
    mocks.hasPermission.mockImplementation((permission) => permission !== 'admin:manage');
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);
    const input = screen.getByRole('combobox', { name: 'Search settings' });
    input.focus();
    fireEvent.change(input, { target: { value: 'token' } });
    expect(screen.queryByRole('option', { name: /API tokens/ })).toBeNull();
    expect(screen.getByText(/No matching settings/)).toBeDefined();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(document.activeElement).toBe(input);
  });

  it('identifies optional controls under the Board Only focus preset', () => {
    mocks.productMode.selectedMode = 'board-only';
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Search settings' }), {
      target: { value: 'default agent' },
    });
    expect(
      screen.getByRole('option', { name: /Default agent.*Optional in Board Only/ })
    ).toBeDefined();
  });

  it('opens a control from a support target after its lazy section mounts', async () => {
    renderWithProviders(
      <SettingsDialog
        open
        onOpenChange={vi.fn()}
        defaultTab="general"
        defaultControl="general-appearance"
      />
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText('Fixture theme'))
    );
  });

  it('renders the settings shell with direct Mantine controls', async () => {
    const { baseElement } = renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);

    expect(await screen.findByText('General settings loaded')).toBeDefined();
    expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByLabelText('Select settings section')).toBeNull();
    expect(baseElement.querySelector('.mantine-Button-root')).toBeDefined();
    expect(baseElement.querySelector('[data-settings-content-scroll]')).not.toBeNull();

    const closeButton = screen.getByRole('button', { name: 'Close settings' });
    const modalHeader = closeButton.closest('.mantine-Modal-header');
    expect(modalHeader?.className).toContain('settings-dialog-header');
    expect(modalHeader?.textContent).toContain('Settings');
    expect(screen.getAllByText('Settings')).toHaveLength(1);
  });

  it('groups every destination exactly once and separates destructive actions', async () => {
    const { baseElement } = renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);

    await screen.findByText('General settings loaded');
    const tabIds = SETTINGS_NAVIGATION_GROUPS.flatMap((group) => group.tabs.map((tab) => tab.id));
    expect(tabIds).toHaveLength(20);
    expect(new Set(tabIds).size).toBe(20);
    expect(baseElement.querySelectorAll('[data-settings-nav-group]')).toHaveLength(5);
    expect(baseElement.querySelector('[data-settings-actions="routine"]')).not.toBeNull();
    expect(baseElement.querySelector('[data-settings-actions="danger"]')).not.toBeNull();
  });

  it('keeps grouped destinations visible without Advanced labels in Board Only mode', async () => {
    mocks.productMode.selectedMode = 'board-only';
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);

    await screen.findByText('General settings loaded');
    expect(screen.getByText('Board Only')).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Board' })).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Agents' })).toBeDefined();
    expect(screen.queryAllByText(/advanced/i)).toHaveLength(0);
  });

  it.each(['board-only', 'advanced'])('maps all twenty settings in %s', async (mode) => {
    mocks.productMode.selectedMode = mode;
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);
    await screen.findByText('General settings loaded');
    const groups = SETTINGS_NAVIGATION_GROUPS.map((g) => [g.label, g.tabs.map((t) => t.id)]);
    expect(groups).toEqual([
      ['Workspace', ['general', 'board', 'tasks', 'notifications']],
      [
        'People and access',
        ['multi-user', 'security', 'workspace-capabilities', 'shared-resources'],
      ],
      [
        'Agents and automation',
        ['agents', 'delegation', 'scheduler', 'queue-monitors', 'reflections', 'trackers'],
      ],
      ['Rules and quality', ['tool-policies', 'enforcement', 'doc-freshness']],
      ['Storage and recovery', ['data', 'maintenance', 'manage']],
    ]);
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(20);
    expect(tabs.filter((t) => t.dataset.optional).map((t) => t.id)).toEqual(
      mode === 'board-only'
        ? [
            'tab-agents',
            'tab-delegation',
            'tab-scheduler',
            'tab-queue-monitors',
            'tab-reflections',
            'tab-tool-policies',
            'tab-enforcement',
          ]
        : []
    );
  });
  it('drops the previous panel, pending confirmation and sensitive settings on role change', async () => {
    const view = renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Agents' }));
    await screen.findByText('Agents settings loaded');
    const reset = screen.getByRole('button', { name: /Reset preferences/ });
    fireEvent.click(reset);
    mocks.hasPermission.mockImplementation((p: string) =>
      ['settings:read', 'workspace:read'].includes(p)
    );
    view.rerender(<SettingsDialog open onOpenChange={vi.fn()} />);
    await screen.findByText(/Access changed/);
    expect(screen.queryByText('Agents settings loaded')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Agents' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Board' }));
    const board = await screen.findByText('Board settings loaded');
    expect(board.closest('fieldset')?.disabled).toBe(true);
    const search = screen.getByRole('combobox', { name: 'Search settings' });
    for (const value of ['default agent', 'api tokens']) {
      fireEvent.change(search, { target: { value } });
      expect(screen.queryByRole('option')).toBeNull();
    }
    expect(mocks.debouncedUpdate).not.toHaveBeenCalled();
  });
  it('skips permission-disabled destinations during keyboard navigation', async () => {
    mocks.hasPermission.mockImplementation((permission: string) => permission !== 'agent:read');
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} defaultTab="agents" />);

    const generalTab = screen.getByRole('tab', { name: 'General' });
    expect(screen.getByRole('tab', { name: 'Agents' }).hasAttribute('disabled')).toBe(true);
    fireEvent.keyDown(generalTab, { key: 'ArrowDown' });
    expect(await screen.findByText('Board settings loaded')).toBeDefined();
  });

  it('switches tab content through the Mantine sidebar buttons', async () => {
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Board' }));

    expect(await screen.findByText('Board settings loaded')).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Board' }).getAttribute('aria-selected')).toBe('true');
  });

  it('exposes transfer and reset confirmation through compact actions', async () => {
    mocks.showSidebar = false;
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);
    await screen.findByText('General settings loaded');
    fireEvent.click(screen.getByRole('button', { name: 'Settings actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Export Settings' })).toBeDefined();
    expect(within(menu).getByRole('menuitem', { name: 'Import Settings' })).toBeDefined();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Reset preferences' }));
    expect(await screen.findByRole('dialog', { name: 'Reset shared preferences?' })).toBeDefined();
    expect(mocks.debouncedUpdate).not.toHaveBeenCalled();
  });

  it('keeps failed saves visible with an explicit retry action', async () => {
    mocks.saveError = new Error('Offline');
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByText('Changes not saved.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /^Retry$/ }));
    expect(mocks.retrySave).toHaveBeenCalledOnce();
  });

  it('keeps compact section navigation in the mobile header flow', async () => {
    mocks.showSidebar = false;
    renderWithProviders(<SettingsDialog open onOpenChange={vi.fn()} />);

    const selector = screen.getByRole('combobox', { name: 'Select settings section' });
    const mobileHeader = selector.closest('[data-settings-mobile-header]');

    expect(mobileHeader).not.toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(mobileHeader?.className).not.toContain('absolute');
    expect(selector.closest('.mantine-Select-root')?.className).toContain('w-full');

    fireEvent.click(selector);
    fireEvent.click(await screen.findByRole('option', { name: 'Board' }));

    expect(await screen.findByText('Board settings loaded')).toBeDefined();
    expect(screen.getByRole('tabpanel', { name: 'Board' }).className).toContain(
      'focus-visible:outline-2'
    );
  });
});
