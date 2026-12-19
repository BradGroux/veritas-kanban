import { MovePolicy } from './MovePolicy';
import type { MovePolicyPreview } from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { patchTaskInCaches } from '@/hooks/useTasks';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Textarea } from '@mantine/core';
import type { ChecklistException } from '@veritas-kanban/shared';
import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Text, Select } from '@mantine/core';
import { apiFetch } from '@/lib/api/helpers';
import type { Task } from '@veritas-kanban/shared';

export function TransitionChecks({
  task,
  options,
}: {
  task: Task;
  options: { label: string; value: string }[];
}) {
  const { authContext, activeWorkspaceId } = useIdentity();
  const [open, setOpen] = useState(false);
  const choices = options.filter((o) => o.value !== task.status);
  const last = task.exceptionHistory?.at(-1);
  const [choice, choose] = useState<string | null>(
    last?.revision === task.revision ? (last?.to ?? 'done') : 'done'
  );
  const target = choices.find((o) => o.value === choice)?.value ?? choices[0]?.value;
  const query = useQuery({
    enabled: open && !!target,
    queryKey: [
      'tasks',
      task.id,
      'transition-checks',
      target,
      task.revision,
      activeWorkspaceId,
      authContext?.userId,
      authContext?.role,
      authContext?.authMethod,
      authContext?.permissions,
    ],
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    queryFn: () =>
      apiFetch<{
        policy: MovePolicyPreview;
        checks: {
          source?: string;
          id: string;
          waivable?: boolean;
          exception?: ChecklistException;
          name: string;
          passed: boolean;
          message?: string;
          advisory: boolean;
        }[];
      }>(
        '/api/tasks/' +
          encodeURIComponent(task.id) +
          '/transition-checks?to=' +
          encodeURIComponent(target ?? ''),
        { cache: 'no-store' }
      ),
  });
  const expiry = query.data?.checks.find((c) => c.exception)?.exception?.expiresAt;
  const refresh = query.refetch;
  useEffect(() => {
    if (!open || !expiry) return;
    const timer = setTimeout(
      () => void refresh(),
      Math.max(1000, Date.parse(expiry) - Date.now() + 100)
    );
    return () => clearTimeout(timer);
  }, [expiry, open, refresh]);
  if (!target) return null;
  return (
    <details className="text-sm" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">Check before moving</summary>
      {open && (
        <div className="mt-2 space-y-2">
          <Select
            label="Preview destination"
            data={choices}
            value={target}
            allowDeselect={false}
            onChange={choose}
          />
          {!query.isFetching && !query.isError && query.data?.policy && (
            <MovePolicy policy={query.data.policy} from={task.status} to={target} />
          )}
          {query.isFetching
            ? 'Checking…'
            : query.isError
              ? 'Could not load checks. Try again.'
              : query.data?.checks.length
                ? query.data.checks.map((c, i) => (
                    <div key={i}>
                      <strong>
                        {c.name} ·{' '}
                        {c.exception
                          ? 'Temporary exception'
                          : c.passed
                            ? 'Passed'
                            : c.advisory
                              ? 'Suggestion'
                              : 'Required'}
                      </strong>{' '}
                      {c.message}
                      {c.source && (
                        <Text size="xs" c="dimmed">
                          Rule · {c.source}
                        </Text>
                      )}
                      {c.waivable && (
                        <ExceptionForm
                          key={target + '-' + task.revision + '-' + c.id}
                          task={task}
                          canReview={query.data.policy?.canReview === true}
                          gateId={c.id}
                          target={target}
                          decision={c.exception}
                        />
                      )}
                    </div>
                  ))
                : 'No transition checks configured for this move.'}
          <Text c="dimmed" size="xs">
            Preview only. Moving rechecks current work, permissions and any other completion rules.
          </Text>
        </div>
      )}
    </details>
  );
}

function ExceptionForm({
  canReview,
  task,
  gateId,
  target,
  decision,
}: {
  task: Task;
  canReview: boolean;
  gateId: string;
  target: string;
  decision?: ChecklistException;
}) {
  const cache = useQueryClient();
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState<string | null>('30');
  const change = useMutation({
    mutationFn: () =>
      apiFetch<Task>('/api/tasks/' + encodeURIComponent(task.id) + '/human-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: decision ? 'revoke-exception' : 'grant-exception',
          expectedRevision: task.revision,
          gateId,
          to: target,
          reason,
          minutes: decision ? undefined : Number(minutes),
        }),
      }),
    onSuccess: (saved) => patchTaskInCaches(cache, saved),
    onSettled: () => cache.invalidateQueries({ queryKey: ['tasks'] }),
  });
  return (
    <div className="my-2 space-y-2 rounded-md border border-border p-3">
      {decision && (
        <p className="break-words">
          Can move to {target} with unchecked items until{' '}
          {new Date(decision.expiresAt).toLocaleString()}. Granted by {decision.reviewerId} for
          revision {decision.revision}. {decision.reason}
        </p>
      )}
      {canReview ? (
        <details>
          <summary className="cursor-pointer">
            {decision ? 'Revoke exception' : 'Temporary checklist exception'}
          </summary>
          <p>
            Only this move to {target} can skip the checklist. Any edit, review decision or new
            exception ends it. Record approval first if required. Other checks still apply.
          </p>
          {!decision && (
            <Select
              label="Expires after"
              allowDeselect={false}
              data={['15', '30', '60'].map((value) => ({ value, label: value + ' minutes' }))}
              value={minutes}
              onChange={setMinutes}
            />
          )}
          <Textarea
            label="Reason for the record"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
          />
          <Button
            mt="sm"
            variant="light"
            disabled={!reason.trim()}
            loading={change.isPending}
            onClick={() => change.mutate()}
          >
            {decision ? 'Confirm revocation' : 'Grant exception'}
          </Button>
          {change.isError && (
            <Text role="alert">
              Unable to record this decision. Refresh and check your reviewer assignment.
            </Text>
          )}
        </details>
      ) : (
        <p>Only the assigned reviewer may change this exception.</p>
      )}
    </div>
  );
}
