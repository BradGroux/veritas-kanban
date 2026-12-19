import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { API_BASE, apiFetch } from '@/lib/api/helpers';
import { UiAction } from '@/components/ui/UiVocabulary';

interface Handoff {
  holder: string;
  supported: boolean;
  active: boolean;
  request?: { id: string; requester: string; state: string; expiresAt: string };
}
export function ExecutionHandoff({ taskId, attemptId }: { taskId: string; attemptId: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const path = API_BASE + '/agents/' + encodeURIComponent(taskId) + '/handoff';
  const query = useQuery({
    queryKey: ['execution-handoff', taskId, attemptId],
    enabled: open,
    retry: false,
    refetchInterval: open ? 10000 : false,
    queryFn: () => apiFetch<Handoff>(path + '?attemptId=' + encodeURIComponent(attemptId)),
  });
  const view = query.data;
  const pending = view?.request?.state === 'requested' || view?.request?.state === 'approved';
  async function act(action: string) {
    if (!view) return;
    setFailed(false);
    setBusy(true);
    try {
      await apiFetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          attemptId,
          holder: view.holder,
          requestId: pending ? view.request?.id : undefined,
        }),
      });
    } catch {
      setFailed(true);
    } finally {
      await query.refetch();
      setBusy(false);
    }
  }
  const button = (label: string, action: string) => (
    <UiAction variant="secondary" disabled={busy} onClick={() => act(action)}>
      {label}
    </UiAction>
  );
  return (
    <details className="text-sm max-w-md" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer">Execution handoff</summary>
      {open &&
        (query.isError ? (
          <p>Handoff unavailable. Check local owner access and the current run.</p>
        ) : !view ? (
          <p>Checking holder…</p>
        ) : (
          <>
            <p>
              Holder <code>{view.holder}</code>
            </p>
            {view.request && (
              <p>
                Requested by {view.request.requester} · {view.request.state}
                {pending
                  ? ' · expires ' + new Date(view.request.expiresAt).toLocaleTimeString()
                  : ''}
              </p>
            )}
            {!view.supported ? (
              <p>
                This provider cannot transfer a live session. Verify it has stopped before starting
                another run.
              </p>
            ) : (
              view.active && (
                <>
                  <p>
                    The current worker stays in control. After approval, the next worker on this
                    computer must verify the same process during restart. No prompt is replayed.
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {pending ? (
                      <>
                        {view.request?.state === 'requested' &&
                          button('Approve on restart', 'approve')}
                        {button('Deny', 'deny')}
                        {button('Cancel request', 'cancel')}
                      </>
                    ) : (
                      button('Request handoff', 'request')
                    )}
                  </div>
                </>
              )
            )}
            {failed && (
              <p role="alert">Handoff did not change. Check the latest holder and request.</p>
            )}
          </>
        ))}
    </details>
  );
}
