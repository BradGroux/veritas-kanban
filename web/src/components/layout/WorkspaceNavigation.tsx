import { useDesktopShell } from './DesktopShellContext';
import { Tooltip } from '@mantine/core';
import {
  BarChart3,
  BookOpen,
  ChevronDown,
  Keyboard,
  MessageSquare,
  Users,
  UsersRound,
  Command,
  Activity,
  Archive,
  Clock,
  ClipboardList,
  Folder,
  FileText,
  GitBranch,
  Inbox,
  House,
  LayoutDashboard,
  ListOrdered,
  Scale,
  Settings,
  ShieldAlert,
  Workflow,
  type LucideIcon,
} from 'lucide-react';

import { useView } from '@/contexts/ViewContext';

import { useIdentity } from '@/hooks/useIdentity';
import { VIEW_BY_ID, type AppView, type ViewIcon } from '@/lib/views';
import { cn } from '@/lib/utils';
import { useState, type ReactNode } from 'react';
import { useFeatureSettings } from '@/hooks/useFeatureSettings';
import { useKeyboard } from '@/hooks/useKeyboard';

export const VIEW_ICONS: Record<ViewIcon, LucideIcon> = {
  Activity,
  Archive,
  Clock,
  ClipboardList,
  Folder,
  FileText,
  GitBranch,
  Inbox,
  House,
  LayoutDashboard,
  ListOrdered,
  Scale,
  ShieldAlert,
  Workflow,
};

export function SidebarShortcut({
  icon: Icon,
  label,
  iconOnly,
  focusKey,
  active,
  expanded,
  count,
  pressed,
  compact,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  iconOnly: boolean;
  focusKey?: string;
  active?: boolean;
  expanded?: boolean;
  count?: number;
  pressed?: boolean;
  compact: boolean;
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
        aria-current={active ? 'page' : undefined}
        aria-expanded={expanded}
        aria-pressed={pressed}
        aria-controls={pressed ? 'workbench-right-dock' : undefined}
        data-overlay-focus-key={focusKey}
        onClick={onClick}
        className={cn(
          'desktop-no-drag flex w-full items-center gap-2 rounded-md px-2 text-left text-sm motion-safe:transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-current',
          compact ? 'min-h-8 font-medium' : 'min-h-11',
          active
            ? 'bg-primary-action text-white hover:bg-primary-action-hover'
            : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
          iconOnly && 'justify-center px-0'
        )}
      >
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {!iconOnly && (
          <>
            <span className="min-w-0 flex-1">{label}</span>
            {focusKey === 'sidebar-quick-find' && (
              <kbd aria-hidden className="text-xs">
                ⌘ K
              </kbd>
            )}
            {!!count && <span className="text-xs tabular-nums">{count > 99 ? '99+' : count}</span>}
            {expanded !== undefined && (
              <ChevronDown aria-hidden className={cn('size-4', !expanded && '-rotate-90')} />
            )}
          </>
        )}
      </button>
    </Tooltip>
  );
}

function Section({
  label,
  iconOnly,
  initiallyOpen,
  children,
}: {
  label: string;
  iconOnly: boolean;
  initiallyOpen: boolean;
  children: ReactNode;
}) {
  const [override, setOverride] = useState<boolean>();
  const open = override ?? initiallyOpen;
  return (
    <div className="py-1">
      {!iconOnly && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOverride(!open)}
          className="desktop-no-drag flex w-full min-h-8 items-center justify-between px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
        >
          {label}
          <ChevronDown aria-hidden className={cn('size-4', !open && '-rotate-90')} />
        </button>
      )}
      {(iconOnly || open) && children}
    </div>
  );
}

export interface NavigationActions {
  openBoardChat: () => void;
  openSquadChat: () => void;
  openSettings?: (section?: string) => void;
  openCommands?: () => void;
  openGuide?: () => void;
}

const reports: AppView[] = ['operations', 'time', 'drift', 'scoring'];
const parentPage: Partial<Record<AppView, AppView>> = {
  backlog: 'board',
  archive: 'board',
  templates: 'playbooks',
  workflows: 'playbooks',
  evidence: 'activity',
  decisions: 'activity',
};

export function WorkspaceNavigation({
  iconOnly = false,
  compact = false,
  close,
  openBoardChat,
  openSquadChat,
  openSettings,
  openCommands,
  openGuide,
}: NavigationActions & { iconOnly?: boolean; compact?: boolean; close?: () => void }) {
  const { bottomPanel } = useDesktopShell();
  const { view, setView } = useView();

  const { hasPermission } = useIdentity();
  const { settings } = useFeatureSettings();
  const { openHelpDialog } = useKeyboard();
  const boardOnly = settings.productMode?.selectedMode === 'board-only';
  const [showReports, setShowReports] = useState(false);
  const select = (action: () => void) => () => {
    close?.();
    action();
  };
  const defaults = { iconOnly, compact };
  const page = (id: AppView) => {
    const entry = VIEW_BY_ID[id];
    return (
      <SidebarShortcut
        key={id}
        {...defaults}
        icon={VIEW_ICONS[entry.icon]}
        label={entry.title ?? entry.label}
        active={(parentPage[view] ?? view) === id}
        onClick={select(() => {
          window.dispatchEvent(new CustomEvent('veritas:leave-page'));
          setView(id);
        })}
      />
    );
  };
  return (
    <nav aria-label={compact ? 'Workspace views' : 'Workspace navigation'}>
      {openCommands && (
        <SidebarShortcut
          {...defaults}
          icon={Command}
          label="Commands"
          onClick={select(openCommands)}
        />
      )}
      <Section label="Workspace" iconOnly={iconOnly} initiallyOpen>
        {page('home')}
        {page('board')}
        {page('projects')}
        {(!boardOnly || (parentPage[view] ?? view) === 'playbooks') && page('playbooks')}
      </Section>
      <Section label="Team" iconOnly={iconOnly} initiallyOpen={!boardOnly}>
        {openSettings && hasPermission('workspace:read') && (
          <SidebarShortcut
            {...defaults}
            icon={UsersRound}
            label="Team workspaces"
            onClick={select(() => openSettings('multi-user'))}
          />
        )}
        <SidebarShortcut
          {...defaults}
          icon={MessageSquare}
          label="Board Chat"
          pressed={compact ? bottomPanel === 'board-chat' : undefined}
          focusKey="sidebar-board-chat"
          onClick={select(openBoardChat)}
        />
        <SidebarShortcut
          {...defaults}
          icon={Users}
          label="Squad Chat"
          pressed={compact ? bottomPanel === 'squad-chat' : undefined}
          focusKey="sidebar-squad-chat"
          onClick={select(openSquadChat)}
        />
      </Section>
      <Section
        label="More"
        iconOnly={iconOnly}
        initiallyOpen={
          !compact || (parentPage[view] ?? view) === 'activity' || reports.includes(view)
        }
      >
        {page('activity')}
        {boardOnly && (parentPage[view] ?? view) !== 'playbooks' && page('playbooks')}
        <SidebarShortcut
          {...defaults}
          icon={BarChart3}
          label="Reports"
          expanded={showReports}
          onClick={() => setShowReports(!showReports)}
        />
        {showReports ? (
          <div className={iconOnly ? '' : 'ml-3 border-l border-border pl-1'}>
            {reports.map(page)}
          </div>
        ) : (
          reports.includes(view) && page(view)
        )}
        <SidebarShortcut
          {...defaults}
          icon={Keyboard}
          label="Keyboard shortcuts"
          onClick={select(openHelpDialog)}
        />
        {openGuide && (
          <SidebarShortcut
            {...defaults}
            icon={BookOpen}
            label="Getting started"
            onClick={select(openGuide)}
          />
        )}
      </Section>
      {openSettings && (
        <div className="border-t border-border pt-1">
          <SidebarShortcut
            {...defaults}
            icon={Settings}
            label="Settings"
            focusKey="sidebar-settings"
            onClick={select(() => openSettings())}
          />
        </div>
      )}
    </nav>
  );
}
