import { ScrollArea, Text, Tooltip } from '@mantine/core';
import {
  Activity,
  Archive,
  Clock,
  ClipboardList,
  FileText,
  GitBranch,
  Inbox,
  LayoutDashboard,
  ListOrdered,
  Scale,
  Search,
  Settings,
  ShieldAlert,
  Workflow,
  type LucideIcon,
} from 'lucide-react';

import { useView } from '@/contexts/ViewContext';
import { useBacklogCount } from '@/hooks/useBacklog';
import { useIdentity } from '@/hooks/useIdentity';
import { VIEW_DEFINITIONS, type ViewIcon } from '@/lib/views';
import { cn } from '@/lib/utils';
import { useDesktopShell } from './DesktopShellContext';
import { VeritasBrand } from './VeritasBrand';

const VIEW_ICONS: Record<ViewIcon, LucideIcon> = {
  Activity,
  Archive,
  Clock,
  ClipboardList,
  FileText,
  GitBranch,
  Inbox,
  LayoutDashboard,
  ListOrdered,
  Scale,
  ShieldAlert,
  Workflow,
};

const DESKTOP_NAV_ITEMS = VIEW_DEFINITIONS.filter(
  (item) => item.view === 'board' || item.showInNavigation
);

function SidebarShortcut({
  icon: Icon,
  label,
  iconOnly,
  focusKey,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  iconOnly: boolean;
  focusKey: string;
  onClick: () => void;
}) {
  return (
    <Tooltip
      label={label}
      disabled={!iconOnly}
      position="right"
      events={{ hover: true, focus: true, touch: false }}
    >
      <button
        type="button"
        aria-label={label}
        data-overlay-focus-key={focusKey}
        onClick={onClick}
        className={cn(
          'desktop-no-drag flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground',
          iconOnly && 'justify-center px-0'
        )}
      >
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {!iconOnly && <span>{label}</span>}
      </button>
    </Tooltip>
  );
}

export function DesktopLeftSidebar() {
  const { isDesktopClient, leftRailOpen } = useDesktopShell();
  const { view, setView } = useView();
  const { data: backlogCount = 0 } = useBacklogCount();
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
          <VeritasBrand iconOnly={!leftRailOpen} />
        </div>
        <div className="px-2 pt-2">
          <SidebarShortcut
            icon={Search}
            label="Quick find"
            iconOnly={!leftRailOpen}
            focusKey="sidebar-quick-find"
            onClick={() => window.dispatchEvent(new CustomEvent('veritas:open-search'))}
          />
        </div>
        <nav aria-label="Workspace views" className="flex flex-col gap-1 p-2">
          {DESKTOP_NAV_ITEMS.map((item) => {
            const Icon = VIEW_ICONS[item.icon];
            const active = view === item.view;
            const label = item.title ?? item.label;
            const badge = item.view === 'backlog' && backlogCount > 0 ? backlogCount : null;

            return (
              <Tooltip
                key={item.view}
                label={label}
                disabled={leftRailOpen}
                position="right"
                events={{ hover: true, focus: true, touch: false }}
              >
                <button
                  type="button"
                  title={leftRailOpen ? label : undefined}
                  aria-label={leftRailOpen ? undefined : label}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setView(item.view)}
                  className={cn(
                    'desktop-no-drag flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors',
                    active
                      ? 'bg-primary-action text-white shadow-sm hover:bg-primary-action-hover'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                    !leftRailOpen && 'justify-center px-0'
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {leftRailOpen && (
                    <>
                      <Text component="span" size="sm" className="min-w-0 flex-1 truncate">
                        {label}
                      </Text>
                      {badge !== null && (
                        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {badge > 99 ? '99+' : badge}
                        </span>
                      )}
                    </>
                  )}
                </button>
              </Tooltip>
            );
          })}
        </nav>
        {canOpenSettings && (
          <div className="border-t border-border p-2">
            <SidebarShortcut
              icon={Settings}
              label="Settings"
              iconOnly={!leftRailOpen}
              focusKey="sidebar-settings"
              onClick={() => window.dispatchEvent(new CustomEvent('veritas:open-settings'))}
            />
          </div>
        )}
      </ScrollArea>
    </aside>
  );
}
