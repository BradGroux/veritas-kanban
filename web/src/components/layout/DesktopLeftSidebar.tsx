import { ScrollArea } from '@mantine/core';
import { Search } from 'lucide-react';
import { useIdentity } from '@/hooks/useIdentity';
import { cn } from '@/lib/utils';
import { useDesktopShell } from './DesktopShellContext';
import { VeritasBrand } from './VeritasBrand';
import {
  WorkspaceNavigation,
  SidebarShortcut,
  type NavigationActions,
} from './WorkspaceNavigation';

export function DesktopLeftSidebar({
  openAbout,
  openCommands,
  openGuide,
}: Pick<NavigationActions, 'openCommands' | 'openGuide'> & { openAbout?: () => void }) {
  const { isDesktopClient, leftRailOpen, openBottomPanel } = useDesktopShell();
  const { hasPermission } = useIdentity();
  const canOpenSettings = hasPermission('settings:read') || hasPermission('admin:manage');

  if (!isDesktopClient) return null;

  return (
    <aside
      id="desktop-navigation-sidebar"
      aria-label="Desktop navigation"
      className={cn(
        'desktop-left-sidebar border-r border-border bg-card/80 transition-[width] duration-150 motion-reduce:transition-none',
        leftRailOpen ? 'w-56' : 'w-[66px]'
      )}
    >
      <ScrollArea className="h-full">
        <div
          className={cn(
            'flex min-h-16 items-center border-b border-border',
            leftRailOpen ? 'px-4' : 'justify-center'
          )}
        >
          <button
            type="button"
            className="desktop-no-drag flex rounded-lg"
            aria-label="About VERITAS from Digital Meld"
            onClick={openAbout}
          >
            <VeritasBrand iconOnly={!leftRailOpen} />
          </button>
        </div>
        <div className="px-2 py-2">
          <SidebarShortcut
            compact
            icon={Search}
            label="Quick find"
            iconOnly={!leftRailOpen}
            focusKey="sidebar-quick-find"
            onClick={() => window.dispatchEvent(new CustomEvent('veritas:open-search'))}
          />
        </div>

        <div className="px-2 pb-2">
          <WorkspaceNavigation
            compact
            iconOnly={!leftRailOpen}
            openCommands={openCommands}
            openGuide={openGuide}
            openBoardChat={() => openBottomPanel('board-chat')}
            openSquadChat={() => openBottomPanel('squad-chat')}
            openSettings={
              canOpenSettings
                ? (section) =>
                    window.dispatchEvent(
                      new CustomEvent('veritas:open-settings', { detail: { section } })
                    )
                : undefined
            }
          />
        </div>
      </ScrollArea>
    </aside>
  );
}
