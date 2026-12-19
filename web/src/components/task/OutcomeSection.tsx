import { useState } from 'react';
import {
  ActionIcon,
  Button,
  Checkbox,
  Group,
  MultiSelect,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { X } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Task } from '@veritas-kanban/shared';
import { useBoardTasks, patchTaskInCaches, useUpdateVerificationStep } from '@/hooks/useTasks';
import { apiFetch } from '@/lib/api/helpers';

function Draft({ task, cancel }: { task: Task; cancel: () => void }) {
  const client = useQueryClient();
  const directory = useBoardTasks();
  const [revision] = useState(task.revision ?? 0);
  const [objective, setObjective] = useState(task.outcome?.objective ?? '');
  const [relatedTaskIds, setLinks] = useState(task.outcome?.relatedTaskIds ?? []);
  const [checks, setChecks] = useState<{ id?: string; description: string }[]>(
    () => task.verificationSteps?.map(({ id, description }) => ({ id, description })) ?? []
  );
  const update = useMutation({
    mutationFn: () =>
      apiFetch<Task>('/api/tasks/' + encodeURIComponent(task.id) + '/outcome', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: revision, objective, relatedTaskIds, checks }),
      }),
    onSuccess: (saved) => {
      patchTaskInCaches(client, saved);
      cancel();
    },
  });
  const choices = (directory.isError ? [] : (directory.data ?? []))
    .filter((t) => t.id !== task.id)
    .map((t) => ({ value: t.id, label: t.title + ' · ' + t.id }));
  for (const id of relatedTaskIds)
    if (!choices.some((c) => c.value === id))
      choices.push({ value: id, label: 'Unavailable task' });
  return (
    <Stack gap="xs">
      <Textarea
        label="What does success look like?"
        value={objective}
        maxLength={2000}
        onChange={(e) => setObjective(e.currentTarget.value)}
      />
      {checks.map((check, index) => (
        <Group key={check.id ?? index} wrap="nowrap" align="end">
          <TextInput
            className="min-w-0 flex-1"
            label={'Check ' + (index + 1)}
            value={check.description}
            maxLength={500}
            onChange={(e) => {
              const description = e.currentTarget.value;
              setChecks(checks.map((c, i) => (i === index ? { ...c, description } : c)));
            }}
          />
          <ActionIcon
            variant="subtle"
            aria-label={'Remove check ' + (index + 1)}
            onClick={() => setChecks(checks.filter((_, i) => i !== index))}
          >
            <X size={16} />
          </ActionIcon>
        </Group>
      ))}
      <Group>
        <Button
          variant="light"
          size="xs"
          disabled={checks.length >= 256}
          onClick={() => setChecks([...checks, { description: '' }])}
        >
          Add check
        </Button>
      </Group>
      <MultiSelect
        searchable
        label="Related tasks (optional)"
        data={choices}
        maxValues={50}
        value={relatedTaskIds}
        onChange={setLinks}
      />
      <Text size="xs" c="dimmed">
        Changing the goal reopens all checks. Editing one check reopens just that check. Previous
        results stay in history. No automation will start.
      </Text>
      {update.isError && (
        <Text role="alert">
          Could not save. Check related tasks and reload if this task changed.
        </Text>
      )}
      <Group>
        <Button
          loading={update.isPending}
          disabled={!objective.trim() || checks.some((c) => !c.description.trim())}
          onClick={() => update.mutate()}
        >
          Save goal
        </Button>
        <Button variant="subtle" disabled={update.isPending} onClick={cancel}>
          Cancel
        </Button>
      </Group>
    </Stack>
  );
}

function Related({ ids }: { ids: string[] }) {
  const { data, isError } = useBoardTasks();
  return (
    <ul>
      {ids.map((id) => (
        <li key={id} className="text-sm">
          {(!isError && data?.find((t) => t.id === id)?.title) || 'Unavailable task'}
        </li>
      ))}
    </ul>
  );
}
export function OutcomeSection({ task, readOnly }: { task: Task; readOnly: boolean }) {
  const [editing, setEditing] = useState(false);
  const verify = useUpdateVerificationStep();
  const goal = task.outcome;
  if (readOnly && !goal) return null;
  return (
    <section aria-label="Goal and checks" className="rounded-lg border border-border p-3">
      {editing && !readOnly ? (
        <Draft task={task} cancel={() => setEditing(false)} />
      ) : (
        <Stack gap="xs">
          <Group justify="space-between">
            <Text fw={600} size="sm">
              {goal ? 'Goal · revision ' + goal.revision : 'Goal and checks'}
            </Text>
            {!readOnly && (
              <Button size="xs" variant="subtle" onClick={() => setEditing(true)}>
                {goal ? 'Edit goal' : 'Add goal'}
              </Button>
            )}
          </Group>
          {goal && (
            <>
              <Text size="sm" className="whitespace-pre-wrap break-words">
                {goal.objective}
              </Text>
              {task.verificationSteps?.map((step) => (
                <Checkbox
                  key={step.id}
                  label={step.description}
                  description={step.needsRecheck ? 'Check again after change' : undefined}
                  checked={step.checked}
                  disabled={readOnly || verify.isPending}
                  onChange={() =>
                    verify.mutate({
                      taskId: task.id,
                      stepId: step.id,
                      updates: { checked: !step.checked, expectedRevision: task.revision ?? 0 },
                    })
                  }
                />
              ))}
              {verify.isError && (
                <Text role="alert">Could not update this check. Refresh and try again.</Text>
              )}
              {!!goal.relatedTaskIds.length && (
                <details>
                  <summary className="cursor-pointer text-sm">Related tasks</summary>
                  <Related ids={goal.relatedTaskIds} />
                </details>
              )}
              {!!goal.previous.length && (
                <details>
                  <summary className="cursor-pointer text-sm">Previous results</summary>
                  {[...goal.previous].reverse().map((v) => (
                    <div className="mt-2 text-sm" key={v.revision}>
                      <strong>
                        Revision {v.revision} · {v.objective || 'Original checks'}
                      </strong>
                      {v.checks.map((step) => (
                        <p key={step.id}>
                          {step.description} · {step.checked ? 'Checked' : 'Open'} {step.checkedAt}
                        </p>
                      ))}
                    </div>
                  ))}
                </details>
              )}
            </>
          )}
        </Stack>
      )}
    </section>
  );
}
