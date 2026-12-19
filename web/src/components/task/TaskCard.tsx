import { usePersonal } from '@/contexts/PersonalPreferences';
import { InlineTitle } from '../board/BoardRename';
import { ExecutionLabel } from './ExecutionLabel';
import { memo, useMemo, useState, useRef, useEffect, useCallback } from 'react';
import { Select, Tooltip } from '@mantine/core';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { TaskDueDate } from './TaskDueDate';
import { boardProgress } from '@/lib/board-progress';
import { cn } from '@/lib/utils';
import { evaluateTaskReadiness } from '@veritas-kanban/shared';
import type { BoardTask, Task, TaskPriority, BlockedCategory } from '@veritas-kanban/shared';
import {
  Check,
  Ban,
  Clock,
  Timer,
  Loader2,
  Paperclip,
  FileText,
  ListChecks,
  ShieldCheck,
  Zap,
  MessageSquare,
  Wrench,
  Link2,
  HelpCircle,
  Play,
  CheckCircle,
  XCircle,
  Save,
  RotateCcw,
  Eye,
} from 'lucide-react';
import { useBulkActions } from '@/hooks/useBulkActions';
import { formatDuration } from '@/hooks/useTimeTracking';
import { getTypeColorToken, getTypeIcon } from '@/hooks/useTaskTypes';
import { getProjectColor, getProjectLabel } from '@/hooks/useProjects';
import { getSprintLabel } from '@/hooks/useSprints';
import { useFeatureSettings } from '@/hooks/useFeatureSettings';
import { useTaskConfig } from '@/contexts/TaskConfigContext';
import { type TaskCardMetrics, formatCompactDuration } from '@/hooks/useBulkTaskMetrics';
import { sanitizeText } from '@/lib/sanitize';

const agentNames: Record<string, string> = {
  'claude-code': 'Claude',
  amp: 'Amp',
  copilot: 'Copilot',
  gemini: 'Gemini',
  veritas: 'Veritas',
};

const blockedCategoryInfo: Record<
  BlockedCategory,
  { label: string; shortLabel: string; icon: React.ElementType }
> = {
  'waiting-on-feedback': {
    label: 'Waiting on Feedback',
    shortLabel: 'Feedback',
    icon: MessageSquare,
  },
  'technical-snag': { label: 'Technical Snag', shortLabel: 'Snag', icon: Wrench },
  prerequisite: { label: 'Prerequisite', shortLabel: 'Prereq', icon: Link2 },
  other: { label: 'Other', shortLabel: 'Other', icon: HelpCircle },
};

interface TaskCardProps {
  compact?: boolean;
  task: Task & { boardSummary?: BoardTask['boardSummary'] };
  dragEnabled?: boolean;
  isDragging?: boolean;
  isDragActive?: boolean;
  onClick?: () => void;
  onStatusChange?: (status: Task['status']) => void;
  isSelected?: boolean;
  isBlocked?: boolean;
  blockerTitles?: string[];
  cardMetrics?: TaskCardMetrics;
  canChangeStatus?: boolean;
  showStatusControl?: boolean;
  statusOptions?: Array<{ value: Task['status']; label: string }>;
}

/**
 * Custom comparison for React.memo to prevent unnecessary re-renders.
 * The default shallow comparison fails because parent renders create new
 * object/array/function references for onClick, cardMetrics, blockerTitles,
 * and the task object itself (from React Query refetches).
 */
function areTaskCardPropsEqual(prev: TaskCardProps, next: TaskCardProps): boolean {
  // Simple scalar/boolean props
  if (prev.dragEnabled !== next.dragEnabled) return false;
  if (prev.isDragging !== next.isDragging) return false;
  if (prev.isDragActive !== next.isDragActive) return false;
  if (prev.compact !== next.compact) return false;
  if (prev.isSelected !== next.isSelected) return false;
  if (prev.isBlocked !== next.isBlocked) return false;
  if (prev.canChangeStatus !== next.canChangeStatus) return false;
  if (prev.showStatusControl !== next.showStatusControl) return false;
  // onClick is intentionally skipped — always a new closure but functionally equivalent
  // onStatusChange is also skipped for the same reason.

  // Task object — compare fields that affect rendering rather than reference
  const pt = prev.task;
  const nt = next.task;
  if (pt !== nt) {
    if (pt.boardSummary !== nt.boardSummary) return false;
    if (pt.id !== nt.id) return false;
    if (pt.title !== nt.title) return false;
    if (pt.description !== nt.description) return false;
    if (pt.status !== nt.status) return false;
    if (pt.priority !== nt.priority) return false;
    if (pt.type !== nt.type) return false;
    if (pt.project !== nt.project) return false;
    if (pt.dueDate !== nt.dueDate) return false;
    if (pt.sprint !== nt.sprint) return false;
    if (pt.agent !== nt.agent) return false;
    if (pt.runMode !== nt.runMode) return false;
    if (pt.git?.repo !== nt.git?.repo) return false;
    if (pt.git?.baseBranch !== nt.git?.baseBranch) return false;
    if (pt.timeTracking?.totalSeconds !== nt.timeTracking?.totalSeconds) return false;
    if (pt.timeTracking?.isRunning !== nt.timeTracking?.isRunning) return false;
    if (pt.attempt?.status !== nt.attempt?.status) return false;
    if (pt.attempt?.agent !== nt.attempt?.agent) return false;
    if (pt.blockedReason?.category !== nt.blockedReason?.category) return false;
    if (pt.blockedReason?.note !== nt.blockedReason?.note) return false;
    if (pt.review?.decision !== nt.review?.decision) return false;
    if ((pt.reviewComments?.length ?? 0) !== (nt.reviewComments?.length ?? 0)) return false;
    // Subtasks — compare count and completion state
    const pSubs = pt.subtasks || [];
    const nSubs = nt.subtasks || [];
    if (pSubs.length !== nSubs.length) return false;
    for (let i = 0; i < pSubs.length; i++) {
      if (pSubs[i].title !== nSubs[i].title || pSubs[i].completed !== nSubs[i].completed)
        return false;
      const pCriteria = pSubs[i].acceptanceCriteria || [];
      const nCriteria = nSubs[i].acceptanceCriteria || [];
      if (pCriteria.length !== nCriteria.length) return false;
      for (let criteriaIndex = 0; criteriaIndex < pCriteria.length; criteriaIndex++) {
        if (pCriteria[criteriaIndex] !== nCriteria[criteriaIndex]) return false;
      }
    }
    // Verification steps — compare count and checked state
    const pVSteps = pt.verificationSteps || [];
    const nVSteps = nt.verificationSteps || [];
    if (pVSteps.length !== nVSteps.length) return false;
    for (let i = 0; i < pVSteps.length; i++) {
      if (
        pVSteps[i].description !== nVSteps[i].description ||
        pVSteps[i].checked !== nVSteps[i].checked
      )
        return false;
    }
    // Attachments — only count matters for the badge
    if ((pt.attachments?.length || 0) !== (nt.attachments?.length || 0)) return false;
    if ((pt.deliverables?.length || 0) !== (nt.deliverables?.length || 0)) return false;
    // Dependencies — compare counts
    if ((pt.dependencies?.depends_on?.length || 0) !== (nt.dependencies?.depends_on?.length || 0))
      return false;
    if ((pt.dependencies?.blocks?.length || 0) !== (nt.dependencies?.blocks?.length || 0))
      return false;
    if ((pt.blockedBy?.length || 0) !== (nt.blockedBy?.length || 0)) return false;
    const pAgents = pt.agents || [];
    const nAgents = nt.agents || [];
    if (pAgents.length !== nAgents.length) return false;
    for (let i = 0; i < pAgents.length; i++) {
      if (pAgents[i] !== nAgents[i]) return false;
    }
    // Checkpoint — compare existence and step
    if (!!pt.checkpoint !== !!nt.checkpoint) return false;
    if (pt.checkpoint?.step !== nt.checkpoint?.step) return false;
    if (pt.checkpoint?.resumeCount !== nt.checkpoint?.resumeCount) return false;
  }

  // blockerTitles — compare array values
  const pBlockers = prev.blockerTitles;
  const nBlockers = next.blockerTitles;
  if (pBlockers !== nBlockers) {
    if (!pBlockers || !nBlockers) return false;
    if (pBlockers.length !== nBlockers.length) return false;
    for (let i = 0; i < pBlockers.length; i++) {
      if (pBlockers[i] !== nBlockers[i]) return false;
    }
  }

  // cardMetrics — compare individual scalar fields
  const pm = prev.cardMetrics;
  const nm = next.cardMetrics;
  if (pm !== nm) {
    if (!pm || !nm) return false;
    if (pm.totalRuns !== nm.totalRuns) return false;
    if (pm.successfulRuns !== nm.successfulRuns) return false;
    if (pm.failedRuns !== nm.failedRuns) return false;
    if (pm.lastRunSuccess !== nm.lastRunSuccess) return false;
    if (pm.totalDurationMs !== nm.totalDurationMs) return false;
  }

  return true;
}

const priorityColors: Record<TaskPriority, string> = {
  critical: 'bg-purple-500/20 text-purple-400',
  high: 'bg-red-500/20 text-red-400',
  medium: 'bg-amber-500/20 text-amber-400',
  low: 'bg-slate-500/20 text-slate-400',
};

export const TaskCard = memo(function TaskCard({
  compact,
  task,
  dragEnabled = true,
  isDragging,
  isDragActive,
  onClick,
  onStatusChange,
  isSelected,
  isBlocked,
  blockerTitles,
  cardMetrics,
  canChangeStatus = true,
  showStatusControl = false,
  statusOptions,
}: TaskCardProps) {
  const summary = task.boardSummary;
  const attempt = summary?.attempt ?? task.attempt;
  const checkpoint = summary?.checkpoint ?? task.checkpoint;
  const attachmentCount = summary?.attachmentCount ?? task.attachments?.length ?? 0;
  const deliverableCount = summary?.deliverableCount ?? task.deliverables?.length ?? 0;
  const { taskTypes, projects, sprints } = useTaskConfig();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging: isCurrentlyDragging,
  } = useSortable({
    id: task.id,
    disabled: !dragEnabled,
  });
  const cardRef = useRef<HTMLDivElement | null>(null);
  const attachCard = useCallback(
    (node: HTMLDivElement | null) => {
      cardRef.current = node;
      setNodeRef(node);
    },
    [setNodeRef]
  );
  useEffect(() => {
    if (isSelected) {
      cardRef.current?.focus({ preventScroll: true });
      cardRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }, [isSelected]);

  const { isSelecting, toggleSelect, isSelected: isBulkSelected } = useBulkActions();
  const [tooltipDismissed, setTooltipDismissed] = useState(false);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const isChecked = isBulkSelected(task.id);
  const { settings: featureSettings } = useFeatureSettings();
  const { values } = usePersonal();
  const show = (pref: typeof values.priority, fallback: boolean) =>
    pref === 'inherit' ? fallback : pref === 'show';
  const boardSettings = featureSettings.board;
  const isCompact = compact ?? boardSettings.cardDensity === 'compact';

  const descriptionPreview = useMemo(() => {
    if (!task.description) return '';
    return task.description.slice(0, 400);
  }, [task.description]);

  const plainDescriptionPreview = useMemo(
    () => (descriptionPreview ? sanitizeText(descriptionPreview) : ''),
    [descriptionPreview]
  );

  const style = dragEnabled
    ? {
        transform: CSS.Transform.toString(transform),
        transition,
      }
    : undefined;

  const activateCard = () => {
    if (isCurrentlyDragging || isDragging) return;
    setTooltipDismissed(true);
    if (isSelecting) {
      toggleSelect(task.id);
      return;
    }
    onClick?.();
  };

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest('a, button, input, select, textarea, [role="button"], [role="combobox"]')
    ) {
      return;
    }
    activateCard();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (dragEnabled && e.key === ' ') {
      listeners?.onKeyDown?.(e);
      return;
    }
    if (e.key === 'Enter' || (!dragEnabled && e.key === ' ')) {
      e.preventDefault();
      activateCard();
    }
  };

  const handleCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    toggleSelect(task.id);
  };

  const isAgentRunning = summary?.execution
    ? summary.execution.state === 'working'
    : attempt?.status === 'running';
  const isAttemptFailed = attempt?.status === 'failed';
  const dependencyBlocked = isBlocked && task.status !== 'done' && task.status !== 'cancelled';
  const isBlockedState = dependencyBlocked || task.status === 'blocked';
  const isAwaitingReview = summary?.reviewLabel
    ? summary.reviewLabel === 'Needs my review'
    : task.status.toLowerCase().includes('review') ||
      (summary?.awaitingReview ??
        ((task.reviewComments?.length ?? 0) > 0 && !task.review?.decision));

  // Memoize type info
  const { typeLabel, TypeIconComponent, typeColorToken } = useMemo(() => {
    const typeConfig = taskTypes.find((t) => t.id === task.type);
    const iconName = typeConfig?.icon || 'Code';
    return {
      typeLabel: typeConfig?.label || task.type,
      TypeIconComponent: getTypeIcon(iconName),
      typeColorToken: getTypeColorToken(taskTypes, task.type),
    };
  }, [taskTypes, task.type]);

  // Memoize project info
  const { projectColor, projectLabel } = useMemo(
    () => ({
      projectColor: task.project ? getProjectColor(projects, task.project) : 'bg-muted',
      projectLabel: task.project ? getProjectLabel(projects, task.project) : '',
    }),
    [projects, task.project]
  );

  // Memoize subtask progress
  const { subtaskTotal, subtaskCompleted, allSubtasksDone } = useMemo(() => {
    const subtasks = task.subtasks || [];
    const total = summary?.subtaskTotal ?? subtasks.length;
    const completed = summary?.subtaskCompleted ?? subtasks.filter((s) => s.completed).length;
    return {
      subtaskTotal: total,
      subtaskCompleted: completed,
      allSubtasksDone: total > 0 && completed === total,
    };
  }, [task.subtasks, summary]);

  // Memoize verification progress
  const { verificationTotal, verificationChecked, allVerificationDone } = useMemo(() => {
    const steps = task.verificationSteps || [];
    const total = summary?.verificationTotal ?? steps.length;
    const checked = summary?.verificationChecked ?? steps.filter((s) => s.checked).length;
    return {
      verificationTotal: total,
      verificationChecked: checked,
      allVerificationDone: total > 0 && checked === total,
    };
  }, [task.verificationSteps, summary]);

  const readinessSummary = useMemo(
    () =>
      summary
        ? summary.readiness
        : task.type === 'code'
          ? evaluateTaskReadiness(task, { isCodeTask: true })
          : null,
    [task, summary]
  );
  const readinessColor = readinessSummary?.ready
    ? 'vk-signal-chip--verified'
    : 'vk-signal-chip--warning';
  const readinessAria = readinessSummary ? `, Readiness: ${readinessSummary.percent}%` : '';
  const isVerified = allVerificationDone;

  const progress = boardProgress(
    task,
    typeLabel,
    dependencyBlocked ? blockerTitles?.[0] || 'Blocked' : undefined
  );
  // The type stamp already shows the category when there is no checklist.
  const nextLine = progress !== typeLabel ? progress : null;

  // Keep card help out of drag operations and the active status menu.
  const suppressCardTooltip =
    isDragActive || isDragging || isCurrentlyDragging || tooltipDismissed || statusMenuOpen;

  return (
    <Tooltip
      openDelay={500}
      disabled={suppressCardTooltip}
      position="top"
      multiline
      w={320}
      label={
        <div>
          <p className="font-medium">{task.title}</p>
          {task.description && (
            <p className="text-muted-foreground text-sm mt-1">{plainDescriptionPreview}</p>
          )}
        </div>
      }
    >
      <div
        ref={attachCard}
        data-task-id={task.id}
        style={style}
        {...(dragEnabled ? listeners : {})}
        {...(dragEnabled ? attributes : {})}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onMouseLeave={() => setTooltipDismissed(false)}
        role="article"
        tabIndex={0}
        aria-label={`${isSelected ? 'Selected. ' : ''}Task: ${task.title}, Type: ${typeLabel}, Priority: ${task.priority}${nextLine ? ', ' + nextLine : ''}${readinessAria}${isBlockedState ? ', Blocked' : ''}${isAgentRunning ? ', Agent running' : ''}${isAttemptFailed ? ', Latest attempt failed' : ''}${summary?.reviewLabel ? ', ' + summary.reviewLabel : isAwaitingReview ? ', Awaiting review' : ''}${isVerified ? ', Verified' : ''}`}
        data-type-color-token={typeColorToken}
        data-selected={isSelected ? 'true' : undefined}
        data-dragging={isDragging || isCurrentlyDragging ? 'true' : undefined}
        className={cn(
          'vk-task-card group bg-card border border-border rounded-md',
          dragEnabled ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
          values.density === 'tight'
            ? 'p-1.5'
            : values.density === 'roomy'
              ? 'p-4'
              : isCompact
                ? 'p-2'
                : 'p-3',
          'hover:border-muted-foreground/50 hover:bg-card/80 transition-colors',
          isVerified && 'vk-task-card--verified',
          isAwaitingReview && 'vk-task-card--review',
          isAgentRunning && 'vk-task-card--running',
          isAttemptFailed && 'vk-task-card--failed',
          isBlockedState && 'vk-task-card--blocked',
          isDragging && 'opacity-50 shadow-lg motion-safe:rotate-2 motion-safe:scale-105',
          isCurrentlyDragging && 'opacity-50',
          isSelected && 'ring-2 ring-primary border-primary'
        )}
      >
        <span className="sr-only">Status: {task.status}</span>
        <div className="flex items-start gap-2">
          {isSelecting && (
            <button
              onClick={handleCheckboxClick}
              aria-label={isChecked ? 'Deselect task' : 'Select task'}
              className={cn(
                'h-4 w-4 rounded border-2 flex items-center justify-center flex-shrink-0 mt-0.5 transition-colors',
                isChecked
                  ? 'bg-primary-action border-primary text-primary-foreground'
                  : 'border-muted-foreground/50 hover:border-primary'
              )}
            >
              {isChecked && <Check className="h-3 w-3" />}
            </button>
          )}
          <span
            className="vk-task-type-stamp"
            data-color-token={typeColorToken}
            aria-label={`Task type: ${typeLabel}`}
          >
            {TypeIconComponent && <TypeIconComponent className="h-3.5 w-3.5" aria-hidden="true" />}
            <span className="truncate">{typeLabel}</span>
          </span>
          <div className="flex-1 min-w-0">
            <InlineTitle id={task.id}>
              <h3 className="text-sm font-medium leading-tight truncate">{task.title}</h3>
            </InlineTitle>
            {nextLine ? (
              <p
                className={cn(
                  'mt-1 text-xs text-foreground/80',
                  isCompact ? 'truncate' : 'line-clamp-2'
                )}
                title={nextLine}
              >
                {nextLine}
              </p>
            ) : (
              !isCompact &&
              task.description && (
                <div className="mt-1">
                  <p className="text-xs text-muted-foreground line-clamp-2">
                    {plainDescriptionPreview}
                  </p>
                </div>
              )
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 mt-2 flex-wrap">
          {summary?.assigneeName && (
            <span className="truncate text-xs">
              <span className="sr-only">Owner </span>
              {summary.assigneeName}
            </span>
          )}
          {summary?.reviewLabel && (
            <span className="break-words text-xs font-medium">{summary.reviewLabel}</span>
          )}
          {summary?.watching && <span className="text-xs text-muted-foreground">Watching</span>}
          {task.assignment && task.agent && task.agent !== 'auto' && !isAgentRunning && (
            <span className="text-xs text-muted-foreground">
              Agent · {agentNames[task.agent] || task.agent}
            </span>
          )}
          {task.dueDate && <TaskDueDate date={task.dueDate} status={task.status} />}
          {/* Agent running indicator */}
          {summary?.execution && <ExecutionLabel execution={summary.execution} />}
          {isAgentRunning && !summary?.execution && (
            <Tooltip
              label={
                <div>
                  <p className="font-medium">Agent Active</p>
                  <p className="text-sm">
                    {agentNames[attempt?.agent || ''] || attempt?.agent} is working on this task
                  </p>
                </div>
              }
            >
              <span className="vk-signal-chip vk-signal-chip--running">
                <span className="sr-only">
                  Agent {agentNames[attempt?.agent || ''] || attempt?.agent} is actively running on
                  this task
                </span>
                <Loader2 className="h-3 w-3 animate-spin" />
                {agentNames[attempt?.agent || ''] || 'Agent'} running
              </span>
            </Tooltip>
          )}
          {isAttemptFailed && (
            <span className="vk-signal-chip vk-signal-chip--failed">
              <XCircle className="h-3 w-3" aria-hidden="true" />
              Failed
            </span>
          )}
          {isAwaitingReview && !summary?.reviewLabel && (
            <span className="vk-signal-chip vk-signal-chip--review">
              <Eye className="h-3 w-3" aria-hidden="true" />
              Awaiting review
            </span>
          )}
          {dependencyBlocked && (
            <Tooltip
              label={
                <div>
                  <p className="font-medium">Blocked by:</p>
                  <ul className="text-sm">
                    {blockerTitles?.map((title, i) => (
                      <li key={i}>• {title}</li>
                    ))}
                  </ul>
                </div>
              }
            >
              <span className="vk-signal-chip vk-signal-chip--blocked">
                <Ban className="h-3 w-3" />
                Blocked
              </span>
            </Tooltip>
          )}
          {/* Dependencies indicator */}
          {(() => {
            const dependsOnCount = task.dependencies?.depends_on?.length || 0;
            const blocksCount = task.dependencies?.blocks?.length || 0;
            const totalDeps = dependsOnCount + blocksCount;

            if (totalDeps === 0) return null;

            return (
              <Tooltip
                label={
                  <div className="space-y-1">
                    <p className="font-medium">Dependencies</p>
                    {dependsOnCount > 0 && (
                      <p className="text-sm">
                        Depends on: {dependsOnCount} task{dependsOnCount !== 1 ? 's' : ''}
                      </p>
                    )}
                    {blocksCount > 0 && (
                      <p className="text-sm">
                        Blocks: {blocksCount} task{blocksCount !== 1 ? 's' : ''}
                      </p>
                    )}
                  </div>
                }
              >
                <span className="text-xs px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-400 flex items-center gap-1">
                  <Link2 className="h-3 w-3" aria-hidden="true" />
                  {totalDeps}
                </span>
              </Tooltip>
            );
          })()}
          {/* Checkpoint indicator */}
          {checkpoint && (
            <Tooltip
              label={
                <div className="space-y-1">
                  <p className="font-medium">Checkpoint Saved</p>
                  <p className="text-sm">Step {checkpoint.step}</p>
                  {checkpoint.resumeCount && checkpoint.resumeCount > 0 && (
                    <p className="text-sm flex items-center gap-1">
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      Resumed {checkpoint.resumeCount} time(s)
                    </p>
                  )}
                </div>
              }
            >
              <span className="text-xs px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 flex items-center gap-1">
                <Save className="h-3 w-3" aria-hidden="true" />
                <span className="sr-only">Checkpoint saved at </span>
                Step {checkpoint.step}
              </span>
            </Tooltip>
          )}
          {/* Blocked reason badge (only shown in Blocked column) */}
          {task.status === 'blocked' &&
            task.blockedReason &&
            (() => {
              const info = blockedCategoryInfo[task.blockedReason.category];
              const BlockedIcon = info.icon;
              return (
                <Tooltip
                  label={
                    <div>
                      <p className="font-medium">{info.label}</p>
                      {task.blockedReason.note && (
                        <p className="text-sm text-muted-foreground mt-1">
                          {sanitizeText(task.blockedReason.note)}
                        </p>
                      )}
                    </div>
                  }
                >
                  <span className="vk-signal-chip vk-signal-chip--blocked">
                    <BlockedIcon className="h-3 w-3" />
                    {info.shortLabel}
                  </span>
                </Tooltip>
              );
            })()}
          {/* Left side: project, type label, priority — controlled by board settings */}
          {show(values.project, boardSettings.showProjectBadges) && task.project && (
            <span className={cn('text-xs px-1.5 py-0.5 rounded', projectColor)}>
              {projectLabel}
            </span>
          )}
          {show(values.sprint, boardSettings.showSprintBadges) && task.sprint && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-400 flex items-center gap-1">
              <Zap className="h-3 w-3" />
              {getSprintLabel(sprints, task.sprint)}
            </span>
          )}
          {show(values.priority, boardSettings.showPriorityIndicators) && (
            <span
              className={cn(
                'text-xs px-1.5 py-0.5 rounded capitalize',
                priorityColors[task.priority]
              )}
            >
              {task.priority}
            </span>
          )}
          {readinessSummary && (
            <Tooltip
              label={
                <div>
                  <p className="font-medium">Readiness Gate</p>
                  <p className="text-sm">{readinessSummary.percent}% ready for agent start</p>
                  {!readinessSummary.ready && (
                    <p className="text-sm text-muted-foreground mt-1">
                      Missing:{' '}
                      {readinessSummary.missingRequired
                        .slice(0, 3)
                        .map((check) => check.label)
                        .join(', ')}
                    </p>
                  )}
                </div>
              }
            >
              <span className={cn('vk-signal-chip', readinessColor)}>
                <ShieldCheck className="h-3 w-3" />
                {readinessSummary.percent}% ready
              </span>
            </Tooltip>
          )}
          {/* Attachment indicator */}
          {attachmentCount > 0 && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground flex items-center gap-1">
              <Paperclip className="h-3 w-3" />
              {attachmentCount}
            </span>
          )}
          {/* Deliverable indicator */}
          {deliverableCount > 0 && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground flex items-center gap-1">
              <FileText className="h-3 w-3" />
              {deliverableCount}
            </span>
          )}
          {/* Plan indicator removed — planning was agent-internal */}
          {/* Right side: subtask count + time tracking */}
          {subtaskTotal > 0 && (
            <Tooltip
              label={
                <div>
                  <p className="font-medium">Subtasks</p>
                  <p className="text-sm">
                    {subtaskCompleted} of {subtaskTotal} completed
                  </p>
                </div>
              }
            >
              <span
                className={cn(
                  'text-xs px-1.5 py-0.5 rounded flex items-center gap-1 ml-auto',
                  allSubtasksDone
                    ? 'bg-green-500/20 text-green-500'
                    : 'bg-muted text-muted-foreground'
                )}
              >
                <ListChecks className="h-3 w-3" />
                {subtaskCompleted}/{subtaskTotal}
              </span>
            </Tooltip>
          )}
          {/* Verification progress indicator */}
          {verificationTotal > 0 && (
            <Tooltip
              label={
                <div>
                  <p className="font-medium">Done Criteria</p>
                  <p className="text-sm">
                    {verificationChecked} of {verificationTotal} verified
                  </p>
                </div>
              }
            >
              <span
                className={cn(
                  'vk-signal-chip',
                  !subtaskTotal && 'ml-auto',
                  allVerificationDone
                    ? 'vk-signal-chip--verified'
                    : 'bg-muted text-muted-foreground'
                )}
              >
                <ShieldCheck className="h-3 w-3" />
                {allVerificationDone ? 'Verified ' : ''}
                {verificationChecked}/{verificationTotal}
              </span>
            </Tooltip>
          )}
          {/* Time tracking indicator */}
          {(task.timeTracking?.totalSeconds || task.timeTracking?.isRunning) && (
            <span
              className={cn(
                'text-xs px-1.5 py-0.5 rounded flex items-center gap-1',
                !subtaskTotal && !verificationTotal && !cardMetrics && 'ml-auto',
                task.timeTracking?.isRunning
                  ? 'bg-green-500/20 text-green-500'
                  : 'bg-muted text-muted-foreground'
              )}
            >
              {task.timeTracking?.isRunning ? (
                <Timer className="h-3 w-3" />
              ) : (
                <Clock className="h-3 w-3" />
              )}
              {formatDuration(task.timeTracking?.totalSeconds || 0)}
            </span>
          )}
          {/* Agent run metrics (for done tasks only) */}
          {cardMetrics && cardMetrics.totalRuns > 0 && (
            <>
              <Tooltip
                label={
                  <div>
                    <p className="font-medium">
                      {cardMetrics.totalRuns} run{cardMetrics.totalRuns !== 1 ? 's' : ''}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {cardMetrics.successfulRuns} successful, {cardMetrics.failedRuns} failed
                    </p>
                  </div>
                }
              >
                <span
                  className={cn(
                    'text-xs px-1.5 py-0.5 rounded flex items-center gap-1',
                    !subtaskTotal && !task.timeTracking?.totalSeconds && 'ml-auto',
                    'bg-muted text-muted-foreground'
                  )}
                >
                  <Play className="h-3 w-3" />
                  {cardMetrics.totalRuns}
                </span>
              </Tooltip>
              {cardMetrics.lastRunSuccess !== undefined && (
                <Tooltip
                  label={
                    <p className="font-medium">
                      Last run: {cardMetrics.lastRunSuccess ? 'Success' : 'Failed'}
                    </p>
                  }
                >
                  <span
                    className={cn(
                      'vk-signal-chip',
                      cardMetrics.lastRunSuccess
                        ? 'vk-signal-chip--verified'
                        : 'vk-signal-chip--failed'
                    )}
                  >
                    {cardMetrics.lastRunSuccess ? (
                      <CheckCircle className="h-3 w-3" />
                    ) : (
                      <XCircle className="h-3 w-3" />
                    )}
                  </span>
                </Tooltip>
              )}
              {cardMetrics.totalDurationMs > 0 && (
                <Tooltip
                  label={
                    <div>
                      <p className="font-medium">Total agent time</p>
                      <p className="text-sm text-muted-foreground">
                        {formatCompactDuration(cardMetrics.totalDurationMs)} across{' '}
                        {cardMetrics.totalRuns} run{cardMetrics.totalRuns !== 1 ? 's' : ''}
                      </p>
                    </div>
                  }
                >
                  <span className="text-xs px-1.5 py-0.5 rounded flex items-center gap-1 bg-muted text-muted-foreground">
                    <Clock className="h-3 w-3" />
                    {formatCompactDuration(cardMetrics.totalDurationMs)}
                  </span>
                </Tooltip>
              )}
            </>
          )}
        </div>

        {showStatusControl && statusOptions && statusOptions.length > 0 && (
          <div
            className="mt-3 md:hidden"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <Select
              aria-label={`Change status for ${task.title}`}
              data={statusOptions}
              value={task.status}
              onChange={(value) => {
                if (value && value !== task.status) onStatusChange?.(value as Task['status']);
              }}
              disabled={!canChangeStatus}
              size="sm"
              allowDeselect={false}
              checkIconPosition="right"
              onDropdownOpen={() => setStatusMenuOpen(true)}
              onDropdownClose={() => setStatusMenuOpen(false)}
            />
          </div>
        )}
      </div>
    </Tooltip>
  );
}, areTaskCardPropsEqual);
