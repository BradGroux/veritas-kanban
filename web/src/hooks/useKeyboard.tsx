import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useRef,
  type ReactNode,
} from 'react';
import {
  DEFAULT_FEATURE_SETTINGS,
  normalizeBoardColumns,
  sortTasksByBoardPosition,
  type Task,
  type TaskStatus,
} from '@veritas-kanban/shared';
import { toast } from './useToast';
import { useFeatureSettings } from './useFeatureSettings';

interface KeyboardContextValue {
  // Dialog triggers
  openCreateDialog: (templateId?: string) => void;
  setOpenCreateDialog: (fn: (templateId?: string) => void) => void;
  openHelpDialog: () => void;
  closeHelpDialog: () => void;
  isHelpOpen: boolean;

  // Chat panel
  openChatPanel: () => void;
  setOpenChatPanel: (fn: () => void) => void;

  // Task selection
  selectedTaskId: string | null;
  setSelectedTaskId: (id: string | null) => void;

  columns: ReturnType<typeof normalizeBoardColumns>;

  // Task list for navigation
  tasks: Task[];
  setTasks: (tasks: Task[], ordered?: boolean) => void;

  // Callbacks (using refs to avoid re-render loops)
  setOnOpenTask: (fn: ((task: Task) => void) | null) => void;
  setOnRename: (fn: ((task: Task) => void) | null) => void;
  setOnMoveTask: (fn: ((taskId: string, status: TaskStatus) => void) | null) => void;
}

const KeyboardContext = createContext<KeyboardContextValue | null>(null);

function getColumnForShortcut(key: string, columns: Array<{ id: TaskStatus }>): TaskStatus | null {
  const index = Number.parseInt(key, 10) - 1;
  return Number.isInteger(index) && index >= 0 && index < columns.length ? columns[index].id : null;
}

export function KeyboardProvider({ children }: { children: ReactNode }) {
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [tasks, updateTasks] = useState<Task[]>([]);
  const [ordered, setOrdered] = useState(false);
  const setTasks = useCallback((next: Task[], asDisplayed = false) => {
    setOrdered(asDisplayed);
    updateTasks(next);
    setSelectedTaskId((id) => (id && next.some((task) => task.id === id) ? id : null));
  }, []);
  const { settings } = useFeatureSettings();
  const columns = useMemo(
    () => normalizeBoardColumns(settings.board?.columns ?? DEFAULT_FEATURE_SETTINGS.board.columns),
    [settings.board?.columns]
  );

  // Use refs for callbacks to avoid re-render loops
  const openCreateDialogRef = useRef<((templateId?: string) => void) | null>(null);
  const openChatPanelRef = useRef<(() => void) | null>(null);
  const onOpenTaskRef = useRef<((task: Task) => void) | null>(null);
  const rename = useRef<((task: Task) => void) | null>(null);
  const setOnRename = useCallback((fn: ((task: Task) => void) | null) => {
    rename.current = fn;
  }, []);
  const onMoveTaskRef = useRef<((taskId: string, status: TaskStatus) => void) | null>(null);

  const openCreateDialog = useCallback((templateId?: string) => {
    openCreateDialogRef.current?.(templateId);
  }, []);

  const setOpenCreateDialog = useCallback((fn: (templateId?: string) => void) => {
    openCreateDialogRef.current = fn;
  }, []);

  const openChatPanel = useCallback(() => {
    openChatPanelRef.current?.();
  }, []);

  const setOpenChatPanel = useCallback((fn: () => void) => {
    openChatPanelRef.current = fn;
  }, []);

  const openHelpDialog = useCallback(() => {
    setIsHelpOpen(true);
  }, []);

  const closeHelpDialog = useCallback(() => {
    setIsHelpOpen(false);
  }, []);

  const setOnOpenTask = useCallback((fn: ((task: Task) => void) | null) => {
    onOpenTaskRef.current = fn;
  }, []);

  const setOnMoveTask = useCallback((fn: ((taskId: string, status: TaskStatus) => void) | null) => {
    onMoveTaskRef.current = fn;
  }, []);

  // Match the rendered column order and the board's canonical rank/position order.
  // Compute once per snapshot, rather than sorting during each keystroke.
  const taskList = useMemo(
    () =>
      ordered
        ? tasks
        : columns.flatMap((column) =>
            sortTasksByBoardPosition(tasks.filter((task) => task.status === column.id))
          ),
    [columns, tasks, ordered]
  );

  // Keyboard event handler
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Native controls and composite widgets own their keyboard interaction.
      // In particular, preventing Enter here suppresses a focused button's click.
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        target?.isContentEditable ||
        (!target?.matches('[data-task-id]') &&
          target?.closest(
            'input, textarea, select, button, a[href], summary, [role="button"], [role="link"], [role="switch"], [role="checkbox"], [role="radio"], [role="combobox"], [role="listbox"], [role="option"], [role="slider"], [role="spinbutton"], [role="tab"], [role="menuitem"]'
          ))
      ) {
        return;
      }

      // The board stays mounted behind in-window pages. Let the active page
      // handle Escape and keep shortcuts from mutating a hidden task.
      if (document.querySelector('[data-workspace-page][data-overlay-active]')) return;

      // Modal surfaces own every key, including Escape. A pending submit can
      // disable the focused button and move focus to body; that must not let
      // the board shortcut clear the task behind the still-open confirmation.
      const dialogOpen = Array.from(
        document.querySelectorAll(
          '[role="dialog"], [aria-modal="true"], [data-slot="dialog-content"], [data-slot="sheet-content"], [data-slot="alert-dialog-content"]'
        )
      ).some((element) => {
        const style = window.getComputedStyle(element);
        return style.visibility !== 'hidden' && style.display !== 'none';
      });
      if (dialogOpen) {
        return;
      }

      const focused = target?.dataset.taskId;
      if (focused && (e.key === 'Enter' || e.key === ' ')) return;
      const active = focused ?? selectedTaskId;
      const currentIndex = active ? taskList.findIndex((t) => t.id === active) : -1;

      // Cmd+Shift+C (or Ctrl+Shift+C on Windows/Linux) - Toggle chat panel
      if (e.metaKey !== e.ctrlKey && !e.altKey && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        openChatPanel();
        return;
      }

      // Unregistered modifiers belong to the platform or focused application.
      // Shift is permitted only for '?' so shortcut help remains reachable.
      if (e.metaKey || e.ctrlKey || e.altKey || (e.shiftKey && e.key !== '?')) return;

      if (['F2', '[', ']', 'd'].includes(e.key)) {
        const task = taskList[currentIndex];
        if (!task || !onMoveTaskRef.current) return;
        e.preventDefault();
        if (e.repeat) return;
        if (e.key === 'F2') {
          rename.current?.(task);
          return;
        }
        const index = columns.findIndex((c) => c.id === task.status);
        const destination =
          e.key === 'd'
            ? columns.find((c) => c.id === 'done')
            : index < 0
              ? undefined
              : columns[index + (e.key === '[' ? -1 : 1)];
        if (destination && destination.id !== task.status) {
          setSelectedTaskId(task.id);
          onMoveTaskRef.current(task.id, destination.id);
        } else
          toast({ title: 'No available move', description: 'Choose another stage on the board.' });
        return;
      }
      switch (e.key) {
        case 'c':
          e.preventDefault();
          openCreateDialog();
          break;

        case '?':
          e.preventDefault();
          setIsHelpOpen((prev) => !prev);
          break;

        case 'Escape':
          e.preventDefault();
          if (isHelpOpen) {
            setIsHelpOpen(false);
          } else {
            setSelectedTaskId(null);
            if (focused) target?.blur();
          }
          break;

        case 'j':
        case 'ArrowDown':
          e.preventDefault();
          if (taskList.length > 0) {
            const nextIndex = currentIndex < taskList.length - 1 ? currentIndex + 1 : 0;
            setSelectedTaskId(taskList[nextIndex].id);
          }
          break;

        case 'k':
        case 'ArrowUp':
          e.preventDefault();
          if (taskList.length > 0) {
            const prevIndex = currentIndex > 0 ? currentIndex - 1 : taskList.length - 1;
            setSelectedTaskId(taskList[prevIndex].id);
          }
          break;

        case 'Enter':
          e.preventDefault();
          if (selectedTaskId && onOpenTaskRef.current) {
            const task = taskList.find((t) => t.id === selectedTaskId);
            if (task) {
              onOpenTaskRef.current(task);
            }
          }
          break;

        case '1':
        case '2':
        case '3':
        case '4':
        case '5':
        case '6':
        case '7':
        case '8':
        case '9': {
          e.preventDefault();
          const newStatus = getColumnForShortcut(e.key, columns);
          if (!newStatus) {
            toast({
              title: 'No column for shortcut',
              description: `Column ${e.key} is not configured on this board`,
            });
            return;
          }
          if (active && currentIndex >= 0 && onMoveTaskRef.current) {
            onMoveTaskRef.current(active, newStatus);
          } else {
            // Show toast when no task is selected
            toast({
              title: 'No task selected',
              description: 'Use j/k or arrow keys to select a task first',
            });
          }
          break;
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [taskList, selectedTaskId, isHelpOpen, openCreateDialog, openChatPanel, columns]);

  const value = useMemo<KeyboardContextValue>(
    () => ({
      openCreateDialog,
      setOpenCreateDialog,
      openChatPanel,
      setOpenChatPanel,
      openHelpDialog,
      closeHelpDialog,
      isHelpOpen,
      selectedTaskId,
      setSelectedTaskId,
      columns,
      tasks,
      setTasks,
      setOnOpenTask,
      setOnRename,
      setOnMoveTask,
    }),
    [
      openCreateDialog,
      setOpenCreateDialog,
      openChatPanel,
      setOpenChatPanel,
      openHelpDialog,
      closeHelpDialog,
      isHelpOpen,
      selectedTaskId,
      setSelectedTaskId,
      columns,
      tasks,
      setTasks,
      setOnOpenTask,
      setOnRename,
      setOnMoveTask,
    ]
  );

  return <KeyboardContext.Provider value={value}>{children}</KeyboardContext.Provider>;
}

export function useKeyboard() {
  const context = useContext(KeyboardContext);
  if (!context) {
    throw new Error('useKeyboard must be used within KeyboardProvider');
  }
  return context;
}
