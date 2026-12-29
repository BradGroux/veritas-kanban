// Each entry also needs a reviewed tile map for this exact width and theme.
// A reason alone never exempts a screenshot.
export const reasons = {
  agentic: 'The procedure reader and editor share the shorter Activity log and retention label.',
  inbox1: 'The discussion input uses the shared hint color.',
  inbox0: 'Approval requests follow the tabs without an extra divider or empty status rows.',
  editSop: 'Procedure fields align. Tool descriptions start below their names. Agent comparison opens inline.',
  newSop: 'Document control uses a single grid. The two dates share a row when space allows.',
  check: 'Inline checklist entry keeps the task and existing steps visible.',
  editTask: 'The title opens for inline editing. Edit task still opens both fields.',
  editTemplate: 'Empty fields in the template editor use the shared hint color.',
  template: 'New template field hints use the shared secondary text color.',
  search: 'The search prompt now uses the shared secondary text color.',
  requestChanges: 'Revision instructions use the higher contrast hint color.',
  output: 'The work product field uses the higher contrast hint color.',
  block: 'The blocker field uses the higher contrast hint color.',
  saveView: 'Saved view name hint uses the shared secondary text color.',
  archive: 'Calendar joins the project tabs above the empty archive.',
  backlog: 'Calendar joins the project tabs above the empty backlog.',
  dashboard: 'Calendar joins the tabs. A 24 px gap separates the project summary from the charts.',
  demo: 'Launch pricing replaces the old sample project and its summary.',
  settings6: 'About includes release history and the full-width inverse support link.',
  welcome: 'Creator credit and one responsive VERITAS wordmark.',
  addAction: 'The action form explains inputs, effects, approval and failure. Hints use the shared secondary color.',
  board: 'Calendar, stage counts and the next action on each card.',
  list: 'Calendar, urgency sorts, sortable columns and mobile task rows.',
  selection: 'Multi-edit toolbar above List ordering controls.',
  options: 'The project menu includes density, filters, documentation, recording and gallery actions.',
  rail: 'Sidebar state alongside the updated stage and task controls.',
  chat: 'The active conversation uses a context chevron and a higher contrast prompt. Narrow chat fills the viewport.',
  history: 'History uses the conversation panel. On small screens it covers the inactive board.',
  mini: 'Minimized chat resumes from the header without covering board controls.',
  editProject: 'The preset picker sits beside the name. Project hints use the shared secondary color.',
  newProject: 'The preset picker replaces separate color fields. Project hints use the shared secondary color.',
  library0: 'Prepare a brief precedes the templates. Favorite and Archive wrap together.',
  library1: 'Tasks, Skills and References alongside SOPs.',
  library2: 'Expanded Library tabs, action scope, edit and removal controls and Automation settings.',
  newTask: 'The title, dictation, priority, template and checklist lead to compact creation actions.',
  task: 'Planning and inline edits keep the task and checklist visible. Comment hints follow the theme.',
  properties: 'Task properties add priority, cost, timer and run options alongside the plan.',
  taskActions: 'Read status, pin, link, documentation, recording and gallery actions share the task menu.',
  inbox2: 'Activity identifies the demo author and includes actor filtering, dates and evidence.',
  mine0: 'Home, drafts and report navigation for assignments.',
  mine1: 'Home, drafts and report navigation for review requests.',
  mine2: 'Home, drafts and report navigation for completed work.',
  reports0: 'Trends next to the overview tab.',
  reports1: 'Trends next to the decisions tab.',
  reports2: 'Trends next to time reporting.',
  settings0: 'Profile photo controls, settings search and system appearance.',
  settings3: 'Workflow preview stays available without an agent. Chat setup directs server users to the administrator for agent access.',
  settings4: 'Backup and recovery status replaces the demo reset.',
  settings5: 'Help uses independent columns and explains where to find coding assignments and Agent ready mode.',
  settings7: 'Access separates local readers and task requests. Account and audit disclosures share the same chevron.',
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
