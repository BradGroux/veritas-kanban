import { useRef, useState } from 'react';
import { Stack, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { UiModal as Modal, OverlayFooter } from '@/components/ui/UiOverlay';
import { UiAction } from '@/components/ui/UiVocabulary';
import { useAuth } from '@/hooks/useAuth';
import { apiFetch } from '@/lib/api/helpers';
import { SettingsSection } from '../shared';

interface BrowserSessionRow {
  id: string;
  current: boolean;
  clientLabel: string | null;
  createdAt: string;
  lastActivityAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  member?: { id: string; displayName: string; role: string };
}

function formatTime(value: string) {
  return new Date(value).toLocaleString();
}

export function BrowserSessionsPanel({ members = false }: { members?: boolean }) {
  const { logout, status } = useAuth();
  const url = members ? '/api/auth/browser/member-sessions' : '/api/auth/browser/sessions';
  const list = useQuery({
    queryKey: [
      'identity',
      url,
      status?.team?.workspaceId,
      status?.team?.userId,
      status?.team?.role,
    ],
    queryFn: () => apiFetch<{ sessions: BrowserSessionRow[] }>(url),
    retry: false,
    staleTime: 0,
  });
  const [selected, choose] = useState<BrowserSessionRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<'ended' | 'error' | null>(null);
  const feedbackRef = useRef<HTMLParagraphElement>(null);

  async function end(row: BrowserSessionRow) {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      if (row.current) await logout();
      else {
        await apiFetch<void>(url + '/' + encodeURIComponent(row.id), { method: 'DELETE' });
        await list.refetch();
      }
      setFeedback('ended');
    } catch {
      setFeedback('error');
      await list.refetch();
    } finally {
      choose(null);
      setBusy(false);
    }
  }

  return (
    <SettingsSection
      id={members ? 'member-browser-sessions' : 'browser-sessions'}
      title={members ? 'Member browser sessions' : 'Browser sessions'}
      description={
        members
          ? 'Review the active browser sessions you can manage in this workspace.'
          : 'Signing out ends access in every tab using that session. Paired devices and API tokens have their own controls.'
      }
    >
      <Stack>
        {list.isLoading && <Text role="status">Checking sessions…</Text>}
        {list.isError && (
          <div>
            <Text role="alert">Could not load browser sessions.</Text>
            <UiAction variant="secondary" onClick={() => void list.refetch()}>
              Retry loading sessions
            </UiAction>
          </div>
        )}
        {feedback && (
          <Text ref={feedbackRef} tabIndex={-1} role={feedback === 'ended' ? 'status' : 'alert'}>
            {feedback === 'ended'
              ? 'Browser session ended.'
              : 'Could not confirm sign-out. Check the session list before trying again.'}
          </Text>
        )}
        {list.isSuccess && list.data.sessions.length === 0 && (
          <Text size="sm" c="dimmed">
            {members
              ? 'No active member browser sessions to manage.'
              : 'No active browser sessions.'}
          </Text>
        )}
        {list.isSuccess && list.data.sessions.length > 0 && (
          <Stack component="ul" role="list" className="m-0 list-none p-0">
            {list.data.sessions.map((row) => {
              const rowLabel = 'browser-session-name-' + row.id;
              const rowSignIn = 'browser-session-sign-in-' + row.id;
              const client = row.clientLabel ?? 'Browser session';
              const title = [
                row.member && `${row.member.displayName} (${row.member.id}) · ${row.member.role}`,
                row.current && 'This browser',
                row.current ? row.clientLabel : client,
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <li className="border-b border-border pb-3" key={row.id}>
                  <Text fw={600} id={rowLabel} className="break-words">
                    {title}
                  </Text>
                  <Text id={rowSignIn} size="sm" c="dimmed">
                    Signed in {formatTime(row.createdAt)}
                  </Text>
                  <Text size="sm" c="dimmed">
                    Last active {formatTime(row.lastActivityAt)} · Expires{' '}
                    {formatTime(row.idleExpiresAt)}
                  </Text>
                  <UiAction
                    aria-describedby={`${rowLabel} ${rowSignIn}`}
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      choose(row);
                      setFeedback(null);
                    }}
                  >
                    Sign out {row.current ? 'this browser' : 'this session'}
                  </UiAction>
                </li>
              );
            })}
          </Stack>
        )}
      </Stack>
      <Modal
        variant="confirm"
        compound
        opened={selected !== null}
        onClose={() => choose(null)}
        closeOnClickOutside={!busy}
        closeOnEscape={!busy}
        withCloseButton={false}
        onExitTransitionEnd={feedback ? () => feedbackRef.current?.focus() : undefined}
        title={selected?.current ? 'Sign out of this browser?' : 'Sign out this session?'}
        centered
      >
        {selected && (
          <Stack gap="xs" className="vk-overlay-scroll">
            <Text fw={600} className="break-words">
              {selected.member && `${selected.member.displayName} (${selected.member.id}) · `}
              {selected.clientLabel ?? 'Browser session'}
            </Text>
            <Text size="sm" c="dimmed">
              Signed in {formatTime(selected.createdAt)}. This ends access in every tab using this
              session.
            </Text>
          </Stack>
        )}
        <OverlayFooter>
          <UiAction variant="quiet" data-autofocus disabled={busy} onClick={() => choose(null)}>
            Cancel
          </UiAction>
          <UiAction
            variant="destructive"
            disabled={!selected || busy}
            onClick={() => selected && void end(selected)}
          >
            Confirm sign out
          </UiAction>
        </OverlayFooter>
      </Modal>
    </SettingsSection>
  );
}
