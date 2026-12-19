import { useState } from 'react';
import { API_BASE, apiFetch } from '@/lib/api/helpers';
import { UiAction } from '@/components/ui/UiVocabulary';
type Session = { id: string; label: string };
export function RexViewerButton({
  taskId,
  attemptId,
  viewerId,
}: {
  taskId: string;
  attemptId: string;
  viewerId?: string;
}) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selected, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const base = API_BASE + '/agents/' + encodeURIComponent(taskId) + '/rex';
  async function choose() {
    setBusy(true);
    setMessage('');
    try {
      if (viewerId) {
        await apiFetch(base, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ viewerId, attemptId }),
        });
        setMessage('Reconnected the read-only viewer.');
      } else if (!sessions.length) {
        const available = await apiFetch<Session[]>(base);
        setSessions(available);
        if (!available.length) setMessage('Open a local Rex session first.');
      } else {
        await apiFetch(base, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: selected, attemptId }),
        });
        setMessage('Opened a read-only tab in Rex.');
        setSessions([]);
        select('');
      }
    } catch {
      setSessions([]);
      select('');
      setMessage(
        viewerId
          ? 'Viewer unavailable. Confirm the original tab and local session are still open.'
          : 'Check the local Rex server and active worktree.'
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {sessions.length > 0 && (
        <select
          aria-label="Local Rex session"
          className="rounded border bg-background p-1 text-sm"
          value={selected}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">Choose a session</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label} · {s.id.slice(-8)}
            </option>
          ))}
        </select>
      )}
      <UiAction
        variant="secondary"
        disabled={busy || Boolean(sessions.length && !selected)}
        onClick={choose}
      >
        {viewerId
          ? 'Reconnect Rex viewer'
          : sessions.length
            ? 'Open read-only tab'
            : 'Follow in Rex'}
      </UiAction>
      {message && (
        <span className="text-xs text-muted-foreground" role="status">
          {message}
        </span>
      )}
    </div>
  );
}
