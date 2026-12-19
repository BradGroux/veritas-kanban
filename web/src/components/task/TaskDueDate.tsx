import { useSyncExternalStore } from 'react';
import { CalendarDays } from 'lucide-react';
import type { Task } from '@veritas-kanban/shared';
import { cn } from '@/lib/utils';

// Date-only values must not shift to yesterday in time zones west of UTC.
function localToday() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}

const listeners = new Set<() => void>();
let midnight: ReturnType<typeof setTimeout> | undefined;
function schedule() {
  clearTimeout(midnight);
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  midnight = setTimeout(refresh, tomorrow.getTime() - now.getTime());
}
function refresh() {
  schedule();
  for (const notify of listeners) notify();
}

// One timer for the board, regardless of the number of dated tasks.
function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    schedule();
    window.addEventListener('focus', refresh);
  }
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      clearTimeout(midnight);
      window.removeEventListener('focus', refresh);
    }
  };
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const fullDateFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

export function useLocalToday() {
  return useSyncExternalStore(subscribe, localToday);
}

export function TaskDueDate({ date, status }: { date: string; status: Task['status'] }) {
  const today = useLocalToday();
  const value = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(value.getTime()) || value.toISOString().slice(0, 10) !== date) return null;
  const overdue = date < today && status !== 'done' && status !== 'cancelled';
  const full = fullDateFormat.format(value);
  const label =
    date === today
      ? 'Today'
      : date.slice(0, 4) === today.slice(0, 4)
        ? dateFormat.format(value)
        : full;
  return (
    <time
      dateTime={date}
      title={'Due ' + full}
      className={cn(
        'inline-flex items-center gap-1 text-xs font-medium tabular-nums',
        overdue ? 'text-red-700 dark:text-red-300' : 'text-foreground/80'
      )}
    >
      <CalendarDays aria-hidden className="size-3.5 shrink-0" />
      {overdue ? 'Overdue · ' : <span className="sr-only">Due </span>}
      {label}
    </time>
  );
}
