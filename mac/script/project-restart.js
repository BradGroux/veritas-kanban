// Fixed exercise for --verify-projects in the isolated rehearsal store.
if (step) return { done: true };
const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
function check(ok, message) {
  if (!ok) throw Error(message);
}
async function settle() {
  await sleep();
  for (let i = 0; i < 80 && (saving || queued); i++) await sleep();
  check(await browserBoard.launch.pending, 'Startup preference transaction failed');
  check(!saving && !queued && !failed, 'Could not save preferences');
}
async function create(title) {
  action('new');
  const input = document.querySelector('.screen [name=title]');
  input.value = title;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('.screen .primary').click();
  await settle();
  check(db.tasks.some((t) => t.p === p && t.title === title), title);
  go('project');
  await settle();
}
function selectValue(key, value) {
  const field = document.querySelector('[data-change="' + key + '"]');
  field.value = value;
  field.dispatchEvent(new Event('change', { bubbles: true }));
}
function checkList() {
  const prefs = projectPrefs();
  check(page === 'project' && p === 1 && view === 1, 'Expected Launch in List');
  check(filter === 1 && prefs.tasks === 2, 'Missing owner or task filter');
  check(prefs.sortBy === 1 && prefs.descending, 'Missing descending sort');
}
try {
  let state;
  if (!resume && !!isDark(db) !== dark) {
    action('theme');
    await settle();
  }
  check(document.body.classList.contains('dark') === dark, 'Project appearance');
  if (!resume) {
    go('project');
    // The native erase-cancellation check also verifies this task.
    await create('Check pagination on the final page');
    if (!compactCards()) action('density');
    db.projects.push('Launch', 'Design');
    commit();
    await settle();
    await switchProject(2);
    await settle();
    check(view === 0 && !compactCards(), 'Expected Cards by default');
    await switchProject(1);
    await create('Launch notes');
    action('tab:1');
    await settle();
    for (let i = 0; i < 2; i++) {
      action('sortTasks:1');
      await settle();
    }
    selectValue('filter', '1');
    await settle();
    action('options');
    selectValue('taskFilter', '2');
    await settle();
    checkList();
    go('mine', 3);
    selectValue('landing', 'last');
    state = 'Saved separate project views';
  } else if (homePreference('start') === 'last') {
    checkList();
    await switchProject(2);
    await settle();
    check(p === 2 && view === 0 && !compactCards(), 'Lost Cards default');
    await switchProject(0);
    await settle();
    check(p === 0 && view === 0 && compactCards(), 'Lost Compact override');
    go('mine', 3);
    selectValue('landing', 'home');
    check(homePreference('start') === 'home', 'Home selection failed');
    state = 'Restored last project and switched to Compact';
  } else {
    check(homePreference('start') === 'home' && page === 'mine' && view === 3, 'Expected Home');
    await switchProject(1);
    await settle();
    checkList();
    for (const digit of [1, 2]) {
      document.body.dispatchEvent(new KeyboardEvent('keydown', {
        code: 'Digit' + digit, altKey: true, bubbles: true, cancelable: true
      }));
      for (let i = 0; i < 50 && p !== digit - 1; i++) await sleep();
      await settle();
      check(p === digit - 1 && page === 'project', 'Project shortcut ' + digit);
    }
    checkList();
    openChat(false);
    const panel = document.querySelector('.chat-panel').getBoundingClientRect();
    check(panel.left > innerWidth / 2 && panel.right <= innerWidth, 'Right dock after restart');
    closeChat();
    go('settings');
    action('directory');
    action('directory:general');
    check(!!document.querySelector('#setting-results.stack > h2'), 'Settings detail');
    history.back();
    for (let i = 0; i < 50 && !document.querySelector('.setting-grid'); i++) await sleep();
    check(!!document.querySelector('.setting-grid'), 'Back to settings directory');
    history.forward();
    for (let i = 0; i < 50 && !document.querySelector('#setting-results.stack > h2'); i++) await sleep();
    check(!!document.querySelector('#setting-results.stack > h2'), 'Forward to settings detail');
    state = 'Restored Home and preserved project overrides';
  }
  await settle();
  return { state, w: innerWidth, h: innerHeight, dark: isDark(db),
    heading: document.title, revision: session.revision };
} catch (error) {
  return { error: error.message };
}
