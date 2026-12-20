import { UiModal as Drawer } from '@/components/ui/UiOverlay';
import { useState } from 'react';
import { ActionIcon, NavLink } from '@mantine/core';
import { Moon, MoreHorizontal, Sun } from 'lucide-react';
import { useTheme } from '@/hooks/useTheme';
import { VeritasBrand } from './VeritasBrand';
import { WorkspaceNavigation, type NavigationActions } from './WorkspaceNavigation';

export function NavigationDrawer({
  openAbout,
  ...actions
}: NavigationActions & { openAbout?: () => void }) {
  const [opened, setOpened] = useState(false);
  const { theme, toggleTheme } = useTheme();
  const close = () => setOpened(false);
  return (
    <>
      <ActionIcon
        variant="subtle"
        color="gray"
        size={32}
        aria-label="More views"
        aria-expanded={opened}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setOpened(true);
        }}
      >
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </ActionIcon>
      <Drawer
        opened={opened}
        onClose={close}
        destination="navigation"
        title={
          <button
            type="button"
            aria-label="About VERITAS from Digital Meld"
            onClick={() => {
              close();
              openAbout?.();
            }}
          >
            <VeritasBrand />
          </button>
        }
        closeButtonProps={{ 'aria-label': 'Close navigation' }}
        zIndex={201}
      >
        <WorkspaceNavigation {...actions} close={close} />
        <NavLink
          component="button"
          type="button"
          className="min-h-11 rounded-md"
          leftSection={
            theme === 'dark' ? (
              <Sun size={18} aria-hidden="true" />
            ) : (
              <Moon size={18} aria-hidden="true" />
            )
          }
          label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          onClick={toggleTheme}
        />
      </Drawer>
    </>
  );
}
