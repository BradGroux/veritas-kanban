import { useEffect, useRef, useState } from 'react';
import { Button, Group, Text, TextInput, Stack } from '@mantine/core';
import {
  type BoardTask,
  hasClientPermission,
  type RunApprovalRequest,
} from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { useKeyboard } from '@/hooks/useKeyboard';
import { tasksApi } from '@/lib/api/tasks';
import { identityApi } from '@/lib/api/identity';
import { apiFetch, API_BASE } from '@/lib/api/helpers';
import { briefHeading } from '../task/TaskBrief';
import { boardProgress } from '@/lib/board-progress';
import { buildNeedsAttentionItems } from './NeedsAttentionQueue';

export function homeReasons(active: BoardTask[], approvals?: RunApprovalRequest[]) {
  const visible = new Set(active.map((t) => t.id));
  const reasons = new Map<string, string>();
  for (const item of buildNeedsAttentionItems({
    tasks: active,
    approvals,
  })) {
    if (item.taskId && visible.has(item.taskId) && !reasons.has(item.taskId))
      reasons.set(item.taskId, item.sourceLabel);
  }
  for (const task of active)
    if (task.boardSummary.awaitingReview) reasons.set(task.id, 'Review requested');

  return reasons;
}
function localTime(ms: number) {
  const date = new Date(ms);
  return new Date(ms - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function prepareHandoff(
  tasks: BoardTask[],
  reasons: Map<string, string>,
  from: number,
  to: number,
  workspace: string,
  base: string
) {
  const groups = [
    { name: 'Outstanding decisions', rows: tasks.filter((t) => reasons.has(t.id)) },
    { name: 'Active tasks', rows: tasks.filter((t) => t.status === 'in-progress') },
    {
      name: 'Completed work',
      rows: tasks.filter(
        (t) => t.status === 'done' && Date.parse(t.updated) >= from && Date.parse(t.updated) <= to
      ),
    },
  ];
  const lines = [
    workspace + ' · ' + new Date(from).toLocaleString() + ' – ' + new Date(to).toLocaleString(),
    'Current decisions and active tasks may overlap. Completed work uses the last update in this period.',
  ];
  for (const { name, rows } of groups) {
    lines.push('', name + ' (' + rows.length + ')');
    for (const task of [...rows].sort((a, b) => a.id.localeCompare(b.id))) {
      const link = new URL(base);
      link.searchParams.set('handoffTask', task.id);
      lines.push(
        ...briefHeading(
          task,
          task.boardSummary.assigneeName ??
            (task.assignment?.assigneeId ? 'Unavailable' : 'Unassigned')
        )
      );
      const next = boardProgress(task, '');
      if (reasons.has(task.id)) lines.push(reasons.get(task.id) ?? '');
      if (next && task.status !== 'done') lines.push(next);
      lines.push(link.href);
    }
  }
  return { groups, text: lines.join('\n') };
}

export function ShiftHandoff({
  tasks,
  reasons,
  pending,
  open,
}: {
  tasks: BoardTask[];
  reasons: Map<string, string>;
  pending: boolean;
  open: (id: string) => void;
}) {
  const [show, setShow] = useState(false);
  const { openChatPanel } = useKeyboard();
  const { activeWorkspace, authContext, profile, activeMembership } = useIdentity();
  const [from, setFrom] = useState(() => localTime(Date.now() - 8 * 3600000));
  const [to, setTo] = useState(() => localTime(Date.now()));
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const start = Date.parse(from);
  const end = Date.parse(to) + 59999;
  const base = new URL(window.location.pathname, window.location.origin).href;
  const label = activeWorkspace?.name ?? 'Personal workspace';
  const prepared =
    show && Number.isFinite(start) && Number.isFinite(end) && start <= end
      ? prepareHandoff(tasks, reasons, start, end, label, base)
      : null;
  const latest = useRef('');
  useEffect(() => {
    latest.current = show && !pending ? (prepared?.text ?? '') : '';
    setMessage('');
    return () => {
      latest.current = '';
    };
  }, [prepared?.text, show, pending]);
  async function copy() {
    if (busy || !prepared || !latest.current) return;
    setBusy(true);
    setMessage('');
    try {
      const [visible, approvals, auth, current] = await Promise.all([
        tasksApi.listBoard(),
        apiFetch<RunApprovalRequest[]>(API_BASE + '/run-approvals?status=pending', {
          cache: 'no-store',
        }),
        identityApi.getAuthContext(),
        identityApi.getProfile(),
      ]);
      const membership = current.workspaces.find((e) => e.workspace.id === activeWorkspace?.id);
      if (
        !hasClientPermission(auth, 'task:read') ||
        auth.userId !== authContext?.userId ||
        auth.workspaceId !== authContext?.workspaceId ||
        auth.role !== authContext?.role ||
        current.user.id !== profile?.user.id ||
        current.user.disabledAt ||
        !membership ||
        membership.workspace.archivedAt ||
        membership.workspace.createdAt !== activeWorkspace?.createdAt ||
        membership.membership.status !== 'active' ||
        membership.membership.disabledAt ||
        membership.membership.userId !== current.user.id ||
        membership.membership.role !== activeMembership?.role
      )
        throw Error();
      const fresh = prepareHandoff(
        visible,
        homeReasons(
          visible.filter((t) => !['done', 'cancelled'].includes(t.status)),
          approvals
        ),
        start,
        end,
        membership.workspace.name,
        base
      );
      if (fresh.text !== prepared.text || latest.current !== prepared.text) throw Error();
      await navigator.clipboard.writeText(prepared.text);
      setMessage('Copied. Nothing was sent.');
    } catch {
      setMessage(
        'Nothing copied. Refresh Home to check access and changes, then review the handoff again.'
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mb-4">
      <Group>
        <Button variant="light" aria-expanded={show} onClick={() => setShow(!show)}>
          {show ? 'Close handoff' : 'Prepare handoff'}
        </Button>
        <Button variant="subtle" onClick={openChatPanel}>
          Open Board Chat
        </Button>
      </Group>
      {show && (
        <Stack
          gap="sm"
          className="mt-3 rounded-lg border border-border bg-card p-4"
          role="region"
          aria-label="Handoff preview"
        >
          <Text fw={600}>{label}</Text>
          <Group>
            <TextInput
              type="datetime-local"
              label="From"
              value={from}
              onChange={(e) => setFrom(e.currentTarget.value)}
            />
            <TextInput
              type="datetime-local"
              label="Through"
              value={to}
              onChange={(e) => setTo(e.currentTarget.value)}
            />
          </Group>
          <Text size="sm" c="dimmed">
            Local time. Change workspaces with the workspace switcher. Copying checks access again.
            Opening chat never posts this draft.
          </Text>
          {pending ? (
            <Text role="status">Waiting for current tasks and approvals.</Text>
          ) : !prepared ? (
            <Text role="alert">Choose a valid time range.</Text>
          ) : (
            <>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-sm">
                {prepared.text}
              </pre>
              <Group>
                {[...new Set(prepared.groups.flatMap((g) => g.rows))].map((t) => (
                  <Button key={t.id} size="xs" variant="subtle" onClick={() => open(t.id)}>
                    {t.id}
                  </Button>
                ))}
              </Group>
              <Group>
                <Button loading={busy} onClick={() => void copy()}>
                  Copy handoff
                </Button>
              </Group>
            </>
          )}
          {message && <Text role="status">{message}</Text>}
        </Stack>
      )}
    </div>
  );
}
