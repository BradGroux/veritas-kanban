import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { TaskDetailPanel } from '@/components/task/TaskDetailPanel';
import { MarkdownEditor } from '@/components/ui/MarkdownEditor';
import { renderWithProviders, createMockTask } from './test-utils';

const mocks = vi.hoisted(() => ({
  archiveTask: vi.fn(),
  deleteTask: vi.fn(),
  updateField: vi.fn(),
  updateProgress: vi.fn(),
  onOpenChange: vi.fn(),
  taskFeatureSettings: {
    enableAttachments: true,
    enableComments: false,
    enableDependencies: false,
    enableTimeTracking: false,
  },
  progressContent: { value: '## Learnings\n- Mantine task detail renders' },
}));

vi.mock('@/hooks/useDebouncedSave', () => ({
  useDebouncedSave: (task: unknown) => ({
    localTask: task,
    updateField: mocks.updateField,
    isDirty: false,
  }),
}));

vi.mock('@/hooks/useWebSocket', () => ({
  useWebSocket: () => ({
    isConnected: false,
    connectionState: 'disconnected',
    reconnectAttempt: 0,
    send: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    lastMessage: null,
  }),
}));

vi.mock('@/hooks/useTaskTypes', () => ({
  useTaskTypes: () => ({
    data: [
      { id: 'feature', label: 'Feature', icon: 'Code' },
      { id: 'code', label: 'Code', icon: 'Code' },
    ],
  }),
  getTypeIcon: () => undefined,
}));

vi.mock('@/hooks/useFeatureSettings', () => ({
  useFeatureSettings: () => ({
    settings: {
      tasks: {
        ...mocks.taskFeatureSettings,
      },
      agents: {
        enablePreview: true,
      },
      markdown: {
        enableMarkdown: false,
      },
    },
  }),
}));

vi.mock('@/hooks/useProjects', () => ({
  useProjects: () => ({
    data: [{ id: 'proj-1', label: 'Veritas' }],
  }),
}));

vi.mock('@/hooks/useSprints', () => ({
  useSprints: () => ({
    data: [{ id: 'sprint-1', label: 'Sprint 1' }],
  }),
}));

vi.mock('@/hooks/useConfig', () => ({
  useConfig: () => ({
    data: {
      agents: [{ type: 'codex', name: 'Codex', enabled: true }],
    },
  }),
}));

vi.mock('@/hooks/useWorkProducts', () => ({
  useTaskWorkProducts: () => ({ data: [], isLoading: false }),
  useWorkProductVersions: () => ({ data: [], isLoading: false }),
}));

vi.mock('@/hooks/useTasks', () => ({
  useBoardTasks: () => ({ data: [], isError: false }),
  useUpdateVerificationStep: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAddObservation: () => ({ mutateAsync: vi.fn() }),
  useDeleteObservation: () => ({ mutateAsync: vi.fn() }),
  useDeleteTask: () => ({ mutateAsync: mocks.deleteTask }),
  useArchiveTask: () => ({ mutateAsync: mocks.archiveTask }),
}));

vi.mock('@/hooks/useTaskProgress', () => ({
  useTaskProgress: () => ({
    data: mocks.progressContent.value,
    isLoading: false,
  }),
  useUpdateProgress: () => ({ mutateAsync: mocks.updateProgress, isPending: false }),
}));

vi.mock('@/components/task/GitSection', () => ({
  GitSection: () => <div>Git section</div>,
}));

vi.mock('@/components/task/AgentPanel', () => ({
  AgentPanel: () => <div>Agent panel</div>,
}));

vi.mock('@/components/task/AgentRunTimelinePanel', () => ({
  AgentRunTimelinePanel: ({
    initialAttemptId,
    initialEventId,
  }: {
    initialAttemptId?: string | null;
    initialEventId?: string | null;
  }) => (
    <div>
      Run timeline panel
      <span>Attempt target: {initialAttemptId ?? 'none'}</span>
      <span>Event target: {initialEventId ?? 'none'}</span>
    </div>
  ),
}));

vi.mock('@/components/task/DiffViewer', () => ({
  DiffViewer: () => <div>Diff viewer</div>,
}));

vi.mock('@/components/task/ReviewPanel', () => ({
  ReviewPanel: () => <div>Review panel</div>,
}));

vi.mock('@/components/task/PreviewPanel', () => ({
  PreviewPanel: () => null,
}));

vi.mock('@/components/task/AttachmentsSection', () => ({
  AttachmentsSection: () => <div>Attachments section</div>,
}));

vi.mock('@/components/task/DependenciesSection', () => ({
  DependenciesSection: () => <div>Dependencies section</div>,
}));

vi.mock('@/components/task/ObservationsSection', () => ({
  ObservationsSection: () => <div>Observations section</div>,
}));

vi.mock('@/components/chat/ChatPanel', () => ({
  ChatPanel: () => null,
}));

vi.mock('@/components/task/ApplyTemplateDialog', () => ({
  ApplyTemplateDialog: () => null,
}));

vi.mock('@/components/task/TaskMetricsPanel', () => ({
  TaskMetricsPanel: () => <div>Metrics panel</div>,
}));

vi.mock('@/components/task/WorkflowSection', () => ({
  WorkflowSection: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="Run Workflow" /> : null,
}));

vi.mock('@/components/task/RunWorkflowPanel', () => ({
  RunWorkflowPanel: ({ onOpenWorkflow }: { onOpenWorkflow: () => void }) => (
    <button type="button" onClick={onOpenWorkflow}>
      Choose workflow
    </button>
  ),
}));

vi.mock('@/components/task/RunAccessSection', () => ({
  RunAccessSection: () => <div>Run access section</div>,
}));

vi.mock('@/components/evidence/EvidenceTimelinePanel', () => ({
  EvidenceTimelinePanel: () => (
    <div data-testid="long-evidence-content">
      Long evidence timeline content remains inside the task detail scroll region
    </div>
  ),
}));

vi.mock('@/components/task/SubtasksSection', () => ({
  SubtasksSection: () => <div>Subtasks section</div>,
}));

vi.mock('@/components/task/VerificationSection', () => ({
  VerificationSection: () => <div>Verification section</div>,
}));

vi.mock('@/components/task/DeliverablesSection', () => ({
  DeliverablesSection: () => <div>Deliverables section</div>,
}));

function renderTaskDetail() {
  const task = createMockTask({
    id: 'task-1',
    title: 'Ship Mantine task detail',
    description: 'Task detail migration',
    priority: 'high',
    project: 'proj-1',
    sprint: 'sprint-1',
    agent: 'codex',
  });

  return renderWithProviders(
    <TaskDetailPanel task={task} open onOpenChange={mocks.onOpenChange} />
  );
}

describe('task detail Mantine migration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    mocks.archiveTask.mockResolvedValue(undefined);
    mocks.deleteTask.mockResolvedValue(undefined);
    mocks.updateProgress.mockResolvedValue(undefined);
    Object.assign(mocks.taskFeatureSettings, {
      enableAttachments: true,
      enableComments: false,
      enableDependencies: false,
      enableTimeTracking: false,
    });
    mocks.progressContent.value = '## Learnings\n- Mantine task detail renders';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
  });

  it('renders the task detail shell and metadata controls through direct Mantine primitives', () => {
    const { baseElement, container } = renderTaskDetail();

    expect((screen.getByLabelText('Task title') as HTMLInputElement).value).toBe(
      'Ship Mantine task detail'
    );
    expect(screen.getByRole('button', { name: 'More' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Plan' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Details' })).toBeDefined();
    expect(screen.queryByRole('tab', { name: 'Git' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Timeline' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Chat' })).toBeDefined();
    expect(container.querySelector('.mantine-Drawer-content')).toBeDefined();
    expect(container.querySelector('.mantine-Drawer-overlay')?.className).toContain(
      'veritas-overlay'
    );
    expect(screen.getByTestId('task-detail-panel').className).toContain('veritas-overlay-surface');
    expect(screen.getByTestId('task-detail-panel').className).toContain('min-h-0');
    expect(screen.getByTestId('task-workspace-mode-navigation').className).toContain(
      'vk-task-workspace-navigation'
    );
    expect(screen.getByRole('button', { name: 'History' })).toBeDefined();
    const scrollRegion = screen.getByTestId('task-detail-scroll-region');
    expect(scrollRegion.className).toContain('min-h-0');
    expect(scrollRegion.className).toContain('overflow-y-scroll');
    expect(scrollRegion.className).toContain('overscroll-contain');
    expect(scrollRegion.getAttribute('tabindex')).toBe('0');
    expect(scrollRegion.contains(screen.getByLabelText('Task title'))).toBe(false);
    const taskDescription = within(scrollRegion).getByLabelText('Task description');
    expect(taskDescription.className).toContain('min-h-[180px]');
    expect(taskDescription.className).toContain('resize-y');
    expect((taskDescription as HTMLTextAreaElement).style.resize).toBe('vertical');
    expect(container.querySelector('.mantine-Tabs-root')).toBeDefined();
    expect(container.querySelector('.mantine-TextInput-root')).toBeDefined();
    expect(container.querySelectorAll('.mantine-Select-root').length).toBeGreaterThanOrEqual(5);
    expect(container.querySelectorAll('.mantine-Button-root').length).toBeGreaterThanOrEqual(4);
    expect(container.querySelector('.mantine-ActionIcon-root')).toBeDefined();
    expect(baseElement.querySelector('[data-slot="sheet-content"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="tabs-trigger"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="select-trigger"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="button"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="input"]')).toBeNull();
  });

  it('keeps Details and Evidence in the same desktop viewport scroll region', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/tasks/task-1/result-history'))
          return Response.json({ taskId: 'task-1', attempts: [], items: [] });
        return new Response(null, { status: 404 });
      })
    );
    renderTaskDetail();

    const scrollRegion = screen.getByTestId('task-detail-scroll-region');
    expect(within(scrollRegion).getByLabelText('Task description')).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Results' }));
    await user.click(screen.getByRole('tab', { name: 'Evidence' }));

    await user.click(await within(scrollRegion).findByText('More task activity'));
    expect(await within(scrollRegion).findByTestId('long-evidence-content')).toBeVisible();
    expect(screen.getByTestId('task-detail-scroll-region')).toBe(scrollRegion);
  });

  it('expands the same workspace surface without losing navigation or scroll context', async () => {
    const user = userEvent.setup();
    const task = createMockTask({
      id: 'task-expanded-workspace',
      title: 'Inspect an expanded task workspace',
      type: 'code',
      git: {
        repo: 'BradGroux/veritas-kanban',
        branch: 'task-workspace-expanded',
        baseBranch: 'main',
        worktreePath: '/tmp/task-workspace-expanded',
      },
    });
    renderWithProviders(<TaskDetailPanel task={task} open onOpenChange={mocks.onOpenChange} />);

    await user.click(screen.getByRole('button', { name: 'Results' }));
    await user.click(screen.getByRole('tab', { name: 'Evidence' }));
    const panel = screen.getByTestId('task-detail-panel');
    const scrollRegion = screen.getByTestId('task-detail-scroll-region');
    scrollRegion.scrollTop = 96;

    await user.click(screen.getByRole('button', { name: 'Expand task workspace' }));

    expect(screen.getByTestId('task-detail-panel')).toBe(panel);
    expect(panel.getAttribute('data-presentation')).toBe('expanded');
    expect(screen.getByRole('button', { name: 'Results' }).getAttribute('aria-current')).toBe(
      'page'
    );
    expect(screen.getByRole('tab', { name: 'Evidence' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    expect(scrollRegion.scrollTop).toBe(96);
    expect(screen.getByRole('button', { name: 'Exit expanded task workspace' })).toBe(
      document.activeElement
    );

    await user.click(screen.getByRole('button', { name: 'Exit expanded task workspace' }));

    expect(panel.getAttribute('data-presentation')).toBe('drawer');
    expect(scrollRegion.scrollTop).toBe(96);
  });

  it('groups outcomes under Results with review readiness before evidence', async () => {
    const user = userEvent.setup();
    const task = createMockTask({
      id: 'task-results-navigation',
      title: 'Review completed work',
      type: 'code',
      status: 'in-progress',
      git: {
        repo: 'BradGroux/veritas-kanban',
        branch: 'task-workspace-results',
        baseBranch: 'main',
        worktreePath: '/tmp/task-workspace-results',
      },
      reviewComments: [
        {
          id: 'finding-1',
          file: 'web/src/App.tsx',
          line: 12,
          content: 'Clarify the result action.',
          created: '2026-09-02T20:00:00.000Z',
        },
      ],
    });
    renderWithProviders(<TaskDetailPanel task={task} open onOpenChange={mocks.onOpenChange} />);

    await user.click(screen.getByRole('button', { name: 'Results' }));

    const resultSections = screen.getByRole('tablist', { name: 'Results sections' });
    expect(
      within(resultSections)
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
    ).toEqual(['Work Products', 'Changes', 'Review', 'Verification', 'Evidence']);
    expect(screen.getByText('Review: Decision needed')).toBeDefined();
    expect(screen.getByText('1 open finding')).toBeDefined();

    await user.click(within(resultSections).getByRole('tab', { name: 'Verification' }));
    expect(
      await within(screen.getByRole('tabpanel')).findByText('Verification section')
    ).toBeDefined();

    await user.click(within(resultSections).getByRole('tab', { name: 'Work Products' }));
    const activePanel = screen.getByRole('tabpanel');
    expect(await within(activePanel).findByText('No work products yet')).toBeDefined();
    expect(within(activePanel).getByText('Deliverables section')).toBeDefined();
  });

  it('keeps source files separate from acceptance and retains the blocker through handoff', async () => {
    const user = userEvent.setup();
    const task = createMockTask({
      status: 'blocked',
      blockedReason: { category: 'other', note: 'Waiting for approval' },
      verificationSteps: [{ id: 'a', description: 'Confirm launch', checked: false }],
      deliverables: [
        {
          id: 'a',
          type: 'document',
          title: 'Release notes',
          status: 'pending',
          created: '2026-01-01',
        },
      ],
    });
    renderWithProviders(<TaskDetailPanel task={task} open onOpenChange={mocks.onOpenChange} />);
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Handoff' }));
    expect(await screen.findByText('0 of 1 deliverables accepted')).toBeDefined();
    expect(screen.getByText('Blocked · Waiting for approval')).toBeDefined();
    expect(screen.queryByText('Confirm launch')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Source files/ }));
    expect(await screen.findByText('Attachments section')).toBeDefined();
  });

  it('remembers the selected local section when moving between modes', async () => {
    const user = userEvent.setup();
    renderTaskDetail();

    await user.click(screen.getByRole('tab', { name: 'Progress' }));
    await user.click(screen.getByRole('button', { name: 'Results' }));
    await user.click(screen.getByRole('tab', { name: 'Evidence' }));
    await user.click(screen.getByRole('button', { name: 'Plan' }));

    expect(screen.getByRole('tab', { name: 'Progress' }).getAttribute('aria-selected')).toBe(
      'true'
    );
  });

  it('groups every enabled preparation destination under Plan with stable wayfinding', async () => {
    mocks.taskFeatureSettings.enableDependencies = true;
    const user = userEvent.setup();
    renderTaskDetail();

    const planSections = screen.getByRole('tablist', { name: 'Plan sections' });
    expect(
      within(planSections)
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
    ).toEqual(['Details', 'Progress', 'Observations', 'Dependencies', 'Attachments']);

    await user.click(within(planSections).getByRole('tab', { name: 'Dependencies' }));

    const scrollRegion = screen.getByTestId('task-detail-scroll-region');
    expect(scrollRegion.getAttribute('aria-labelledby')).toBe(
      'task-workspace-mode-heading task-workspace-section-heading'
    );
    expect(within(scrollRegion).getByRole('heading', { level: 3 }).textContent).toBe(
      'Dependencies'
    );
    expect(await within(scrollRegion).findByText('Dependencies section')).toBeDefined();
  });

  it('applies description height and vertical resizing to the textarea input', () => {
    renderWithProviders(
      <MarkdownEditor
        value={'Long task description\n'.repeat(20)}
        onChange={vi.fn()}
        minHeight={180}
        ariaLabel="Resizable task description"
      />
    );

    const textarea = screen.getByLabelText('Resizable task description');
    expect(textarea.className).toContain('resize-y');
    expect((textarea as HTMLTextAreaElement).style.minHeight).toBe('180px');
    expect((textarea as HTMLTextAreaElement).style.resize).toBe('vertical');
  });

  it('keeps the task drawer open when Escape belongs to a nested Workflow dialog', async () => {
    const user = userEvent.setup();
    const task = createMockTask({
      id: 'task-code-workflow',
      title: 'Run a code workflow',
      type: 'code',
      git: {
        repo: 'BradGroux/veritas-kanban',
        branch: 'task-workspace-shell',
        baseBranch: 'main',
      },
    });
    renderWithProviders(<TaskDetailPanel task={task} open onOpenChange={mocks.onOpenChange} />);

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Run' }));
    await user.click(screen.getByRole('tab', { name: 'Workflow' }));
    await user.click(screen.getByRole('button', { name: 'Choose workflow' }));
    expect(screen.getByRole('dialog', { name: 'Run Workflow' })).toBeDefined();

    fireEvent.keyDown(screen.getByTestId('task-detail-panel'), { key: 'Escape' });

    expect(mocks.onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('task-detail-panel')).toBeDefined();
  });

  it('groups execution destinations under Run without a duplicate global workflow action', async () => {
    const user = userEvent.setup();
    const task = createMockTask({
      id: 'task-run-navigation',
      title: 'Monitor a task run',
      type: 'code',
      status: 'in-progress',
      git: {
        repo: 'BradGroux/veritas-kanban',
        branch: 'task-workspace-run',
        baseBranch: 'main',
        worktreePath: '/tmp/task-workspace-run',
      },
    });
    renderWithProviders(<TaskDetailPanel task={task} open onOpenChange={mocks.onOpenChange} />);

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Run' }));

    const runSections = screen.getByRole('tablist', { name: 'Run sections' });
    expect(
      within(runSections)
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
    ).toEqual(['Agent', 'Workflow', 'Access', 'Git']);
    expect(screen.getByText('Task: in progress')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Workflow' })).toBeNull();

    await user.click(within(runSections).getByRole('tab', { name: 'Access' }));
    expect(await screen.findByText('Run access section')).toBeDefined();
  });

  it('keeps title editing and progress tab behavior wired after the migration', async () => {
    const { baseElement } = renderTaskDetail();
    const detailsTab = screen.getByRole('tab', { name: 'Details' });
    const progressTab = screen.getByRole('tab', { name: 'Progress' });

    await waitFor(() => expect(detailsTab.getAttribute('aria-selected')).toBe('true'));

    fireEvent.change(screen.getByLabelText('Task title'), { target: { value: 'Renamed task' } });
    fireEvent.click(progressTab);

    expect(mocks.updateField).toHaveBeenCalledWith('title', 'Renamed task');
    await waitFor(() => expect(progressTab.getAttribute('aria-selected')).toBe('true'));
    expect(await screen.findByText('Progress Notes', {}, { timeout: 5000 })).toBeDefined();
    expect(
      await screen.findByText('Mantine task detail renders', {}, { timeout: 5000 })
    ).toBeDefined();
    expect(baseElement.querySelector('.mantine-Paper-root')).toBeDefined();
    expect(baseElement.querySelector('[data-slot="textarea"]')).toBeNull();
  });

  it('keeps empty progress notes compact until editing starts', async () => {
    mocks.progressContent.value = '';
    const user = userEvent.setup();
    renderTaskDetail();

    await user.click(screen.getByRole('tab', { name: 'Progress' }));

    expect(await screen.findByText('No progress notes yet')).toBeDefined();
    expect(screen.queryByText('Progress Notes Best Practices:')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Add notes' }));

    expect(screen.getByPlaceholderText(/Document insights discovered during work/)).toBeDefined();
  });

  it('uses a direct Mantine modal for destructive delete confirmation', async () => {
    const user = userEvent.setup();
    const { baseElement } = renderTaskDetail();

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    const dialog = screen.getByRole('dialog', { name: 'Delete this task?' });
    expect(dialog).toBeDefined();
    expect(baseElement.querySelector('.mantine-Modal-content')).toBeDefined();
    expect(baseElement.querySelector('[data-slot="alert-dialog-content"]')).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mocks.deleteTask).toHaveBeenCalledWith('task-1'));
    expect(mocks.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('defaults code tasks with execution context to Overview', () => {
    const task = createMockTask({
      id: 'task-code-work',
      title: 'Ship task work view',
      description: 'Add a unified task work view with enough execution context.',
      type: 'code',
      git: {
        repo: 'BradGroux/veritas-kanban',
        branch: 'v5-task-work-view-readiness',
        baseBranch: 'main',
        worktreePath: '/tmp/veritas-worktree',
      },
      verificationSteps: [{ id: 'verify-1', description: 'Run focused test', checked: false }],
    });

    renderWithProviders(<TaskDetailPanel task={task} open onOpenChange={mocks.onOpenChange} />);

    expect(screen.getByRole('button', { name: 'More' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'History' })).toBeDefined();
    expect(screen.queryByRole('tab', { name: 'Timeline' })).toBeNull();
    expect(screen.getByTestId('task-overview-primary')).toBeDefined();
  });

  it('translates legacy and versioned deep links into modes and local sections', async () => {
    const codeTask = createMockTask({
      id: 'task-deep-link',
      title: 'Inspect a run timeline',
      type: 'code',
      git: {
        repo: 'BradGroux/veritas-kanban',
        branch: 'task-workspace-shell',
        baseBranch: 'main',
        worktreePath: '/tmp/task-workspace-shell',
      },
    });

    const { rerender } = renderWithProviders(
      <TaskDetailPanel
        task={codeTask}
        open
        onOpenChange={mocks.onOpenChange}
        navigationTarget={{
          tab: 'timeline',
          timelineAttemptId: 'attempt-1',
          timelineEventId: 'event-1',
        }}
      />
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'History' }).getAttribute('aria-current')).toBe(
        'page'
      )
    );
    expect(screen.getByRole('tab', { name: 'Timeline' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    expect(screen.getByText('Attempt target: attempt-1')).toBeDefined();
    expect(screen.getByText('Event target: event-1')).toBeDefined();

    rerender(
      <TaskDetailPanel
        task={codeTask}
        open
        onOpenChange={mocks.onOpenChange}
        navigationTarget={{
          workspace: { version: 1, mode: 'results', section: 'evidence' },
        }}
      />
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Results' }).getAttribute('aria-current')).toBe(
        'page'
      )
    );
    expect(screen.getByRole('tab', { name: 'Evidence' }).getAttribute('aria-selected')).toBe(
      'true'
    );
  });

  it('preserves legacy Plan deep links for optional preparation sections', async () => {
    mocks.taskFeatureSettings.enableDependencies = true;
    const task = createMockTask({ id: 'task-plan-link', title: 'Prepare a task' });

    const { rerender } = renderWithProviders(
      <TaskDetailPanel
        task={task}
        open
        onOpenChange={mocks.onOpenChange}
        navigationTarget={{ tab: 'dependencies' }}
      />
    );

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Dependencies' }).getAttribute('aria-selected')).toBe(
        'true'
      )
    );

    rerender(
      <TaskDetailPanel
        task={task}
        open
        onOpenChange={mocks.onOpenChange}
        navigationTarget={{ workspace: { version: 1, mode: 'plan', section: 'attachments' } }}
      />
    );

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Attachments' }).getAttribute('aria-selected')).toBe(
        'true'
      )
    );
  });

  it('leaves the previous section when a legacy link targets unavailable Changes', async () => {
    const task = createMockTask({ type: 'code', git: undefined });
    const props = { task, open: true, onOpenChange: mocks.onOpenChange };
    const { rerender } = renderWithProviders(
      <TaskDetailPanel {...props} navigationTarget={{ tab: 'metrics' }} />
    );
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Metrics' }).getAttribute('aria-selected')).toBe(
        'true'
      )
    );
    rerender(<TaskDetailPanel {...props} navigationTarget={{ tab: 'changes' }} />);
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected')).toBe(
        'true'
      )
    );
  });

  it('falls back when the active tab becomes unavailable for the task data', async () => {
    const user = userEvent.setup();
    const codeTask = createMockTask({
      id: 'task-tab-fallback',
      title: 'Investigate agent run',
      type: 'code',
      git: {
        repo: 'BradGroux/veritas-kanban',
        branch: 'tab-fallback',
        baseBranch: 'main',
      },
    });

    const { rerender } = renderWithProviders(
      <TaskDetailPanel task={codeTask} open onOpenChange={mocks.onOpenChange} />
    );

    // Timeline is available on all tasks. Agent requires a code task.
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Run' }));
    await user.click(screen.getByRole('tab', { name: 'Agent' }));
    expect(screen.getByRole('tab', { name: 'Agent' })).toHaveAttribute('aria-selected', 'true');

    const featureTask = {
      ...codeTask,
      type: 'feature',
      git: undefined,
    };
    rerender(<TaskDetailPanel task={featureTask} open onOpenChange={mocks.onOpenChange} />);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Plan' }).getAttribute('aria-current')).toBe('page')
    );
    expect(screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('tab', { name: 'Agent' })).toBeNull();
  });
});
