import { useWorkspaceDestination } from '@/components/ui/UiOverlay';
import { ScrollArea } from '@mantine/core';
import { PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react';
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
  openGuide,
}: Pick<NavigationActions, 'openCommands' | 'openGuide'> & { openAbout?: () => void }) {
  const { hasSidebar, leftRailOpen, setLeftRailOpen, toggleBottomPanel } = useDesktopShell();
  const destination = useWorkspaceDestination();
  const { hasPermission } = useIdentity();
  const canOpenSettings = hasPermission('settings:read') || hasPermission('admin:manage');

  if (!hasSidebar) return null;

  return (
    <aside
      id="desktop-navigation-sidebar"
      aria-label="Desktop navigation"
      className={cn(
        'desktop-left-sidebar flex flex-col border-r border-border bg-card transition-[width] duration-150 motion-reduce:transition-none',
        leftRailOpen ? 'w-56' : 'w-[66px]'
      )}
    >
      <ScrollArea className="min-h-0 flex-1">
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
            aria-current={destination === 'about' ? 'page' : undefined}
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
            active={destination === 'find'}
            iconOnly={!leftRailOpen}
            focusKey="sidebar-quick-find"
            onClick={() => window.dispatchEvent(new CustomEvent('veritas:quick-find'))}
          />
        </div>

        <div className="px-2 pb-2">
          <WorkspaceNavigation
            compact
            iconOnly={!leftRailOpen}
            openGuide={openGuide}
            openBoardChat={() => toggleBottomPanel('board-chat')}
            openSquadChat={() => toggleBottomPanel('squad-chat')}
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
      <div className="desktop-no-drag shrink-0 border-t border-border p-2">
        <button
          type="button"
          aria-controls="desktop-navigation-sidebar"
          aria-expanded={leftRailOpen}
          aria-label={leftRailOpen ? 'Collapse left sidebar' : 'Expand left sidebar'}
          title={leftRailOpen ? 'Collapse left sidebar' : 'Expand left sidebar'}
          onClick={() => setLeftRailOpen(!leftRailOpen)}
          className={cn(
            'flex h-10 w-full items-center gap-2 rounded-md text-sm font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring',
            leftRailOpen ? 'px-3' : 'justify-center'
          )}
        >
          {leftRailOpen ? (
            <>
              <PanelLeftClose size={18} aria-hidden="true" />
              Collapse sidebar
            </>
          ) : (
            <PanelLeftOpen size={18} aria-hidden="true" />
          )}
        </button>
      </div>
    </aside>
  );
}
