import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { PageHeader } from '@/components/layout/PrimaryPageShell';

export const WorkspaceHost = createContext<HTMLElement | null | undefined>(undefined);

export function WorkspacePage({
  id,
  active,
  title,
  children,
  close,
  escape,
  backDisabled,
  task = false,
  compound = false,
}: {
  id: string;
  active: boolean;
  title?: ReactNode;
  children: ReactNode;
  close: () => void;
  escape: boolean;
  backDisabled?: boolean;
  task?: boolean;
  compound?: boolean;
}) {
  const host = useContext(WorkspaceHost);
  const page = useRef<HTMLElement>(null);
  const onClose = useRef(close);
  useLayoutEffect(() => {
    onClose.current = close;
  });
  useLayoutEffect(() => {
    if (!active || !host) return;
    const root = page.current;
    if (!root) return;
    if (!root.contains(document.activeElement)) {
      (root.querySelector<HTMLElement>('[data-autofocus], [autofocus]') ?? root).focus({
        preventScroll: true,
      });
    }
  }, [active, host]);
  useEffect(() => {
    const leave = () => onClose.current();
    // A nested menu can close and replace these listeners before Escape bubbles.
    // Only handle keys captured while this page already owned dismissal.
    const pageKeys = new WeakSet<KeyboardEvent>();
    const capture = (e: KeyboardEvent) => {
      if (
        active &&
        escape &&
        e.key === 'Escape' &&
        !(
          e.target instanceof Element &&
          e.target.closest(
            ':is([role="combobox"], [aria-haspopup])[aria-expanded="true"], [role="listbox"], [role="menu"]'
          )
        )
      ) {
        pageKeys.add(e);
      }
    };
    const key = (e: KeyboardEvent) => {
      if (pageKeys.has(e) && !e.defaultPrevented && !e.isComposing) {
        e.preventDefault();
        leave();
      }
    };
    window.addEventListener('veritas:leave-page', leave);
    window.addEventListener('keydown', capture, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('veritas:leave-page', leave);
      window.removeEventListener('keydown', capture, true);
      window.removeEventListener('keydown', key);
    };
  }, [active, escape]);
  if (!host) return null;
  return createPortal(
    <section
      ref={page}
      hidden={!active}
      tabIndex={-1}
      data-workspace-page
      data-overlay-compound={compound || undefined}
      data-overlay-id={id}
      data-overlay-active={active || undefined}
      aria-labelledby={task ? undefined : id + '-title'}
      aria-label={task ? String(title) : undefined}
      className="outline-none"
    >
      {task ? (
        children
      ) : (
        <>
          <PageHeader
            headingId={id + '-title'}
            title={title}
            onBack={close}
            backDisabled={backDisabled}
          />
          <div className={compound ? 'workspace-compound' : 'workspace-sheet'}>{children}</div>
        </>
      )}
    </section>,
    host
  );
}
