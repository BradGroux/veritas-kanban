import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Paper, Stack, Text } from '@mantine/core';
import { apiFetch } from '@/lib/api/helpers';
import type { MetricsPeriod } from '@/hooks/useMetrics';

type Totals = { loggedMs: number; wallMs: number };
type Report = Totals & {
  from: string | null;
  to: string;
  active: number;
  skipped: number;
  owners: (Totals & { name: string })[];
};
function duration(ms: number) {
  const s = Math.floor(ms / 1000);
  return s === 0 && ms > 0
    ? '<1 s'
    : Math.floor(s / 3600) + ' h ' + (Math.floor(s / 60) % 60) + ' min ' + (s % 60) + ' s';
}
function local(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'long' });
}

export function WallTimeToggle({
  period,
  project,
  from,
  to,
}: {
  period: MetricsPeriod;
  project?: string;
  from?: string;
  to?: string;
}) {
  const [wall, setWall] = useState(false);
  const params = new URLSearchParams({ period });
  if (project) params.set('project', project);
  if (period === 'custom' && from && to) {
    params.set('from', from);
    params.set('to', to);
  }
  const query = useQuery({
    queryKey: ['owner-time', params.toString()],
    queryFn: ({ signal }) =>
      apiFetch<Report>('/api/metrics/owner-time?' + params, { signal, cache: 'no-store' }),
    enabled: period !== 'custom' || Boolean(from && to),
    gcTime: 0,
    retry: false,
    refetchInterval: 60000,
  });
  const report = query.data;
  const metric = wall ? 'wallMs' : 'loggedMs';
  if (query.isError || query.isPaused) return <Text>Task time unavailable.</Text>;
  if (!report)
    return <Text>{query.isLoading ? 'Loading task time…' : 'Choose a date range.'}</Text>;
  return (
    <Paper withBorder className="workspace-sheet" radius="lg">
      <Stack gap="xs">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Task time">
          {[false, true].map((value) => (
            <Button
              key={String(value)}
              size="xs"
              variant={wall === value ? 'filled' : 'light'}
              aria-pressed={wall === value}
              onClick={() => setWall(value)}
            >
              {value ? 'Wall time' : 'Logged time'}
            </Button>
          ))}
        </div>
        {report[metric] > 0 && (
          <output
            className="text-sm font-semibold tabular-nums"
            aria-label={wall ? 'Wall time total' : 'Logged time total'}
          >
            {duration(report[metric])}
          </output>
        )}
        {report.owners.length ? (
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">Current owner</th>
                <th className="text-right">{wall ? 'Elapsed' : 'Logged'}</th>
              </tr>
            </thead>
            <tbody>
              {report.owners.map((owner, i) => (
                <tr key={i}>
                  <th scope="row" className="break-all text-left font-normal">
                    {owner.name}
                  </th>
                  <td className="text-right tabular-nums">{duration(owner[metric])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Text size="sm">No time recorded.</Text>
        )}
        <details className="space-y-2 text-muted-foreground">
          <summary className="cursor-pointer font-medium">How time is calculated</summary>{' '}
          <Text size="xs">
            {report.from ? local(report.from) : 'Earliest entry'} until {local(report.to)}{' '}
            (exclusive)
          </Text>
          <Text size="xs" c="dimmed">
            {wall
              ? 'Overlapping timers count once across everyone. Manual amounts without a time range are excluded.'
              : 'Overlapping timers count once per current owner. Unassigned work counts as one group. Manual amounts count on the date entered.'}
          </Text>
          <Text size="xs" c="dimmed">
            Active tasks · {report.active} running timers · {report.skipped} incomplete entries
            skipped
          </Text>
        </details>
      </Stack>
    </Paper>
  );
}
