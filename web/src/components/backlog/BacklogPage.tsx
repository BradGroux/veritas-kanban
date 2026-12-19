import { useFeatureSettings } from '@/hooks/useFeatureSettings';
import { normalizeBoardColumns } from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { UiModal } from '@/components/ui/UiOverlay';
/**
 * BacklogPage - Browse and manage backlog tasks
 *
 * Features:
 * - Searchable, filterable list view
 * - Bulk select and promote to active board
 * - Click task to view/edit details
 */

import { useState, useMemo, useRef } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  Group,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import {
  useBacklogTasks,
  usePromoteTask,
  useBulkPromote,
  useDeleteBacklogTask,
} from '@/hooks/useBacklog';
import { useProjects } from '@/hooks/useProjects';
import { useTaskTypes } from '@/hooks/useTaskTypes';
import { ArrowUp, Search, Trash2 } from 'lucide-react';
import { useToast } from '@/hooks/useToast';
import type { Task } from '@veritas-kanban/shared';
import { cn } from '@/lib/utils';
import { PrimaryPageShell } from '@/components/layout/PrimaryPageShell';

interface BacklogPageProps {
  onBack: () => void;
  onTaskClick?: (id: string) => void;
}

export function BacklogPage({ onBack, onTaskClick }: BacklogPageProps) {
  const [search, setSearch] = useState('');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  const { toast } = useToast();
  const { data: tasks = [], isLoading } = useBacklogTasks();
  const { data: projects = [] } = useProjects();
  const { data: taskTypes = [] } = useTaskTypes();

  const { settings } = useFeatureSettings();
  const destinations = normalizeBoardColumns(settings.board?.columns).filter(
    (c) => !['done', 'cancelled', 'blocked', 'in-progress'].includes(c.id)
  );
  const [moving, setMoving] = useState<Task | null>(null);
  const [column, setColumn] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const canMove = useIdentity().hasPermission('task:write');
  const promoteTask = usePromoteTask();
  const bulkPromote = useBulkPromote();
  const deleteTask = useDeleteBacklogTask();

  const projectOptions = useMemo(
    () => [
      { value: 'all', label: 'All Projects' },
      ...projects.map((project) => ({ value: project.id, label: project.label })),
    ],
    [projects]
  );

  const taskTypeOptions = useMemo(
    () => [
      { value: 'all', label: 'All Types' },
      ...taskTypes.map((type) => ({ value: type.id, label: type.label })),
    ],
    [taskTypes]
  );

  // Filter tasks
  const filteredTasks = useMemo(() => {
    return tasks.filter((task) => {
      const matchesSearch =
        search === '' ||
        task.title.toLowerCase().includes(search.toLowerCase()) ||
        task.description.toLowerCase().includes(search.toLowerCase()) ||
        task.id.toLowerCase().includes(search.toLowerCase());

      const matchesProject = projectFilter === 'all' || task.project === projectFilter;
      const matchesType = typeFilter === 'all' || task.type === typeFilter;

      return matchesSearch && matchesProject && matchesType;
    });
  }, [tasks, search, projectFilter, typeFilter]);

  const handleToggleSelect = (taskId: string) => {
    const newSelection = new Set(selectedIds);
    if (newSelection.has(taskId)) {
      newSelection.delete(taskId);
    } else {
      newSelection.add(taskId);
    }
    setSelectedIds(newSelection);
  };

  const handleSelectAll = () => {
    if (selectedIds.size === filteredTasks.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredTasks.map((t) => t.id)));
    }
  };

  const handlePromote = async () => {
    if (!moving || !column || busy.current || !canMove) return;
    busy.current = true;
    try {
      const task = await promoteTask.mutateAsync({ id: moving.id, status: column });
      setMoving(null);
      setSelectedIds(new Set());
      onTaskClick?.(task.id);
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
    }
  };

  const handleBulkPromote = async () => {
    if (selectedIds.size === 0) return;

    try {
      const result = await bulkPromote.mutateAsync(Array.from(selectedIds));
      setSelectedIds(new Set());
      toast({
        title: 'Tasks promoted',
        description: `${result.promoted.length} task(s) moved to active board${result.failed.length > 0 ? `, ${result.failed.length} failed` : ''}`,
      });
    } catch (error) {
      toast({
        title: '❌ Failed to promote tasks',
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  const handleDelete = async (taskId: string) => {
    if (!confirm('Permanently delete this backlog task? This action is irreversible.')) {
      return;
    }

    try {
      await deleteTask.mutateAsync(taskId);
      toast({
        title: 'Task deleted',
        description: 'Task removed from backlog',
      });
    } catch (error) {
      toast({
        title: '❌ Failed to delete task',
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  const priorityColors = {
    low: 'blue',
    medium: 'yellow',
    high: 'red',
    critical: 'pink',
  };

  return (
    <PrimaryPageShell
      title="Backlog"
      onBack={onBack}
      width="wide"
      status={
        <Badge variant="light" color="gray" tt="none">
          {filteredTasks.length} tasks
        </Badge>
      }
      actions={
        canMove && selectedIds.size > 0 ? (
          <Group gap="sm">
            <Text size="sm" c="dimmed">
              {selectedIds.size} selected
            </Text>
            <Button size="sm" onClick={handleBulkPromote} disabled={bulkPromote.isPending}>
              <ArrowUp className="h-4 w-4 mr-2" />
              Promote to Board
            </Button>
          </Group>
        ) : null
      }
    >
      <Stack gap="lg">
        <Paper withBorder radius="md" p="md">
          <Group gap="md" align="end" wrap="wrap">
            <TextInput
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
              placeholder="Search tasks..."
              aria-label="Search backlog tasks"
              leftSection={<Search className="h-4 w-4" aria-hidden="true" />}
              className="min-w-[240px] flex-1"
            />

            <Select
              value={projectFilter}
              onChange={(value) => setProjectFilter(value ?? 'all')}
              data={projectOptions}
              aria-label="Filter backlog by project"
              checkIconPosition="right"
              className="w-[180px]"
            />

            <Select
              value={typeFilter}
              onChange={(value) => setTypeFilter(value ?? 'all')}
              data={taskTypeOptions}
              aria-label="Filter backlog by type"
              checkIconPosition="right"
              className="w-[180px]"
            />

            {canMove && filteredTasks.length > 0 && (
              <Checkbox
                checked={selectedIds.size === filteredTasks.length}
                onChange={handleSelectAll}
                id="select-all"
                label="Select all"
                className="shrink-0"
              />
            )}
          </Group>
        </Paper>

        {/* Task List */}
        {isLoading ? (
          <Text ta="center" py="xl" c="dimmed">
            Loading backlog tasks...
          </Text>
        ) : filteredTasks.length === 0 ? (
          <Text ta="center" py="xl" c="dimmed">
            {search || projectFilter !== 'all' || typeFilter !== 'all'
              ? 'No tasks match your filters'
              : 'No tasks in backlog'}
          </Text>
        ) : (
          <Stack gap="sm">
            {filteredTasks.map((task) => (
              <BacklogTaskCard
                key={task.id}
                task={task}
                isSelected={selectedIds.has(task.id)}
                isExpanded={expandedTaskId === task.id}
                onToggleSelect={() => handleToggleSelect(task.id)}
                canMove={canMove}
                onPromote={() => {
                  setFailed(false);
                  setColumn(
                    destinations.find((c) => c.id === settings.board?.defaultStatus)?.id ??
                      destinations[0]?.id ??
                      null
                  );
                  setMoving(task);
                }}
                onDelete={() => handleDelete(task.id)}
                onClick={() => setExpandedTaskId(expandedTaskId === task.id ? null : task.id)}
                priorityColors={priorityColors}
              />
            ))}
          </Stack>
        )}
      </Stack>
      {moving && (
        <UiModal
          opened
          onClose={() => {
            if (!busy.current) setMoving(null);
          }}
          title="Move to Board"
          variant="form"
        >
          <Stack>
            <Text fw={600}>{moving.title}</Text>
            <Text size="sm">
              {projects.find((p) => p.id === moving.project)?.label ??
                moving.project ??
                'No project'}{' '}
              · {moving.type} ·{' '}
              {moving.estimateMinutes ? moving.estimateMinutes + ' min' : 'No estimate'}
            </Text>
            <Select
              label="Destination column"
              data={destinations.map((c) => ({ value: c.id, label: c.title }))}
              value={column}
              onChange={setColumn}
              disabled={promoteTask.isPending}
              allowDeselect={false}
            />
            {(!canMove || failed || !column) && (
              <Text role="alert">
                {!canMove
                  ? 'You need task write access to move this item.'
                  : !column
                    ? 'No planning column is available.'
                    : 'Could not confirm the move. Check access and retry, or refresh the board.'}
              </Text>
            )}
            <Group justify="flex-end">
              <Button
                variant="subtle"
                disabled={promoteTask.isPending}
                onClick={() => setMoving(null)}
              >
                Cancel
              </Button>
              <Button
                disabled={!canMove || !column}
                loading={promoteTask.isPending}
                onClick={handlePromote}
              >
                {failed ? 'Retry' : 'Move and open'}
              </Button>
            </Group>
          </Stack>
        </UiModal>
      )}
    </PrimaryPageShell>
  );
}

interface BacklogTaskCardProps {
  canMove: boolean;
  task: Task;
  isSelected: boolean;
  isExpanded: boolean;
  onToggleSelect: () => void;
  onPromote: () => void;
  onDelete: () => void;
  onClick: () => void;
  priorityColors: Record<string, string>;
}

function BacklogTaskCard({
  canMove,
  task,
  isSelected,
  isExpanded,
  onToggleSelect,
  onPromote,
  onDelete,
  onClick,
  priorityColors,
}: BacklogTaskCardProps) {
  return (
    <Paper
      withBorder
      radius="md"
      p="md"
      className={cn(
        'bg-card hover:bg-accent/50 transition-colors cursor-pointer',
        isSelected && 'ring-2 ring-primary',
        isExpanded && 'ring-2 ring-accent'
      )}
    >
      <div className="flex items-start gap-3">
        {canMove && (
          <Checkbox
            checked={isSelected}
            onChange={onToggleSelect}
            onClick={(e) => e.stopPropagation()}
            aria-label={`Select backlog task ${task.title}`}
            className="mt-1"
          />
        )}

        <Stack
          gap="sm"
          className="flex-1 min-w-0"
          onClick={onClick}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onClick();
            }
          }}
        >
          <Group align="flex-start" justify="space-between" gap="md" wrap="wrap">
            <div className="flex-1 min-w-0">
              <Text fw={600} truncate>
                {task.title}
              </Text>
              {!isExpanded && task.description && (
                <Text size="sm" c="dimmed" lineClamp={2} mt={4}>
                  {task.description}
                </Text>
              )}
            </div>

            {canMove && (
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={(e) => {
                    e.stopPropagation();
                    onPromote();
                  }}
                >
                  <ArrowUp className="h-3 w-3 mr-1" />
                  Promote
                </Button>
                <Button
                  size="sm"
                  variant="subtle"
                  color="gray"
                  aria-label={`Delete backlog task ${task.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete();
                  }}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
            )}
          </Group>

          <Group gap="xs" wrap="wrap">
            <Badge variant="outline" color="gray" size="xs" tt="none">
              {task.id}
            </Badge>
            <Badge color={priorityColors[task.priority] ?? 'gray'} size="xs" tt="none">
              {task.priority}
            </Badge>
            <Badge variant="light" color="gray" size="xs" tt="none">
              {task.type}
            </Badge>
            <Text size="xs">
              {task.estimateMinutes ? task.estimateMinutes + ' min' : 'No estimate'}
            </Text>
            {task.project && (
              <Badge variant="light" color="gray" size="xs" tt="none">
                {task.project}
              </Badge>
            )}
            {task.sprint && (
              <Badge variant="light" color="gray" size="xs" tt="none">
                Sprint: {task.sprint}
              </Badge>
            )}
            {task.subtasks && task.subtasks.length > 0 && (
              <Badge variant="light" color="gray" size="xs" tt="none">
                {task.subtasks.filter((st) => st.completed).length}/{task.subtasks.length} subtasks
              </Badge>
            )}
          </Group>

          {/* Expanded detail view */}
          {isExpanded && (
            <div className="mt-4 pt-4 border-t space-y-3">
              {task.description && (
                <div>
                  <h4 className="text-sm font-medium mb-1">Description</h4>
                  <Text size="sm" c="dimmed" className="whitespace-pre-wrap">
                    {task.description}
                  </Text>
                </div>
              )}
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
                <Text size="sm">
                  <Text component="span" c="dimmed" inherit>
                    Created:
                  </Text>{' '}
                  {new Date(task.created).toLocaleDateString()}
                </Text>
                <Text size="sm">
                  <Text component="span" c="dimmed" inherit>
                    Updated:
                  </Text>{' '}
                  {new Date(task.updated).toLocaleDateString()}
                </Text>
                {task.agent && (
                  <Text size="sm">
                    <Text component="span" c="dimmed" inherit>
                      Agent:
                    </Text>{' '}
                    {task.agent}
                  </Text>
                )}
              </SimpleGrid>
              {task.comments && task.comments.length > 0 && (
                <div>
                  <h4 className="text-sm font-medium mb-1">Comments ({task.comments.length})</h4>
                  {task.comments.slice(-3).map((comment, i) => (
                    <div key={i} className="text-sm text-muted-foreground mt-1 pl-2 border-l-2">
                      {typeof comment === 'string' ? comment : comment.text}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </Stack>
      </div>
    </Paper>
  );
}
