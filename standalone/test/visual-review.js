// Each entry also needs a reviewed tile map for this exact width and theme.
// A reason alone never exempts a screenshot.
export const reasons = {
  archive: 'Calendar joins the project tabs above the empty archive.',
  backlog: 'Calendar joins the project tabs above the empty backlog.',
  dashboard: 'Calendar joins the tabs above project progress.',
  demo: 'Launch pricing replaces the old sample project and its summary.',
  settings6: 'About shows the current client version and expandable release history.',
  welcome: 'Creator credit and one responsive VERITAS wordmark.',
  addAction: 'Effect, approval, inputs, output and failure handling.',
  board: 'Calendar, stage counts and the next action on each card.',
  list: 'Calendar, urgency sorts, sortable columns and mobile task rows.',
  selection: 'Multi-edit toolbar above List ordering controls.',
  options: 'Density, task filters and reset over the current board.',
  rail: 'Sidebar state alongside the updated stage and task controls.',
  chat: 'Active conversation replaces preview copy over the board.',
  history: 'Conversation history with the current Chat and board controls.',
  mini: 'Minimized Chat leaves the updated board visible.',
  editProject: 'The icon and preset color picker sits beside the project name above the guide and board.',
  newProject: 'The icon and preset color picker sits beside the name, replacing the separate color fields.',
  library0: 'Tasks label, Skills and References alongside templates.',
  library1: 'Tasks, Skills and References alongside SOPs.',
  library2: 'Expanded Library tabs, action scope, edit and removal controls and Automation settings.',
  newTask: 'Template choice, priority, checklist and task properties.',
  task: 'Task context, section navigation and editable checklist.',
  properties: 'Task context alongside editable properties.',
  taskActions: 'Contextual linking and task actions in the detail view.',
  inbox2: 'Actor filter, dated task activity and the Decisions and evidence link.',
  mine0: 'Home, drafts and report navigation for assignments.',
  mine1: 'Home, drafts and report navigation for review requests.',
  mine2: 'Home, drafts and report navigation for completed work.',
  reports0: 'Trends next to the overview tab.',
  reports1: 'Trends next to the decisions tab.',
  reports2: 'Trends next to time reporting.',
  settings0: 'Profile photo controls, settings search and system appearance.',
  settings3: 'Available agent controls replace simulated run instructions.',
  settings4: 'Backup and recovery status replaces the demo reset.',
  settings5: 'Getting started, launch pricing, Trends, shortcut help and offline troubleshooting.',
  settings7: 'Workspace, sessions, password, audit log and Tailscale controls.',
};

const projectHeaders = new Set([
  'editProject',
  'selection',
  'board',
  'list',
  'backlog',
  'archive',
  'dashboard',
  'options',
  'rail',
  'mini',
]);

export function reviewReason(key, width) {
  const notes = [reasons[key]];
  if (width >= 1001) notes.push('Board Chat below Inbox and flat, preset-tinted project symbols in the sidebar.');
  if (
    projectHeaders.has(key) ||
    (width >= 640 && ['chat', 'history'].includes(key)) ||
    (width >= 1001 && key === 'welcome')
  )
    notes.push('The flat, preset-tinted project symbol precedes the title.');
  return notes.filter(Boolean).join(' ');
}
