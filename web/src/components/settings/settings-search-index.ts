import type { ClientAuthPermission } from '@veritas-kanban/shared';

export interface SettingsSearchEntry {
  id: string;
  section: string;
  title: string;
  description: string;
  keywords?: string;
  controlId?: string;
  requiredPermission?: ClientAuthPermission;
  optionalInBoardOnly?: boolean;
}

export const SETTINGS_SECTION_DESCRIPTIONS: Record<string, string> = {
  general: 'Appearance, product mode, display name and defaults',
  board: 'Columns, card display and board behavior',
  tasks: 'Task behavior, verification and editing',
  agents: 'Agent providers, runtime and routing',
  data: 'Telemetry retention, budgets and archiving',
  notifications: 'Delivery channels and alerts',
  'multi-user': 'Workspace members, devices and API access',
  'workspace-capabilities': 'Workspace capabilities and connections',
  delegation: 'Agent coordination and delegation rules',
  scheduler: 'Scheduled workflow execution and run history',
  'queue-monitors': 'Workflow queue monitoring',
  reflections: 'Reusable lessons and extraction',
  trackers: 'External issue tracker connections',
  security: 'Password changes and account recovery',
  'tool-policies': 'Tool access and approval policies',
  enforcement: 'Quality and completion requirements',
  'shared-resources': 'Shared references and resources',
  'doc-freshness': 'Documentation freshness checks',
  maintenance: 'Backups, restore, logs and storage maintenance',
  manage: 'Manage stored task data and cleanup',
};

export const SETTINGS_CONTROL_INDEX: SettingsSearchEntry[] = [
  {
    id: 'theme',
    section: 'general',
    title: 'Theme and appearance',
    description: 'Choose the appearance for this browser or desktop app',
    keywords: 'dark light system color',
    controlId: 'general-appearance',
  },
  {
    id: 'product-mode',
    section: 'general',
    title: 'Product mode',
    description: 'Choose which surfaces and shortcuts to emphasize',
    keywords: 'board only advanced focus preset',
    controlId: 'general-product-mode',
  },
  {
    id: 'default-agent',
    section: 'general',
    title: 'Default agent',
    description: 'Agent selected when a task does not specify one',
    keywords: 'default agent provider',
    controlId: 'general-default-agent',
    requiredPermission: 'agent:read',
    optionalInBoardOnly: true,
  },
  {
    id: 'backup',
    section: 'maintenance',
    title: 'Backup and restore',
    description: 'Export or import a SQLite backup bundle',
    keywords: 'backup restore export import recovery database',
    controlId: 'maintenance-backup',
    requiredPermission: 'backup:read',
  },
  {
    id: 'token',
    section: 'multi-user',
    title: 'API tokens',
    description: 'Manage scoped API access for this workspace',
    keywords: 'token api key credential access',
    controlId: 'multi-user-api-access',
    requiredPermission: 'admin:manage',
  },
  {
    id: 'archive',
    section: 'data',
    title: 'Archive settings',
    description: 'Configure task archiving behavior',
    keywords: 'archive retention',
    controlId: 'data-archive',
    requiredPermission: 'backup:read',
  },
  {
    id: 'markdown',
    section: 'tasks',
    title: 'Markdown editor',
    description: 'Configure task description editing',
    keywords: 'markdown editor preview',
    controlId: 'task-markdown',
  },

  {
    id: 'diagnostics',
    section: 'general',
    title: 'Connection diagnostics',
    description: 'Troubleshoot system health and live updates',
    keywords: 'troubleshooting websocket reconnect offline status',
    controlId: 'general-diagnostics',
  },
  {
    id: 'recurring',
    section: 'scheduler',
    title: 'Recurring work',
    description: 'Schedules, queue monitors and scheduled reports',
    keywords: 'scheduled work scheduler deliverables next trigger pause resume',
    controlId: 'scheduler-recurring',
  },
  {
    id: 'display-name',
    section: 'general',
    title: 'Display name',
    description: 'User preferences',
    controlId: 'general-user-preferences',
  },
  {
    id: 'repos',
    section: 'general',
    title: 'Repositories',
    description: 'Local repository and default branch',
    controlId: 'general-repositories',
  },
  {
    id: 'board-display',
    section: 'board',
    title: 'Board display',
    description: 'Card density, columns and default status',
    keywords:
      'show dashboard archive suggestions priority indicators project badges sprint badges drag drop done column metrics',
    controlId: 'board-display',
  },
  {
    id: 'task-behavior',
    section: 'tasks',
    title: 'Task behavior',
    description: 'Time tracking, attachments, dependencies and comments',
    keywords:
      'max file size max files per task max total size auto-complete on subtasks require deliverable for done auto-save delay default priority',
    controlId: 'task-behavior',
  },
  {
    id: 'move-checks',
    section: 'enforcement',
    title: 'Checks before moving',
    description: 'Task checklist, verified output and assigned human approval',
    keywords: 'transition hooks temporary exception',
    requiredPermission: 'admin:manage',
    controlId: 'move-checks',
  },
  {
    id: 'logs',
    section: 'maintenance',
    title: 'Maintenance logs',
    description: 'Inspect log sources and tail',
    controlId: 'maintenance-logs',
  },
  {
    id: 'devices',
    section: 'multi-user',
    title: 'Device sessions',
    description: 'Manage devices and session expiry',
    requiredPermission: 'admin:manage',
    controlId: 'multi-user-devices',
  },
  {
    id: 'members',
    section: 'multi-user',
    title: 'Workspace members',
    description: 'Membership, people and roles',
    controlId: 'multi-user-members',
  },
];

export function settingsSupportHash(section: string, controlId?: string): string {
  return `#settings/${encodeURIComponent(section)}${controlId ? `/${encodeURIComponent(controlId)}` : ''}`;
}

export function parseSettingsSupportHash(
  hash: string
): { section: string; control?: string } | null {
  const match = /^#settings\/([a-z][a-z-]*)(?:\/([a-z][a-z-]*))?$/.exec(hash);
  return match ? { section: match[1], control: match[2] } : null;
}

export function searchSettings(
  entries: SettingsSearchEntry[],
  query: string,
  boardOnly: boolean
): SettingsSearchEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return entries
    .filter((entry) => {
      const haystack = `${entry.title} ${entry.description} ${entry.keywords ?? ''}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .sort(
      (a, b) =>
        Number(boardOnly && !!a.optionalInBoardOnly) - Number(boardOnly && !!b.optionalInBoardOnly)
    );
}
