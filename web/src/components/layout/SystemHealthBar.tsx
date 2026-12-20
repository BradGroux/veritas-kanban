import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  TrendingDown,
  AlertTriangle,
  AlertOctagon,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { useSystemHealth, type OverallStatus } from '@/hooks/useSystemHealth';

// ─── Status Configuration ─────────────────────────────────────

const STATUS_CONFIG: Record<
  OverallStatus,
  {
    icon: typeof CheckCircle2;
    label: string;
    barClass: string;
    iconClass: string;
  }
> = {
  stable: {
    icon: CheckCircle2,
    label: 'Stable',
    barClass: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
  },
  reviewing: {
    icon: Eye,
    label: 'Reviewing',
    barClass: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
    iconClass: 'text-blue-600 dark:text-blue-400',
  },
  drifting: {
    icon: TrendingDown,
    label: 'Drifting',
    barClass: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
    iconClass: 'text-amber-600 dark:text-amber-400',
  },
  elevated: {
    icon: AlertTriangle,
    label: 'Elevated',
    barClass: 'bg-orange-500/10 text-orange-700 dark:text-orange-400',
    iconClass: 'text-orange-600 dark:text-orange-400',
  },
  alert: {
    icon: AlertOctagon,
    label: 'Alert',
    barClass: 'bg-red-500/10 text-red-700 dark:text-red-400',
    iconClass: 'text-red-600 dark:text-red-400',
  },
};

// ─── Signal Status Dot ────────────────────────────────────────

function SignalDot({ status }: { status: 'ok' | 'warn' | 'fail' | 'critical' }) {
  const dotColor =
    status === 'ok' ? 'bg-emerald-500' : status === 'warn' ? 'bg-amber-500' : 'bg-red-500';
  return <span className={`inline-block h-2 w-2 rounded-full ${dotColor}`} />;
}

// ─── Component ────────────────────────────────────────────────

/**
 * A thin, persistent bar below the header showing aggregated system health.
 * Click to expand a detail panel with per-signal breakdown.
 */
export function SystemHealthBar() {
  const [expanded, setExpanded] = useState(false);
  const [loadingTimedOut, setLoadingTimedOut] = useState(false);
  const { data, isLoading, isError, isFetching, refetch, error } = useSystemHealth();

  useEffect(() => {
    if (!isLoading || data) {
      setLoadingTimedOut(false);
      return;
    }

    const timeout = window.setTimeout(() => setLoadingTimedOut(true), 8_000);
    return () => window.clearTimeout(timeout);
  }, [data, isLoading]);

  if (isLoading && !data && !loadingTimedOut) {
    return (
      <div
        className="flex h-7 items-center justify-center border-b border-border bg-muted/30 text-xs text-muted-foreground"
        role="status"
        aria-label="Loading system health"
      >
        <Loader2 className="mr-1.5 h-3 w-3 animate-spin" aria-hidden="true" />
        <span className="sr-only">Checking system health...</span>
      </div>
    );
  }

  if (isError && !data) {
    return (
      <div
        className="flex min-h-8 items-center justify-center gap-2 border-b border-red-500/30 bg-red-500/10 px-3 text-xs text-red-700 dark:text-red-300"
        role="status"
        aria-label="System health unavailable"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="font-medium">Health unavailable</span>
        <span className="hidden max-w-[32rem] truncate opacity-75 sm:inline">
          {error instanceof Error ? error.message : 'Unable to reach the local server.'}
        </span>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded border border-red-500/30 px-2 py-0.5 font-medium transition-colors hover:bg-red-500/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-red-400"
          onClick={() => void refetch()}
          disabled={isFetching}
        >
          <RefreshCw className={`h-3 w-3 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          Retry
        </button>
      </div>
    );
  }

  if (loadingTimedOut && !data) {
    return (
      <div
        className="flex min-h-8 items-center justify-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 text-xs text-amber-700 dark:text-amber-300"
        role="status"
        aria-label="System health check is still pending"
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        <span className="font-medium">Health check still pending</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded border border-amber-500/30 px-2 py-0.5 font-medium transition-colors hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-400"
          onClick={() => void refetch()}
          disabled={isFetching}
        >
          <RefreshCw className={`h-3 w-3 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          Retry
        </button>
      </div>
    );
  }

  if (!data) {
    return null;
  }

  const config = STATUS_CONFIG[data.status];
  const StatusIcon = config.icon;
  const { system, agents, operations } = data.signals;

  // Build summary text
  const summaryParts: string[] = [];
  if (agents.total > 0) {
    summaryParts.push(`${agents.online} agent${agents.online !== 1 ? 's' : ''} online`);
  }
  if (operations.recentRuns > 0) {
    summaryParts.push(`${Math.round(operations.successRate)}% success rate`);
  }
  const summary = summaryParts.join(' \u00B7 ');

  return (
    <>
      <button
        type="button"
        className={`desktop-no-drag flex h-8 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs hover:bg-muted ${config.iconClass}`}
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        aria-controls="system-health-details"
        title={['System health', config.label, summary].filter(Boolean).join(' · ')}
        aria-label={`System health: ${config.label}${summary ? ' · ' + summary : ''}`}
      >
        <StatusIcon className="size-4" aria-hidden="true" />
        <span className={data.status === 'stable' ? 'sr-only' : 'hidden sm:inline'}>
          {config.label}
        </span>
      </button>
      {expanded && (
        <div
          id="system-health-details"
          className="absolute inset-x-0 top-full border-b bg-card px-4 py-3 shadow-sm"
          role="region"
          aria-label="System health details"
        >
          <div className="mx-auto grid max-w-2xl grid-cols-3 gap-4 text-xs">
            {/* System signal */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 font-medium">
                <SignalDot status={system.status} />
                Infrastructure
              </div>
              <ul className="space-y-0.5 text-muted-foreground" aria-label="Infrastructure checks">
                <li>Storage: {system.storage ? 'OK' : 'Fail'}</li>
                <li>Disk: {system.disk ? 'OK' : 'Fail'}</li>
                <li>Memory: {system.memory ? 'OK' : 'High'}</li>
              </ul>
            </div>

            {/* Agents signal */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 font-medium">
                <SignalDot status={agents.status} />
                Agents
              </div>
              <ul className="space-y-0.5 text-muted-foreground" aria-label="Agent status">
                <li>Total: {agents.total}</li>
                <li>Online: {agents.online}</li>
                <li>Offline: {agents.offline}</li>
              </ul>
            </div>

            {/* Operations signal */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 font-medium">
                <SignalDot status={operations.status} />
                Operations
              </div>
              <ul className="space-y-0.5 text-muted-foreground" aria-label="Operations metrics">
                <li>Recent runs: {operations.recentRuns}</li>
                <li>Success rate: {Math.round(operations.successRate)}%</li>
                <li>Failed: {operations.failedRuns}</li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
