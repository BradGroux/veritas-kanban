import { useState, useRef, useLayoutEffect } from 'react';
import { Button, Group, Stack, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import type { BoardTask } from '@veritas-kanban/shared';
import { useLocalToday } from '@/components/task/TaskDueDate';
import { apiFetch } from '@/lib/api/helpers';
import { api } from '@/lib/api';
import { WallTimeToggle } from './WallTimeToggle';

function dateKey(d: Date) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}
function daysEnding(end: string, count: number) {
  const date = new Date(end + 'T12:00:00');
  return Array.from({ length: count }, (_, i) =>
    dateKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() - count + 1 + i, 12))
  );
}

export function HomeReports({
  tasks,
  scope,
  open,
}: {
  tasks: BoardTask[];
  scope: string;
  open: (id: string) => void;
}) {
  const today = useLocalToday();
  const saved = history.state?.homeReport?.scope === scope ? history.state.homeReport : null;
  const [filters, setFilters] = useState({
    end: String(saved?.end || today),
    days: saved?.days === 30 ? 30 : 7,
    project: String(saved?.project ?? ''),
    selection: String(saved?.selection ?? 'Open'),
  });
  const { end, days, project, selection } = filters;
  const [missing, setMissing] = useState(false);
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  function update(patch: Partial<typeof filters>) {
    const next = { ...filters, ...patch };
    setMissing(false);
    setFilters(next);
    history.replaceState({ ...history.state, homeReport: { scope, ...next } }, '');
  }
  const query = useQuery({
    queryKey: ['activity-feed', 'completions', scope],
    queryFn: ({ signal }) =>
      apiFetch<Array<{ id: string; completed?: string }>>('/api/activity/completions', {
        signal,
        cache: 'no-store',
      }),
    gcTime: 0,
    retry: false,
    refetchInterval: 60000,
  });
  async function visit(id: string) {
    try {
      const matches = await api.tasks.quickFind(id);
      if (!live.current) return;
      if (matches.some((t) => t.id === id)) {
        open(id);
        return;
      }
    } catch {
      /* Do not open a cached task after access changes. */
    }
    if (live.current) {
      setMissing(true);
      void query.refetch();
    }
  }
  if (query.isError || query.isPaused)
    return (
      <Text role="alert">
        Reports unavailable. <Button onClick={() => void query.refetch()}>Retry</Button>
      </Text>
    );
  if (!query.data) return <Text role="status">Loading reports…</Text>;
  const dates = daysEnding(end, days);
  const allowed = new Map(query.data.map((row) => [row.id, row.completed]));
  const visible = tasks.filter((t) => allowed.has(t.id));
  const projects = [...new Set(visible.flatMap((t) => (t.project ? [t.project] : [])))].sort();
  const scoped = visible.filter((t) => !project || t.project === project);
  const active = scoped.filter((t) => !['done', 'cancelled'].includes(t.status));
  const checks = active.filter(
    (t) => t.boardSummary.verificationTotal > t.boardSummary.verificationChecked
  );
  const count = checks.reduce(
    (n, t) => n + t.boardSummary.verificationTotal - t.boardSummary.verificationChecked,
    0
  );
  const groups = new Map<string, BoardTask[]>([
    ['Open', active],
    ['Blocked', active.filter((t) => t.status === 'blocked')],
    ['Pending checks', checks],
  ]);
  const bins = new Map<string, BoardTask[]>(dates.map((d) => [d, []]));
  let unknown = 0;
  for (const task of scoped) {
    if (task.status !== 'done') continue;
    const timestamp = allowed.get(task.id);
    if (!timestamp) {
      unknown++;
      continue;
    }
    bins.get(dateKey(new Date(timestamp)))?.push(task);
  }
  const completed = [...bins].reverse().filter(([, rows]) => rows.length > 0);
  const peak = Math.max(1, ...Array.from(bins.values(), (rows) => rows.length));
  const matches = groups.get(selection) ?? bins.get(selection) ?? [];
  return (
    <Stack gap="var(--page-gap, 16px)">
      <Group className="report-filters">
        <label>
          Project{' '}
          <select
            className="h-9 rounded-lg border border-border bg-card px-3"
            value={project}
            onChange={(e) => update({ project: e.target.value })}
          >
            <option value="">All projects</option>
            {project && !projects.includes(project) && <option value={project}>Unavailable</option>}
            {projects.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label>
          Period{' '}
          <select
            className="h-9 rounded-lg border border-border bg-card px-3"
            value={days}
            onChange={(e) => update({ days: Number(e.target.value), selection: 'Open' })}
          >
            <option value="7">7 days</option>
            <option value="30">30 days</option>
          </select>
        </label>
        <label>
          Through{' '}
          <input
            type="date"
            className="h-9 rounded-lg border border-border bg-card px-3"
            max={today}
            min="1900-01-01"
            value={end}
            onChange={(e) => {
              if (e.target.value && e.target.validity.valid)
                update({ end: e.target.value, selection: 'Open' });
            }}
          />
        </label>
      </Group>
      <Group>
        {[...groups].map(([name, rows]) => (
          <Button
            key={name}
            variant={selection === name ? 'filled' : 'light'}
            aria-pressed={selection === name}
            onClick={() => update({ selection: name })}
          >
            {name} · {name === 'Pending checks' ? count : rows.length}
          </Button>
        ))}
      </Group>
      <div className="report-grid grid items-start gap-4">
        <section className="workspace-sheet min-w-0 space-y-2" aria-label="Matching tasks">
          <h2 className="font-semibold">
            {selection} · {matches.length} {matches.length === 1 ? 'task' : 'tasks'}
          </h2>
          {missing && <Text role="alert">Task unavailable.</Text>}
          {!matches.length && <Text>No matching tasks.</Text>}
          <ul className="max-h-80 overflow-auto divide-y">
            {matches.map((t) => (
              <li key={t.id}>
                <button
                  onClick={() => void visit(t.id)}
                  className="w-full break-words py-2 text-left text-primary hover:underline"
                >
                  {t.title}
                </button>
              </li>
            ))}
          </ul>
        </section>
        <div className="grid min-w-0 gap-4">
          <section className="workspace-sheet min-w-0 space-y-2">
            <h2 className="font-semibold">
              Completed tasks · {dates[0]} – {end}
            </h2>
            {!completed.length ? (
              <Text c="dimmed">No completions recorded for this period.</Text>
            ) : (
              <div className="max-h-80 overflow-auto">
                <table className="w-full text-sm">
                  <caption className="sr-only">Completed tasks by local date</caption>
                  <thead>
                    <tr>
                      <th className="text-left">Date</th>
                      <th className="text-right">Completed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {completed.map(([date, rows]) => (
                      <tr key={date}>
                        <th scope="row" className="w-28 text-left">
                          <button
                            className="py-2 text-primary font-medium hover:underline aria-pressed:underline"
                            aria-pressed={selection === date}
                            onClick={() => update({ selection: date })}
                          >
                            {date}
                          </button>
                        </th>
                        <td>
                          <div className="flex items-center gap-2">
                            <div aria-hidden="true" className="flex-1">
                              <div
                                className="h-2 rounded bg-primary"
                                style={{ width: (100 * rows.length) / peak + '%' }}
                              />
                            </div>
                            <span className="tabular-nums">{rows.length}</span>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <WallTimeToggle
            period="custom"
            project={project || undefined}
            from={new Date(dates[0] + 'T00:00:00').toISOString()}
            to={new Date(end + 'T23:59:59.999').toISOString()}
          />
        </div>
      </div>
      <details className="space-y-2 text-muted-foreground">
        <summary className="cursor-pointer font-medium">How reports are calculated</summary>{' '}
        <Text size="sm">
          Now · Open excludes done and cancelled tasks. Blocked is the blocked column. Pending
          checks are unchecked verification steps on open tasks.
        </Text>
        <Text size="sm">
          Local dates ({Intl.DateTimeFormat().resolvedOptions().timeZone}). Each visible task still
          in Done counts on its latest move to Done in the last 5,000 activity records. {unknown}{' '}
          without a recorded date excluded.
        </Text>
      </details>
    </Stack>
  );
}
