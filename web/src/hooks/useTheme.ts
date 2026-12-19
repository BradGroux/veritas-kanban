import { usePersonal } from '@/contexts/PersonalPreferences';
import { useToast } from './useToast';
import { useCallback, useEffect } from 'react';
import { useComputedColorScheme, useMantineColorScheme } from '@mantine/core';
import {
  applyVeritasColorScheme,
  normalizeVeritasColorScheme,
  type VeritasThemePreference,
} from '@/theme/color-scheme';

type Theme = VeritasThemePreference;

export function useTheme() {
  const { save } = usePersonal();
  const { toast } = useToast();
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const computedColorScheme = useComputedColorScheme('dark', {
    getInitialValueInEffect: false,
  });
  const theme = normalizeVeritasColorScheme(computedColorScheme);

  useEffect(() => {
    applyVeritasColorScheme(theme);
  }, [theme]);

  const setTheme = useCallback(
    (t: Theme) => {
      if (save && !save({ theme: t === 'system' ? 'auto' : t })) {
        toast({
          title: 'Could not save appearance. Allow local storage and try again.',
          variant: 'destructive',
        });
        return;
      }
      if (t !== 'system') applyVeritasColorScheme(t);
      setColorScheme(t === 'system' ? 'auto' : t);
    },
    [setColorScheme, save, toast]
  );

  const toggleTheme = useCallback(() => {
    setTheme(theme === 'dark' ? 'light' : 'dark');
  }, [setTheme, theme]);

  return {
    theme,
    preference: colorScheme === 'auto' ? 'system' : colorScheme,
    setTheme,
    toggleTheme,
  };
}
