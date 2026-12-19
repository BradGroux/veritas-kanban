import { GuidePreview } from '../projects/ProjectGuide';
import { useState } from 'react';
import { Button, Text, Textarea, Stack } from '@mantine/core';
import { isEligibleTaskPerson, type Task, type WorkProductPreview } from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { useTaskPeople, belongsHere } from '@/hooks/useTaskPeople';
import { useTaskWorkProducts } from '@/hooks/useWorkProducts';
import { boardProgress } from '@/lib/board-progress';

export function briefHeading(task: Task, owner: string) {
  const lines = [
    task.title + ' · ' + task.id,
    'Owner · ' + owner,
    'Status · ' + task.status.replaceAll('-', ' '),
  ];
  return lines;
}

function briefText(
  task: Task,
  owner: string,
  products: WorkProductPreview[] | undefined,
  workspaceId: string
) {
  const closed = task.status === 'done' || task.status === 'cancelled';
  const lines = briefHeading(task, owner);
  if (task.outcome) lines.push('Goal · ' + task.outcome.objective);
  if (task.dueDate) lines.push('Due · ' + task.dueDate);
  if (task.status === 'blocked') lines.push('Blocker · ' + boardProgress(task, 'Blocked'));
  if (!closed) {
    const remaining = [
      ...(task.verificationSteps ?? [])
        .filter((step) => !step.checked)
        .map((step) => step.description),
      ...(task.subtasks ?? []).filter((step) => !step.completed).map((step) => step.title),
    ];
    if (remaining.length) lines.push('Remaining checks', ...remaining.map((step) => '• ' + step));
    else lines.push('No remaining checks');
  }
  const accepted = task.deliverables
    ?.filter(
      (item) =>
        (!item.workspaceId || item.workspaceId === workspaceId) && item.status === 'accepted'
    )
    .map(
      (item) =>
        '• ' +
        (item.redaction?.containsSensitiveContent ||
        (item.redaction?.level && item.redaction.level !== 'none')
          ? 'Restricted deliverable'
          : item.title)
    );
  if (accepted?.length) lines.push('Accepted deliverables', ...accepted);
  const linked = products
    ?.filter(
      (item) =>
        item.taskId === task.id && item.workspaceId === workspaceId && item.status === 'active'
    )
    .map(
      (item) => '• ' + (item.redacted ? 'Restricted result' : item.title) + ' · v' + item.version
    );
  lines.push(
    linked
      ? 'Results · ' + (linked.length ? 'Recent work products' : 'No recent active versions')
      : 'Results unavailable',
    ...(linked ?? [])
  );
  return lines.join('\n');
}

function CopyBrief({ text }: { text: string }) {
  const [status, setStatus] = useState<'idle' | 'busy' | 'copied' | 'denied'>('idle');
  async function copy() {
    setStatus('busy');
    try {
      await navigator.clipboard.writeText(text);
      setStatus('copied');
    } catch {
      setStatus('denied');
    }
  }
  return (
    <Stack gap="xs">
      <Textarea
        label="Handoff brief"
        rows={7}
        readOnly
        value={text}
        onFocus={(event) => event.currentTarget.select()}
      />
      <Text size="xs" c="dimmed">
        Review before sharing. Copying does not transfer task ownership or access.
      </Text>
      <Button variant="light" loading={status === 'busy'} onClick={() => void copy()}>
        Copy brief
      </Button>
      {status === 'copied' && <Text role="status">Brief copied.</Text>}
      {status === 'denied' && (
        <Text role="alert">Clipboard unavailable. Select the brief and copy it manually.</Text>
      )}
    </Stack>
  );
}

export function TaskBrief({ task }: { task: Task }) {
  const { hasPermission, activeWorkspace, error } = useIdentity();
  const allowed = !error && hasPermission('task:read');
  const showProducts = allowed && hasPermission('work_product:read');
  const products = useTaskWorkProducts(showProducts ? task.id : undefined);
  const { workspace, people, loading } = useTaskPeople(allowed && !!task.assignment?.assigneeId);
  if (!allowed) return <Text>Task brief unavailable.</Text>;
  const assignment = task.assignment;
  const person =
    assignment?.assigneeId && belongsHere(assignment, workspace)
      ? people.get(assignment.assigneeId)
      : null;
  const owner = !assignment?.assigneeId
    ? 'Unassigned'
    : person && isEligibleTaskPerson(person.role, 'assignee')
      ? person.label
      : 'Unavailable';
  if (loading || (showProducts && products.isLoading))
    return <Text role="status">Preparing brief…</Text>;
  const text = briefText(
    task,
    owner,
    showProducts && !products.error ? products.data : undefined,
    activeWorkspace?.id ?? 'local'
  );
  return (
    <>
      <CopyBrief key={text} text={text} />
      {task.project && <GuidePreview key={task.id} task={task} />}
    </>
  );
}
