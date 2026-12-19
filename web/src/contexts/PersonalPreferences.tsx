import { createContext, useContext, useState, useLayoutEffect, type ReactNode } from 'react';
import { useMantineColorScheme } from '@mantine/core';
import { z } from 'zod';
import { useIdentity } from '@/hooks/useIdentity';
import { VERITAS_COLOR_SCHEME_STORAGE_KEY } from '@/theme/color-scheme';

const visibility = z.enum(['inherit', 'show', 'hide']);
const savedView = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(80),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  filters: z.object({
    search: z.string().max(200),
    project: z.string().min(1).max(120).nullable(),
    type: z.string().min(1).max(80).nullable(),
    agent: z.string().min(1).max(80).nullable(),
  }),
});
const schema = z.object({
  boardViews: z
    .object({ savedViews: z.array(savedView).max(50), defaultSavedViewId: z.string().nullable() })
    .optional(),
  theme: z.enum(['light', 'dark', 'auto']).optional(),
  layout: z.enum(['inherit', 'cards', 'compact', 'list']).default('inherit'),
  density: z.enum(['standard', 'tight', 'roomy']).default('standard'),
  priority: visibility.default('inherit'),
  project: visibility.default('inherit'),
  sprint: visibility.default('inherit'),
  editor: z.enum(['inherit', 'plain', 'markdown']).default('inherit'),
  duration: z.enum(['5', '10', '20']).default('5'),
});
export type Personal = z.infer<typeof schema>;
export const defaults = schema.parse({});
export function usePreferenceScope() {
  const identity = useIdentity();
  const workspace = identity.activeWorkspaceId ?? identity.authContext?.workspaceId;
  const user = identity.authContext?.userId ?? identity.profile?.user.id;
  return workspace &&
    user &&
    !identity.error &&
    !identity.isLoading &&
    identity.hasPermission('task:read')
    ? JSON.stringify([workspace, user])
    : null;
}
function read(key: string | null) {
  try {
    return key ? schema.parse(JSON.parse(localStorage.getItem(key) ?? '{}')) : defaults;
  } catch {
    return defaults;
  }
}
function legacyTheme() {
  try {
    return (
      schema.shape.theme.parse(localStorage.getItem(VERITAS_COLOR_SCHEME_STORAGE_KEY)) ?? 'dark'
    );
  } catch {
    return 'dark' as const;
  }
}
const Context = createContext<{
  key: string | null;
  values: Personal;
  save?: (patch: Partial<Personal>) => boolean;
}>({ key: null, values: defaults });
export const usePersonal = () => useContext(Context);
export function PersonalProvider({ children }: { children: ReactNode }) {
  const scope = usePreferenceScope();
  const key = scope ? 'vk.personal.v1.' + scope : null;
  const [state, setState] = useState(() => ({ key, values: read(key) }));
  const values = state.key === key ? state.values : read(key);
  const { setColorScheme } = useMantineColorScheme();
  useLayoutEffect(() => {
    const reload = () => setState({ key, values: read(key) });
    reload();
    function sync(event: StorageEvent) {
      if (!event.key || event.key === key) reload();
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key]);
  useLayoutEffect(() => {
    setColorScheme(values.theme ?? legacyTheme());
  }, [key, values.theme, setColorScheme]);
  function save(patch: Partial<Personal>) {
    if (!key) return false;
    try {
      const next = schema.parse({ ...read(key), ...patch });
      localStorage.setItem(key, JSON.stringify(next));
      setState({ key, values: next });
      return true;
    } catch {
      return false;
    }
  }
  return (
    <Context.Provider value={{ key, values, save: key ? save : undefined }}>
      {children}
    </Context.Provider>
  );
}
