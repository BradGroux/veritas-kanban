import type { ClientAuthPermission } from '@veritas-kanban/shared';
import {
  SETTINGS_CONTROL_INDEX,
  SETTINGS_SECTION_DESCRIPTIONS,
  type SettingsSearchEntry,
} from './settings-search-index';
import {
  Settings2,
  Layout,
  ListTodo,
  Cpu,
  Database,
  Bell,
  UserCog,
  Network,
  Plane,
  CalendarClock,
  ListChecks,
  BrainCircuit,
  Waypoints,
  Shield,
  Lock,
  CheckCircle2,
  Boxes,
  BookOpen,
  Wrench,
  Archive,
} from 'lucide-react';

export type TabId =
  | 'general'
  | 'board'
  | 'tasks'
  | 'agents'
  | 'data'
  | 'notifications'
  | 'security'
  | 'delegation'
  | 'tool-policies'
  | 'enforcement'
  | 'shared-resources'
  | 'doc-freshness'
  | 'multi-user'
  | 'workspace-capabilities'
  | 'scheduler'
  | 'queue-monitors'
  | 'reflections'
  | 'trackers'
  | 'maintenance'
  | 'manage';

export interface TabDef {
  id: TabId;
  label: string;
  icon: React.ElementType;
  requiredPermission?: ClientAuthPermission;
}

interface NavigationGroup {
  id: 'core' | 'collaboration' | 'automation' | 'governance' | 'system';
  label: string;
  tabs: TabDef[];
}

export const SETTINGS_NAVIGATION_GROUPS: NavigationGroup[] = [
  {
    id: 'core',
    label: 'Workspace',
    tabs: [
      { id: 'general', label: 'General', icon: Settings2 },
      { id: 'board', label: 'Board', icon: Layout, requiredPermission: 'settings:read' },
      { id: 'tasks', label: 'Tasks', icon: ListTodo, requiredPermission: 'settings:read' },
      {
        id: 'notifications',
        label: 'Notifications',
        icon: Bell,
        requiredPermission: 'settings:read',
      },
    ],
  },
  {
    id: 'collaboration',
    label: 'People and access',
    tabs: [
      {
        id: 'multi-user',
        label: 'Multi-user',
        icon: UserCog,
        requiredPermission: 'workspace:read',
      },
      { id: 'security', label: 'Security', icon: Shield, requiredPermission: 'settings:read' },
      {
        id: 'workspace-capabilities',
        label: 'Workspaces',
        icon: Network,
        requiredPermission: 'workspace:read',
      },
      {
        id: 'shared-resources',
        label: 'Shared Resources',
        icon: Boxes,
        requiredPermission: 'settings:read',
      },
    ],
  },
  {
    id: 'automation',
    label: 'Agents and automation',
    tabs: [
      { id: 'agents', label: 'Agents', icon: Cpu, requiredPermission: 'agent:read' },
      { id: 'delegation', label: 'Delegation', icon: Plane, requiredPermission: 'agent:read' },
      {
        id: 'scheduler',
        label: 'Scheduler',
        icon: CalendarClock,
        requiredPermission: 'workflow:read',
      },
      {
        id: 'queue-monitors',
        label: 'Queues',
        icon: ListChecks,
        requiredPermission: 'workflow:read',
      },
      {
        id: 'reflections',
        label: 'Reflections',
        icon: BrainCircuit,
        requiredPermission: 'workflow:read',
      },
      {
        id: 'trackers',
        label: 'Trackers',
        icon: Waypoints,
        requiredPermission: 'settings:read',
      },
    ],
  },
  {
    id: 'governance',
    label: 'Rules and quality',
    tabs: [
      {
        id: 'tool-policies',
        label: 'Tool Policies',
        icon: Lock,
        requiredPermission: 'policy:read',
      },
      {
        id: 'enforcement',
        label: 'Enforcement',
        icon: CheckCircle2,
        requiredPermission: 'policy:read',
      },
      {
        id: 'doc-freshness',
        label: 'Doc Freshness',
        icon: BookOpen,
        requiredPermission: 'settings:read',
      },
    ],
  },
  {
    id: 'system',
    label: 'Storage and recovery',
    tabs: [
      { id: 'data', label: 'Data', icon: Database, requiredPermission: 'backup:read' },
      { id: 'maintenance', label: 'Maintenance', icon: Wrench, requiredPermission: 'backup:read' },
      { id: 'manage', label: 'Manage', icon: Archive, requiredPermission: 'backup:read' },
    ],
  },
];
export const TABS = SETTINGS_NAVIGATION_GROUPS.flatMap((g) => g.tabs);
export const OPTIONAL_SECTIONS = new Set([
  'agents',
  'delegation',
  'scheduler',
  'queue-monitors',
  'reflections',
  'tool-policies',
  'enforcement',
]);
const legacy = {
  core: 'Core',
  collaboration: 'Collaboration',
  automation: 'Automation',
  governance: 'Governance',
  system: 'System',
};
const aliases: Partial<Record<TabId, string>> = {
  'multi-user': 'members invitations team workspace administration',
  security: 'sign in password recovery',
  'workspace-capabilities': 'workspace capabilities host connections',
  'queue-monitors': 'queue monitors scan sources candidates',
  enforcement:
    'review gate closing comments design review ceremony failure retrospective squad chat auto telemetry auto time tracking delegation enforcement',
  agents: 'profiles models routing providers',
  trackers: 'issue trackers',
  data: 'retention telemetry budgets',
  manage: 'projects cleanup',
  maintenance: 'storage maintenance restore backups',
  'doc-freshness': 'documentation freshness',
  notifications: 'alerts delivery reply adapters communication health',
};
type Can = (permission: ClientAuthPermission) => boolean;
export function canViewSection(tab: TabDef, can: Can, browserAccount = false) {
  if (tab.id === 'security' && browserAccount) return true;
  if (tab.requiredPermission && !can(tab.requiredPermission)) return false;
  if (['enforcement', 'data', 'manage'].includes(tab.id)) return can('settings:read');
  return true;
}
const writePermission: Partial<Record<TabId, ClientAuthPermission>> = {
  'multi-user': 'workspace:members',
  'workspace-capabilities': 'task:write',
  agents: 'admin:manage',
  delegation: 'admin:manage',
  scheduler: 'workflow:write',
  'queue-monitors': 'workflow:write',
  reflections: 'workflow:write',
  'tool-policies': 'admin:manage',
  maintenance: 'backup:write',
  security: 'admin:manage',
};
export function canEditSection(id: TabId, can: Can, local: boolean, browserAccount = false) {
  if (id === 'security' && browserAccount) return true;
  if (id === 'multi-user') return can('workspace:members') || can('admin:manage');
  if (['agents', 'security'].includes(id) && !local) return false;
  return can(writePermission[id] ?? 'settings:write');
}
export function settingsEntries(
  can: (permission: ClientAuthPermission) => boolean,
  browserAccount = false
): SettingsSearchEntry[] {
  const sections = SETTINGS_NAVIGATION_GROUPS.flatMap((group) =>
    group.tabs
      .filter((tab) => canViewSection(tab, can, browserAccount))
      .map((tab) => ({
        id: 'section-' + tab.id,
        section: tab.id,
        title: tab.label,
        description:
          tab.id === 'general' && !can('settings:read')
            ? 'Appearance and connection diagnostics'
            : SETTINGS_SECTION_DESCRIPTIONS[tab.id],
        keywords: [group.label, legacy[group.id], aliases[tab.id]].join(' '),
        optionalInBoardOnly: OPTIONAL_SECTIONS.has(tab.id),
      }))
  );
  const allowed = new Set<string>(sections.map((s) => s.section));
  return [
    ...SETTINGS_CONTROL_INDEX.filter(
      (entry) =>
        allowed.has(entry.section) &&
        (entry.section !== 'general' ||
          ['theme', 'diagnostics'].includes(entry.id) ||
          can('settings:read')) &&
        (!entry.requiredPermission || can(entry.requiredPermission))
    ).map((entry) => ({
      ...entry,
      optionalInBoardOnly: entry.optionalInBoardOnly || OPTIONAL_SECTIONS.has(entry.section),
    })),
    ...sections,
  ];
}
