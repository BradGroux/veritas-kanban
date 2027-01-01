// Fixed steps in a disposable team. The host stops and restarts the server between steps.
const q = (s) => document.querySelector(s);
const input = () => q('[data-form=room] textarea');
const check = (ok, label) => {
  if (!ok) throw Error(label);
};
async function wait(test, label) {
  for (let i = 0; i < 300; i++) {
    if (test()) return;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw Error(label);
}
function draft(text) {
  input().value = text;
  input().dispatchEvent(new Event('input', { bubbles: true }));
}
async function shortcut(key, announcement) {
  const card = q('.card[data-a="open:1"]');
  card.focus();
  check(document.activeElement === card, 'Card focus');
  card.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  await wait(() => q('#toast[role=status]')?.textContent.includes(announcement), announcement);
  check(db.tasks[0].s === 0, 'Unexpected stage change');
}
try {
  if (step === 0) {
    check(db.projects[0] === 'Launch recovery rehearsal' && db.tasks.length === 500, 'Fixture');
    await wait(() => live?.readyState === 1 && !saving && !queued, 'Initial connection');
    if (!!isDark(db) !== dark) action('theme');
    await wait(() => !saving && !queued, 'Appearance save');
    check(!failed && document.body.classList.contains('dark') === dark, 'Workspace appearance');
    q('.switch-workspace').click();
    const picker = q('dialog[open][aria-label="Switch workspace"]');
    check(picker?.querySelector('a.mac-personal')?.href === 'https://personal.veritas.invalid/?personal', 'Mac board route');
    check(picker.querySelector('a[href="/?personal"]'), 'Port-specific board route');
    picker.close();
    go('project');
    if (db.accounts[me].role === 'viewer') {
      check(window.sawWorkspaceLoading, 'Loading status');
      check(document.querySelectorAll('.board .card').length === 500, 'Large board');
      await shortcut(']', 'cannot edit');
      q('.card[data-a="open:500"]').click();
      check(page === 'task' && task()?.id === 500, 'Last task selection');
      switchSection('Results');
      check(
        document.body.innerText.includes('<article data-sample>Release evidence</article>') &&
          !q('[data-sample],iframe,object,embed'),
        'Plain text evidence'
      );
      await switchProject(1);
      await wait(
        () => document.body.innerText.includes('No tasks on this board yet.'),
        'Empty board'
      );
      return { done: true, state: 'viewer denied' };
    }
    await shortcut('d', 'blocker');
    openTask(1);
    openChat(true);
    await wait(input, 'Task room');
    const panel = q('.chat-panel').getBoundingClientRect();
    check(panel.left > innerWidth / 2 && panel.right <= innerWidth, 'Right dock');
    draft('Confirm release timing');
    const direction = q('[data-a="adjacent:1"]').disabled ? 0 : 1;
    action('adjacent:' + direction);
    await wait(() => task()?.id === 2 && input() && chatTask === 2, 'Second room');
    check(input().value === '', 'Leaked draft');
    draft('Check deployment');
    const earlier = () => q('[data-a=olderMessages]');
    await wait(() => earlier() && !roomView.loading, 'Earlier messages button');
    check(document.querySelectorAll('.chat-log article').length === 50, 'Initial page');
    // Request history during a real refresh, before its response can arrive.
    loadRoom(roomView);
    earlier().click();
    await wait(() => document.querySelectorAll('.chat-log article').length === 51, 'Queued history');
    check(q('.chat-log article p').textContent === 'Deployment update 0', 'Oldest update');
    check(input().value === 'Check deployment', 'Draft after history');
    action('adjacent:' + (1 - direction));
    await wait(() => task()?.id === 1 && input() && chatTask === 1, 'First room');
    check(input().value === 'Confirm release timing', 'Lost draft');
    closeChat();
    check(!q('.chat-panel'), 'Close dock');
    openChat(true);
    await wait(() => input()?.value === 'Confirm release timing', 'Reopen draft');
    return { state: 'stop' };
  }
  if (step === 1) {
    await wait(() => live?.readyState !== 1, 'Offline');
    q('[data-form=room]').requestSubmit();
    await wait(() => q('[data-a=retryMessage]'), 'Missing retry');
    check(input().value === 'Confirm release timing', 'Lost offline draft');
    return { state: 'restart' };
  }
  if (step === 2) {
    await wait(() => live?.readyState === 1, 'Reconnect');
    q('[data-a=retryMessage]').click();
    await wait(
      () =>
        !q('[data-a=retryMessage]') && q('.chat-log')?.innerText.includes('Confirm release timing'),
      'Delivery'
    );
    return { state: 'archive' };
  }
  if (step === 3) {
    await wait(() => db.tasks.find((t) => t.id === 1)?.bin === 'archive', 'Archive sync');
    await wait(() => !input() || chatTask !== 1, 'Archived composer still open');
    openTask(2);
    openChat(true);
    await wait(() => input()?.value === 'Check deployment' && chatTask === 2, 'Sibling draft');
    return { state: 'remove' };
  }
  throw Error('Unexpected rehearsal step');
} catch (error) {
  return { error: error.message };
}
