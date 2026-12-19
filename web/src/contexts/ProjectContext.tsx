import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useLayoutEffect,
  type ReactNode,
} from 'react';
import { z } from 'zod';
import type { ProjectConfig } from '@veritas-kanban/shared';
import { usePreferenceScope } from './PersonalPreferences';
import { useProjects } from '@/hooks/useProjects';
import { useView } from './ViewContext';
import { useDesktopShell } from '@/components/layout/DesktopShellContext';
import { useToast } from '@/hooks/useToast';
import type { FilterState } from '@/components/board/FilterBar';
import type { ListSort } from '@/lib/board-list';

const snapshot = z.object({
  override: z.boolean().optional(),
  filters: z.object({
    ownerId: z.string().min(1).max(256).nullable().optional(),
    type: z.string().nullable(),
    agent: z.string().nullable(),
    project: z.string().nullable(),
  }),
  layout: z.enum(['cards', 'compact', 'list']),
  sort: z.object({
    field: z.enum(['id', 'title', 'stage', 'owner', 'checks', 'board', 'blocked', 'due']),
    descending: z.boolean(),
  }),
  stage: z.string().nullable(),
  scroll: z.number().nonnegative(),
  rail: z.boolean().optional(),
});
type Snapshot = z.infer<typeof snapshot> & { filters: FilterState };
function read<T>(key: string, schema: z.ZodType<T>) {
  try {
    return schema.parse(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch {
    return undefined;
  }
}
function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Private browsing may disable storage. */
  }
}
interface ProjectState {
  preferenceKey: string | null;
  startup: 'home' | 'board';
  setStartup: (value: 'home' | 'board') => void;
  current: string | null;
  projects: ProjectConfig[];
  switchOrder: ProjectConfig[];
  pins: string[];
  personal: boolean;
  togglePin: (id: string) => void;
  select: (id: string | null) => Promise<void>;
  loading: boolean;
  failed: boolean;
  pending: boolean;
  boardKey: string;
  saved?: Snapshot;
  save: (value: Snapshot) => void;
  rememberFilter: (id: string | null) => void;
}
const Context = createContext<ProjectState | null>(null);
export const useProjectContext = () => useContext(Context);
export function ProjectProvider({ children }: { children: ReactNode }) {
  const scope = usePreferenceScope();
  return <Directory scope={scope}>{children}</Directory>;
}

function Directory({ scope, children }: { scope: string | null; children: ReactNode }) {
  const { setView, view, pendingTaskId } = useView();
  const [startup, setStartup] = useState<'home' | 'board'>('board');
  const [initialized, initialize] = useState<string | null>(null);
  const launch = useRef(new URLSearchParams(window.location.search));
  const plainLaunch = useRef(
    window.location.pathname === import.meta.env.BASE_URL &&
      !window.location.search &&
      !window.location.hash
  );
  const { toast } = useToast();
  const { data, isLoading, isError, refetch, isFetching } = useProjects();
  const projects = data ?? [];
  const [current, setCurrent] = useState(() =>
    new URLSearchParams(window.location.search).get('project')
  );
  const [pending, setPending] = useState(false);
  const [navigation, setNavigation] = useState(0);
  const [pins, setPins] = useState<string[]>([]);
  const prefix = scope ? 'vk.project.v1.' + scope : null;
  const ready = !!prefix && initialized === prefix;
  useLayoutEffect(() => {
    if (!prefix) {
      initialize(null);
      return;
    }
    if (initialized === prefix || isLoading || isFetching) return;
    initialize(prefix);
    const choice = read(prefix + '.startup', z.enum(['home', 'board'])) ?? 'board';
    setStartup(choice);
    const restore = plainLaunch.current && view === 'board' && !pendingTaskId;
    plainLaunch.current = false;
    const requested = launch.current.get('project');
    const id = restore ? (read(prefix + '.last', z.string().nullable()) ?? null) : requested;
    const valid = !isError && (!id || data?.some((p) => p.id === id));
    const target = valid ? id : null;
    const existing = valid
      ? read(prefix + '.board.' + JSON.stringify(target), snapshot)
      : undefined;
    if (valid && requested) store(prefix + '.last', requested);
    setCurrent(target);
    if (restore && choice === 'home') setView('home');
    if ((restore && (target || existing)) || !valid || (existing && !pendingTaskId)) {
      setNavigation((n) => n + 1);
    }
  }, [prefix, initialized, isLoading, isFetching, isError, data, view, pendingTaskId, setView]);
  const pinKey = prefix + '.pins';
  const keyFor = (id: string | null) => prefix + '.board.' + JSON.stringify(id);
  const active = useRef(true);
  const searches = useRef(new Map<string | null, string>());
  const latestScope = useRef(scope);
  useLayoutEffect(() => {
    active.current = true;
    if (latestScope.current && latestScope.current !== scope) {
      launch.current = new URLSearchParams();
      plainLaunch.current = true;
      setCurrent(null);
      setNavigation((n) => n + 1);
    }
    searches.current.clear();
    latestScope.current = scope;
    setPins([]);
    setPending(false);
    return () => {
      active.current = false;
    };
  }, [scope]);

  useEffect(() => {
    if (!prefix || !data || isError) return;
    const valid = new Set(data.map((p) => p.id));
    for (const id of searches.current.keys()) if (id && !valid.has(id)) searches.current.delete(id);
    const previous = read(pinKey, z.array(z.string())) ?? [];
    const next = previous.filter((id) => valid.has(id));
    setPins(next);
    if (next.length !== previous.length) store(pinKey, next);
  }, [prefix, pinKey, data, isError]);

  function togglePin(id: string) {
    if (!prefix || !projects.some((p) => p.id === id)) return;
    const next = pins.includes(id) ? pins.filter((pin) => pin !== id) : [...pins, id];
    setPins(next);
    store(pinKey, next);
  }
  async function select(id: string | null) {
    if (pending) return;
    setPending(true);
    try {
      if (id !== null) {
        const result = await refetch({ cancelRefetch: false });
        if (!active.current || latestScope.current !== scope) return;
        if (result.isError || !result.data?.some((p) => p.id === id)) {
          toast({
            title: 'Could not switch project',
            description: 'Your current view is unchanged. Refresh Projects and try again.',
            variant: 'destructive',
          });
          return;
        }
      }

      if (prefix) store(prefix + '.last', id);
      setCurrent(id);
      launch.current = new URLSearchParams();
      setNavigation((n) => n + 1);
      setView('board', prefix ? read(keyFor(id), snapshot)?.scroll : 0);
    } finally {
      if (active.current && latestScope.current === scope) setPending(false);
    }
  }
  // Legacy projects can arrive in last-edited order. Keep shortcut targets stable.
  const switchOrder = [...projects].sort(
    (a, b) =>
      Number(pins.includes(b.id)) - Number(pins.includes(a.id)) ||
      a.label.localeCompare(b.label) ||
      a.id.localeCompare(b.id)
  );
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        event.defaultPrevented ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        target?.isContentEditable ||
        target?.closest('input,select,textarea,[role=textbox],[role=combobox],[role=menu]') ||
        document.querySelector('[role=dialog],[role=alertdialog],[aria-modal=true]')
      )
        return;
      if (!event.shiftKey && (event.code === 'Digit1' || event.code === 'Digit2')) {
        const destination = switchOrder[event.code === 'Digit1' ? 0 : 1];
        if (!destination || isError || pending) return;
        event.preventDefault();
        void select(destination.id);
      } else if (event.shiftKey && event.code === 'KeyP') {
        event.preventDefault();
        setView('projects');
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  const accessible = !!data && !isError && (!current || projects.some((p) => p.id === current));
  const candidate =
    navigation > 0 && ready && accessible ? read(keyFor(current), snapshot) : undefined;
  const saved = candidate && candidate.filters.project === current ? candidate : undefined;
  const initialUrl = navigation === 1 && !searches.current.has(current) ? launch.current : null;
  return (
    <Context.Provider
      value={{
        preferenceKey: prefix,
        startup,
        setStartup: (choice) => {
          if (prefix) {
            store(prefix + '.startup', choice);
            setStartup(choice);
          }
        },
        current,
        projects,
        switchOrder,
        loading: isLoading,
        failed: isError,
        pending,
        personal: !!prefix,
        pins: prefix ? pins : [],
        togglePin,
        select,
        boardKey: String(navigation),
        saved: saved
          ? {
              ...saved,
              filters: {
                ...saved.filters,
                ...(initialUrl?.has('type') ? { type: initialUrl.get('type') } : {}),
                ...(initialUrl?.has('agent') ? { agent: initialUrl.get('agent') } : {}),
                search: initialUrl?.get('q') ?? searches.current.get(current) ?? '',
              },
            }
          : undefined,
        rememberFilter: (id) => {
          if (!ready) return;
          if (prefix && id !== current && (!id || projects.some((p) => p.id === id)))
            store(prefix + '.last', id);
          setCurrent(id);
        },
        save: (value) => {
          if (!ready || !accessible || value.filters.project !== current) return;
          const { search, ...filters } = value.filters;
          searches.current.set(filters.project, search);
          const result = snapshot.safeParse({ ...value, filters });
          if (result.success) store(keyFor(filters.project), result.data);
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function useRememberBoard(
  filters: FilterState,
  layout: Snapshot['layout'],
  sort: ListSort,
  stage: string | null,
  override = true
) {
  const project = useProjectContext();
  const { leftRailOpen, setLeftRailOpen, isDesktopClient } = useDesktopShell();
  const initial = useRef(project?.saved);
  useLayoutEffect(() => {
    // Opening a compact chat changes the rail setter. Replaying the old
    // project snapshot then would close the dock and rewind the board.
    const saved = initial.current;
    initial.current = undefined;
    if (isDesktopClient && saved?.rail !== undefined) setLeftRailOpen(saved.rail);
    const node = document.getElementById('main-content');
    if (node && saved) node.scrollTop = saved.scroll;
  }, [isDesktopClient, setLeftRailOpen]);
  const remember = project?.rememberFilter;
  useLayoutEffect(() => {
    remember?.(filters.project);
  }, [filters.project, remember]);
  useLayoutEffect(() => {
    if (!project) return;
    const node = document.getElementById('main-content');
    const save = () =>
      project.save({
        filters,
        layout,
        override,
        sort,
        stage,
        scroll: node?.scrollTop ?? 0,
        rail: isDesktopClient ? leftRailOpen : undefined,
      });
    save();
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(save);
    };
    node?.addEventListener('scroll', schedule);
    return () => {
      cancelAnimationFrame(frame);
      node?.removeEventListener('scroll', schedule);
    };
  }, [filters, layout, override, sort, stage, leftRailOpen, isDesktopClient, project]);
}
