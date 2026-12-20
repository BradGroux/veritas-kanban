import { Button, Group, Stack, Text, Textarea } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type Task, type ReviewDecision, isEligibleTaskPerson } from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { patchTaskInCaches } from '@/hooks/useTasks';
import { belongsHere } from '@/hooks/useTaskPeople';
import { apiFetch } from '@/lib/api/helpers';

export function reviewLink(taskId: string, revision: number) {
  return '/?' + new URLSearchParams({ reviewTask: taskId, revision: String(revision) }).toString();
}
export function ReviewHistory({ task }: { task: Task }) {
  if (!task.reviewHistory?.length && !task.exceptionHistory?.length) return null;
  return (
    <details className="my-2 rounded-md border border-border p-3 text-sm">
      <summary className="cursor-pointer">Review history</summary>
      {[...(task.exceptionHistory ?? [])].reverse().map((entry) => (
        <div className="mt-2 break-words" key={'exception-' + entry.revision}>
          <strong>
            Checklist exception {entry.action === 'grant-exception' ? 'granted' : 'revoked'} ·
            revision {entry.revision}
          </strong>
          <p>
            {entry.from} → {entry.to} · {entry.gateId}
          </p>
          <p>
            {entry.reviewerId} · {new Date(entry.decidedAt).toLocaleString()}{' '}
            {entry.action === 'grant-exception'
              ? ' · until ' + new Date(entry.expiresAt).toLocaleString()
              : ''}
          </p>
          <p>{entry.reason}</p>
        </div>
      ))}
      {[...(task.reviewHistory ?? [])].reverse().map((entry) => (
        <div key={entry.reviewedRevision} className="mt-2 break-words">
          <a className="underline" href={reviewLink(task.id, entry.reviewedRevision)}>
            Review revision {entry.reviewedRevision} and evidence
          </a>
        </div>
      ))}
    </details>
  );
}
export function HumanReview({ task, pendingEdits }: { task: Task; pendingEdits: boolean }) {
  const { activeWorkspace, activeMembership, authContext, error, hasPermission } = useIdentity();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<{
    revision: number;
    summary: string;
    alternatives?: string;
  }>();
  const revision = task.revision ?? 0;
  const decision = useMutation({
    mutationFn: (choice: ReviewDecision) =>
      apiFetch<Task>('/api/tasks/' + encodeURIComponent(task.id) + '/human-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'review-work',
          decision: choice,
          expectedRevision: draft?.revision ?? revision,
          attemptId: task.attempt?.id ?? null,
          summary: draft?.summary,
          alternatives: draft?.alternatives,
        }),
      }),
    onSuccess: (saved) => {
      setDraft(undefined);
      patchTaskInCaches(cache, saved);
    },
    onSettled: () => cache.invalidateQueries({ queryKey: ['tasks'] }),
  });
  const waiting = pendingEdits || decision.isPending;
  const assigned = task.assignment?.reviewerId;
  if (!assigned || !task.assignment || !belongsHere(task.assignment, activeWorkspace)) return null;
  const mine =
    !error &&
    !!authContext &&
    authContext.userId === assigned &&
    activeMembership?.userId === assigned &&
    isEligibleTaskPerson(activeMembership.role, 'reviewer') &&
    hasPermission('comment:write') &&
    (authContext.actorType === 'user' ||
      (authContext.isLocalhost &&
        ['localhost-bypass', 'disabled'].includes(authContext.authMethod ?? '')));
  const stale = !!draft && draft.revision !== revision;
  const result = task.review?.decision;
  const closed = task.status === 'done' || task.status === 'cancelled';
  const previous = task.reviewHistory?.at(-1);
  return (
    <Stack gap="xs" className="rounded-md border border-border p-3" aria-label="Workspace review">
      <Text size="sm" fw={600}>
        Workspace review · {result?.replaceAll('-', ' ') ?? (closed ? 'closed' : 'pending')}
      </Text>
      {closed && !result && previous && (
        <a className="underline" href={reviewLink(task.id, previous.reviewedRevision)}>
          View decision on revision {previous.reviewedRevision}
        </a>
      )}
      {task.exceptionHistory?.some(
        (e) => e.action === 'grant-exception' && e.revision === revision
      ) && (
        <Text size="sm">
          A checklist exception was recorded for this revision. Open Check before moving to verify
          its status. A review decision ends the exception.
        </Text>
      )}
      {task.review?.summary && <Text size="sm">{task.review.summary}</Text>}
      {mine && !result && !closed && (
        <>
          <Text size="xs" c="dimmed">
            Review revision {revision}. This records a decision only. It cannot start tools, merge
            changes or close the task.
          </Text>
          {pendingEdits && (
            <Text role="status" size="sm">
              Save or resolve task changes before reviewing.
            </Text>
          )}
          <Textarea
            label="Review note"
            maxLength={2000}
            value={draft?.summary ?? ''}
            disabled={stale || waiting}
            onChange={(e) => setDraft({ ...draft, revision, summary: e.currentTarget.value })}
          />
          <Textarea
            label="Alternatives considered (optional)"
            value={draft?.alternatives ?? ''}
            maxLength={1000}
            disabled={stale || waiting}
            onChange={(e) =>
              setDraft({
                revision,
                summary: draft?.summary ?? '',
                alternatives: e.currentTarget.value,
              })
            }
          />
          {stale ? (
            <Group>
              <Text role="alert">Work changed. Review the new revision first.</Text>
              <Button variant="light" onClick={() => setDraft(undefined)}>
                Discard note
              </Button>
            </Group>
          ) : (
            <Group>
              <Button disabled={waiting} onClick={() => decision.mutate('approved')}>
                Approve work
              </Button>
              <Button
                disabled={waiting || !draft?.summary.trim()}
                variant="light"
                onClick={() => decision.mutate('changes-requested')}
              >
                Request changes
              </Button>
            </Group>
          )}
          {decision.isError && (
            <Text role="alert">
              Review unavailable. Refresh the task and check your assignment.
            </Text>
          )}
        </>
      )}
    </Stack>
  );
}
