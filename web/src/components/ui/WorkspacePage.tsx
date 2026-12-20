import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft } from 'lucide-react';

export const WorkspaceHost = createContext<HTMLElement | null | undefined>(undefined);

export function WorkspacePage({
  id,
  active,
  title,
  children,
  close,
  escape,
  task = false,
  compound = false,
}: {
  id: string;
  active: boolean;
  title?: ReactNode;
  children: ReactNode;
  close: () => void;
  escape: boolean;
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
    if (!active) return;
    const leave = () => onClose.current();
    const key = (e: KeyboardEvent) => {
      if (
        escape &&
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !e.isComposing &&
        !document.querySelector('[aria-expanded="true"][role="combobox"]')
      ) {
        e.preventDefault();
        leave();
      }
    };
    window.addEventListener('veritas:leave-page', leave);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('veritas:leave-page', leave);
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
          <div className="flex items-center gap-3 pb-5">
            <button
              type="button"
              aria-label="Back"
              title="Back"
              className="grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted"
              onClick={close}
            >
              <ArrowLeft size={18} />
            </button>
            <h1 id={id + '-title'} className="min-w-0">
              {title}
            </h1>
          </div>
          <div className={compound ? 'workspace-compound' : 'workspace-sheet'}>{children}</div>
        </>
      )}
    </section>,
    host
  );
}
