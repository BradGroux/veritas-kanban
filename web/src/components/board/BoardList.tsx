import { InlineTitle } from './BoardRename';
import { ExecutionLabel } from '@/components/task/ExecutionLabel';
import { useEffect, useRef, useLayoutEffect } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useTaskConfig } from '@/contexts/TaskConfigContext';
import { useBulkActions } from '@/hooks/useBulkActions';
import { getTaskBlockers, type TaskDependencyIndex } from '@/hooks/useTasks';
import { boardProgress } from '@/lib/board-progress';
import {
  checks,
  sortLabels,
  columns,
  orders,
  type ListSort,
  type BoardItem,
} from '@/lib/board-list';
import { TaskDueDate } from '@/components/task/TaskDueDate';
import { cn } from '@/lib/utils';

interface BoardListProps {
  tasks: BoardItem[];
  stages: Array<{ value: string; label: string }>;
  index: TaskDependencyIndex;
  selected: string | null;
  sort: ListSort;
  onSort: (sort: ListSort) => void;
  onOpen: (task: BoardItem, trigger: HTMLButtonElement) => void;
  onMove: (id: string, status: string) => void;
  canMove: boolean;
}

export function BoardList({
  tasks,
  stages,
  index,
  selected,
  sort,
  onSort,
  onOpen,
  onMove,
  canMove,
}: BoardListProps) {
  const { taskTypes } = useTaskConfig();
  const { isSelecting, isSelected, toggleSelect } = useBulkActions();
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected && current.current && !document.querySelector('[role="dialog"]')) {
      current.current.focus({ preventScroll: true });
      current.current.scrollIntoView({ block: 'nearest' });
    }
  }, [selected]);
  // A moved row can lose DOM focus when it changes position or its select disables.
  const list = useRef<HTMLUListElement>(null);
  const empty = useRef<HTMLParagraphElement>(null);
  const focused = useRef<{ node: HTMLElement; row?: HTMLLIElement } | null>(null);
  useLayoutEffect(() => {
    if (!focused.current) return;
    const { node, row } = focused.current;
    if (!node.isConnected) focused.current = null;
    if (
      document.activeElement === document.body &&
      !document.querySelector('[role="dialog"], [role="alertdialog"]')
    ) {
      // A peer can filter a focused row out of the list. Take the next row
      // at its old position, or the previous row when it was last.
      const index = Math.min(Number(row?.dataset.index ?? 0), tasks.length - 1);
      const fallback = row?.isConnected ? row : list.current?.children[index];
      const target =
        node.isConnected && !node.matches(':disabled')
          ? node
          : (fallback?.querySelector<HTMLElement>('[data-task-id]') ?? empty.current);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
    }
  }, [tasks, canMove]);
  const Direction = sort.descending ? ArrowDown : ArrowUp;
  const buttons = (labels: typeof columns | typeof orders) =>
    (Object.keys(labels) as ListSort['field'][]).map((field) => {
      const active = sort.field === field;
      return (
        <button
          key={field}
          type="button"
          aria-pressed={active}
          onClick={() =>
            onSort({ field, descending: field !== 'board' && active && !sort.descending })
          }
          className={cn(
            'inline-flex min-h-10 items-center gap-1 rounded px-2 text-xs font-semibold hover:bg-muted',
            active ? 'text-foreground' : 'text-muted-foreground'
          )}
        >
          {sortLabels[field]}
          {active && field !== 'board' && <Direction className="size-3" aria-hidden />}
        </button>
      );
    });
  return (
    <div className="@container rounded-lg border border-border bg-card">
      <div
        role="group"
        aria-label="List order"
        className="flex flex-wrap gap-1 border-b border-border p-1"
      >
        {buttons(orders)}
      </div>
      <div
        role="group"
        aria-label="Sort tasks"
        className="flex flex-wrap gap-1 border-b border-border bg-muted/40 px-2 py-1 @3xl:grid @3xl:grid-cols-[15%_1fr_19%_16%_12%]"
      >
        {buttons(columns)}{' '}
      </div>
      <p role="status" className="sr-only">
        Sorted by {sortLabels[sort.field]}, {sort.descending ? 'descending' : 'ascending'}
      </p>
      {!tasks.length && (
        <p
          ref={empty}
          tabIndex={-1}
          onFocus={(e) => {
            focused.current = { node: e.currentTarget };
          }}
          onBlur={(e) => {
            if (e.relatedTarget) focused.current = null;
          }}
          className="p-5 text-sm text-muted-foreground"
        >
          No tasks in this view.
        </p>
      )}
      <ul
        ref={list}
        onFocusCapture={(e) => {
          const row = e.target.closest('li');
          focused.current = row ? { node: e.target, row } : null;
        }}
        onBlurCapture={(e) => {
          if (e.relatedTarget) focused.current = null;
        }}
        aria-label="Tasks"
        className="divide-y divide-border"
      >
        {tasks.map((task, position) => {
          const blocker = getTaskBlockers(task, index)[0];
          const category = taskTypes.find((type) => type.id === task.type)?.label ?? task.type;
          const progress = boardProgress(task, category, blocker?.title);
          const { complete, total } = checks(task);
          const active = selected === task.id;
          const marked = isSelected(task.id);
          return (
            <li
              key={task.id}
              data-index={position}
              className={cn(
                'grid grid-cols-2 items-center gap-2 p-3 text-sm @3xl:grid-cols-[15%_1fr_19%_16%_12%] @3xl:gap-1 @3xl:px-2',
                (active || marked) && 'bg-muted/70'
              )}
            >
              <div className="col-span-2 flex min-w-0 items-center gap-2 @3xl:col-span-1 @3xl:px-2">
                {isSelecting && (
                  <input
                    type="checkbox"
                    aria-label={'Select ' + task.title}
                    checked={marked}
                    onChange={() => toggleSelect(task.id)}
                  />
                )}
                <span title={task.id} className="truncate font-mono text-xs text-muted-foreground">
                  {task.id}
                </span>
              </div>
              <InlineTitle id={task.id}>
                <button
                  type="button"
                  data-task-id={task.id}
                  ref={active ? current : undefined}
                  className="col-span-2 min-w-0 rounded text-left [overflow-wrap:anywhere] hover:underline @3xl:col-span-1 @3xl:px-2"
                  onClick={(event) =>
                    isSelecting ? toggleSelect(task.id) : onOpen(task, event.currentTarget)
                  }
                >
                  <span className="block font-semibold">{task.title}</span>
                  <span className="line-clamp-2 min-h-[2lh] text-xs text-muted-foreground @3xl:line-clamp-none @3xl:min-h-0">
                    {progress}
                  </span>
                  {task.boardSummary?.reviewLabel && (
                    <span className="block text-xs font-medium">
                      {task.boardSummary.reviewLabel}
                    </span>
                  )}
                  {task.boardSummary?.watching && (
                    <span className="block text-xs text-muted-foreground">Watching</span>
                  )}
                  {task.assignment && task.agent && task.agent !== 'auto' && (
                    <span className="block text-xs text-muted-foreground">
                      Agent · {task.agent}
                    </span>
                  )}
                  {task.boardSummary?.execution && (
                    <ExecutionLabel execution={task.boardSummary.execution} />
                  )}
                  {task.dueDate && <TaskDueDate date={task.dueDate} status={task.status} />}
                </button>
              </InlineTitle>
              <select
                aria-label={'Change status for ' + task.title}
                disabled={!canMove}
                value={task.status}
                onChange={(e) => {
                  const title = e.currentTarget
                    .closest('li')
                    ?.querySelector<HTMLElement>('[data-task-id]');
                  title?.focus({ preventScroll: true });
                  onMove(task.id, e.currentTarget.value);
                }}
                className="min-h-10 min-w-0 rounded-md border border-border bg-card px-1 text-xs"
              >
                {stages.map((stage) => (
                  <option key={stage.value} value={stage.value}>
                    {stage.label}
                  </option>
                ))}
              </select>
              <span className="break-words px-2 text-xs">
                <span className="sr-only">Owner </span>
                {task.boardSummary?.assigneeName || 'Unassigned'}
              </span>
              <span className="px-2 text-xs tabular-nums">
                <span className="@3xl:sr-only">Checks </span>
                {total ? complete + ' / ' + total : '—'}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
