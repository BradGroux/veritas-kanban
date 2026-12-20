import { useMediaQuery } from '@mantine/hooks';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { resolveFocusTarget } from '@/components/ui/UiOverlay';

export type DesktopBottomPanel = 'board-chat' | 'squad-chat';

interface DesktopShellContextValue {
  resetDesktopLayout: () => void;
  isDesktopClient: boolean;
  hasSidebar: boolean;
  leftRailOpen: boolean;
  rightRailOpen: boolean;
  bottomPanel: DesktopBottomPanel | null;
  rightPanelWidth: number;
  setLeftRailOpen: (open: boolean) => void;
  setRightRailOpen: (open: boolean) => void;
  setRightPanelWidth: (width: number) => void;
  openBottomPanel: (panel: DesktopBottomPanel) => void;
  closeBottomPanel: () => void;
  toggleBottomPanel: (panel?: DesktopBottomPanel) => void;
}

const LEFT_RAIL_STORAGE_KEY = 'veritas.desktop.leftRailOpen';
const RIGHT_RAIL_STORAGE_KEY = 'veritas.desktop.rightRailOpen';
const BOTTOM_PANEL_STORAGE_KEY = 'veritas.desktop.bottomPanel';
const BOTTOM_PANEL_HEIGHT_STORAGE_KEY = 'veritas.workbench.bottomPanelHeight';
const DOCK_POSITION_STORAGE_KEY = 'veritas.workbench.dockPosition';
const RIGHT_PANEL_WIDTH_STORAGE_KEY = 'veritas.workbench.rightPanelWidth';
const BOTTOM_PANEL_HISTORY_STATE_KEY = 'veritasBottomPanel';
const RIGHT_PANEL_VIEWPORT_RESERVE = 520;
const COMPACT_RIGHT_PANEL_WIDTH = 280;
export const COMPACT_DESKTOP_LAYOUT_WIDTH = 1280;
export const DEFAULT_RIGHT_PANEL_WIDTH = 420;
export const MIN_RIGHT_PANEL_WIDTH = 320;
export const MAX_RIGHT_PANEL_WIDTH = 640;

const DEFAULT_CONTEXT: DesktopShellContextValue = {
  resetDesktopLayout: () => undefined,
  isDesktopClient: false,
  hasSidebar: false,
  leftRailOpen: false,
  rightRailOpen: false,
  bottomPanel: null,
  rightPanelWidth: DEFAULT_RIGHT_PANEL_WIDTH,
  setLeftRailOpen: () => undefined,
  setRightRailOpen: () => undefined,
  setRightPanelWidth: () => undefined,
  openBottomPanel: () => undefined,
  closeBottomPanel: () => undefined,
  toggleBottomPanel: () => undefined,
};

const DesktopShellContext = createContext<DesktopShellContextValue>(DEFAULT_CONTEXT);

function isDesktopClient(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as Window & { veritasDesktop?: unknown }).veritasDesktop)
  );
}

function readStoredBoolean(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;

  try {
    const value = window.localStorage.getItem(key);
    if (value === null) return fallback;
    return value === 'true';
  } catch {
    return fallback;
  }
}

function clampRightPanelWidth(width: number): number {
  const finiteWidth = Number.isFinite(width) ? width : DEFAULT_RIGHT_PANEL_WIDTH;
  const viewportMax =
    typeof window === 'undefined'
      ? MAX_RIGHT_PANEL_WIDTH
      : Math.min(
          MAX_RIGHT_PANEL_WIDTH,
          Math.max(COMPACT_RIGHT_PANEL_WIDTH, window.innerWidth - RIGHT_PANEL_VIEWPORT_RESERVE)
        );
  const viewportMin = Math.min(MIN_RIGHT_PANEL_WIDTH, viewportMax);
  return Math.min(viewportMax, Math.max(viewportMin, finiteWidth));
}

function readStoredRightPanelWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_RIGHT_PANEL_WIDTH;

  try {
    const stored = window.localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY);
    if (stored === null) return clampRightPanelWidth(DEFAULT_RIGHT_PANEL_WIDTH);
    const value = Number(stored);
    return Number.isFinite(value) && value > 0
      ? clampRightPanelWidth(value)
      : clampRightPanelWidth(DEFAULT_RIGHT_PANEL_WIDTH);
  } catch {
    return DEFAULT_RIGHT_PANEL_WIDTH;
  }
}

function writeStoredValue(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Local storage can be unavailable in hardened test/browser environments.
  }
}

function removeStoredValue(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Local storage can be unavailable in hardened test/browser environments.
  }
}

function isBottomPanel(value: unknown): value is DesktopBottomPanel {
  return value === 'board-chat' || value === 'squad-chat';
}

function isCompactDesktopLayout(): boolean {
  return typeof window !== 'undefined' && window.innerWidth < COMPACT_DESKTOP_LAYOUT_WIDTH;
}

export function DesktopShellProvider({ children }: { children: ReactNode }) {
  const native = isDesktopClient();
  const wide = useMediaQuery('(min-width: 1031px)');
  const desktopClient = native || Boolean(wide);
  const panelTriggerRef = useRef<HTMLElement | null>(null);
  const collapsedPanelTriggerRef = useRef<HTMLElement | null>(null);
  const compactLayoutRef = useRef(isCompactDesktopLayout());
  const [leftRailOpen, setLeftRailOpenState] = useState(() =>
    readStoredBoolean(LEFT_RAIL_STORAGE_KEY, true)
  );
  const [rightRailOpen, setRightRailOpenState] = useState(() =>
    readStoredBoolean(RIGHT_RAIL_STORAGE_KEY, false)
  );
  const [bottomPanel, setBottomPanel] = useState<DesktopBottomPanel | null>(null);
  const [rightPanelWidth, setRightPanelWidthState] = useState(() => readStoredRightPanelWidth());

  useLayoutEffect(() => {
    if (bottomPanel) return;
    const trigger = collapsedPanelTriggerRef.current;
    collapsedPanelTriggerRef.current = null;
    if (!trigger) return;
    // Resize updates may commit after the browser's next frame. Restore only
    // after the dock's removal has committed, then resolve the current header.
    const frame = requestAnimationFrame(() => {
      const dock = document.getElementById('workbench-right-dock');
      if (dock && !dock.hidden) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        !active.closest('#workbench-right-dock')
      )
        return;
      resolveFocusTarget(trigger)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [bottomPanel]);

  const setRightPanelWidth = useCallback((width: number) => {
    const next = clampRightPanelWidth(width);
    setRightPanelWidthState(next);
    writeStoredValue(RIGHT_PANEL_WIDTH_STORAGE_KEY, String(next));
  }, []);

  const restorePanelFocus = useCallback(() => {
    collapsedPanelTriggerRef.current = null;
    const trigger = panelTriggerRef.current;
    panelTriggerRef.current = null;
    if (!trigger) return;
    requestAnimationFrame(() => {
      if (trigger.isConnected) trigger.focus();
      else resolveFocusTarget(trigger)?.focus();
    });
  }, []);

  const closeBottomPanel = useCallback(() => {
    setBottomPanel(null);
    removeStoredValue(BOTTOM_PANEL_STORAGE_KEY);
    restorePanelFocus();
    if (typeof window !== 'undefined' && window.history.state?.[BOTTOM_PANEL_HISTORY_STATE_KEY]) {
      window.history.back();
    }
  }, [restorePanelFocus]);

  const prepareCompactRail = useCallback(() => {
    if (!desktopClient || !isCompactDesktopLayout()) return;
    setLeftRailOpenState(false);
    setRightRailOpenState(false);
    writeStoredValue(LEFT_RAIL_STORAGE_KEY, 'false');
    writeStoredValue(RIGHT_RAIL_STORAGE_KEY, 'false');
    if (bottomPanel) {
      // The newly selected rail control owns focus, not the previous chat trigger.
      panelTriggerRef.current = null;
      closeBottomPanel();
    }
  }, [bottomPanel, closeBottomPanel, desktopClient]);

  const setLeftRailOpen = useCallback(
    (open: boolean) => {
      if (open) prepareCompactRail();
      setLeftRailOpenState(open);
      if (desktopClient) writeStoredValue(LEFT_RAIL_STORAGE_KEY, String(open));
    },
    [desktopClient, prepareCompactRail]
  );

  const setRightRailOpen = useCallback(
    (open: boolean) => {
      if (open) prepareCompactRail();
      setRightRailOpenState(open);
      if (desktopClient) writeStoredValue(RIGHT_RAIL_STORAGE_KEY, String(open));
    },
    [desktopClient, prepareCompactRail]
  );

  const openBottomPanel = useCallback(
    (panel: DesktopBottomPanel) => {
      collapsedPanelTriggerRef.current = null;
      if (desktopClient && isCompactDesktopLayout()) {
        setLeftRailOpenState(false);
        setRightRailOpenState(false);
        writeStoredValue(LEFT_RAIL_STORAGE_KEY, 'false');
        writeStoredValue(RIGHT_RAIL_STORAGE_KEY, 'false');
      }
      if (!bottomPanel && document.activeElement instanceof HTMLElement) {
        panelTriggerRef.current = document.activeElement;
      }
      setBottomPanel(panel);
      removeStoredValue(BOTTOM_PANEL_STORAGE_KEY);
      if (typeof window === 'undefined') return;

      const state = {
        ...(typeof window.history.state === 'object' && window.history.state
          ? window.history.state
          : {}),
        [BOTTOM_PANEL_HISTORY_STATE_KEY]: panel,
      };
      if (window.history.state?.[BOTTOM_PANEL_HISTORY_STATE_KEY]) {
        window.history.replaceState(state, '', window.location.href);
      } else {
        window.history.pushState(state, '', window.location.href);
      }
    },
    [bottomPanel, desktopClient]
  );

  const toggleBottomPanel = useCallback(
    (panel: DesktopBottomPanel = 'board-chat') => {
      if (bottomPanel === panel) {
        closeBottomPanel();
        return;
      }
      openBottomPanel(panel);
    },
    [bottomPanel, closeBottomPanel, openBottomPanel]
  );

  const resetDesktopLayout = useCallback(() => {
    setLeftRailOpenState(true);
    setRightRailOpenState(false);
    setBottomPanel(null);
    setRightPanelWidthState(clampRightPanelWidth(DEFAULT_RIGHT_PANEL_WIDTH));
    removeStoredValue(LEFT_RAIL_STORAGE_KEY);
    removeStoredValue(RIGHT_RAIL_STORAGE_KEY);
    removeStoredValue(BOTTOM_PANEL_STORAGE_KEY);
    removeStoredValue(BOTTOM_PANEL_HEIGHT_STORAGE_KEY);
    removeStoredValue(DOCK_POSITION_STORAGE_KEY);
    removeStoredValue(RIGHT_PANEL_WIDTH_STORAGE_KEY);
    restorePanelFocus();
    if (
      typeof window !== 'undefined' &&
      typeof window.history.state === 'object' &&
      window.history.state
    ) {
      const { [BOTTOM_PANEL_HISTORY_STATE_KEY]: _panel, ...rest } = window.history.state;
      window.history.replaceState(rest, '', window.location.href);
    }
  }, [restorePanelFocus]);

  useEffect(() => {
    if (!desktopClient || typeof document === 'undefined') return;
    if (native) document.documentElement.dataset.client = 'desktop';
    else {
      document.documentElement.dataset.workbench = 'wide';
      return () => {
        delete document.documentElement.dataset.workbench;
      };
    }
  }, [desktopClient, native]);

  useEffect(() => {
    removeStoredValue(BOTTOM_PANEL_STORAGE_KEY);
    removeStoredValue(BOTTOM_PANEL_HEIGHT_STORAGE_KEY);
    removeStoredValue(DOCK_POSITION_STORAGE_KEY);
  }, []);

  useEffect(() => {
    if (!desktopClient || !compactLayoutRef.current) return;
    setLeftRailOpenState(false);
    setRightRailOpenState(false);
    writeStoredValue(LEFT_RAIL_STORAGE_KEY, 'false');
    writeStoredValue(RIGHT_RAIL_STORAGE_KEY, 'false');
  }, [desktopClient]);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !bottomPanel) return;
      // The active page or focused disclosure owns Escape before the chat dock.
      if (
        event.target instanceof Element &&
        event.target.closest('[data-escape-scope], [data-workspace-page]')
      )
        return;
      if (
        Array.from(
          document.querySelectorAll('[role="listbox"], [role="menu"], [role="dialog"]')
        ).some((element) => element.getClientRects().length > 0)
      )
        return;
      event.preventDefault();
      closeBottomPanel();
    };
    const handlePopState = (event: PopStateEvent) => {
      const panel = event.state?.[BOTTOM_PANEL_HISTORY_STATE_KEY];
      setBottomPanel(isBottomPanel(panel) ? panel : null);
      if (!isBottomPanel(panel)) restorePanelFocus();
    };
    const handleResize = () => {
      setRightPanelWidthState((current) => {
        const next = clampRightPanelWidth(current);
        if (next !== current) {
          writeStoredValue(RIGHT_PANEL_WIDTH_STORAGE_KEY, String(next));
        }
        return next;
      });

      const compact = isCompactDesktopLayout();
      const becameCompact = compact && !compactLayoutRef.current;
      compactLayoutRef.current = compact;
      if (!desktopClient || !becameCompact) return;

      setLeftRailOpenState(false);
      setRightRailOpenState(false);
      writeStoredValue(LEFT_RAIL_STORAGE_KEY, 'false');
      writeStoredValue(RIGHT_RAIL_STORAGE_KEY, 'false');
      // A browser can move Board Chat between the mobile page and the dock.
      if (!native && bottomPanel === 'board-chat') return;
      if (bottomPanel) {
        // A layout collapse is not navigation: a task opened above the dock
        // inherits its history marker. Going Back would dismiss that task.
        const dockOwnedFocus = Boolean(document.activeElement?.closest('#workbench-right-dock'));
        const trigger = panelTriggerRef.current;
        collapsedPanelTriggerRef.current = dockOwnedFocus ? trigger : null;
        panelTriggerRef.current = null;
        setBottomPanel(null);
        removeStoredValue(BOTTOM_PANEL_STORAGE_KEY);
        const { [BOTTOM_PANEL_HISTORY_STATE_KEY]: _panel, ...rest } = window.history.state ?? {};
        window.history.replaceState(rest, '', window.location.href);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('resize', handleResize);
    document.addEventListener('fullscreenchange', handleResize);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('fullscreenchange', handleResize);
    };
  }, [bottomPanel, closeBottomPanel, desktopClient, native, restorePanelFocus]);

  const value = useMemo<DesktopShellContextValue>(
    () => ({
      resetDesktopLayout,
      isDesktopClient: native,
      hasSidebar: desktopClient,
      leftRailOpen: desktopClient ? leftRailOpen : false,
      rightRailOpen: desktopClient ? rightRailOpen : false,
      bottomPanel: desktopClient || bottomPanel === 'board-chat' ? bottomPanel : null,
      rightPanelWidth,
      setLeftRailOpen,
      setRightRailOpen,
      setRightPanelWidth,
      openBottomPanel,
      closeBottomPanel,
      toggleBottomPanel,
    }),
    [
      bottomPanel,
      resetDesktopLayout,
      closeBottomPanel,
      desktopClient,
      native,
      leftRailOpen,
      openBottomPanel,
      rightPanelWidth,
      rightRailOpen,
      setLeftRailOpen,
      setRightPanelWidth,
      setRightRailOpen,
      toggleBottomPanel,
    ]
  );

  return <DesktopShellContext.Provider value={value}>{children}</DesktopShellContext.Provider>;
}

export function useDesktopShell() {
  return useContext(DesktopShellContext);
}
