import { toast } from '@/hooks/useToast';
import { usePersonal } from '@/contexts/PersonalPreferences';
import { RenameContext } from './BoardRename';
import { useProjectContext, useRememberBoard } from '@/contexts/ProjectContext';
import { useExecutionBoard } from '@/hooks/useTaskExecutions';
import { useAssignedTasks } from '@/hooks/useTaskPeople';
import { BoardList } from './BoardList';
import { sortBoardList, type ListSort } from '@/lib/board-list';
import {
  useMoveTask,
  useBoardSessionTasks,
  isTaskBlocked,
  useBoardSearch,
  useTask,
  useTasksByStatus,
} from '@/hooks/useTasks';
import { useQueryClient } from '@tanstack/react-query';
import { useBoardDragDrop } from '@/hooks/useBoardDragDrop';
import { KanbanColumn } from './KanbanColumn';
import { BoardLoadingSkeleton } from './BoardLoadingSkeleton';
import {
  DEFAULT_FEATURE_SETTINGS,
  type BoardSavedView,
  type BoardColumnConfig,
  type TaskStatus,
  type Task,
  normalizeBoardColumns,
} from '@veritas-kanban/shared';
import { useFeatureSettings, useUpdateFeatureSettings } from '@/hooks/useFeatureSettings';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import { useMediaQuery } from '@mantine/hooks';
import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
  lazy,
  Suspense,
} from 'react';
import { TaskCard } from '@/components/task/TaskCard';
import { useKeyboard } from '@/hooks/useKeyboard';
import {
  FilterBar,
  type FilterState,
  filterTasks,
  filtersToSearchParams,
  searchParamsToFilters,
} from './FilterBar';
import { BulkActionsBar } from './BulkActionsBar';
import { useBulkActions } from '@/hooks/useBulkActions';
import {
  areBoardViewFiltersEqual,
  createBoardSavedView,
  deleteBoardSavedView,
  findBoardSavedViewByFilters,
  hasBoardFilterSearchParams,
  renameBoardSavedView,
  updateBoardSavedViewFilters,
} from '@/lib/board-saved-views';
import { AlertTriangle, CheckSquare, RefreshCw, Wrench } from 'lucide-react';
import { Button } from '@mantine/core';
import { UiModal } from '@/components/ui/UiOverlay';
import { UiAction } from '@/components/ui/UiVocabulary';
import { ArchiveSuggestionBanner } from './ArchiveSuggestionBanner';
import FeatureErrorBoundary from '@/components/shared/FeatureErrorBoundary';
import { VIRTUAL_COLUMN_THRESHOLD } from '@/hooks/useVirtualColumn';
import { LazyOnVisible } from '@/components/shared/LazyOnVisible';
import { useLiveAnnouncer } from '@/components/shared/LiveAnnouncer';
import { useView } from '@/contexts/ViewContext';
import { usePendingTaskNavigation } from '@/hooks/usePendingTaskNavigation';
import { useIdentity } from '@/hooks/useIdentity';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import type { TaskDetailNavigationTarget } from '@/components/task/TaskDetailPanel';
import { useDesktopShell } from '@/components/layout/DesktopShellContext';
import { cn } from '@/lib/utils';

const TASK_DETAIL_HISTORY_KEY = 'veritasTaskDetail';

function taskIdFromHistory(): string | null {
  const state = window.history.state;
  if (!state || typeof state !== 'object') return null;
  const taskId = (state as Record<string, unknown>)[TASK_DETAIL_HISTORY_KEY];
  return typeof taskId === 'string' ? taskId : null;
}

function currentViewHasOrigin(): boolean {
  const navigation = window.history.state?.veritasKanbanNavigation;
  return Boolean(
    navigation &&
    typeof navigation === 'object' &&
    typeof (navigation as Record<string, unknown>).originView === 'string'
  );
}

function markTaskInHistory(taskId: string, replaceCurrent = false) {
  const nextState = {
    ...(window.history.state && typeof window.history.state === 'object'
      ? window.history.state
      : {}),
    [TASK_DETAIL_HISTORY_KEY]: taskId,
  };
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (replaceCurrent || taskIdFromHistory()) {
    window.history.replaceState(nextState, '', currentUrl);
  } else {
    window.history.pushState(nextState, '', currentUrl);
  }
}

// Lazy-load Dashboard so board startup does not include dashboard-heavy code paths.
const Dashboard = lazy(() =>
  import('@/components/dashboard/Dashboard').then((mod) => ({
    default: mod.Dashboard,
  }))
);

const TaskDetailPanel = lazy(() =>
  import('@/components/task/TaskDetailPanel').then((mod) => ({
    default: mod.TaskDetailPanel,
  }))
);

const BoardSidebar = lazy(() =>
  import('./BoardSidebar').then((mod) => ({
    default: mod.BoardSidebar,
  }))
);

const EMPTY_SAVED_VIEWS: BoardSavedView[] = [];

export function KanbanBoard() {
  const {
    activeWorkspaceId,
    activeWorkspace,
    activeMembership,
    authContext,
    profile,
    hasPermission,
    isLoading,
    error,
  } = useIdentity();
  const { settings } = useFeatureSettings();
  const columns = useMemo(
    () => normalizeBoardColumns(settings.board?.columns ?? DEFAULT_FEATURE_SETTINGS.board.columns),
    [settings.board?.columns]
  );
  if (isLoading) return <BoardLoadingSkeleton columns={columns} />;

  // Only retain a previous read when the current session and membership agree.
  const verified = Boolean(
    !error &&
    activeWorkspaceId &&
    activeWorkspace?.id === activeWorkspaceId &&
    !activeWorkspace.archivedAt &&
    activeMembership?.workspaceId === activeWorkspaceId &&
    activeMembership.status === 'active' &&
    !activeMembership.disabledAt &&
    profile?.user.id &&
    !profile.user.disabledAt &&
    activeMembership.userId === profile.user.id &&
    authContext?.userId === profile.user.id &&
    authContext.workspaceId === activeWorkspaceId &&
    hasPermission('task:read')
  );
  const scope = JSON.stringify([
    activeWorkspaceId,
    profile?.user.id,
    activeMembership?.role,
    authContext?.userId,
    authContext?.workspaceId,
    authContext?.deviceSessionId,
    authContext?.authMethod,
    authContext?.role,
    hasPermission('task:write'),
    verified,
  ]);

  return <BoardSession key={scope} verified={verified} columns={columns} />;
}

function BoardSession({ verified, columns }: { verified: boolean; columns: BoardColumnConfig[] }) {
  const { data: tasks, isLoading, error, refetch, isFetching } = useBoardSessionTasks();
  const retryFromKeyboard = useRef(false);
  const retry = (event: React.MouseEvent<HTMLButtonElement>) => {
    retryFromKeyboard.current = event.detail === 0;
    void refetch();
  };
  useLayoutEffect(() => {
    if (isFetching || !retryFromKeyboard.current) return;
    retryFromKeyboard.current = false;
    if (!error && tasks && document.activeElement === document.body) {
      document.getElementById('task-search')?.focus();
    }
  }, [error, isFetching, tasks]);

  if (isLoading) {
    return <BoardLoadingSkeleton columns={columns} />;
  }

  if (error && tasks && verified) {
    return (
      <>
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted p-3 text-sm"
        >
          <span>Board refresh failed. Showing the last synced tasks in read-only mode.</span>
          <UiAction loading={isFetching} onClick={retry}>
            Retry
          </UiAction>
        </div>
        <ReadOnlyBoard tasks={tasks} columns={columns} />
      </>
    );
  }

  if (error || !tasks) {
    return (
      <div className="flex min-h-[24rem] items-center justify-center px-4" role="alert">
        <div className="w-full max-w-md rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-center text-sm">
          <AlertTriangle className="mx-auto h-8 w-8 text-destructive" aria-hidden="true" />
          <div className="mt-3 font-semibold">Task sync unavailable</div>
          <div className="mt-2 text-sm text-muted-foreground">
            Could not load tasks. Check your access or try again.
          </div>
          <div className="mt-4 flex flex-col justify-center gap-2 sm:flex-row">
            <UiAction
              loading={isFetching}
              leftSection={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
              onClick={retry}
            >
              Retry
            </UiAction>
            <UiAction
              variant="secondary"
              leftSection={<Wrench className="h-4 w-4" aria-hidden="true" />}
              onClick={() => window.dispatchEvent(new CustomEvent('veritas:open-diagnostics'))}
            >
              Diagnostics
            </UiAction>
          </div>
        </div>
      </div>
    );
  }

  return <InteractiveBoard tasks={tasks} columns={columns} />;
}

// Static markup keeps the snapshot free of card menus, drag handlers, keyboard
// shortcuts, bulk actions, detail panels and their write-capable descendants.
function ReadOnlyBoard({ tasks, columns }: { tasks: Task[]; columns: BoardColumnConfig[] }) {
  const client = useQueryClient();
  const filters = searchParamsToFilters(new URLSearchParams(window.location.search));
  const matches = filters.search
    ? new Set(client.getQueryData<string[]>(['tasks', 'search', filters.search]) ?? [])
    : null;
  const visible = filterTasks(tasks, { ...filters, search: '' }).filter(
    (task) => !matches || matches.has(task.id)
  );
  const byStatus = useTasksByStatus(visible, columns);
  return (
    <section
      aria-label="Last synced board"
      className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4"
    >
      {columns.map((column) => (
        <div key={column.id} className="min-w-0 rounded-lg bg-muted/50 p-3">
          <h2 className="mb-2 text-sm font-medium">
            {column.title} ({byStatus[column.id]?.length ?? 0})
          </h2>
          <ul className="space-y-2">
            {byStatus[column.id]?.map((task) => (
              <li key={task.id} className="break-words rounded-md border bg-card p-3 text-sm">
                {task.title}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function InteractiveBoard({
  tasks: rows,
  columns,
}: {
  tasks: Task[];
  columns: BoardColumnConfig[];
}) {
  const tasks = useExecutionBoard(useAssignedTasks(rows));
  const { settings: featureSettings, isPlaceholderData } = useFeatureSettings();
  const updateFeatureSettings = useUpdateFeatureSettings();
  const boardSettings = featureSettings.board ?? DEFAULT_FEATURE_SETTINGS.board;
  const statusOptions = useMemo(
    () => columns.map((column) => ({ value: column.id, label: column.title })),
    [columns]
  );
  const { values, save } = usePersonal();
  const { hasPermission, workspaceLocked } = useIdentity();
  // Browser sessions have no installation settings grant, including workspace owners.
  const personalViews = workspaceLocked || !hasPermission('admin:manage');
  const viewSettings = personalViews ? values.boardViews : boardSettings;
  const savedViews = viewSettings?.savedViews ?? EMPTY_SAVED_VIEWS;
  const defaultSavedViewId = viewSettings?.defaultSavedViewId ?? null;
  const { announce } = useLiveAnnouncer();
  const { isOnline } = useNetworkStatus();
  const { isDesktopClient, rightRailOpen } = useDesktopShell();
  // Virtual columns can bring the dashboard into the initial viewport. Its
  // attention queue reads full records, so defer that cost on large boards.
  const largeBoard = tasks.length > VIRTUAL_COLUMN_THRESHOLD * columns.length;
  const [dashboardOpen, setDashboardOpen] = useState(false);
  const showOperations = hasPermission('agent:read') && hasPermission('telemetry:read');
  const canWriteTasks = hasPermission('task:write');
  const isMobileLayout = useMediaQuery('(max-width: 767px)', false);
  const projectContext = useProjectContext();
  const saved = projectContext?.saved;
  const [layoutOverride, setLayout] = useState<'cards' | 'compact' | 'list' | undefined>(
    saved?.override === false ? undefined : saved?.layout
  );
  const layout =
    layoutOverride ??
    (values.layout === 'inherit' ? undefined : values.layout) ??
    (boardSettings.cardDensity === 'compact' ? 'compact' : 'cards');
  const [sort, setSort] = useState<ListSort>(saved?.sort ?? { field: 'id', descending: false });
  const [stage, setStage] = useState<string | null>(saved?.stage ?? null);
  const activeStage =
    isMobileLayout && columns.some((column) => column.id === stage) ? stage : null;
  const visibleColumns = useMemo(
    () => (activeStage ? columns.filter((column) => column.id === activeStage) : columns),
    [activeStage, columns]
  );
  const canDragTasks =
    boardSettings.enableDragAndDrop && canWriteTasks && isOnline && !isMobileLayout;
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailPanelMounted, setDetailPanelMounted] = useState(false);
  const [detailNavigationTarget, setDetailNavigationTarget] =
    useState<TaskDetailNavigationTarget | null>(null);
  const defaultSavedViewAppliedRef = useRef(!!projectContext && projectContext.boardKey !== '0');
  const pendingMoveTaskIdsRef = useRef(new Set<string>());
  const detailFocusReturnRef = useRef<HTMLElement | null>(null);
  const detailFocusTaskIdRef = useRef<string | null>(null);
  const wasDetailOpenRef = useRef(false);

  // Initialize filters from URL
  const [filters, setFilters] = useState<FilterState>(() => {
    if (projectContext && projectContext.boardKey !== '0')
      return {
        search: '',
        type: null,
        agent: null,
        ...saved?.filters,
        project: projectContext.current,
      };
    if (typeof window !== 'undefined') {
      return searchParamsToFilters(new URLSearchParams(window.location.search));
    }
    return { search: '', project: null, type: null, agent: null };
  });
  useRememberBoard(filters, layout, sort, stage, layoutOverride !== undefined);
  const [selectedSavedViewId, setSelectedSavedViewId] = useState<string | null>(null);
  const searchMatches = useBoardSearch(filters.search);
  const detailQuery = useTask(selectedTask?.id ?? '');

  const [renaming, setRenaming] = useState<Task | null>(null);
  const { selectedTaskId, setOnRename, setTasks, setOnOpenTask, setOnMoveTask } = useKeyboard();
  const { isSelecting, toggleSelecting, clearSelection } = useBulkActions();
  const { returnFromTask, listRequested, requestList } = useView();
  useLayoutEffect(() => {
    if (listRequested) {
      setLayout('list');
      requestList(false);
    }
  }, [listRequested, requestList]);

  const matchingSavedView = useMemo(
    () => findBoardSavedViewByFilters(savedViews, filters),
    [filters, savedViews]
  );
  const selectedSavedView = useMemo(
    () => savedViews.find((view) => view.id === selectedSavedViewId) ?? null,
    [savedViews, selectedSavedViewId]
  );
  const activeSavedView = selectedSavedView ?? matchingSavedView ?? null;
  const hasUnsavedSavedViewChanges = Boolean(
    selectedSavedView && !areBoardViewFiltersEqual(selectedSavedView.filters, filters)
  );

  const persistBoardSavedViews = useCallback(
    (nextSavedViews: BoardSavedView[], nextDefaultSavedViewId = defaultSavedViewId) => {
      if (personalViews) {
        if (
          !save?.({
            boardViews: { savedViews: nextSavedViews, defaultSavedViewId: nextDefaultSavedViewId },
          })
        ) {
          toast({
            title: 'View could not be saved on this device',
            description:
              nextSavedViews.length > 50
                ? 'Remove a saved view before adding another.'
                : 'Check your browser storage and filter lengths, then try again.',
            variant: 'destructive',
          });
        }
        return;
      }
      updateFeatureSettings.mutate({
        board: {
          savedViews: nextSavedViews,
          defaultSavedViewId: nextDefaultSavedViewId,
        },
      });
    },
    [defaultSavedViewId, updateFeatureSettings, personalViews, save]
  );

  const handleFiltersChange = useCallback(
    (nextFilters: FilterState) => {
      setFilters(nextFilters);
      const nextMatchingView = findBoardSavedViewByFilters(savedViews, nextFilters);
      if (nextMatchingView) {
        setSelectedSavedViewId(nextMatchingView.id);
      }
    },
    [savedViews]
  );

  const handleApplySavedView = useCallback(
    (viewId: string) => {
      const view = savedViews.find((savedView) => savedView.id === viewId);
      if (!view) return;
      setSelectedSavedViewId(view.id);
      setFilters({
        search: view.filters.search,
        project: view.filters.project,
        type: view.filters.type,
        agent: view.filters.agent,
      });
    },
    [savedViews]
  );

  const handleSaveSavedView = useCallback(
    (name: string) => {
      const view = createBoardSavedView({
        name,
        filters,
        existingIds: savedViews.map((savedView) => savedView.id),
      });
      persistBoardSavedViews([...savedViews, view]);
      setSelectedSavedViewId(view.id);
    },
    [filters, persistBoardSavedViews, savedViews]
  );

  const handleUpdateSavedView = useCallback(
    (viewId: string) => {
      persistBoardSavedViews(updateBoardSavedViewFilters(savedViews, viewId, filters));
      setSelectedSavedViewId(viewId);
    },
    [filters, persistBoardSavedViews, savedViews]
  );

  const handleRenameSavedView = useCallback(
    (viewId: string, name: string) => {
      persistBoardSavedViews(renameBoardSavedView(savedViews, viewId, name));
      setSelectedSavedViewId(viewId);
    },
    [persistBoardSavedViews, savedViews]
  );

  const handleDeleteSavedView = useCallback(
    (viewId: string) => {
      const result = deleteBoardSavedView(savedViews, defaultSavedViewId, viewId);
      persistBoardSavedViews(result.savedViews, result.defaultSavedViewId);
      if (selectedSavedViewId === viewId) {
        setSelectedSavedViewId(null);
      }
    },
    [defaultSavedViewId, persistBoardSavedViews, savedViews, selectedSavedViewId]
  );

  const handleSetDefaultSavedView = useCallback(
    (viewId: string | null) => {
      persistBoardSavedViews(savedViews, viewId);
    },
    [persistBoardSavedViews, savedViews]
  );

  useEffect(() => {
    if (selectedSavedViewId && !savedViews.some((view) => view.id === selectedSavedViewId)) {
      setSelectedSavedViewId(null);
    }
  }, [savedViews, selectedSavedViewId]);

  const openNavigatedTask = useCallback((task: Task, target: TaskDetailNavigationTarget | null) => {
    markTaskInHistory(task.id, currentViewHasOrigin());
    setDetailPanelMounted(true);
    setDetailNavigationTarget(target);
    setSelectedTask(task);
    setDetailOpen(true);
  }, []);
  usePendingTaskNavigation(tasks, openNavigatedTask);

  useEffect(() => {
    const handlePopState = () => {
      if (!detailOpen || taskIdFromHistory() === selectedTask?.id) return;
      setDetailOpen(false);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [detailOpen, selectedTask?.id]);

  // Retain the closing task for its exit transition, but cancel that cleanup
  // when a task is reopened before the transition finishes.
  useEffect(() => {
    if (detailOpen || !selectedTask) return;
    const timer = window.setTimeout(() => setSelectedTask(null), 200);
    return () => window.clearTimeout(timer);
  }, [detailOpen, selectedTask]);

  // Apply the configured default saved view only when the current URL has no board filters.
  useEffect(() => {
    if (defaultSavedViewAppliedRef.current || (personalViews ? !save : isPlaceholderData)) return;
    if (typeof window === 'undefined') {
      defaultSavedViewAppliedRef.current = true;
      return;
    }

    if (hasBoardFilterSearchParams(new URLSearchParams(window.location.search))) {
      defaultSavedViewAppliedRef.current = true;
      return;
    }

    if (!defaultSavedViewId) {
      defaultSavedViewAppliedRef.current = true;
      return;
    }

    const defaultView = savedViews.find((view) => view.id === defaultSavedViewId);
    if (!defaultView) {
      defaultSavedViewAppliedRef.current = true;
      return;
    }

    setSelectedSavedViewId(defaultView.id);
    setFilters({
      search: defaultView.filters.search,
      project: defaultView.filters.project,
      type: defaultView.filters.type,
      agent: defaultView.filters.agent,
    });
    defaultSavedViewAppliedRef.current = true;
  }, [defaultSavedViewId, isPlaceholderData, savedViews, personalViews, save]);

  // Sync filters to URL
  useEffect(() => {
    const params = filtersToSearchParams(filters);
    const newUrl = params.toString()
      ? `${window.location.pathname}?${params.toString()}`
      : window.location.pathname;
    window.history.replaceState(window.history.state, '', newUrl);
  }, [filters]);

  // Filter tasks
  const filteredTasks = useMemo(() => {
    const matches = filters.search ? new Set(searchMatches.data ?? []) : null;
    return tasks
      ? filterTasks(tasks, { ...filters, search: '' }).filter(
          (task) => !matches || matches.has(task.id)
        )
      : [];
  }, [tasks, filters, searchMatches.data]);

  const taskIndex = useMemo(() => new Map((tasks ?? []).map((task) => [task.id, task])), [tasks]);

  // Group filtered tasks by status
  const tasksByStatus = useTasksByStatus(filteredTasks, columns);
  const displayOrder = useMemo(() => {
    const rows = visibleColumns.flatMap((column) => tasksByStatus[column.id] ?? []);
    return layout === 'list'
      ? sortBoardList(
          rows,
          sort,
          columns.map((column) => column.id),
          (task) => isTaskBlocked(task, taskIndex)
        )
      : rows;
  }, [layout, sort, tasksByStatus, visibleColumns, columns, taskIndex]);
  const detailIndex = selectedTask
    ? displayOrder.findIndex((item) => item.id === selectedTask.id)
    : -1;
  const visitAdjacent = (offset: number) => {
    const target = displayOrder[detailIndex + offset];
    if (detailIndex < 0 || !target) return;
    markTaskInHistory(target.id, true);
    setDetailNavigationTarget(null);
    setSelectedTask(target);
  };
  const allTasksByStatus = useTasksByStatus(tasks ?? [], columns);
  const boardColumnGridStyle = isMobileLayout
    ? undefined
    : {
        gridTemplateColumns: isDesktopClient
          ? `repeat(${Math.max(columns.length, 1)}, minmax(0, 1fr))`
          : 'repeat(auto-fit, minmax(220px, 1fr))',
      };
  const boardColumnGridClassName = cn(
    'grid grid-cols-1 gap-4',
    !isDesktopClient && 'md:grid-cols-2'
  );

  // Register filtered tasks with keyboard context
  useEffect(() => {
    setTasks(displayOrder, true);
  }, [displayOrder, setTasks]);

  // Handler for opening a task
  const handleTaskClick = useCallback(
    (task: Task, target?: TaskDetailNavigationTarget, trigger?: HTMLElement) => {
      const activeElement = trigger ?? document.activeElement;
      detailFocusReturnRef.current =
        activeElement instanceof HTMLElement && activeElement !== document.body
          ? activeElement
          : null;
      detailFocusTaskIdRef.current = task.id;
      markTaskInHistory(task.id);
      setDetailPanelMounted(true);
      setDetailNavigationTarget(target ?? null);
      setSelectedTask(task);
      setDetailOpen(true);
    },
    []
  );

  useEffect(() => {
    const wasOpen = wasDetailOpenRef.current;
    wasDetailOpenRef.current = detailOpen;
    if (!wasOpen || detailOpen) return;

    const returnTarget = detailFocusReturnRef.current;
    const taskId = detailFocusTaskIdRef.current;
    const timer = window.setTimeout(() => {
      const fallbackTarget = Array.from(
        document.querySelectorAll<HTMLElement>('[data-task-id]')
      ).find((element) => element.dataset.taskId === taskId);
      const focusTarget = returnTarget?.isConnected ? returnTarget : fallbackTarget;
      focusTarget?.focus({ preventScroll: true });
      detailFocusReturnRef.current = null;
      detailFocusTaskIdRef.current = null;
    }, 220);

    return () => window.clearTimeout(timer);
  }, [detailOpen]);

  const handleTaskIdClick = useCallback(
    async (taskId: string, target?: TaskDetailNavigationTarget) => {
      const localTask = tasks?.find((t) => t.id === taskId);
      if (localTask) {
        handleTaskClick(localTask, target);
        return;
      }

      try {
        const { api } = await import('@/lib/api');
        const fetchedTask = await api.tasks.get(taskId);
        if (fetchedTask) {
          handleTaskClick(fetchedTask, target);
        }
      } catch {
        // Task no longer exists — ignore silently
      }
    },
    [handleTaskClick, tasks]
  );

  // Listen for open-task events from dashboard drill-downs
  useEffect(() => {
    const handler = async (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const taskId = detail?.taskId;
      if (!taskId) return;
      const target: TaskDetailNavigationTarget = {
        tab: detail?.tab,
        timelineAttemptId: detail?.timelineAttemptId,
      };

      // Try local task list first
      const localTask = tasks?.find((t) => t.id === taskId);
      if (localTask) {
        setDetailPanelMounted(true);
        setDetailNavigationTarget(target);
        setSelectedTask(localTask);
        setDetailOpen(true);
        return;
      }

      // Fallback: fetch from API (task may be archived or filtered out)
      try {
        const { api } = await import('@/lib/api');
        const fetchedTask = await api.tasks.get(taskId);
        if (fetchedTask) {
          setDetailPanelMounted(true);
          setDetailNavigationTarget(target);
          setSelectedTask(fetchedTask);
          setDetailOpen(true);
        }
      } catch {
        // Task no longer exists — ignore silently
      }
    };
    window.addEventListener('open-task', handler);
    return () => window.removeEventListener('open-task', handler);
  }, [tasks]);

  const moveTask = useMoveTask();

  const commitBoardMove = useCallback(
    async (
      taskId: string,
      input: Parameters<ReturnType<typeof useMoveTask>['mutateAsync']>[0]['input']
    ) => {
      if (!canWriteTasks || !isOnline) throw new Error('Task movement is unavailable');
      if (pendingMoveTaskIdsRef.current.has(taskId)) {
        throw new Error('This task already has a move in progress');
      }
      pendingMoveTaskIdsRef.current.add(taskId);
      try {
        return await moveTask.mutateAsync({ id: taskId, input });
      } finally {
        pendingMoveTaskIdsRef.current.delete(taskId);
      }
    },
    [canWriteTasks, isOnline, moveTask]
  );

  // Handler for moving a task (with screen reader announcement)
  const handleMoveTask = useCallback(
    (taskId: string, status: TaskStatus) => {
      const task = filteredTasks.find((t) => t.id === taskId);
      const columnName = columns.find((c) => c.id === status)?.title || status;
      if (!canWriteTasks) {
        announce(`Task ${task?.title || taskId} cannot be moved with the current permissions`);
        return;
      }
      if (!isOnline) {
        announce(`Task ${task?.title || taskId} cannot be moved while this client is offline`);
        return;
      }
      if (!task || task.status === status) return;
      const destinationIndex = (allTasksByStatus[status] ?? []).filter(
        (destinationTask) => destinationTask.id !== taskId
      ).length;
      void commitBoardMove(taskId, {
        operationId: crypto.randomUUID(),
        sourceStatus: task.status,
        sourcePosition:
          typeof task.position === 'number' && Number.isFinite(task.position)
            ? task.position
            : null,
        destinationStatus: status,
        destinationIndex,
      })
        .then((result) => {
          const committedIndex = result.orderedTaskIds.indexOf(result.task.id);
          announce(
            `Task ${result.task.title} moved to ${columnName}, position ${committedIndex + 1} of ${result.orderedTaskIds.length}`
          );
        })
        .catch(() => announce(`Move failed. ${task.title} stayed in its current column`));
    },
    [allTasksByStatus, announce, canWriteTasks, columns, commitBoardMove, filteredTasks, isOnline]
  );

  // Tear down keyboard actions before a stale snapshot can be displayed.
  useLayoutEffect(() => {
    setOnOpenTask(handleTaskClick);
    setOnMoveTask(handleMoveTask);
    return () => {
      setOnOpenTask(null);
      setOnMoveTask(null);
    };
  }, [handleTaskClick, handleMoveTask, setOnOpenTask, setOnMoveTask]);

  useLayoutEffect(
    () => () => {
      setTasks([]);
      clearSelection();
    },
    [setTasks, clearSelection]
  );

  // Drag and drop logic
  const {
    activeTask,
    isDragActive,
    isMovePending,
    liveTasksByStatus,
    sensors,
    collisionDetection,
    announcements,
    screenReaderInstructions,
    handleDragStart,
    handleDragOver,
    handleDragEnd,
    handleDragCancel,
  } = useBoardDragDrop({
    tasks: filteredTasks,
    tasksByStatus,
    allTasksByStatus,
    columns,
    onMove: commitBoardMove,
    announce,
  });

  const canRename =
    canWriteTasks && isOnline && !isSelecting && !isDragActive && !isMovePending && !detailOpen;
  useLayoutEffect(() => {
    setOnRename?.((task) => {
      if (!canRename) {
        announce('Rename unavailable. Check permissions and connection.');
        return;
      }
      setRenaming(task);
    });
    return () => setOnRename?.(null);
  }, [setOnRename, canRename, announce]);
  useEffect(() => {
    if (renaming && (!canRename || !displayOrder.some((t) => t.id === renaming.id)))
      setRenaming(null);
  }, [renaming, canRename, displayOrder]);
  const handleDetailClose = (open: boolean) => {
    if (!open && selectedTask?.id && taskIdFromHistory() === selectedTask.id) {
      window.history.back();
      return;
    }
    setDetailOpen(open);
    if (!open) {
      returnFromTask();
    }
  };

  // Keep selected task in sync with updated data
  const currentSelectedTask =
    detailQuery.data ?? (selectedTask && !('boardSummary' in selectedTask) ? selectedTask : null);

  const dashboard = (
    <Suspense fallback={<DashboardLoadingFallback />}>
      <Dashboard
        onTaskClick={(taskId, target) => {
          void handleTaskIdClick(taskId, target);
        }}
      />
    </Suspense>
  );
  return (
    <RenameContext.Provider
      value={renaming && canRename ? { task: renaming, close: () => setRenaming(null) } : null}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Board layout"
          className="inline-flex gap-1 rounded-lg border border-border bg-muted/50 p-1"
        >
          {(['cards', 'compact', 'list'] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              aria-pressed={layout === mode}
              onClick={() => setLayout(mode)}
              className={cn(
                'min-h-9 rounded-md px-3 text-sm font-medium',
                layout === mode
                  ? 'bg-primary-action text-white shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {mode === 'cards' ? 'Cards' : mode === 'list' ? 'List' : 'Compact'}
            </button>
          ))}
        </div>
        {layoutOverride && (
          <button type="button" className="text-xs underline" onClick={() => setLayout(undefined)}>
            Use default view
          </button>
        )}
        <span className="text-xs tabular-nums text-muted-foreground">
          {filteredTasks.length} {filteredTasks.length === 1 ? 'task' : 'tasks'}
        </span>
      </div>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <FilterBar
          tasks={tasks || []}
          filters={filters}
          onProjectChange={projectContext?.select}
          onFiltersChange={handleFiltersChange}
          personalViews={personalViews}
          savedViews={savedViews}
          selectedSavedViewId={activeSavedView?.id ?? null}
          defaultSavedViewId={defaultSavedViewId}
          hasUnsavedSavedViewChanges={hasUnsavedSavedViewChanges}
          isSavingSavedView={updateFeatureSettings.isPending}
          onApplySavedView={handleApplySavedView}
          onClearSelectedSavedView={() => setSelectedSavedViewId(null)}
          onSaveSavedView={handleSaveSavedView}
          onUpdateSavedView={handleUpdateSavedView}
          onRenameSavedView={handleRenameSavedView}
          onDeleteSavedView={handleDeleteSavedView}
          onSetDefaultSavedView={handleSetDefaultSavedView}
        />
        {!isSelecting && (
          <Button
            variant="subtle"
            size="sm"
            onClick={toggleSelecting}
            disabled={!canWriteTasks}
            title={canWriteTasks ? 'Select tasks' : 'Task write permission required'}
            className="min-h-8 shrink-0 self-start text-muted-foreground sm:self-auto"
            leftSection={<CheckSquare className="h-4 w-4" aria-hidden="true" />}
          >
            Select
          </Button>
        )}
      </div>

      {filters.search && searchMatches.isFetching && (
        <p role="status" className="px-2 text-sm text-muted-foreground">
          Searching tasks…
        </p>
      )}
      {filters.search && searchMatches.error && (
        <div role="alert" className="px-2 text-sm">
          Search could not be completed.{' '}
          <Button variant="subtle" onClick={() => void searchMatches.refetch()}>
            Retry search
          </Button>
        </div>
      )}
      <BulkActionsBar tasks={filteredTasks} />
      {isMobileLayout && (
        <div className="mb-3 flex gap-1 overflow-x-auto py-1" role="group" aria-label="Board stage">
          {[{ id: null, title: 'All' }, ...columns].map((column) => (
            <button
              type="button"
              key={column.id ?? 'all-stages'}
              aria-pressed={activeStage === column.id}
              className={cn(
                'min-h-10 shrink-0 rounded-md px-3 text-sm',
                activeStage === column.id
                  ? 'bg-primary-action text-white'
                  : 'bg-muted text-foreground'
              )}
              onClick={() => setStage(column.id)}
            >
              {column.title}{' '}
              <span className="tabular-nums">
                {column.id ? (tasksByStatus[column.id]?.length ?? 0) : filteredTasks.length}
              </span>
            </button>
          ))}
        </div>
      )}
      {layout !== 'list' &&
        !filteredTasks.length &&
        tasks.length > 0 &&
        !searchMatches.isFetching &&
        !searchMatches.error && (
          <p role="status" className="mb-4 text-sm text-muted-foreground">
            No tasks match these filters.
          </p>
        )}

      {boardSettings.showArchiveSuggestions && <ArchiveSuggestionBanner />}

      <FeatureErrorBoundary fallbackTitle="Board failed to render">
        <div
          className={cn(
            'grid grid-cols-1 items-start gap-4',
            showOperations && !isDesktopClient && 'xl:grid-cols-5',
            showOperations && isDesktopClient && rightRailOpen && 'desktop-board-with-right-rail'
          )}
        >
          <section
            id="mobile-board-columns"
            className={cn('min-w-0', showOperations && !isDesktopClient && 'xl:col-span-4')}
            aria-label={`Kanban board, ${filteredTasks.length} tasks`}
          >
            {layout === 'list' ? (
              <BoardList
                tasks={displayOrder}
                stages={statusOptions}
                index={taskIndex}
                selected={selectedTaskId}
                sort={sort}
                onSort={setSort}
                onOpen={(task, trigger) => handleTaskClick(task, undefined, trigger)}
                onMove={handleMoveTask}
                canMove={canWriteTasks && isOnline && !isMovePending}
              />
            ) : canDragTasks ? (
              <DndContext
                sensors={sensors}
                collisionDetection={collisionDetection}
                accessibility={{ announcements, screenReaderInstructions, restoreFocus: false }}
                onDragStart={handleDragStart}
                onDragOver={handleDragOver}
                onDragEnd={handleDragEnd}
                onDragCancel={handleDragCancel}
              >
                <div
                  className={boardColumnGridClassName}
                  style={boardColumnGridStyle}
                  role="group"
                  aria-label="Kanban columns"
                >
                  {visibleColumns.map((column) => (
                    <KanbanColumn
                      compact={layout === 'compact'}
                      key={column.id}
                      id={column.id}
                      title={column.title}
                      tasks={liveTasksByStatus[column.id] ?? []}
                      allTasks={filteredTasks}
                      taskIndex={taskIndex}
                      onTaskClick={handleTaskClick}
                      onTaskStatusChange={handleMoveTask}
                      selectedTaskId={
                        selectedTaskId && taskIndex.get(selectedTaskId)?.status === column.id
                          ? selectedTaskId
                          : null
                      }
                      canChangeStatus={canWriteTasks && isOnline}
                      dragEnabled={canDragTasks && !isMovePending}
                      isDragActive={isDragActive}
                      statusOptions={statusOptions}
                    />
                  ))}
                </div>

                <DragOverlay dropAnimation={null}>
                  {activeTask ? (
                    <div
                      data-board-drag-overlay
                      className="pointer-events-none h-full w-full rounded-md bg-card text-card-foreground shadow-2xl ring-1 ring-border"
                      style={{ contain: 'layout paint' }}
                    >
                      <TaskCard
                        compact={layout === 'compact'}
                        task={activeTask}
                        dragEnabled={false}
                        isDragActive
                      />
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
            ) : (
              <div
                className={boardColumnGridClassName}
                style={boardColumnGridStyle}
                role="group"
                aria-label="Kanban columns"
              >
                {visibleColumns.map((column) => (
                  <KanbanColumn
                    compact={layout === 'compact'}
                    key={column.id}
                    id={column.id}
                    title={column.title}
                    tasks={tasksByStatus[column.id] ?? []}
                    allTasks={filteredTasks}
                    taskIndex={taskIndex}
                    onTaskClick={handleTaskClick}
                    onTaskStatusChange={handleMoveTask}
                    selectedTaskId={
                      selectedTaskId && taskIndex.get(selectedTaskId)?.status === column.id
                        ? selectedTaskId
                        : null
                    }
                    canChangeStatus={canWriteTasks && isOnline}
                    dragEnabled={false}
                    showStatusControls={isMobileLayout}
                    statusOptions={statusOptions}
                  />
                ))}
              </div>
            )}
          </section>

          <aside
            id="board-right-sidebar"
            className="min-w-0"
            aria-label="Board right sidebar"
            hidden={!showOperations || (isDesktopClient && !rightRailOpen)}
          >
            {showOperations && (!isDesktopClient || rightRailOpen) && (
              <Suspense
                fallback={
                  <div className="min-h-24 rounded-md border border-dashed border-border/70" />
                }
              >
                <BoardSidebar
                  onTaskClick={(taskId) => {
                    void handleTaskIdClick(taskId);
                  }}
                />
              </Suspense>
            )}
          </aside>
        </div>

        {showOperations && boardSettings.showDashboard && (
          <section aria-label="Board dashboard">
            {largeBoard && (
              <Button
                className="mt-4"
                variant="light"
                aria-expanded={dashboardOpen}
                aria-controls="board-dashboard-content"
                onClick={() => setDashboardOpen((open) => !open)}
              >
                {dashboardOpen ? 'Hide dashboard' : 'Show dashboard'}
              </Button>
            )}
            <div id="board-dashboard-content" hidden={largeBoard && !dashboardOpen}>
              {largeBoard ? (
                dashboardOpen && dashboard
              ) : (
                <LazyOnVisible
                  className="mt-6 border-t pt-4"
                  fallback={<DashboardLoadingFallback />}
                  minHeight={192}
                  rootMargin="0px 0px"
                >
                  {dashboard}
                </LazyOnVisible>
              )}
            </div>
          </section>
        )}
      </FeatureErrorBoundary>

      {detailOpen && !currentSelectedTask && (
        <UiModal
          opened
          title="Task details"
          returnFocus={false}
          onClose={() => handleDetailClose(false)}
        >
          {detailQuery.error ? (
            <div className="space-y-4">
              <p role="alert">Task details could not be loaded.</p>
              <UiAction loading={detailQuery.isFetching} onClick={() => void detailQuery.refetch()}>
                Retry
              </UiAction>
            </div>
          ) : (
            <p role="status">Loading task details…</p>
          )}
        </UiModal>
      )}
      {detailPanelMounted && (
        <Suspense fallback={null}>
          <TaskDetailPanel
            task={currentSelectedTask}
            open={detailOpen}
            onOpenChange={handleDetailClose}
            readOnly={!canWriteTasks}
            navigationTarget={detailNavigationTarget}
            onPrevious={detailIndex > 0 ? () => visitAdjacent(-1) : undefined}
            onNext={
              detailIndex >= 0 && detailIndex < displayOrder.length - 1
                ? () => visitAdjacent(1)
                : undefined
            }
          />
        </Suspense>
      )}
    </RenameContext.Provider>
  );
}

function DashboardLoadingFallback() {
  return (
    <div
      className="flex min-h-48 items-center justify-center py-8 text-muted-foreground"
      role="status"
    >
      Loading dashboard…
    </div>
  );
}
