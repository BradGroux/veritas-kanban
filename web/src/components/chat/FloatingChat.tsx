import { useDesktopShell } from '@/components/layout/DesktopShellContext';
import { useProjectContext } from '@/contexts/ProjectContext';
import { lazy, Suspense, useState, useEffect } from 'react';
import { ActionIcon } from '@mantine/core';
import { MessageSquare } from 'lucide-react';
import { chatEventTarget } from '@/hooks/useTaskSync';
import { cn } from '@/lib/utils';

const ChatPanel = lazy(() =>
  import('./ChatPanel').then((mod) => ({
    default: mod.ChatPanel,
  }))
);

/**
 * Mobile Board Chat shares its open state with the wide sidebar.
 * Opens a board-level ChatPanel (no taskId).
 * Pulses when a new response arrives while closed.
 */
export function FloatingChat() {
  const project = useProjectContext();
  return (
    <FloatingThread
      key={JSON.stringify([project?.preferenceKey, project?.current])}
      projectId={project?.current ?? undefined}
    />
  );
}
function FloatingThread({ projectId }: { projectId?: string }) {
  const { bottomPanel, openBottomPanel, closeBottomPanel } = useDesktopShell();
  const open = bottomPanel === 'board-chat';
  const [panelMounted, setPanelMounted] = useState(open);
  const [hasUnread, setHasUnread] = useState(false);

  // Listen for incoming chat messages when panel is closed
  useEffect(() => {
    const handler = (e: Event) => {
      const msg = (e as CustomEvent).detail;
      // Only pulse for board-level chat messages (no taskId in sessionId)
      if (
        !open &&
        msg.projectId === projectId &&
        (msg.type === 'chat:message' || msg.type === 'chat:delta') &&
        msg.sessionId &&
        !msg.sessionId.includes('task_')
      ) {
        setHasUnread(true);
      }
    };

    chatEventTarget.addEventListener('chat', handler);
    return () => chatEventTarget.removeEventListener('chat', handler);
  }, [open, projectId]);

  // Clear unread when opening
  const handleOpen = () => {
    setPanelMounted(true);
    openBottomPanel('board-chat');
    setHasUnread(false);
  };

  return (
    <>
      {/* Floating button */}
      <ActionIcon
        onClick={handleOpen}
        size={56}
        radius="xl"
        variant="filled"
        classNames={{ icon: 'floating-chat-icon' }}
        className={cn(
          'floating-chat-trigger z-40 h-14 w-14 rounded-full shadow-lg',
          'bg-primary-action hover:bg-primary-action-hover text-primary-foreground',
          'transition-colors duration-150',
          open && 'hidden'
        )}
        aria-label="Open chat"
        data-overlay-focus-key="sidebar-board-chat"
      >
        <MessageSquare className="h-6 w-6" />
        <span className="text-sm md:hidden">Chat</span>
        {hasUnread && (
          <span className="absolute -top-1 -right-1 flex h-4 w-4" aria-hidden="true">
            <span className="inline-flex h-4 w-4 rounded-full bg-emerald-500" />
          </span>
        )}
      </ActionIcon>

      {/* Chat panel — board-level (no taskId) */}
      {(panelMounted || open) && (
        <Suspense fallback={null}>
          <ChatPanel open={open} onOpenChange={(next) => !next && closeBottomPanel()} />
        </Suspense>
      )}
    </>
  );
}
