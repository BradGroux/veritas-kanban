import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FilterBar, type FilterState } from '@/components/board/FilterBar';
import { BulkActionsBar } from '@/components/board/BulkActionsBar';
import { ArchiveSuggestionBanner } from '@/components/board/ArchiveSuggestionBanner';
import {
  createMockProject,
  createMockTask,
  createMockTaskType,
  renderWithProviders,
} from './test-utils';
import type { AgentConfig, AgentType, BoardSavedView } from '@veritas-kanban/shared';

const agents: AgentConfig[] = [
  {
    type: 'codex' as AgentType,
    name: 'Codex',
    command: 'codex',
    args: ['exec'],
    enabled: true,
    provider: 'codex-cli',
  },
];

const mocks = vi.hoisted(() => ({
  isMobile: false,
  archiveSprint: vi.fn(),
  bulkArchiveByIds: vi.fn(),
  bulkDemote: vi.fn(),
  bulkUpdate: vi.fn(),
  clearSelection: vi.fn(),
  deleteTask: vi.fn(),
  selectAll: vi.fn(),
  toast: vi.fn(),
  toggleGroup: vi.fn(),
  toggleSelecting: vi.fn(),
  useBulkActions: vi.fn(),
  useConfig: vi.fn(),
  useProjects: vi.fn(),
  useTaskTypes: vi.fn(),
}));

vi.mock('@mantine/hooks', async () => {
  const actual = await vi.importActual<typeof import('@mantine/hooks')>('@mantine/hooks');
  return {
    ...actual,
    useMediaQuery: (query: string) =>
      query === '(max-width: 639px)' ? mocks.isMobile : actual.useMediaQuery(query),
  };
});

vi.mock('@/hooks/useConfig', () => ({
  useConfig: mocks.useConfig,
}));

vi.mock('@/hooks/useProjects', () => ({
  useProjects: mocks.useProjects,
}));

vi.mock('@/hooks/useTaskTypes', async () => {
  const actual =
    await vi.importActual<typeof import('@/hooks/useTaskTypes')>('@/hooks/useTaskTypes');
  return {
    ...actual,
    useTaskTypes: mocks.useTaskTypes,
  };
});

vi.mock('@/hooks/useBulkActions', () => ({
  useBulkActions: mocks.useBulkActions,
}));

vi.mock('@/hooks/useTasks', () => ({
  useArchiveSuggestions: () => ({
    data: [{ sprint: 'Release Sprint', taskCount: 3 }],
    isLoading: false,
  }),
  useArchiveSprint: () => ({ mutateAsync: mocks.archiveSprint, isPending: false }),
  useBulkArchiveByIds: () => ({
    mutateAsync: mocks.bulkArchiveByIds,
  }),
  useBulkUpdate: () => ({
    mutateAsync: mocks.bulkUpdate,
  }),
  useDeleteTask: () => ({
    mutateAsync: mocks.deleteTask,
  }),
}));

vi.mock('@/hooks/useBacklog', () => ({
  useBacklogCount: () => ({ data: 4 }),
  useBulkDemote: () => ({
    mutateAsync: mocks.bulkDemote,
  }),
}));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

function defaultFilters(overrides: Partial<FilterState> = {}): FilterState {
  return {
    search: '',
    project: null,
    type: null,
    agent: null,
    ...overrides,
  };
}

function mockBulkSelection(ids: string[]) {
  const selectedIds = new Set(ids);
  mocks.useBulkActions.mockReturnValue({
    selectedIds,
    isSelecting: true,
    toggleSelecting: mocks.toggleSelecting,
    toggleSelect: vi.fn(),
    selectAll: mocks.selectAll,
    toggleGroup: mocks.toggleGroup,
    clearSelection: mocks.clearSelection,
    isSelected: (id: string) => selectedIds.has(id),
  });
}

function deferredDelete() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe('Board chrome Mantine migration', () => {
  beforeEach(() => {
    mocks.isMobile = false;
    Element.prototype.scrollIntoView = vi.fn();
    mocks.useProjects.mockReturnValue({
      data: [createMockProject({ id: 'veritas', label: 'Veritas' })],
      isLoading: false,
    });
    mocks.useTaskTypes.mockReturnValue({
      data: [createMockTaskType({ id: 'feature', label: 'Feature', icon: 'Code' })],
      isLoading: false,
    });
    mocks.useConfig.mockReturnValue({
      data: { agents },
      isLoading: false,
    });
    mocks.bulkArchiveByIds.mockResolvedValue({ archived: ['VK-1'], failed: [] });
    mocks.bulkDemote.mockResolvedValue({ demoted: ['VK-1'], failed: [] });
    mocks.bulkUpdate.mockResolvedValue({ updated: ['VK-1'], failed: [] });
    mocks.deleteTask.mockResolvedValue(undefined);
    mocks.archiveSprint.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders board filters through direct Mantine primitives', () => {
    const onFiltersChange = vi.fn();
    const { container } = renderWithProviders(
      <FilterBar
        tasks={[]}
        filters={defaultFilters({
          search: 'docs',
          project: 'veritas',
          type: 'feature',
          agent: 'codex',
        })}
        onFiltersChange={onFiltersChange}
      />
    );

    expect(screen.getByRole('search', { name: 'Filter tasks' })).toBeDefined();
    expect(screen.getByRole('textbox', { name: 'Search tasks' })).toBeDefined();
    expect(screen.getByRole('combobox', { name: 'Filter by project' })).toBeDefined();
    expect(screen.getByRole('combobox', { name: 'Filter by type' })).toBeDefined();
    expect(screen.getByRole('combobox', { name: 'Filter by agent' })).toBeDefined();
    expect(screen.getByRole('combobox', { name: 'Filter by owner' })).toBeDefined();
    expect(screen.getByText('4 active filters')).toBeDefined();
    expect(container.querySelector('.mantine-TextInput-root')).toBeDefined();
    expect(container.querySelectorAll('.mantine-Select-root').length).toBe(4);
    expect(container.querySelector('.mantine-Badge-root')).toBeDefined();
    expect(container.querySelector('.mantine-ActionIcon-root')).toBeDefined();
    expect(container.querySelector('.mantine-Button-root')).toBeDefined();
    expect(container.querySelector('[data-slot="input"]')).toBeNull();
    expect(container.querySelector('[data-slot="select-trigger"]')).toBeNull();
    expect(container.querySelector('[data-slot="badge"]')).toBeNull();
    expect(container.querySelector('[data-slot="button"]')).toBeNull();

    fireEvent.change(screen.getByRole('textbox', { name: 'Search tasks' }), {
      target: { value: 'release' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));

    expect(onFiltersChange).toHaveBeenCalledWith(
      expect.objectContaining({
        search: 'release',
        project: 'veritas',
        type: 'feature',
        agent: 'codex',
      })
    );
    expect(onFiltersChange).toHaveBeenCalledWith({
      search: '',
      project: null,
      type: null,
      agent: null,
    });
  });

  it('discloses mobile filters, applies changes, and restores focus on dismissal', async () => {
    mocks.isMobile = true;
    const user = userEvent.setup();
    const onFiltersChange = vi.fn();
    renderWithProviders(
      <FilterBar
        tasks={[]}
        filters={defaultFilters({ project: 'veritas' })}
        onFiltersChange={onFiltersChange}
        onSaveSavedView={vi.fn()}
      />
    );
    expect(screen.getByRole('textbox', { name: 'Search tasks' })).toBeDefined();
    expect(screen.getByText('1 active filter')).toBeDefined();
    expect(screen.queryByRole('combobox', { name: 'Filter by project' })).toBeNull();
    const opener = screen.getByRole('button', { name: 'Filters and views' });
    opener.focus();
    await user.keyboard('{Enter}');
    expect(opener.getAttribute('aria-expanded')).toBe('true');
    const project = screen.getByRole('combobox', { name: 'Filter by project' });
    expect(screen.getByRole('combobox', { name: 'Saved board view' })).toBeDefined();
    await user.click(project);
    await user.click(screen.getByRole('option', { name: 'All Projects' }));
    expect(onFiltersChange).toHaveBeenCalledWith(defaultFilters());
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(document.activeElement).toBe(opener);
    expect(screen.queryByRole('region', { name: 'More task filters' })).toBeNull();
    await user.keyboard('{Enter}');
    screen.getByRole('combobox', { name: 'Filter by type' }).focus();
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(opener);
    expect(opener.getAttribute('aria-expanded')).toBe('false');
    await user.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(onFiltersChange).toHaveBeenLastCalledWith(defaultFilters());
  });

  it('manages saved board views through Mantine primitives', () => {
    const savedView: BoardSavedView = {
      id: 'view-review',
      name: 'Review Queue',
      filters: defaultFilters({ search: 'review' }),
      createdAt: '2026-06-03T12:00:00.000Z',
      updatedAt: '2026-06-03T12:00:00.000Z',
    };
    const onApplySavedView = vi.fn();
    const onSaveSavedView = vi.fn();
    const onUpdateSavedView = vi.fn();
    const onRenameSavedView = vi.fn();
    const onDeleteSavedView = vi.fn();
    const onSetDefaultSavedView = vi.fn();

    const { baseElement } = renderWithProviders(
      <FilterBar
        tasks={[]}
        filters={defaultFilters({ search: 'review', project: 'veritas' })}
        onFiltersChange={vi.fn()}
        savedViews={[savedView]}
        selectedSavedViewId={savedView.id}
        hasUnsavedSavedViewChanges
        onApplySavedView={onApplySavedView}
        onSaveSavedView={onSaveSavedView}
        onUpdateSavedView={onUpdateSavedView}
        onRenameSavedView={onRenameSavedView}
        onDeleteSavedView={onDeleteSavedView}
        onSetDefaultSavedView={onSetDefaultSavedView}
      />
    );

    expect(screen.getByRole('combobox', { name: 'Saved board view' })).toBeDefined();
    expect(screen.getByText('Modified')).toBeDefined();
    expect(baseElement.querySelectorAll('.mantine-Select-root').length).toBe(5);

    fireEvent.click(screen.getByRole('button', { name: 'Update saved view' }));
    fireEvent.click(screen.getByRole('button', { name: 'Set saved view as default' }));

    expect(onUpdateSavedView).toHaveBeenCalledWith('view-review');
    expect(onSetDefaultSavedView).toHaveBeenCalledWith('view-review');

    fireEvent.click(screen.getByRole('button', { name: 'Rename saved view' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'View name' }), {
      target: { value: 'Review Focus' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    expect(onRenameSavedView).toHaveBeenCalledWith('view-review', 'Review Focus');

    fireEvent.click(screen.getByRole('button', { name: 'Delete saved view' }));
    expect(screen.getByText('Delete saved view?')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(onDeleteSavedView).toHaveBeenCalledWith('view-review');

    fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'View name' }), {
      target: { value: 'Project Bugs' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSaveSavedView).toHaveBeenCalledWith('Project Bugs');
    expect(onApplySavedView).not.toHaveBeenCalled();
  });

  it('applies a saved board view from the saved view selector', async () => {
    const user = userEvent.setup();
    const savedView: BoardSavedView = {
      id: 'view-review',
      name: 'Review Queue',
      filters: defaultFilters({ search: 'review' }),
      createdAt: '2026-06-03T12:00:00.000Z',
      updatedAt: '2026-06-03T12:00:00.000Z',
    };
    const onApplySavedView = vi.fn();

    renderWithProviders(
      <FilterBar
        tasks={[]}
        filters={defaultFilters()}
        onFiltersChange={vi.fn()}
        savedViews={[savedView]}
        onSaveSavedView={vi.fn()}
        onApplySavedView={onApplySavedView}
      />
    );

    await user.click(screen.getByRole('combobox', { name: 'Saved board view' }));
    await user.click(screen.getByRole('option', { name: 'Review Queue' }));

    expect(onApplySavedView).toHaveBeenCalledWith('view-review');
  });

  it.each(['Save view', 'Rename saved view', 'Delete saved view'])(
    'uses shared geometry and restores the %s opener on Escape',
    async (label) => {
      const user = userEvent.setup();
      const save = vi.fn();
      const rename = vi.fn();
      const remove = vi.fn();
      renderWithProviders(
        <FilterBar
          tasks={[]}
          filters={defaultFilters()}
          onFiltersChange={vi.fn()}
          savedViews={[
            {
              id: 'view-long',
              name: 'LongView'.repeat(10),
              filters: defaultFilters(),
              createdAt: '2026-06-03T12:00:00.000Z',
              updatedAt: '2026-06-03T12:00:00.000Z',
            },
          ]}
          selectedSavedViewId="view-long"
          onSaveSavedView={save}
          onRenameSavedView={rename}
          onDeleteSavedView={remove}
        />
      );
      const opener = screen.getByRole('button', { name: label });
      vi.spyOn(opener, 'getClientRects').mockReturnValue([
        new DOMRect(0, 0, 100, 32),
      ] as unknown as DOMRectList);
      await user.click(opener);
      const dialog = screen.getByRole('dialog');
      const destructive = label === 'Delete saved view';
      expect(dialog.closest('[data-overlay-variant]')?.getAttribute('data-overlay-variant')).toBe(
        destructive ? 'confirm' : 'form'
      );
      const footer = dialog.querySelector('.vk-overlay-footer');
      expect(footer).not.toBeNull();
      expect(dialog.querySelector('.vk-overlay-scroll')?.contains(footer)).toBe(false);
      const initial = destructive
        ? within(dialog).getByRole('button', { name: 'Cancel' })
        : within(dialog).getByRole('textbox', { name: 'View name' });
      expect(initial.hasAttribute('data-autofocus')).toBe(true);
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(opener));
      expect(save).not.toHaveBeenCalled();
      expect(rename).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
    }
  );

  it('keeps sprint archive cancellation safe and submits only the confirmed sprint', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ArchiveSuggestionBanner />);
    const opener = screen.getByRole('button', { name: 'Archive Sprint' });
    await user.click(opener);
    let dialog = screen.getByRole('dialog', { name: 'Archive sprint "Release Sprint"?' });
    expect(dialog.closest('[data-overlay-variant]')?.getAttribute('data-overlay-variant')).toBe(
      'confirm'
    );
    expect(dialog.querySelector('.vk-overlay-footer')).not.toBeNull();
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(cancel.hasAttribute('data-autofocus')).toBe(true);
    await user.click(cancel);
    expect(mocks.archiveSprint).not.toHaveBeenCalled();
    await user.click(opener);
    dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Archive Sprint' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.archiveSprint).toHaveBeenCalledExactlyOnceWith('Release Sprint');
  });

  it('disables bulk actions when no matching task has a board column', () => {
    mockBulkSelection(['VK-1']);
    renderWithProviders(
      <BulkActionsBar tasks={[createMockTask({ id: 'VK-1', status: 'removed-column' })]} />
    );
    expect(screen.getByText('0 selected · 1 hidden and excluded')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Select all tasks' }).hasAttribute('disabled')).toBe(
      true
    );
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'To Backlog' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('excludes hidden selections from move, backlog and archive actions', async () => {
    const user = userEvent.setup();
    mockBulkSelection(['hidden', 'VK-1']);
    renderWithProviders(
      <BulkActionsBar tasks={[createMockTask({ id: 'VK-1', status: 'todo' })]} />
    );
    expect(screen.getByText('1 selected · 1 hidden and excluded')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Deselect all tasks' })).toBeDefined();

    await user.click(screen.getByRole('combobox', { name: 'Move selected tasks to status' }));
    await user.click(await screen.findByRole('option', { name: 'Blocked' }));
    await user.click(screen.getByRole('button', { name: 'Move' }));
    expect(mocks.bulkUpdate).toHaveBeenCalledExactlyOnceWith({ ids: ['VK-1'], status: 'blocked' });
    await user.click(screen.getByRole('button', { name: 'To Backlog' }));
    expect(mocks.bulkDemote).toHaveBeenCalledExactlyOnceWith(['VK-1']);
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    expect(mocks.bulkArchiveByIds).toHaveBeenCalledExactlyOnceWith(['VK-1']);
  });

  it('dismisses a stale delete confirmation when the same count covers different tasks', async () => {
    const first = createMockTask({ id: 'VK-1', status: 'todo' });
    const second = createMockTask({ id: 'VK-2', status: 'done' });
    mockBulkSelection([first.id, second.id]);
    const { rerender } = renderWithProviders(<BulkActionsBar tasks={[first]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('dialog', { name: 'Delete 1 task?' })).toBeDefined();
    rerender(<BulkActionsBar tasks={[second]} />);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    rerender(<BulkActionsBar tasks={[first]} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.deleteTask).not.toHaveBeenCalled();
  });

  it('retains the submitted confirmation when the board refreshes during bulk deletion', async () => {
    const first = createMockTask({ id: 'VK-1', status: 'todo' });
    const second = createMockTask({ id: 'VK-2', status: 'done' });
    const firstDelete = deferredDelete();
    const slowDelete = deferredDelete();
    mockBulkSelection([first.id, second.id, 'hidden']);
    mocks.deleteTask
      .mockReturnValueOnce(firstDelete.promise)
      .mockReturnValueOnce(slowDelete.promise);
    const { rerender } = renderWithProviders(<BulkActionsBar tasks={[first, second]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete 2 tasks?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(mocks.deleteTask.mock.calls).toEqual([[first.id], [second.id]]);

    await act(async () => firstDelete.resolve());
    rerender(<BulkActionsBar tasks={[second]} />);
    const pendingDialog = screen.getByRole('dialog', { name: 'Delete 2 tasks?' });
    expect(within(pendingDialog).getByRole('button', { name: 'Deleting...' })).toHaveProperty(
      'disabled',
      true
    );
    expect(within(pendingDialog).getByRole('button', { name: 'Cancel' })).toHaveProperty(
      'disabled',
      true
    );
    expect(within(pendingDialog).queryByRole('button', { name: 'Close dialog' })).toBeNull();
    fireEvent.keyDown(pendingDialog, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Delete 2 tasks?' })).toBeDefined();

    await act(async () => slowDelete.resolve());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.clearSelection).toHaveBeenCalledOnce();
  });

  it('keeps bulk deletion pending after an early rejection and reports the settled result', async () => {
    const first = createMockTask({ id: 'VK-1', status: 'todo' });
    const second = createMockTask({ id: 'VK-2', status: 'done' });
    const slowDelete = deferredDelete();
    mockBulkSelection([first.id, second.id]);
    mocks.deleteTask
      .mockRejectedValueOnce(new Error('Synthetic delete failure'))
      .mockReturnValueOnce(slowDelete.promise);
    const user = userEvent.setup();
    renderWithProviders(<BulkActionsBar tasks={[first, second]} />);

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete 2 tasks?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(within(dialog).getByRole('button', { name: 'Deleting...' })).toBeDefined();
    expect(mocks.toast).not.toHaveBeenCalled();

    await act(async () => slowDelete.resolve());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.clearSelection).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({
      title: 'Delete incomplete',
      description: 'Deleted 1 of 2 selected tasks. 1 could not be deleted.',
      variant: 'destructive',
    });
  });

  it('renders bulk selection actions and only deletes after confirmation', async () => {
    mockBulkSelection(['VK-1', 'hidden']);

    const tasks = [
      createMockTask({ id: 'VK-1', status: 'todo', title: 'Selected todo' }),
      createMockTask({ id: 'VK-2', status: 'done', title: 'Completed task' }),
    ];

    const { baseElement, container } = renderWithProviders(<BulkActionsBar tasks={tasks} />);

    expect(screen.getByRole('toolbar', { name: 'Bulk actions' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Exit selection mode' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Select all tasks' })).toBeDefined();
    expect(screen.getByRole('combobox', { name: 'Move selected tasks to status' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'To Backlog' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDefined();
    expect(container.querySelectorAll('.mantine-Button-root').length).toBeGreaterThanOrEqual(5);
    expect(container.querySelector('.mantine-ActionIcon-root')).toBeDefined();
    expect(container.querySelector('.mantine-Select-root')).toBeDefined();
    expect(baseElement.querySelector('[data-slot="button"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="select-trigger"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="alert-dialog-content"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Select all tasks' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select all To Do tasks (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(mocks.selectAll).toHaveBeenCalledWith(['VK-1', 'VK-2']);
    expect(mocks.toggleGroup).toHaveBeenCalledWith(['VK-1']);
    expect(screen.getByText('Delete 1 task?')).toBeDefined();
    expect(baseElement.querySelector('.mantine-Modal-root')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByText('Delete 1 task?')).toBeNull();
    expect(mocks.deleteTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete 1 task?' });
    expect(dialog.closest('[data-overlay-variant]')?.getAttribute('data-overlay-variant')).toBe(
      'confirm'
    );
    expect(
      within(dialog).getByRole('button', { name: 'Cancel' }).hasAttribute('data-autofocus')
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mocks.deleteTask).toHaveBeenCalledExactlyOnceWith('VK-1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
