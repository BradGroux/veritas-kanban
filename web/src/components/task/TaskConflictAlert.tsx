import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { AlertTriangle } from 'lucide-react';
import type { Task } from '@veritas-kanban/shared';
import type { TaskConflict } from '@/hooks/useTaskConflicts';

interface TaskConflictAlertProps {
  conflict: TaskConflict;
  taskTitle: string;
  draft: Task;
  onRetry: () => void;
  onDiscard: () => void;
  onDismiss: () => void;
}

function display(task: Task, field: string) {
  switch (field) {
    case 'title':
    case 'description':
    case 'status':
    case 'priority':
    case 'dueDate':
    case 'project':
    case 'sprint':
    case 'type':
    case 'agent':
      return task[field] || 'Empty';
    case 'blockedReason':
      return task.blockedReason?.note || task.blockedReason?.category || 'None';
    case 'assignment':
      return task.assignment
        ? [
            task.assignment.assigneeId ?? 'Unassigned',
            task.assignment.reviewerId,
            ...(task.assignment.watcherIds ?? []),
          ]
            .filter(Boolean)
            .join(' · ')
        : 'Unassigned';
    default:
      return 'Review in task details';
  }
}
export function TaskConflictAlert({
  draft,
  conflict,
  taskTitle,
  onRetry,
  onDiscard,
  onDismiss,
}: TaskConflictAlertProps) {
  const current = conflict.currentTask;
  return (
    <Alert
      color="orange"
      icon={<AlertTriangle className="h-4 w-4" />}
      title="Update needs review"
      className="mx-4 mt-3 max-h-[40dvh] overflow-y-auto flex-shrink-0 sm:mx-6"
      role="status"
      aria-live="polite"
    >
      <Stack gap="xs">
        <Text size="sm">
          {conflict.localEditsPreserved
            ? `The latest version is loaded. Your unsaved ${conflict.dirtyFields.join(', ')} ${conflict.dirtyFields.length === 1 ? 'change is' : 'changes are'} still available.`
            : `The latest version is loaded. Review it before retrying your ${conflict.operation}.`}
        </Text>
        {conflict.localEditsPreserved && current && (
          <div
            role="group"
            className="grid min-w-0 grid-cols-2 gap-2 text-sm"
            aria-label="Compare edits"
          >
            <strong>Your draft</strong>
            <strong>Saved version {conflict.currentRevision}</strong>
            {conflict.dirtyFields.map((field) => (
              <div key={field} className="col-span-2">
                <p className="text-xs font-medium">{field}</p>
                <div className="grid grid-cols-2 gap-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  <div>{display(draft, field)}</div>
                  <div>{display(current, field)}</div>
                </div>
              </div>
            ))}
          </div>
        )}
        <Group gap="xs">
          {conflict.localEditsPreserved ? (
            <>
              <Button
                size="xs"
                color="orange"
                onClick={onRetry}
                aria-label={`Retry preserved edits for ${taskTitle}`}
              >
                Retry edits
              </Button>
              <Button
                size="xs"
                variant="subtle"
                color="gray"
                onClick={onDiscard}
                aria-label={`Discard preserved edits for ${taskTitle}`}
              >
                Discard edits
              </Button>
            </>
          ) : (
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              onClick={onDismiss}
              aria-label={`Dismiss conflict for ${taskTitle}`}
            >
              Dismiss
            </Button>
          )}
        </Group>
      </Stack>
    </Alert>
  );
}
