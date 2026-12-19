import { useState } from 'react';
import { ActionIcon, Drawer, NavLink } from '@mantine/core';
import {
  Columns3,
  MessageSquare,
  Moon,
  MoreHorizontal,
  Settings,
  Sun,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useView } from '@/contexts/ViewContext';
import { useTheme } from '@/hooks/useTheme';
import { NAVIGATION_VIEWS, type ViewIcon } from '@/lib/views';
import { VeritasBrand } from './VeritasBrand';

interface PhoneNavigationProps {
  icons: Record<ViewIcon, LucideIcon>;
  backlogCount: number;
  openBoardChat: () => void;
  openSquadChat: () => void;
  openSettings?: () => void;
}

export function PhoneNavigation({
  icons,
  backlogCount,
  openBoardChat,
  openSquadChat,
  openSettings,
}: PhoneNavigationProps) {
  const [opened, setOpened] = useState(false);
  const { view, setView } = useView();
  const { theme, toggleTheme } = useTheme();
  const close = () => setOpened(false);
  const select = (action: () => void) => () => {
    close();
    action();
  };
  const item = (label: string, Icon: LucideIcon, action: () => void, active = false, count = 0) => (
    <NavLink
      key={label}
      component="button"
      type="button"
      className="min-h-11 rounded-md"
      active={active}
      aria-current={active ? 'page' : undefined}
      leftSection={<Icon size={18} aria-hidden="true" />}
      label={label}
      onClick={select(action)}
      rightSection={
        count > 0 ? (
          <span className="text-xs tabular-nums">{count > 99 ? '99+' : count}</span>
        ) : undefined
      }
    />
  );
  const viewItem = (entry: (typeof NAVIGATION_VIEWS)[number]) =>
    item(
      entry.title ?? entry.label,
      icons[entry.icon],
      () => setView(entry.view),
      view === entry.view,
      entry.view === 'backlog' ? backlogCount : 0
    );
  const otherViews = NAVIGATION_VIEWS.filter((entry) => entry.view !== 'activity');
  return (
    <>
      <ActionIcon
        variant="subtle"
        color="gray"
        size={32}
        aria-label="More views"
        aria-haspopup="dialog"
        aria-expanded={opened}
        onClick={() => setOpened(true)}
      >
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </ActionIcon>
      <Drawer
        opened={opened}
        onClose={close}
        size="min(20rem, 100vw)"
        title={<VeritasBrand />}
        closeButtonProps={{ 'aria-label': 'Close navigation' }}
        zIndex={201}
      >
        <nav aria-label="Workspace navigation">
          {item('Board', Columns3, () => setView('board'), view === 'board')}
          {item('Board Chat', MessageSquare, openBoardChat)}
          {item('Squad Chat', Users, openSquadChat)}
          {openSettings && item('Settings', Settings, openSettings)}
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
          <div className="my-2 border-t border-border" />
          {NAVIGATION_VIEWS.filter((entry) => entry.view === 'activity').map(viewItem)}
          <details open={otherViews.some((entry) => entry.view === view)}>
            <summary className="cursor-pointer rounded-md px-3 py-3 text-sm font-medium text-muted-foreground hover:bg-muted">
              All views
            </summary>
            {otherViews.map(viewItem)}
          </details>
        </nav>
      </Drawer>
    </>
  );
}
