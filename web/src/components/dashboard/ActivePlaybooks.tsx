import { lazy, Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/helpers';
import { useIdentity } from '@/hooks/useIdentity';

const Run = lazy(() =>
  import('../workflows/WorkflowRunView').then((m) => ({ default: m.WorkflowRunView }))
);
interface Active {
  id: string;
  name: string;
  version: number;
  taskId?: string;
  step: string;
  owner?: string;
  proof?: string;
}
export function ActivePlaybooks({ scope, visible }: { scope: string; visible: Set<string> }) {
  const { hasPermission } = useIdentity();
  const allowed = hasPermission('workflow:read') && hasPermission('task:read');
  const [selected, setSelected] = useState('');
  const query = useQuery({
    queryKey: ['active-playbooks', scope],
    enabled: allowed,
    gcTime: 0,
    retry: false,
    refetchInterval: 30000,
    queryFn: ({ signal }) =>
      apiFetch<Active[]>('/api/workflows/playbooks/active', { signal, cache: 'no-store' }),
  });
  if (!allowed || query.isError || query.isPaused || !Array.isArray(query.data)) return null;
  const rows = query.data.filter((r) => !r.taskId || visible.has(r.taskId));
  if (!rows.length) return null;
  return (
    <section aria-label="Active playbooks" className="rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Active playbooks</h2>
      {rows.some((r) => r.id === selected) ? (
        <Suspense fallback="Opening steps…">
          <Run runId={selected} onBack={() => setSelected('')} />
        </Suspense>
      ) : (
        <ul className="divide-y">
          {rows.map((row) => (
            <li key={row.id} className="py-2 text-sm break-words">
              <p>
                {row.name} · v{row.version} · {row.owner || 'Unassigned'}
              </p>
              <button className="font-semibold underline" onClick={() => setSelected(row.id)}>
                Review step · {row.step}
              </button>
              {row.proof && <p>Check · {row.proof}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
