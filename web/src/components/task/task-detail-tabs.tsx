import { ResultHistoryPanel } from './ResultHistoryPanel';
import { ReviewHistory } from './HumanReview';
import { lazy, type ReactNode } from 'react';
import {
  BarChart3,
  Bot,
  BriefcaseBusiness,
  ClipboardCheck,
  Eye,
  FileDiff,
  Files,
  GitBranch,
  History,
  Network,
  NotebookPen,
  Paperclip,
  ShieldCheck,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import type { ObservationType, ReviewComment, ReviewState, Task } from '@veritas-kanban/shared';
import {
  getAvailableTaskDetailTabMetadata,
  getAvailableTaskWorkspaceModeMetadata,
  getFallbackTaskDetailTabId,
  getTaskWorkspaceDestination,
  getTaskWorkspaceModeTabId,
  isTaskDetailTabAvailable,
  isTaskDetailTabId,
  isTaskWorkspaceModeId,
  resolveTaskDetailNavigationTab,
  TASK_WORKSPACE_MODE_METADATA,
  TASK_DETAIL_TAB_METADATA,
  type AvailableTaskDetailTabMetadata,
  type TaskDetailAvailabilityContext,
  type TaskDetailTabIcon,
  type TaskDetailTabId,
  type TaskDetailTabMetadata,
} from '@/lib/task-detail-tabs';
import { TaskDetailsTab } from './detail/TaskDetailsTab';
import { TaskWorkView } from './TaskWorkView';

const AgentPanel = lazy(() => import('./AgentPanel').then((mod) => ({ default: mod.AgentPanel })));
const AgentRunTimelinePanel = lazy(() =>
  import('./AgentRunTimelinePanel').then((mod) => ({ default: mod.AgentRunTimelinePanel }))
);
const AttachmentsSection = lazy(() =>
  import('./AttachmentsSection').then((mod) => ({ default: mod.AttachmentsSection }))
);
const DependenciesSection = lazy(() =>
  import('./DependenciesSection').then((mod) => ({ default: mod.DependenciesSection }))
);
const DiffViewer = lazy(() => import('./DiffViewer').then((mod) => ({ default: mod.DiffViewer })));
const EvidenceTimelinePanel = lazy(() =>
  import('@/components/evidence/EvidenceTimelinePanel').then((mod) => ({
    default: mod.EvidenceTimelinePanel,
  }))
);
const CommitEvidencePanel = lazy(() =>
  import('./CommitEvidencePanel').then((mod) => ({ default: mod.CommitEvidencePanel }))
);
const GitSection = lazy(() => import('./GitSection').then((mod) => ({ default: mod.GitSection })));
const ObservationsSection = lazy(() =>
  import('./ObservationsSection').then((mod) => ({ default: mod.ObservationsSection }))
);
const ProgressTab = lazy(() =>
  import('./detail/ProgressTab').then((mod) => ({ default: mod.ProgressTab }))
);
const ReviewPanel = lazy(() =>
  import('./ReviewPanel').then((mod) => ({ default: mod.ReviewPanel }))
);
const RunAccessSection = lazy(() =>
  import('./RunAccessSection').then((mod) => ({ default: mod.RunAccessSection }))
);
const RunWorkflowPanel = lazy(() =>
  import('./RunWorkflowPanel').then((mod) => ({ default: mod.RunWorkflowPanel }))
);
const TaskMetricsPanel = lazy(() =>
  import('./TaskMetricsPanel').then((mod) => ({ default: mod.TaskMetricsPanel }))
);
const TaskResultsProductsSection = lazy(() =>
  import('./TaskResultsProductsSection').then((mod) => ({
    default: mod.TaskResultsProductsSection,
  }))
);
const TaskEdits = lazy(() => import('./TaskEdits').then((mod) => ({ default: mod.TaskEdits })));
const VerificationSection = lazy(() =>
  import('./VerificationSection').then((mod) => ({ default: mod.VerificationSection }))
);

export type {
  TaskDetailAvailabilityContext,
  TaskDetailNavigationTarget,
  TaskDetailTabId,
  TaskWorkspaceModeId,
} from '@/lib/task-detail-tabs';
export {
  getAvailableTaskWorkspaceModeMetadata,
  getFallbackTaskDetailTabId,
  getTaskWorkspaceDestination,
  getTaskWorkspaceModeTabId,
  isTaskDetailTabAvailable,
  isTaskDetailTabId,
  isTaskWorkspaceModeId,
  resolveTaskDetailNavigationTab,
  TASK_WORKSPACE_MODE_METADATA,
};

export interface TaskDetailObservationInput {
  type: ObservationType;
  content: string;
  score: number;
  agent?: string;
}

export interface TaskDetailRenderContext extends TaskDetailAvailabilityContext {
  task: Task;
  pendingEdits: boolean;
  executionState?: string;
  readOnly: boolean;
  timelineAttemptId: string | null;
  reviewRevision?: number;
  timelineEventId: string | null;
  updateField: <K extends keyof Task>(field: K, value: Task[K]) => void;
  onClose: () => void;
  onRestore?: (taskId: string) => void;
  setActiveTab: (tab: TaskDetailTabId) => void;
  openTaskChat: (invoker?: HTMLElement) => void;
  openWorkflow: () => void;
  setTimelineAttemptId: (attemptId: string | null) => void;
  addObservation: (data: TaskDetailObservationInput) => Promise<void>;
  deleteObservation: (observationId: string) => Promise<void>;
}

export interface TaskDetailTabDefinition extends TaskDetailTabMetadata {
  Icon?: LucideIcon;
  render: (context: TaskDetailRenderContext) => ReactNode;
}

export type AvailableTaskDetailTab = TaskDetailTabDefinition &
  Pick<AvailableTaskDetailTabMetadata, 'disabled'>;

const TAB_ICONS: Record<TaskDetailTabIcon, LucideIcon> = {
  BarChart3,
  Bot,
  BriefcaseBusiness,
  ClipboardCheck,
  Eye,
  FileDiff,
  Files,
  GitBranch,
  History,
  Network,
  NotebookPen,
  Paperclip,
  ShieldCheck,
  Workflow,
};

const TAB_RENDERERS: Record<TaskDetailTabId, (context: TaskDetailRenderContext) => ReactNode> = {
  work: ({ task, isCodeTask, readOnly, setActiveTab, openTaskChat, openWorkflow }) => (
    <TaskWorkView
      task={task}
      isCodeTask={isCodeTask}
      readOnly={readOnly}
      onOpenTab={setActiveTab}
      onOpenChat={openTaskChat}
      onOpenWorkflow={openWorkflow}
    />
  ),
  details: ({
    task,
    pendingEdits,
    setActiveTab,
    setTimelineAttemptId,
    updateField,
    onClose,
    readOnly,
    onRestore,
  }) => (
    <TaskDetailsTab
      pendingEdits={pendingEdits}
      onEvidence={() => {
        setTimelineAttemptId(null);
        setActiveTab('evidence');
      }}
      task={task}
      onUpdate={updateField}
      onClose={onClose}
      readOnly={readOnly}
      onRestore={onRestore}
    />
  ),
  progress: ({ task }) => <ProgressTab task={task} />,
  'work-products': ({ task, attachmentsEnabled, setActiveTab }) => (
    <TaskResultsProductsSection
      key={task.id}
      task={task}
      onOpenSources={attachmentsEnabled ? () => setActiveTab('attachments') : undefined}
      onOpenEvidence={() => setActiveTab('evidence')}
    />
  ),
  observations: ({ task, addObservation, deleteObservation }) => (
    <ObservationsSection
      task={task}
      onAddObservation={addObservation}
      onDeleteObservation={deleteObservation}
    />
  ),
  dependencies: ({ task, updateField }) => (
    <DependenciesSection
      task={task}
      onBlockedByChange={(blockedBy) => updateField('blockedBy', blockedBy)}
    />
  ),
  attachments: ({ task }) => <AttachmentsSection task={task} />,
  workflow: ({ task, readOnly, openWorkflow }) => (
    <RunWorkflowPanel task={task} readOnly={readOnly} onOpenWorkflow={openWorkflow} />
  ),
  access: ({ task }) => <RunAccessSection task={task} />,
  git: ({ task, updateField, pendingEdits, readOnly }) => (
    <>
      <GitSection task={task} onGitChange={(git) => updateField('git', git as Task['git'])} />
      <CommitEvidencePanel key={task.id} task={task} readOnly={readOnly} pending={pendingEdits} />
    </>
  ),
  agent: ({
    task,
    executionState,
    readOnly,
    timelineAttemptId,
    setTimelineAttemptId,
    setActiveTab,
  }) => (
    <AgentPanel
      onPlan={() => setActiveTab('details')}
      executionState={executionState}
      key={task.id}
      readOnly={readOnly}
      selected={timelineAttemptId}
      select={setTimelineAttemptId}
      onResults={(id) => {
        setTimelineAttemptId(id);
        setActiveTab('evidence');
      }}
      task={task}
      onOpenTimeline={(attemptId) => {
        setTimelineAttemptId(attemptId ?? null);
        setActiveTab('timeline');
      }}
    />
  ),
  timeline: ({
    task,
    setTimelineAttemptId,
    timelineAttemptId,
    timelineEventId,
    setActiveTab,
    openWorkflow,
  }) => (
    <AgentRunTimelinePanel
      key={task.id}
      onAttemptChange={setTimelineAttemptId}
      task={task}
      initialAttemptId={timelineAttemptId}
      initialEventId={timelineEventId}
      onOpenTab={setActiveTab}
      onOpenWorkflow={openWorkflow}
    />
  ),
  evidence: ({
    task,
    attachmentsEnabled,
    reviewRevision,
    timelineAttemptId,
    setTimelineAttemptId,
    setActiveTab,
  }) => (
    <ResultHistoryPanel
      openPlan={() => setActiveTab('details')}
      openFiles={attachmentsEnabled ? () => setActiveTab('attachments') : undefined}
      openChecks={() => setActiveTab('verification')}
      reviewRevision={reviewRevision}
      openHistory={(id) => {
        setTimelineAttemptId(id);
        setActiveTab('timeline');
      }}
      key={task.id}
      task={task}
      selected={timelineAttemptId}
      select={setTimelineAttemptId}
    >
      <EvidenceTimelinePanel taskId={task.id} />
    </ResultHistoryPanel>
  ),
  changes: ({ task, hasWorktree, updateField }) => {
    if (!hasWorktree) return null;
    return (
      <DiffViewer
        task={task}
        onAddComment={(comment: ReviewComment) => {
          const newComments = [...(task.reviewComments || []), comment];
          updateField('reviewComments', newComments);
        }}
        onRemoveComment={(commentId: string) => {
          const newComments = (task.reviewComments || []).filter(
            (comment) => comment.id !== commentId
          );
          updateField('reviewComments', newComments.length > 0 ? newComments : undefined);
        }}
      />
    );
  },
  review: ({ task, updateField, onClose, readOnly }) => (
    <ReviewPanel
      readOnly={readOnly}
      task={task}
      onReview={(review: ReviewState) => {
        updateField('review', Object.keys(review).length > 0 ? review : undefined);
      }}
      onMergeComplete={onClose}
    />
  ),
  verification: ({ task }) => <VerificationSection task={task} />,
  edits: ({ task, readOnly, pendingEdits }) => (
    <>
      <ReviewHistory task={task} />
      <TaskEdits key={task.id} task={task} readOnly={readOnly} pending={pendingEdits} />
    </>
  ),
  metrics: ({ task }) => <TaskMetricsPanel task={task} />,
};

export const TASK_DETAIL_TABS: readonly TaskDetailTabDefinition[] = TASK_DETAIL_TAB_METADATA.map(
  (tab) => ({
    ...tab,
    Icon: tab.icon ? TAB_ICONS[tab.icon] : undefined,
    render: TAB_RENDERERS[tab.id],
  })
);

export function getAvailableTaskDetailTabs(
  context: TaskDetailAvailabilityContext
): AvailableTaskDetailTab[] {
  const tabsById = new Map(TASK_DETAIL_TABS.map((tab) => [tab.id, tab]));
  return getAvailableTaskDetailTabMetadata(context).map((tab) => ({
    ...getTaskDetailTabDefinition(tabsById, tab.id),
    disabled: tab.disabled,
  }));
}

function getTaskDetailTabDefinition(
  tabsById: ReadonlyMap<TaskDetailTabId, TaskDetailTabDefinition>,
  tabId: TaskDetailTabId
): TaskDetailTabDefinition {
  const definition = tabsById.get(tabId);
  if (!definition) {
    throw new Error(`Task detail tab ${tabId} is missing a renderer.`);
  }
  return definition;
}
