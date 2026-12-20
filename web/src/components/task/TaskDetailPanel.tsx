import { ExecutionHandoff } from './ExecutionHandoff';
import { RexViewerButton } from './RexViewerButton';
import { TaskPresence } from './TaskPresence';
import { ExecutionLabel } from './ExecutionLabel';
import { PiHelper } from './PiHelper';
import { useTaskExecutions } from '@/hooks/useTaskExecutions';
import {
  UiPill,
  UiAction,
  UiIconAction,
  UiHeading,
  semanticToneForLegacyColor,
} from '@/components/ui/UiVocabulary';
import { UiTaskSurface } from '@/components/ui/UiOverlay';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { boardProgress } from '@/lib/board-progress';
import { checks } from '@/lib/board-list';
import { Group, Menu, Select, Stack, Tabs, Text, TextInput } from '@mantine/core';
import { useTaskTypes, getTypeIcon } from '@/hooks/useTaskTypes';
import { useFeatureSettings } from '@/hooks/useFeatureSettings';
import { useDebouncedSave } from '@/hooks/useDebouncedSave';
import { registerOpenTaskConflictSurface, resolveTaskConflict } from '@/hooks/useTaskConflicts';
import { ChatPanel } from '@/components/chat/ChatPanel';
import { TaskConflictAlert } from './TaskConflictAlert';
import { ApplyTemplateDialog } from './ApplyTemplateDialog';
import { WorkflowSection } from './WorkflowSection';
import { shouldDefaultTaskDetailToWork } from './TaskWorkView';
import FeatureErrorBoundary from '@/components/shared/FeatureErrorBoundary';
import { useIdentity } from '@/hooks/useIdentity';
import { clientAllowsLocalAgentControls } from '@/lib/client-policy';
import {
  ChevronLeft,
  ChevronRight,
  Archive,
  FileCode,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  X,
} from 'lucide-react';
import type { Task } from '@veritas-kanban/shared';
import { useAddObservation, useDeleteObservation } from '@/hooks/useTasks';
import { PreviewPanel } from './PreviewPanel';
import {
  getAvailableTaskDetailTabs,
  getAvailableTaskWorkspaceModeMetadata,
  getFallbackTaskDetailTabId,
  getTaskWorkspaceDestination,
  getTaskWorkspaceModeTabId,
  isTaskDetailTabAvailable,
  isTaskDetailTabId,
  resolveTaskDetailNavigationTab,
  type TaskDetailObservationInput,
  type TaskDetailNavigationTarget,
  type TaskDetailRenderContext,
  type TaskDetailTabId,
  type TaskWorkspaceModeId,
} from './task-detail-tabs';

interface TaskDetailPanelProps {
  task: Task | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  readOnly?: boolean;
  onPrevious?: () => void;
  onNext?: () => void;
  onRestore?: (taskId: string) => void;
  navigationTarget?: TaskDetailNavigationTarget | null;
}

export type {
  TaskDetailNavigationTarget,
  TaskDetailTabId,
  TaskWorkspaceModeId,
} from './task-detail-tabs';

export function TaskDetailPanel({
  task,
  open,
  onOpenChange,
  readOnly = false,
  onPrevious,
  onNext,
  onRestore,
  navigationTarget,
}: TaskDetailPanelProps) {
  const { data: taskTypes = [] } = useTaskTypes();
  const { settings: featureSettings } = useFeatureSettings();
  const { authContext, hasPermission } = useIdentity();
  const taskSettings = featureSettings.tasks;
  const agentSettings = featureSettings.agents;
  const canUseLocalAgentControls = clientAllowsLocalAgentControls(authContext);
  const { localTask, updateField, isDirty, isSaving, conflict, retryConflict, discardConflict } =
    useDebouncedSave(task, open);
  const [activeTab, setActiveTab] = useState<TaskDetailTabId>('details');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [applyTemplateOpen, setApplyTemplateOpen] = useState(false);
  const [taskChatOpen, setTaskChatOpen] = useState(false);
  const [chatModalOpen, setChatModalOpen] = useState(false);
  const chatTriggerRef = useRef<HTMLButtonElement>(null);
  const chatInvokerRef = useRef<HTMLElement | null>(null);
  const wasChatOpen = useRef(false);
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [timelineAttemptId, setTimelineAttemptId] = useState<string | null>(null);
  const [timelineEventId, setTimelineEventId] = useState<string | null>(null);
  const lastDefaultedTaskIdRef = useRef<string | undefined>(undefined);
  const lastTabByModeRef = useRef<Partial<Record<TaskWorkspaceModeId, TaskDetailTabId>>>({});
  const addObservation = useAddObservation();
  const deleteObservation = useDeleteObservation();
  const [moreOpen, setMoreOpen] = useState(false);
  const nestedOverlayOpen =
    moreOpen || previewOpen || applyTemplateOpen || taskChatOpen || workflowOpen;
  const activeTaskId = localTask?.id;

  useEffect(() => {
    const closed = wasChatOpen.current && !taskChatOpen;
    wasChatOpen.current = taskChatOpen;
    if (closed && open) {
      const frame = requestAnimationFrame(() => {
        const invoker = chatInvokerRef.current;
        if (invoker?.isConnected) invoker.focus();
        if (document.activeElement !== invoker) chatTriggerRef.current?.focus();
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [taskChatOpen, open]);

  const openTaskChat = (invoker?: HTMLElement) => {
    chatInvokerRef.current =
      invoker ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setTaskChatOpen(true);
  };

  useEffect(() => {
    if (!open || !activeTaskId) return;
    return registerOpenTaskConflictSurface(activeTaskId);
  }, [activeTaskId, open]);

  useEffect(() => {
    if (!open) setExpanded(false);
  }, [open]);

  const isCodeTask = localTask?.type === 'code';
  const hasWorktree = !!localTask?.git?.worktreePath;
  const defaultTab = localTask && shouldDefaultTaskDetailToWork(localTask) ? 'work' : 'details';
  const tabAvailabilityContext = useMemo(
    () => ({
      isCodeTask,
      hasWorktree,
      attachmentsEnabled: taskSettings.enableAttachments,
      dependenciesEnabled: taskSettings.enableDependencies,
    }),
    [hasWorktree, isCodeTask, taskSettings.enableAttachments, taskSettings.enableDependencies]
  );
  const canReadTelemetry = hasPermission('telemetry:read');
  const visibleTabs = useMemo(
    () =>
      getAvailableTaskDetailTabs(tabAvailabilityContext).filter(
        (tab) => canReadTelemetry || (tab.id !== 'timeline' && tab.id !== 'metrics')
      ),
    [tabAvailabilityContext, canReadTelemetry]
  );
  const fallbackTab = getFallbackTaskDetailTabId(visibleTabs, defaultTab);
  const workspaceModes = useMemo(
    () => getAvailableTaskWorkspaceModeMetadata(visibleTabs),
    [visibleTabs]
  );
  const activeMode = getTaskWorkspaceDestination(activeTab).mode;
  const execution = useTaskExecutions(open && activeMode === 'run').get(activeTaskId ?? '');
  const activeModeMetadata = workspaceModes.find((mode) => mode.id === activeMode);
  const activeModeTabs = useMemo(
    () =>
      activeModeMetadata?.sections.flatMap((section) => {
        const tab = visibleTabs.find((candidate) => candidate.id === section);
        return tab ? [tab] : [];
      }) ?? [],
    [activeModeMetadata, visibleTabs]
  );
  const activeTabMetadata = visibleTabs.find((tab) => tab.id === activeTab);

  const addObservationForTask = useMemo(
    () => async (data: TaskDetailObservationInput) => {
      if (!localTask) return;
      await addObservation.mutateAsync({ taskId: localTask.id, data });
    },
    [addObservation, localTask]
  );
  const deleteObservationForTask = useMemo(
    () => async (observationId: string) => {
      if (!localTask) return;
      await deleteObservation.mutateAsync({
        taskId: localTask.id,
        observationId,
      });
    },
    [deleteObservation, localTask]
  );

  useEffect(() => {
    const activeTabAvailable = isTaskDetailTabAvailable(visibleTabs, activeTab);
    if (!activeTabAvailable) {
      setActiveTab(fallbackTab);
    }
  }, [activeTab, fallbackTab, visibleTabs]);

  useEffect(() => {
    lastTabByModeRef.current[activeMode] = activeTab;
  }, [activeMode, activeTab]);

  useEffect(() => {
    if (!activeTaskId) {
      lastDefaultedTaskIdRef.current = undefined;
      setTimelineAttemptId(null);
      setTimelineEventId(null);
      return;
    }
    if (lastDefaultedTaskIdRef.current === activeTaskId) return;
    lastDefaultedTaskIdRef.current = activeTaskId;
    setMoreOpen(false);
    lastTabByModeRef.current = {};
    setTimelineAttemptId(null);
    setTimelineEventId(null);
    setActiveTab(fallbackTab);
  }, [activeTaskId, fallbackTab]);

  useEffect(() => {
    if (!activeTaskId || !navigationTarget) return;
    if (navigationTarget.chat) setTaskChatOpen(true);
    if (navigationTarget.timelineAttemptId !== undefined) {
      setTimelineAttemptId(navigationTarget.timelineAttemptId ?? null);
      if (navigationTarget.timelineEventId === undefined) {
        setTimelineEventId(null);
      }
    }
    if (navigationTarget.timelineEventId !== undefined) {
      setTimelineEventId(navigationTarget.timelineEventId ?? null);
    }
    const targetTab = resolveTaskDetailNavigationTab(navigationTarget, visibleTabs);
    if (targetTab) setActiveTab(targetTab);
    else if (
      !canReadTelemetry &&
      (navigationTarget.tab === 'timeline' || navigationTarget.tab === 'metrics')
    )
      setActiveTab('edits');
    // The same task can stay mounted between links. A disabled target must
    // resolve to the task default instead of retaining the previous section.
    else if (navigationTarget.tab) setActiveTab(fallbackTab);
  }, [activeTaskId, navigationTarget, visibleTabs, canReadTelemetry, fallbackTab]);

  if (!localTask) return null;

  const resultsReviewStatus = !isCodeTask
    ? null
    : localTask.review?.decision === 'approved'
      ? { label: 'Approved', color: 'green' }
      : localTask.review?.decision === 'changes-requested'
        ? { label: 'Changes required', color: 'yellow' }
        : localTask.review?.decision === 'rejected'
          ? { label: 'Rejected', color: 'red' }
          : localTask.status === 'done'
            ? { label: 'Complete', color: 'green' }
            : !hasWorktree
              ? { label: 'Worktree required', color: 'gray' }
              : { label: 'Decision needed', color: 'yellow' };
  const { complete, total } = checks(localTask);
  const progress = boardProgress(localTask, '');
  const openFindingCount =
    localTask.review?.decision === 'approved' ||
    localTask.status === 'done' ||
    localTask.status === 'cancelled'
      ? 0
      : (localTask.reviewComments?.length ?? 0);

  const selectWorkspaceMode = (mode: TaskWorkspaceModeId) => {
    const nextTab = getTaskWorkspaceModeTabId(
      visibleTabs,
      mode,
      mode === 'results' && timelineAttemptId ? 'evidence' : lastTabByModeRef.current[mode]
    );
    if (nextTab) setActiveTab(nextTab);
  };

  const setTimelineAttemptTarget = (attemptId: string | null) => {
    setTimelineAttemptId(attemptId);
    setTimelineEventId(null);
  };

  // Get current type info
  const currentType = taskTypes.find((t) => t.id === localTask.type);
  const TypeIconComponent = currentType ? getTypeIcon(currentType.icon) : null;
  const typeLabel = currentType ? currentType.label : localTask.type;
  const tabRenderContext: TaskDetailRenderContext = {
    ...tabAvailabilityContext,
    pendingEdits: isDirty || isSaving || !!conflict,
    task: localTask,
    readOnly,
    executionState: execution?.state,
    timelineAttemptId,
    reviewRevision: navigationTarget?.reviewRevision,
    timelineEventId,
    updateField,
    onClose: () => onOpenChange(false),
    onRestore,
    setActiveTab: (tab) =>
      setActiveTab(!canReadTelemetry && (tab === 'timeline' || tab === 'metrics') ? 'edits' : tab),
    openTaskChat,
    openWorkflow: () => setWorkflowOpen(true),
    setTimelineAttemptId: setTimelineAttemptTarget,
    addObservation: addObservationForTask,
    deleteObservation: deleteObservationForTask,
  };

  return (
    <UiTaskSurface
      closeOnEscape={!nestedOverlayOpen}
      onClose={() => onOpenChange(false)}
      opened={open}
      label={`Task workspace: ${localTask.title}`}
      expanded={expanded}
      chatOpen={taskChatOpen}
      trapFocus={!previewOpen && !applyTemplateOpen && !workflowOpen && !chatModalOpen}
    >
      <Stack gap={0} className="min-h-0 flex-1 overflow-hidden">
        <header className="vk-task-workspace-header flex-shrink-0 border-b">
          <Group gap="xs" justify="space-between" wrap="wrap" className="text-muted-foreground">
            <Group gap="xs" wrap="nowrap">
              {(onPrevious || onNext) && (
                <>
                  <UiIconAction
                    variant="quiet"
                    aria-label="Previous task"
                    disabled={!onPrevious || isDirty || isSaving}
                    onClick={onPrevious}
                  >
                    <ChevronLeft className="size-4" />
                  </UiIconAction>
                  <UiIconAction
                    variant="quiet"
                    aria-label="Next task"
                    disabled={!onNext || isDirty || isSaving}
                    onClick={onNext}
                  >
                    <ChevronRight className="size-4" />
                  </UiIconAction>
                </>
              )}
              {TypeIconComponent && <TypeIconComponent className="h-4 w-4" />}
              <Text size="sm">{typeLabel} Task</Text>
            </Group>
            <Group gap="xs" wrap="wrap">
              {readOnly &&
                (onRestore ? (
                  <UiPill leftSection={<Archive className="h-3 w-3" />}>Archived</UiPill>
                ) : (
                  <UiPill>Read-only</UiPill>
                ))}
              {!readOnly && isDirty && (
                <Text size="xs" c="yellow.5">
                  {isSaving ? 'Saving...' : 'Unsaved changes'}
                </Text>
              )}
              <UiAction
                ref={chatTriggerRef}
                variant="quiet"
                onClick={(event) => openTaskChat(event.currentTarget)}
                leftSection={<MessageSquare className="h-3.5 w-3.5" />}
              >
                Chat
              </UiAction>
              <UiIconAction
                variant="quiet"
                aria-label={expanded ? 'Exit expanded task workspace' : 'Expand task workspace'}
                aria-pressed={expanded}
                title={expanded ? 'Exit expanded workspace' : 'Expand workspace'}
                onClick={() => setExpanded((current) => !current)}
              >
                {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </UiIconAction>
              <UiIconAction
                variant="quiet"
                aria-label="Close task workspace"
                onClick={() => onOpenChange(false)}
              >
                <X className="h-4 w-4" />
              </UiIconAction>
            </Group>
          </Group>
          <div className="mt-1 text-lg font-semibold text-foreground">
            {readOnly ? (
              <Text component="span" size="lg" fw={600} className="break-words">
                {localTask.title}
              </Text>
            ) : (
              <TextInput
                value={localTask.title}
                onChange={(e) => updateField('title', e.currentTarget.value)}
                variant="unstyled"
                placeholder="Task title..."
                aria-label="Task title"
                classNames={{
                  input: 'text-lg font-semibold text-foreground',
                }}
              />
            )}
          </div>
          {(progress || total > 0) && (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <span className="min-w-0 truncate" title={progress}>
                {localTask.status === 'blocked' && progress !== 'Blocked' ? 'Blocked · ' : ''}
                {progress}
              </span>
              {total > 0 && (
                <span className="shrink-0 tabular-nums">
                  {complete}/{total} checks
                </span>
              )}
            </div>
          )}
          {open && (
            <TaskPresence
              key={localTask.id}
              taskId={localTask.id}
              editing={!readOnly && (isDirty || isSaving)}
            />
          )}
        </header>

        {conflict && (
          <TaskConflictAlert
            draft={localTask}
            conflict={conflict}
            taskTitle={localTask.title}
            onRetry={retryConflict}
            onDiscard={discardConflict}
            onDismiss={() => resolveTaskConflict(localTask.id)}
          />
        )}

        <div className="vk-task-workspace-layout flex min-h-0 flex-1 overflow-hidden">
          <div className="vk-task-workspace-main flex flex-col min-h-0 min-w-0 flex-1 overflow-hidden">
            <nav
              aria-label="Task workspace modes"
              data-testid="task-workspace-mode-navigation"
              className="vk-task-workspace-navigation flex flex-shrink-0 flex-wrap items-center gap-1 border-b"
            >
              {workspaceModes
                .filter((mode) => mode.id !== 'run' && mode.id !== 'overview' && !mode.disabled)
                .map((mode) => (
                  <UiAction
                    key={mode.id}
                    variant={activeMode === mode.id ? 'secondary' : 'quiet'}
                    aria-current={activeMode === mode.id ? 'page' : undefined}
                    onClick={() => selectWorkspaceMode(mode.id)}
                  >
                    {mode.label}
                  </UiAction>
                ))}
              <Menu
                opened={moreOpen}
                onChange={setMoreOpen}
                withinPortal={false}
                position="bottom-end"
                returnFocus
              >
                <Menu.Target>
                  <UiAction
                    variant={
                      activeMode === 'run' || activeMode === 'overview' ? 'secondary' : 'quiet'
                    }
                    aria-current={
                      activeMode === 'run' || activeMode === 'overview' ? 'page' : undefined
                    }
                  >
                    More
                  </UiAction>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => selectWorkspaceMode('overview')}>Overview</Menu.Item>
                  {workspaceModes.some((mode) => mode.id === 'run' && !mode.disabled) && (
                    <Menu.Item onClick={() => selectWorkspaceMode('run')}>Run</Menu.Item>
                  )}
                  {isTaskDetailTabAvailable(visibleTabs, 'work-products') && (
                    <Menu.Item onClick={() => setActiveTab('work-products')}>Handoff</Menu.Item>
                  )}
                  {isTaskDetailTabAvailable(visibleTabs, 'git') && (
                    <Menu.Item onClick={() => setActiveTab('git')}>Git</Menu.Item>
                  )}
                </Menu.Dropdown>
              </Menu>
            </nav>
            <Tabs
              value={activeTab}
              onChange={(value) => {
                if (isTaskDetailTabId(value)) setActiveTab(value);
              }}
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            >
              <div className="vk-task-workspace-section-header flex-shrink-0 border-b">
                <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
                  <div className="min-w-0">
                    <UiHeading id="task-workspace-mode-heading">
                      {activeModeMetadata?.label ?? 'Workspace'}
                    </UiHeading>
                  </div>
                  <Group gap="xs" wrap="wrap">
                    {open &&
                      !readOnly &&
                      canUseLocalAgentControls &&
                      hasPermission('agent:write') && (
                        <PiHelper
                          key={localTask.id}
                          taskId={localTask.id}
                          visible={activeMode === 'run'}
                        />
                      )}
                    {!readOnly &&
                      canUseLocalAgentControls &&
                      activeMode === 'run' &&
                      localTask.attempt?.status === 'running' &&
                      (!timelineAttemptId || timelineAttemptId === localTask.attempt.id) && (
                        <ExecutionHandoff
                          key={localTask.attempt.id}
                          taskId={localTask.id}
                          attemptId={localTask.attempt.id}
                        />
                      )}
                    {activeMode === 'run' &&
                      (execution || navigationTarget?.rexViewer) &&
                      (!timelineAttemptId || timelineAttemptId === localTask.attempt?.id) && (
                        <>
                          {execution && <ExecutionLabel execution={execution} />}
                          {!readOnly &&
                            canUseLocalAgentControls &&
                            localTask.attempt &&
                            ((localTask.attempt.status === 'running' &&
                              localTask.git?.worktreePath) ||
                              navigationTarget?.rexViewer) && (
                              <RexViewerButton
                                viewerId={navigationTarget?.rexViewer}
                                key={localTask.attempt.id + (navigationTarget?.rexViewer ?? '')}
                                taskId={localTask.id}
                                attemptId={localTask.attempt.id}
                              />
                            )}
                        </>
                      )}
                    {activeMode === 'run' && (
                      <UiPill>Task: {localTask.status.replaceAll('-', ' ')}</UiPill>
                    )}
                    {activeMode === 'results' && resultsReviewStatus && (
                      <>
                        <UiPill
                          kind="status"
                          tone={semanticToneForLegacyColor(resultsReviewStatus.color)}
                        >
                          Review: {resultsReviewStatus.label}
                        </UiPill>
                        {openFindingCount > 0 && (
                          <UiPill kind="status" tone="warning">
                            {openFindingCount} open finding{openFindingCount === 1 ? '' : 's'}
                          </UiPill>
                        )}
                      </>
                    )}
                    {!readOnly && activeMode === 'plan' && (
                      <UiAction
                        variant="secondary"
                        onClick={() => setApplyTemplateOpen(true)}
                        leftSection={<FileCode className="h-3 w-3" />}
                      >
                        Template
                      </UiAction>
                    )}
                    {!readOnly &&
                      activeMode === 'run' &&
                      activeTab === 'git' &&
                      isCodeTask &&
                      localTask.git?.repo &&
                      agentSettings.enablePreview &&
                      canUseLocalAgentControls && (
                        <UiAction
                          variant="secondary"
                          onClick={() => setPreviewOpen(true)}
                          leftSection={<Monitor className="h-3 w-3" />}
                        >
                          Preview
                        </UiAction>
                      )}
                  </Group>
                </Group>

                {activeModeTabs.length > 1 && (
                  <>
                    <Tabs.List
                      aria-label={`${activeModeMetadata?.label ?? 'Workspace'} sections`}
                      className="vk-task-workspace-sections mt-3 w-full justify-start"
                    >
                      {activeModeTabs.map((tab) => {
                        const Icon = tab.Icon;
                        return (
                          <Tabs.Tab
                            key={tab.id}
                            value={tab.id}
                            disabled={tab.disabled}
                            className="flex-none px-3"
                            leftSection={Icon ? <Icon className="h-3 w-3" /> : undefined}
                          >
                            {tab.label}
                          </Tabs.Tab>
                        );
                      })}
                    </Tabs.List>
                    <Select
                      label={`${activeModeMetadata?.label ?? 'Workspace'} section`}
                      value={activeTab}
                      data={activeModeTabs.map((tab) => ({
                        value: tab.id,
                        label: tab.label,
                        disabled: tab.disabled,
                      }))}
                      onChange={(value) => {
                        if (isTaskDetailTabId(value)) setActiveTab(value);
                      }}
                      allowDeselect={false}
                      className="vk-task-workspace-selector mt-3"
                    />
                  </>
                )}
              </div>

              <div
                className="veritas-overlay-scroll vk-task-workspace-body min-h-0 flex-1 overflow-y-scroll overscroll-contain"
                data-testid="task-detail-scroll-region"
                aria-labelledby="task-workspace-mode-heading task-workspace-section-heading"
                tabIndex={0}
              >
                <Text id="task-workspace-section-heading" component="h3" className="sr-only">
                  {activeTabMetadata?.label ?? 'Task details'}
                </Text>
                {activeTab === 'edits' && !canReadTelemetry && (
                  <Text size="sm" c="dimmed">
                    Run timeline and metrics are unavailable with your current access.
                  </Text>
                )}
                {visibleTabs.map((tab) => {
                  const tabContent = (
                    <Suspense
                      fallback={
                        <Text size="sm" c="dimmed">
                          Loading {tab.label}...
                        </Text>
                      }
                    >
                      {(tab.id !== 'edits' || (open && activeTab === 'edits')) &&
                        tab.render(tabRenderContext)}
                    </Suspense>
                  );

                  return (
                    <Tabs.Panel key={tab.id} value={tab.id} className="mt-0 min-h-full">
                      {tab.fallbackTitle ? (
                        <FeatureErrorBoundary fallbackTitle={tab.fallbackTitle}>
                          {tabContent}
                        </FeatureErrorBoundary>
                      ) : (
                        tabContent
                      )}
                    </Tabs.Panel>
                  );
                })}
              </div>
            </Tabs>
          </div>
          <aside
            className="vk-task-chat-dock"
            hidden={!taskChatOpen}
            aria-label="Task conversation dock"
          >
            <ChatPanel
              key={localTask.id}
              open={open && taskChatOpen && localTask.id === task?.id}
              onOpenChange={setTaskChatOpen}
              onModalOpenChange={setChatModalOpen}
              taskId={localTask.id}
              variant="inline"
            />
          </aside>
        </div>
      </Stack>

      {/* Preview Panel */}
      {localTask && (
        <PreviewPanel task={localTask} open={previewOpen} onOpenChange={setPreviewOpen} />
      )}

      {/* Apply Template Dialog */}
      {localTask && (
        <ApplyTemplateDialog
          task={localTask}
          open={applyTemplateOpen}
          onOpenChange={setApplyTemplateOpen}
        />
      )}

      {/* Workflow Section */}
      {localTask && (
        <WorkflowSection task={localTask} open={workflowOpen} onOpenChange={setWorkflowOpen} />
      )}
    </UiTaskSurface>
  );
}
