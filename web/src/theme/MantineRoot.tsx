import { useEffect, type ReactNode } from 'react';
import {
  MantineProvider,
  type MantineColorScheme,
  type MantineColorSchemeManager,
  localStorageColorSchemeManager,
  useComputedColorScheme,
} from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import { Notifications } from '@mantine/notifications';
import { veritasMantineTheme } from './mantine-theme';
import {
  applyVeritasColorScheme,
  normalizeVeritasColorScheme,
  VERITAS_COLOR_SCHEME_STORAGE_KEY,
} from './color-scheme';
import { getDocumentCspNonce } from './csp-nonce';
import { UiOverlayProvider } from '@/components/ui/UiOverlay';

const legacy = localStorageColorSchemeManager({
  key: VERITAS_COLOR_SCHEME_STORAGE_KEY,
});

// PersonalProvider owns writes once the workspace identity is known.
export const veritasColorSchemeManager: MantineColorSchemeManager = {
  get: (fallback) => legacy.get(fallback),
  set: () => {},
  clear: () => {},
  subscribe: () => {},
  unsubscribe: () => {},
};

let testColorScheme: MantineColorScheme = 'dark';

export const testColorSchemeManager: MantineColorSchemeManager = {
  get: (defaultValue) => testColorScheme ?? defaultValue,
  set: (value) => {
    testColorScheme = value;
  },
  subscribe: () => {},
  unsubscribe: () => {},
  clear: () => {
    testColorScheme = 'dark';
  },
};

interface MantineRootProps {
  children: ReactNode;
  env?: 'default' | 'test';
}

function getMantineStyleNonce() {
  return getDocumentCspNonce() ?? '';
}

function VeritasColorSchemeSync() {
  const computedColorScheme = useComputedColorScheme('dark', {
    getInitialValueInEffect: false,
  });

  useEffect(() => {
    applyVeritasColorScheme(normalizeVeritasColorScheme(computedColorScheme));
  }, [computedColorScheme]);

  return null;
}

function VeritasTestColorSchemeSync() {
  useEffect(() => {
    applyVeritasColorScheme('dark');
  }, []);

  return null;
}

export function MantineRoot({ children, env = 'default' }: MantineRootProps) {
  return (
    <MantineProvider
      theme={veritasMantineTheme}
      colorSchemeManager={env === 'test' ? testColorSchemeManager : veritasColorSchemeManager}
      defaultColorScheme="dark"
      getStyleNonce={getMantineStyleNonce}
      env={env}
    >
      {env === 'test' ? <VeritasTestColorSchemeSync /> : <VeritasColorSchemeSync />}
      <ModalsProvider>
        <UiOverlayProvider>{children}</UiOverlayProvider>
        <Notifications
          className="veritas-notifications"
          position="bottom-right"
          limit={5}
          zIndex={5000}
        />
      </ModalsProvider>
    </MantineProvider>
  );
}
