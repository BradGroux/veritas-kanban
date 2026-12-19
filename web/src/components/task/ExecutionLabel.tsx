import type { TaskExecutionSummary } from '@veritas-kanban/shared';

const labels = {
  queued: 'Queued',
  working: 'Working',
  waiting: 'Waiting',
  expired: 'Expired',
  released: 'Released',
};

export function ExecutionLabel({ execution }: { execution: TaskExecutionSummary }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <span>Run · {labels[execution.state]}</span>
      <span className="font-mono">
        <span className="sr-only">Session </span>
        {execution.session}
      </span>
    </span>
  );
}
