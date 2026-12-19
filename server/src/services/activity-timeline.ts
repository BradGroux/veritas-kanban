import { createHash } from 'node:crypto';
import type { Activity } from './activity-service.js';
import type { StatusHistoryEntry } from './status-history-service.js';

type TimelineActor = { kind: 'Human' | 'Agent' | 'System'; name: string; id: string };
type Entry = {
  id: string;
  timestamp: string;
  actor: TimelineActor;
  summary: string;
  taskId?: string;
  title?: string;
  durationMs?: number;
};
const ref = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 16);

function identify(event: Activity, human: (id: string) => string | undefined): TimelineActor {
  const actor =
    event.actor ||
    (event.type.startsWith('agent_') ? 'agent:' + (event.agent ?? 'unknown') : 'system:unknown');
  const id = ref(actor);
  const [prefix, subject] = actor.split(':');
  if (prefix === 'user' || prefix === 'localhost-bypass')
    return {
      kind: 'Human',
      id,
      name:
        prefix === 'localhost-bypass'
          ? 'Local user'
          : (human(subject) ?? 'Member ' + id.slice(0, 6)),
    };
  if (prefix === 'agent') return { kind: 'Agent', id, name: 'Agent ' + id.slice(0, 6) };
  return {
    kind: 'System',
    id,
    name: prefix === 'service' ? 'Service ' + id.slice(0, 6) : 'System',
  };
}
function changeSummary(event: Activity) {
  if (event.type === 'status_changed') {
    const from = String(event.details?.from ?? ''),
      to = String(event.details?.status ?? '');
    if ([from, to].every((value) => /^[\w-]{1,50}$/.test(value)))
      return 'Moved from ' + from + ' to ' + to;
  }
  const text = event.type.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function timeline(
  activities: Activity[],
  statuses: StatusHistoryEntry[],
  titles: Map<string, string>,
  human: (id: string) => string | undefined,
  actor?: string,
  before?: string
) {
  const events = new Map<string, Entry>();
  const actors = new Map<string, TimelineActor>();
  const identities = new Map<string, TimelineActor>();
  const add = (entry: Entry) => {
    if (entry.taskId && !titles.has(entry.taskId)) return;
    if (!Number.isFinite(Date.parse(entry.timestamp))) return;
    actors.set(entry.actor.id, entry.actor);
    if (actor && actor !== entry.actor.id && actor !== entry.actor.kind) return;
    events.set(entry.id, { ...entry, title: entry.taskId ? titles.get(entry.taskId) : undefined });
  };
  for (const a of activities) {
    if (!titles.has(a.taskId)) continue;
    const key = a.actor ?? a.type + ':' + a.agent;
    const who = identities.get(key) ?? identify(a, human);
    identities.set(key, who);
    add({
      id: 'task-' + ref(a.id),
      timestamp: a.timestamp,
      actor: who,
      taskId: a.taskId,
      summary: changeSummary(a),
    });
  }
  for (const s of statuses)
    add({
      id: 'status-' + ref(s.id),
      timestamp: s.timestamp,
      actor: { id: 'runtime', kind: 'Agent', name: 'Agent runtime' },
      summary: s.previousStatus + ' → ' + s.newStatus,
      taskId: s.taskId,
      durationMs: s.durationMs,
    });
  const ordered = [...events.values()].sort(
    (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp) || b.id.localeCompare(a.id)
  );
  const offset = before ? ordered.findIndex((row) => row.id === before) + 1 : 0;
  if (before && !offset) return { reset: true, items: [], actors: [], next: null };
  const items = ordered.slice(offset, offset + 30);
  return {
    items,
    actors: [...actors.values()].sort(
      (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
    ),
    next: offset + items.length < ordered.length ? items.at(-1)?.id : null,
  };
}
