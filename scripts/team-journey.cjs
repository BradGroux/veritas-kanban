const assert = require('node:assert/strict');
const console = require('node:console');
const { URL } = require('node:url');
const { expect } = require('@playwright/test');
const { browserApi, createCapacityClients } = require('./team-capacity.cjs');

const verify = expect.configure({ timeout: 8000 });
const SEARCH = 'Journey';
const VIEW = 'Journey delivery';
const OUTSIDE = 'Outside this view';

function layout(page, name) {
  return page.getByRole('group', { name: 'Board layout' }).getByRole('button', { name });
}

function list(page) {
  return page.getByRole('list', { name: 'Tasks', exact: true });
}

function rowTitle(page, title) {
  return list(page).getByRole('button', { name: new RegExp('^' + title) });
}

async function seed(owner) {
  const tasks = [];
  for (const title of ['Journey package', 'Journey handoff', OUTSIDE]) {
    const result = await browserApi(owner, '/api/tasks', {
      method: 'POST',
      data: { title, status: 'todo' },
    });
    assert.equal(result.status, 201, 'Create fixture task ' + title);
    tasks.push(result.body);
  }
  // The blocker must sort before its dependent once both are unblocked.
  const ids = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const [prerequisite, dependent] = tasks
    .slice(0, 2)
    .sort((a, b) => ids.compare(a.id, b.id) || a.id.localeCompare(b.id));
  const result = await browserApi(owner, '/api/tasks/' + dependent.id, {
    method: 'PATCH',
    data: { blockedBy: [prerequisite.id] },
  });
  assert.equal(result.status, 200, 'Seed a blocked task in the fixture');
  return { prerequisite, dependent };
}

async function assertDocumentPolicy(response) {
  assert.equal(response?.status(), 200, 'Expected the production main document');
  assert.equal(response.request().resourceType(), 'document');
  const headers = response.headers();
  assert.match(headers['content-type'], /^text\/html\b/);
  assert(headers['content-security-policy'], 'Expected an enforced CSP on the main document');
  const directives = new Map(
    headers['content-security-policy'].split(';').map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    })
  );
  const script = directives.get('script-src');
  const nonceSource = script?.find((source) => /^'nonce-[^']+'$/.test(source));
  assert(nonceSource, 'Expected a production script nonce');
  for (const name of ['script-src', 'style-src', 'style-src-elem']) {
    assert.deepEqual(new Set(directives.get(name)), new Set(["'self'", nonceSource]), name);
  }
  assert(directives.has('upgrade-insecure-requests'));
  const nonce = nonceSource.slice(7, -1);
  const html = await response.text();
  const scripts = Array.from(html.matchAll(/<script\b[^>]*>/g));
  assert(
    scripts.length > 0 && scripts.every(([tag]) => tag.includes(`nonce="${nonce}"`)),
    'The server document must carry the CSP nonce on its scripts'
  );
}

async function saveView(page) {
  const search = page.getByRole('textbox', { name: 'Search tasks' });
  await search.fill(SEARCH);
  await verify(list(page).getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Save view', exact: true }).click();
  const viewEditor = page.getByRole('region', { name: 'Save board view', exact: true });
  await verify(viewEditor.getByRole('textbox', { name: 'View name' })).toBeFocused();
  await verify(page.getByRole('dialog')).toHaveCount(0);
  await viewEditor.getByRole('textbox', { name: 'View name' }).fill(VIEW);
  await verify(
    viewEditor.getByText('Only for you in this workspace on this device.')
  ).toBeVisible();
  await viewEditor.getByRole('button', { name: 'Save', exact: true }).click();

  await verify(viewEditor).toBeHidden();
}

async function moveTask(client, task, status) {
  const change = client.page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/tasks/' + task.id + '/move'
  );
  const stage = list(client.page).getByRole('combobox', {
    name: 'Change status for ' + task.title,
  });
  await stage.selectOption(status);
  assert.equal((await change).status(), 200, 'Change task stage to ' + status);
  await verify(stage).toHaveValue(status);
}

async function restoreTitle(owner, member, task) {
  const page = owner.page;
  const path = '/api/tasks/' + task.id;
  const current = task.title + ' revised';
  const change = await browserApi(member, path, {
    method: 'PATCH',
    data: { title: current, description: 'Keep the new description' },
  });
  assert.equal(change.status, 200);
  const dialog = page.getByTestId('task-detail-panel');
  async function openEdits(title) {
    await rowTitle(page, title).click();
    await dialog.getByRole('button', { name: 'History', exact: true }).click();
    await verify(dialog.getByRole('tab', { name: /^(Timeline|Metrics)$/ })).toHaveCount(0);
    await verify(dialog.getByRole('heading', { name: 'Edits', exact: true })).toBeVisible();
    await verify(
      dialog.getByText('Run timeline and metrics are unavailable with your current access.')
    ).toBeVisible();
  }
  await openEdits(current);
  await dialog.getByRole('button', { name: 'Review title' }).click();
  const review = dialog.getByRole('region', { name: 'Review restoration' });
  await verify(review).toBeFocused();
  await verify(review.getByText(current, { exact: true })).toBeVisible();
  await verify(review.getByText(task.title, { exact: true })).toBeVisible();
  assert.equal((await browserApi(member, path)).body.title, current);
  const restored = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' && new URL(response.url()).pathname === path
  );
  await review.getByRole('button', { name: 'Confirm restore' }).click();
  assert.equal((await restored).status(), 200);
  await verify(review).toBeHidden();
  const result = (await browserApi(member, path)).body;
  assert.equal(result.title, task.title);
  assert.equal(result.description, 'Keep the new description');
  assert.equal(result.revision, change.body.revision + 1);
  await page.reload();
  await openEdits(task.title);
  await verify(
    dialog.getByText('Edited · Revision ' + result.revision, { exact: true })
  ).toBeVisible();
}

async function runJourney(fixture) {
  const [owner, member] = await createCapacityClients(fixture, { count: 2, reviewers: 0 });
  assert.notEqual(owner.id, member.id);
  const { prerequisite, dependent } = await seed(owner);
  const observer = owner.page;
  const editor = member.page;
  await observer.emulateMedia({ reducedMotion: 'reduce' });
  await layout(observer, 'List').click();
  await layout(editor, 'Compact').click();
  await observer
    .getByRole('group', { name: 'List order' })
    .getByRole('button', {
      name: 'Blocked first',
    })
    .click();
  await verify(list(observer).getByRole('listitem')).toHaveCount(3);
  await saveView(observer);

  console.log('Checking saved view, separate layouts and production CSP');
  await assertDocumentPolicy(await observer.reload());
  await editor.reload();
  await verify(layout(observer, 'List')).toHaveAttribute('aria-pressed', 'true');
  await verify(layout(editor, 'Compact')).toHaveAttribute('aria-pressed', 'true');
  await verify(
    editor.getByRole('textbox', { name: 'Search tasks' }),
    'Member retains the unfiltered board after reload'
  ).toHaveValue('');
  const first = observer.getByRole('button', { name: 'Blocked first', exact: true });
  await verify(first).toHaveAttribute('aria-pressed', 'true');
  const search = observer.getByRole('textbox', { name: 'Search tasks' });
  await verify(search, 'Owner restores the URL filter after reload').toHaveValue(SEARCH);
  await verify(list(observer).getByRole('listitem')).toHaveCount(2);
  await verify(rowTitle(observer, OUTSIDE)).toHaveCount(0);
  const view = observer.getByRole('combobox', { name: 'Saved board view', exact: true });

  await verify(view, 'Owner restores the named view after reload').toHaveValue(VIEW);
  await observer.getByRole('button', { name: 'Clear all filters' }).click();
  await verify(rowTitle(observer, OUTSIDE)).toBeVisible();
  await view.click();
  await observer.getByRole('option', { name: VIEW, exact: true }).click();
  await verify(search, 'Selecting the saved view restores its search').toHaveValue(SEARCH);
  await verify(rowTitle(observer, OUTSIDE)).toHaveCount(0);

  console.log('Checking live blocker clearance, row order and keyboard focus');
  await layout(editor, 'List').click();
  const observedRows = list(observer).getByRole('listitem');
  const dependentButton = rowTitle(observer, dependent.title);
  await verify(observedRows.first()).toContainText(dependent.title);
  await verify(dependentButton).toContainText(prerequisite.title);
  await dependentButton.focus();
  const accessibleList = await list(observer).ariaSnapshot();
  assert(accessibleList.includes(dependent.title) && accessibleList.includes(prerequisite.title));
  const motion = await dependentButton.evaluate((node) => {
    const style = globalThis.getComputedStyle(node);
    return {
      transition: style.transitionDuration,
      animation: style.animationDuration,
      scroll: style.scrollBehavior,
    };
  });
  assert.equal(motion.scroll, 'auto');
  assert.equal(parseFloat(motion.transition), 0);
  assert(parseFloat(motion.animation) <= 0.00001);
  const beforeClear = owner.events.length;
  await moveTask(member, prerequisite, 'done');
  await verify
    .poll(() => owner.events.slice(beforeClear).some((frame) => frame.taskId === prerequisite.id))
    .toBe(true);
  await verify(observedRows.first()).toContainText(prerequisite.title);
  await verify(dependentButton).not.toContainText(prerequisite.title);
  await verify(dependentButton).toBeFocused();
  await observer.keyboard.press('ArrowUp');
  await verify(rowTitle(observer, prerequisite.title)).toBeFocused();
  await observer.keyboard.press('ArrowDown');
  await verify(dependentButton).toBeFocused();
  await observer.keyboard.press('Enter');
  const workspace = observer.getByRole('region', {
    name: 'Task workspace: ' + dependent.title,
    exact: true,
  });
  await verify(workspace).toBeVisible();
  await verify(observer.getByRole('dialog')).toHaveCount(0);
  const width = () => workspace.evaluate((element) => element.clientWidth);
  const initialWidth = await width();
  const sidebar = observer.getByRole('complementary', { name: 'Desktop navigation' });
  await verify(sidebar).toBeVisible();
  await workspace.getByRole('button', { name: 'Expand task workspace', exact: true }).click();
  await verify.poll(width).toBeGreaterThan(initialWidth);
  await verify(sidebar).toBeHidden();
  await workspace.getByRole('button', { name: 'Exit expanded task workspace' }).click();
  await verify(sidebar).toBeVisible();
  await verify.poll(width).toBe(initialWidth);
  await observer.keyboard.press('Escape');
  await verify(workspace).toBeHidden();
  await verify(dependentButton).toBeFocused();

  console.log('Checking both clients reconnect and receive the next board update');
  const clients = [owner, member];
  const priorTunnels = [...fixture.tunnels];
  assert.equal(priorTunnels.length, 2, 'Expected one live tunnel per signed-in client');
  const sockets = clients.map((client) =>
    client.page.waitForEvent('websocket', (socket) => new URL(socket.url()).pathname === '/ws')
  );
  for (const tunnel of priorTunnels) tunnel.destroy();
  await Promise.all(sockets);
  await verify
    .poll(() => [...fixture.tunnels].filter((tunnel) => !priorTunnels.includes(tunnel)).length)
    .toBe(2);
  const beforeReopen = clients.map((client) => client.events.length);
  await moveTask(member, prerequisite, 'todo');
  for (const [index, client] of clients.entries()) {
    await verify
      .poll(() =>
        client.events.slice(beforeReopen[index]).some((frame) => frame.taskId === prerequisite.id)
      )
      .toBe(true);
    assert.deepEqual(client.failures, [], 'Unexpected API errors for ' + client.role);
  }
  await verify(observedRows.first()).toContainText(dependent.title);
  await verify(dependentButton).toContainText(prerequisite.title);
  await verify(view).toHaveValue(VIEW);
  await verify(search).toHaveValue(SEARCH);
  await verify(layout(observer, 'List')).toHaveAttribute('aria-pressed', 'true');
  console.log('Checking single-field recovery across users and reload');
  await restoreTitle(owner, member, dependent);
  await observer.keyboard.press('Escape');
  await verify(observer.getByTestId('task-detail-panel')).toBeHidden();
  console.log('Checking focus when a peer removes the focused row from the current search');
  const rename = async (task, title) => {
    const change = await browserApi(member, '/api/tasks/' + task.id, {
      method: 'PATCH',
      data: { title },
    });
    assert.equal(change.status, 200);
  };
  await dependentButton.focus();
  await rename(dependent, 'Finished handoff');
  await verify(observedRows).toHaveCount(1);
  await verify(rowTitle(observer, prerequisite.title)).toBeFocused();
  await rename(prerequisite, 'Finished package');
  await verify(observedRows).toHaveCount(0);
  await verify(observer.getByText('No tasks in this view.', { exact: true })).toBeFocused();
  await rename(dependent, dependent.title);
  await verify(dependentButton).toBeFocused();
  await search.focus();
  await rename(prerequisite, prerequisite.title);
  await verify(observedRows).toHaveCount(2);
  await verify(search).toBeFocused();
  await verify(observedRows.last()).toContainText(prerequisite.title);
  await rowTitle(observer, prerequisite.title).focus();
  await rename(prerequisite, 'Finished package');
  await verify(observedRows).toHaveCount(1);
  await verify(dependentButton).toBeFocused();
  for (const client of clients)
    assert.deepEqual(client.failures, [], 'Recovery API errors for ' + client.role);
  console.log(
    'Authenticated layout, filter, focus and realtime checks passed on Chromium ' +
      fixture.browser.version()
  );
}

module.exports = { runJourney };
