import { WorkspaceHost, WorkspacePage } from './WorkspacePage';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Drawer,
  Group,
  Modal,
  getDefaultZIndex,
  type GroupProps,
  type ModalProps,
} from '@mantine/core';
import { cn } from '@/lib/utils';

export const OVERLAY_VARIANTS = {
  confirm: { width: '28rem', presentation: 'dialog' },
  form: { width: '36rem', presentation: 'dialog' },
  authoring: { width: '65rem', presentation: 'dialog' },
  utility: { width: '38rem', presentation: 'drawer' },
  task: { width: '60rem', presentation: 'drawer' },
  chat: { width: '31rem', presentation: 'drawer' },
} as const;
export type OverlayVariant = keyof typeof OVERLAY_VARIANTS;

type Destination =
  'settings' | 'guide' | 'about' | 'shortcuts' | 'find' | 'work' | 'inbox' | 'navigation' | 'other';
interface Entry {
  destination: Destination;
  id: string;
  depth: number;
  trigger: HTMLElement | null;
}

/** Toolbar actions may be replaced (or hidden) by a responsive layout. */
export function resolveFocusTarget(
  trigger: HTMLElement | null | undefined
): HTMLElement | undefined {
  if (!trigger) return undefined;
  const available = (element: HTMLElement | null | undefined) =>
    element?.isConnected &&
    element.getClientRects().length > 0 &&
    !element.closest('[inert], [aria-hidden="true"]') &&
    !element.matches(':disabled');
  if (available(trigger)) return trigger;
  const key = trigger.dataset.overlayFocusKey;
  if (!key) return undefined;
  // Compare values directly: keys are identifiers, not arbitrary CSS selectors.
  const current = Array.from(
    document.querySelectorAll<HTMLElement>('[data-overlay-focus-key]')
  ).find((element) => element.dataset.overlayFocusKey === key && available(element));
  if (current) return current;
  const fallback = document.querySelector<HTMLElement>('[data-overlay-focus-fallback]');
  return fallback && available(fallback) ? fallback : undefined;
}
const OverlayDepth = createContext(0);
const OverlayStack = createContext<{
  entries: Entry[];
  register: (entry: Entry) => () => void;
} | null>(null);

/** One focus/Escape stack for dialogs and utility panels, including unmounts. */
export function UiOverlayProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const pendingRestores = useRef(new Map<string, Entry>());
  const register = useCallback((entry: Entry) => {
    setEntries((current) =>
      [...current.filter((item) => item.id !== entry.id), entry].sort((a, b) => a.depth - b.depth)
    );
    return () => {
      pendingRestores.current.set(entry.id, entry);
      setEntries((current) => current.filter((item) => item.id !== entry.id));
    };
  }, []);
  useEffect(() => {
    const closed = [...pendingRestores.current.values()]
      .filter((entry) => !entries.some((open) => open.id === entry.id))
      .sort((a, b) => a.depth - b.depth);
    pendingRestores.current.clear();
    if (!closed.length) return;
    // Child focus traps queue their initial focus during this commit. Restore
    // from the provider after those effects, not from the closing child's frame.
    const timer = window.setTimeout(() => {
      // If a whole subtree closes, restore the outer opener, not a child
      // control that is disappearing. Re-registered StrictMode entries do not restore.
      const target = closed
        .map((entry) => resolveFocusTarget(entry.trigger))
        .find(
          (element) =>
            element && (!entries.length || element.closest('[data-overlay-active="true"]'))
        );
      target?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [entries]);
  const value = useMemo(() => ({ entries, register }), [entries, register]);
  return <OverlayStack.Provider value={value}>{children}</OverlayStack.Provider>;
}

export function useWorkspaceDestination() {
  // More views shows the current destination while the navigation page is open.
  const entries = useContext(OverlayStack)?.entries;
  const current = entries?.at(-1)?.destination;
  return current === 'navigation' ? entries?.at(-2)?.destination : current;
}

export type UiModalProps = Omit<ModalProps, 'variant' | 'size' | 'withinPortal'> & {
  variant?: OverlayVariant;
  destination?: Destination;
  /** A compound layout supplies its own single scrolling body and sticky footer. */
  compound?: boolean;
};

function useOverlayRegistration(
  opened: boolean,
  returnFocus: boolean,
  onExitTransitionEnd?: () => void,
  destination: Destination = 'other'
) {
  const id = useId();
  const depth = useContext(OverlayDepth);
  const stack = useContext(OverlayStack);
  const register = stack?.register;
  const opener = useRef<HTMLElement | null>(null);
  const wasOpened = useRef(false);
  // Register before paint so a rapidly reopened surface is never inert for
  // the next keyboard event while a passive registration effect is pending.
  useLayoutEffect(() => {
    if (!opened) {
      wasOpened.current = false;
      return;
    }
    // Effect replay (including a lazy surface reveal) must not replace the
    // original opener with a field or background heading focused during mount.
    // A committed close starts a new cycle even if its exit is interrupted.
    if (!wasOpened.current) {
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // Shortcut reopening can beat deferred focus restoration. An exiting
      // control is not a new logical opener for its own surface.
      if (focused?.closest('[data-overlay-id]')?.getAttribute('data-overlay-id') !== id) {
        opener.current = focused;
      }
    }
    wasOpened.current = true;
    const trigger = returnFocus ? opener.current : null;
    return register?.({ id, depth, trigger, destination });
  }, [opened, register, id, depth, returnFocus, destination]);
  const index = stack?.entries.findIndex((entry) => entry.id === id) ?? 0;
  const active = !stack || stack.entries.at(-1)?.id === id;
  return {
    id,
    active,
    depth,
    zIndex: getDefaultZIndex('modal') + Math.max(index, 0),
    onExitTransitionEnd: () => {
      // An old transition must not clear a reopened surface's current opener.
      if (wasOpened.current) return;
      // Restore before an explicit overlay handoff captures its target.
      const target = resolveFocusTarget(opener.current);
      const anotherOverlayOpen = stack?.entries.some((entry) => entry.id !== id);
      if (
        returnFocus &&
        onExitTransitionEnd &&
        target &&
        (!anotherOverlayOpen || target.closest('[data-overlay-active="true"]'))
      ) {
        target.focus({ preventScroll: true });
      }
      opener.current = null;
      onExitTransitionEnd?.();
    },
  };
}

export function UiModal({
  destination,
  variant = 'form',
  compound = false,
  children,
  classNames,
  closeButtonProps,
  closeOnEscape = true,
  trapFocus = true,
  returnFocus = true,
  ...props
}: UiModalProps) {
  const overlay = useOverlayRegistration(
    props.opened,
    returnFocus,
    props.onExitTransitionEnd,
    destination
  );
  const { active, depth } = overlay;
  const definition = OVERLAY_VARIANTS[variant];
  const host = useContext(WorkspaceHost);
  const previouslyOpen = useRef(false);
  useLayoutEffect(() => {
    if (host === undefined) return;
    const closed = previouslyOpen.current && !props.opened;
    previouslyOpen.current = props.opened;
    if (closed) overlay.onExitTransitionEnd();
  }, [host, props.opened, overlay]);
  if (host !== undefined)
    return props.opened ? (
      <WorkspacePage
        active={active}
        id={overlay.id}
        title={props.title}
        close={props.onClose}
        escape={closeOnEscape}
        backDisabled={closeButtonProps?.disabled}
        compound={compound}
      >
        <OverlayDepth.Provider value={depth + 1}>{children}</OverlayDepth.Provider>
      </WorkspacePage>
    ) : null;

  return (
    <Modal
      {...props}
      size={definition.width}
      data-overlay-variant={variant}
      data-overlay-id={overlay.id}
      data-overlay-presentation={definition.presentation}
      data-overlay-compound={compound || undefined}
      data-overlay-active={active || undefined}
      inert={!active || undefined}
      classNames={(theme, modalProps, ctx) => {
        const extra =
          typeof classNames === 'function' ? classNames(theme, modalProps, ctx) : classNames;
        return {
          ...extra,
          content: cn('vk-overlay-content', extra?.content),
          header: cn('vk-overlay-header', extra?.header),
          title: cn('vk-overlay-title', extra?.title),
          close: cn('vk-overlay-close', extra?.close),
          body: cn('vk-overlay-body', extra?.body),
          inner: cn('vk-overlay-inner', extra?.inner),
        };
      }}
      zIndex={overlay.zIndex}
      transitionProps={{ transition: 'fade', duration: 150, ...props.transitionProps }}
      onExitTransitionEnd={overlay.onExitTransitionEnd}
      lockScroll
      closeOnEscape={active && closeOnEscape}
      closeOnClickOutside={active && (props.closeOnClickOutside ?? true)}
      trapFocus={active && trapFocus}
      returnFocus={false}
      closeButtonProps={{
        'aria-label': 'Close dialog',
        title: 'Close',
        ...closeButtonProps,
        size: '2.125rem',
      }}
    >
      <OverlayDepth.Provider value={depth + 1}>{children}</OverlayDepth.Provider>
    </Modal>
  );
}

interface UiTaskSurfaceProps {
  opened: boolean;
  onClose: () => void;
  label: string;
  expanded: boolean;
  chatOpen: boolean;
  closeOnEscape?: boolean;
  trapFocus?: boolean;
  children: ReactNode;
}

/** Stateful task workspace geometry participates in the same stack as its tools. */
export function UiTaskSurface({
  opened,
  onClose,
  label,
  expanded,
  chatOpen,
  closeOnEscape = true,
  trapFocus = true,
  children,
}: UiTaskSurfaceProps) {
  const overlay = useOverlayRegistration(opened, true);
  const host = useContext(WorkspaceHost);
  if (host !== undefined)
    return opened ? (
      <WorkspacePage
        task
        active={overlay.active}
        id={overlay.id}
        title={label}
        close={onClose}
        escape={closeOnEscape}
      >
        <OverlayDepth.Provider value={overlay.depth + 1}>
          <div
            data-testid="task-detail-panel"
            data-presentation={expanded ? 'expanded' : 'inline'}
            data-chat-open={chatOpen || undefined}
            className="vk-task-workspace flex min-h-0 flex-1 flex-col overflow-hidden bg-card text-sm"
          >
            {children}
          </div>
        </OverlayDepth.Provider>
      </WorkspacePage>
    ) : null;

  return (
    <OverlayDepth.Provider value={overlay.depth + 1}>
      <Drawer.Root
        opened={opened}
        onClose={onClose}
        position="right"
        size={
          expanded
            ? '100vw'
            : `min(100vw, calc(${OVERLAY_VARIANTS.task.width} + ${chatOpen ? OVERLAY_VARIANTS.chat.width : '0rem'}))`
        }
        zIndex={overlay.zIndex}
        lockScroll
        returnFocus={false}
        trapFocus={overlay.active && trapFocus}
        closeOnEscape={overlay.active && closeOnEscape}
        closeOnClickOutside={overlay.active}
        onExitTransitionEnd={overlay.onExitTransitionEnd}
      >
        <Drawer.Overlay className="veritas-overlay" />
        <Drawer.Content
          aria-label={label}
          data-overlay-variant="task"
          data-overlay-id={overlay.id}
          data-overlay-active={overlay.active || undefined}
          data-presentation={expanded ? 'expanded' : 'drawer'}
          data-testid="task-detail-panel"
          data-chat-open={chatOpen || undefined}
          inert={!overlay.active || undefined}
          classNames={{
            content:
              'veritas-overlay-surface vk-task-workspace flex h-full min-h-0 max-h-[100dvh] flex-col overflow-hidden border-l bg-background bg-clip-padding text-sm shadow-lg',
          }}
        >
          <Drawer.Body
            style={{ padding: 0 }}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {children}
          </Drawer.Body>
        </Drawer.Content>
      </Drawer.Root>
    </OverlayDepth.Provider>
  );
}

/** Utility drawers use the same modal stack; nested panels become centered dialogs. */
export function UiDrawer({
  variant = 'utility',
  position: _position,
  ...props
}: UiModalProps & { position?: 'right' }) {
  const depth = useContext(OverlayDepth);
  return <UiModal {...props} variant={depth > 0 ? 'authoring' : variant} />;
}

export function OverlayFooter({ className, ...props }: GroupProps & { children: ReactNode }) {
  return (
    <Group {...props} justify="flex-end" gap="sm" className={cn('vk-overlay-footer', className)} />
  );
}

/** Sequence in-app navigation after a closing overlay, retaining its outer opener. */
export function useOverlayHandoff<T>(opened: boolean, execute: (target: T) => void) {
  const pending = useRef<{ target: T } | null>(null);
  useEffect(() => {
    if (opened) pending.current = null;
  }, [opened]);
  useEffect(
    () => () => {
      pending.current = null;
    },
    []
  );
  return {
    queue: (target: T) => {
      pending.current = { target };
    },
    onExitTransitionEnd: () => {
      const handoff = pending.current;
      if (!handoff) return;
      window.requestAnimationFrame(() => {
        // Reopening, unmounting, or a newer selection invalidates this handoff.
        if (pending.current !== handoff) return;
        pending.current = null;
        execute(handoff.target);
      });
    },
  };
}
