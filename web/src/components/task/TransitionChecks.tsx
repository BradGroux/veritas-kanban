import { useState } from 'react';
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
  const [open, setOpen] = useState(false);
  const choices = options.filter((o) => o.value !== task.status);
  const [choice, choose] = useState<string | null>('done');
  const target = choices.find((o) => o.value === choice)?.value ?? choices[0]?.value;
  const query = useQuery({
    enabled: open && !!target,
    queryKey: ['tasks', task.id, 'transition-checks', target, task.revision],
    queryFn: () =>
      apiFetch<{
        checks: { name: string; passed: boolean; message?: string; advisory: boolean }[];
      }>(
        '/api/tasks/' +
          encodeURIComponent(task.id) +
          '/transition-checks?to=' +
          encodeURIComponent(target ?? ''),
        { cache: 'no-store' }
      ),
  });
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
          {query.isFetching
            ? 'Checking…'
            : query.isError
              ? 'Could not load checks. Try again.'
              : query.data?.checks.length
                ? query.data.checks.map((c, i) => (
                    <p key={i}>
                      <strong>
                        {c.name} · {c.passed ? 'Passed' : c.advisory ? 'Suggestion' : 'Required'}
                      </strong>{' '}
                      {c.message}
                    </p>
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
