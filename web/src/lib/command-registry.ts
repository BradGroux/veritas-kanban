import type { ClientAuthPermission, ProjectConfig } from '@veritas-kanban/shared';
import { settingsEntries } from '@/components/settings/settings-directory';
export interface FindHit {
  id: string;
  title: string;
  step?: string;
  revision: number;
}
import { VIEW_DEFINITIONS, type AppView, type ViewIcon } from './views';

export type ThemeMode = 'dark' | 'light';

export type CommandCategory =
  'Actions' | 'Navigation' | 'Board' | 'Diagnostics' | 'Projects' | 'Tasks' | 'Settings';

export type CommandIcon =
  ViewIcon | 'ArrowRight' | 'Keyboard' | 'Moon' | 'Plus' | 'Sparkles' | 'Sun';

export type BoardShortcutCommand =
  | 'move-todo'
  | 'move-inprogress'
  | 'move-blocked'
  | 'move-done'
  | 'nav-up'
  | 'nav-down'
  | 'open-task';

export type CommandAction =
  | { type: 'open-create-task' }
  | { type: 'toggle-theme' }
  | { type: 'open-search' }
  | { type: 'open-settings'; section?: string; control?: string }
  | { type: 'open-chat'; channel: 'board' | 'squad' }
  | { type: 'show-list' }
  | { type: 'open-task'; id: string; revision: number; query: string }
  | { type: 'open-project'; id: string }
  | { type: 'open-diagnostics' }
  | { type: 'navigate-view'; view: AppView }
  | { type: 'board-shortcut'; shortcut: BoardShortcutCommand };

export interface CommandDescriptor {
  id: string;
  label: string;
  category: CommandCategory;
  action: CommandAction;
  icon: CommandIcon;
  shortcut?: string;
  keywords?: readonly string[];
  aliases?: readonly string[];
  disabledReason?: string;
}

const SELECTED_TASK_REQUIRED = 'Select a task on the board to use this shortcut.';

const BOARD_SHORTCUTS: readonly CommandDescriptor[] = [
  {
    id: 'move-todo',
    label: 'Move Task to To Do',
    shortcut: '1',
    icon: 'ArrowRight',
    category: 'Board',
    action: { type: 'board-shortcut', shortcut: 'move-todo' },
    keywords: ['status', 'move', 'todo'],
    disabledReason: SELECTED_TASK_REQUIRED,
  },
  {
    id: 'move-inprogress',
    label: 'Move Task to In Progress',
    shortcut: '2',
    icon: 'ArrowRight',
    category: 'Board',
    action: { type: 'board-shortcut', shortcut: 'move-inprogress' },
    keywords: ['status', 'move', 'progress'],
    disabledReason: SELECTED_TASK_REQUIRED,
  },
  {
    id: 'move-blocked',
    label: 'Move Task to Blocked',
    shortcut: '3',
    icon: 'ArrowRight',
    category: 'Board',
    action: { type: 'board-shortcut', shortcut: 'move-blocked' },
    keywords: ['status', 'move', 'blocked'],
    disabledReason: SELECTED_TASK_REQUIRED,
  },
  {
    id: 'move-done',
    label: 'Move Task to Done',
    shortcut: '4',
    icon: 'ArrowRight',
    category: 'Board',
    action: { type: 'board-shortcut', shortcut: 'move-done' },
    keywords: ['status', 'move', 'complete', 'done'],
    disabledReason: SELECTED_TASK_REQUIRED,
  },
  {
    id: 'nav-up',
    label: 'Select Previous Task',
    shortcut: 'K / Up',
    icon: 'Keyboard',
    category: 'Board',
    action: { type: 'board-shortcut', shortcut: 'nav-up' },
    keywords: ['navigate', 'up', 'previous'],
    disabledReason: SELECTED_TASK_REQUIRED,
  },
  {
    id: 'nav-down',
    label: 'Select Next Task',
    shortcut: 'J / Down',
    icon: 'Keyboard',
    category: 'Board',
    action: { type: 'board-shortcut', shortcut: 'nav-down' },
    keywords: ['navigate', 'down', 'next'],
    disabledReason: SELECTED_TASK_REQUIRED,
  },
  {
    id: 'open-task',
    label: 'Open Selected Task',
    shortcut: 'Enter',
    icon: 'Keyboard',
    category: 'Board',
    action: { type: 'board-shortcut', shortcut: 'open-task' },
    keywords: ['view', 'detail', 'open', 'work', 'work view'],
    aliases: ['open work view', 'task work'],
    disabledReason: SELECTED_TASK_REQUIRED,
  },
];

export interface CommandRegistryOptions {
  theme: ThemeMode;
  includeBoardShortcuts?: boolean;
}

export function createCommandRegistry({
  theme,
  includeBoardShortcuts = true,
}: CommandRegistryOptions): readonly CommandDescriptor[] {
  const commands: CommandDescriptor[] = [
    {
      id: 'new-task',
      label: 'New Task',
      shortcut: 'C',
      icon: 'Plus',
      category: 'Actions',
      action: { type: 'open-create-task' },
      keywords: ['create', 'add', 'task'],
      aliases: ['task new', 'create task'],
    },
    {
      id: 'board-chat',
      label: 'Board Chat',
      icon: 'ArrowRight',
      category: 'Navigation',
      action: { type: 'open-chat', channel: 'board' },
    },
    {
      id: 'squad-chat',
      label: 'Squad Chat',
      icon: 'ArrowRight',
      category: 'Navigation',
      action: { type: 'open-chat', channel: 'squad' },
    },
    {
      id: 'list-view',
      label: 'Show List view',
      icon: 'ListOrdered',
      category: 'Board',
      action: { type: 'show-list' },
      aliases: ['table', 'board list', 'ranking', 'rank tasks', 'blocked first', 'due soon'],
    },
    {
      id: 'toggle-theme',
      label: theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode',
      icon: theme === 'dark' ? 'Sun' : 'Moon',
      category: 'Actions',
      action: { type: 'toggle-theme' },
      keywords: ['theme', 'dark', 'light', 'mode', 'appearance'],
      aliases: ['appearance'],
    },
    {
      id: 'open-search',
      label: 'Advanced search',
      icon: 'Sparkles',
      category: 'Actions',
      action: { type: 'open-search' },
      keywords: [
        'qmd',
        'semantic',
        'retrieval',
        'docs',
        'archive',
        'work products',
        'runs',
        'policies',
        'notifications',
      ],
      aliases: ['find', 'search', 'universal search', 'command search', 'jump to'],
    },
    {
      id: 'open-settings',
      label: 'Open Settings',
      icon: 'ShieldAlert',
      category: 'Actions',
      action: { type: 'open-settings' },
      keywords: ['configuration', 'features', 'security', 'identity', 'preferences'],
      aliases: ['settings', 'preferences', 'config'],
    },
    {
      id: 'open-diagnostics',
      label: 'Open Logs and Diagnostics',
      icon: 'Activity',
      category: 'Diagnostics',
      action: { type: 'open-diagnostics' },
      keywords: ['logs', 'diagnostics', 'health', 'desktop', 'communication', 'troubleshoot'],
      aliases: ['logs', 'diagnostics', 'health check'],
    },
    {
      id: 'start-workflow',
      label: 'Start Workflow',
      icon: 'Workflow',
      category: 'Actions',
      action: { type: 'navigate-view', view: 'workflows' },
      keywords: ['run', 'automation', 'execute'],
      aliases: ['run workflow', 'workflow start'],
    },
    {
      id: 'apply-template',
      label: 'Apply Template to Selected Task',
      icon: 'FileText',
      category: 'Board',
      action: { type: 'board-shortcut', shortcut: 'open-task' },
      keywords: ['template', 'task', 'apply', 'prompt'],
      aliases: ['apply template', 'task template'],
      disabledReason: SELECTED_TASK_REQUIRED,
    },
    {
      id: 'copy-completion-packet',
      label: 'Copy Completion Packet',
      icon: 'FileText',
      category: 'Board',
      action: { type: 'board-shortcut', shortcut: 'open-task' },
      keywords: ['completion', 'packet', 'copy', 'summary', 'handoff'],
      aliases: ['completion packet', 'copy packet'],
      disabledReason: SELECTED_TASK_REQUIRED,
    },
    {
      id: 'restart-local-server',
      label: 'Restart Local Server',
      icon: 'Activity',
      category: 'Diagnostics',
      action: { type: 'open-diagnostics' },
      keywords: ['server', 'restart', 'desktop', 'local'],
      aliases: ['restart server'],
      disabledReason: 'The desktop bridge does not expose server restart from the web app yet.',
    },
    {
      id: 'check-for-updates',
      label: 'Check for Updates',
      icon: 'Activity',
      category: 'Diagnostics',
      action: { type: 'open-diagnostics' },
      keywords: ['updates', 'release', 'desktop', 'version'],
      aliases: ['updates', 'check updates'],
      disabledReason: 'The desktop bridge does not expose update checks from the web app yet.',
    },
    ...VIEW_DEFINITIONS.map((definition): CommandDescriptor => ({
      id: `go-${definition.view}`,
      label: definition.commandLabel,
      shortcut: definition.view === 'board' ? 'B' : undefined,
      icon: definition.icon,
      category: 'Navigation',
      action: { type: 'navigate-view', view: definition.view },
      keywords: definition.keywords,
      aliases: [definition.label.toLowerCase()],
    })),
  ];

  if (includeBoardShortcuts) {
    commands.push(...BOARD_SHORTCUTS);
  }

  return commands;
}

type PermissionCheck = (permission: ClientAuthPermission) => boolean;
const viewPermissions: Record<AppView, ClientAuthPermission> = {
  board: 'task:read',
  home: 'task:read',
  reports: 'telemetry:read',
  team: 'workspace:read',
  playbooks: 'task:read',
  projects: 'task:read',
  backlog: 'task:read',
  archive: 'task:read',
  activity: 'telemetry:read',
  templates: 'settings:read',
  workflows: 'workflow:read',
  operations: 'report:read',
  time: 'report:read',
  evidence: 'report:read',
  drift: 'report:read',
  decisions: 'task:read',
  scoring: 'report:read',
  policies: 'policy:read',
};

export function permittedCommand({ action }: CommandDescriptor, can: PermissionCheck) {
  switch (action.type) {
    case 'toggle-theme':
      return true;
    case 'open-create-task':
      return can('task:write');
    case 'open-diagnostics':
      return can('settings:read') || can('admin:manage');
    case 'open-settings':
      return (
        (can('settings:read') || can('admin:manage') || can('workspace:read')) &&
        (!action.section ||
          settingsEntries(can).some(
            (e) => e.section === action.section && e.controlId === action.control
          ))
      );
    case 'navigate-view':
      return can(viewPermissions[action.view]);
    case 'board-shortcut':
      return can(action.shortcut.startsWith('move-') ? 'task:write' : 'task:read');
    default:
      return can('task:read');
  }
}
export function findCommands(
  theme: ThemeMode,
  query: string,
  can: PermissionCheck,
  projects: ProjectConfig[],
  hits: FindHit[]
) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const commands = [...createCommandRegistry({ theme })];
  if (terms.length) {
    for (const p of projects)
      commands.push({
        id: 'project-' + encodeURIComponent(p.id),
        label: p.label,
        category: 'Projects',
        action: { type: 'open-project', id: p.id },
        icon: 'Folder',
        keywords: [p.id],
      });
    for (const entry of settingsEntries(can))
      commands.push({
        id: 'setting-' + entry.id,
        label: entry.title,
        category: 'Settings',
        icon: 'ShieldAlert',
        action: { type: 'open-settings', section: entry.section, control: entry.controlId },
        keywords: [entry.description, entry.keywords ?? ''],
      });
  }
  const matches = commands.filter((c) => {
    const text = [c.label, c.category, ...(c.aliases ?? []), ...(c.keywords ?? [])]
      .join(' ')
      .toLowerCase();
    return terms.every((w) => text.includes(w)) && permittedCommand(c, can);
  });
  if (terms.length && can('task:read'))
    for (const hit of hits)
      matches.push({
        id: 'task-' + hit.id,
        label: [hit.title, hit.step, hit.id].filter(Boolean).join(' · '),
        category: 'Tasks',
        action: { type: 'open-task', id: hit.id, revision: hit.revision, query },
        icon: 'ClipboardList',
      });
  return matches;
}
