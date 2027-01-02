import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserFor } from '../../standalone/test/browser-fixture.js';
import { joinAsEli, openBoard, start, synced, watchPage } from '../../standalone/test/support.js';

test('Native Library reads and reuses saved items without editing them', async (t) => {
  assert.ok(process.env.VERITAS_TEST_NATIVE, 'Choose an absolute path to the native host.');
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 820 }, colorScheme: 'dark' });
  watchPage(t, page);
  const denied = [];
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === server.url && !url.pathname.startsWith('/api/agent')) return route.continue();
    denied.push(url.origin + url.pathname);
    return route.abort();
  });
  await openBoard(page, server.url, false);
  const open = tab => page.evaluate(tab => go('library', tab), tab);
  const button = name => page.getByRole('button', { name, exact: true });
  const screen = page.locator('.screen');
  const input = (name) => screen.locator('[name="' + name + '"]');
  const row = name => page.locator('.library-row').filter({ has: page.getByRole('heading', { name, exact: true }) });

  await open(0);
  await button('New template').click();
  assert.ok(await input('title').evaluate(el => document.activeElement === el));
  await input('title').fill('Library test handoff');
  await input('taskTitle').fill('Review fictional handoff');
  await input('description').fill('Confirm the fictional materials.');
  await input('text').fill('Check the notes\nRecord the result');
  await input('days').fill('7');
  await button('Save template').click();
  await synced(page);
  await row('Library test handoff').getByRole('button', { name: 'Read template' }).click();
  for (const text of ['Review fictional handoff', 'Confirm the fictional materials.', 'Check the notes', 'Record the result', '7']) {
    await screen.getByText(text, { exact: true }).waitFor();
  }
  await screen.getByRole('button', { name: 'Use template', exact: true }).click();
  assert.equal(await input('title').inputValue(), 'Review fictional handoff');
  await input('title').fill('Use a private copy');
  await button('Create task').click();
  await synced(page);
  assert.equal(await page.evaluate(() => db.tasks.find(task => task.title === 'Use a private copy').checks.length), 2);

  await open(0);
  const template = row('Library test handoff');
  await template.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await input('taskTitle').inputValue(), 'Review fictional handoff');
  await input('days').fill('8');
  await button('Save template').click();
  await synced(page);
  await button('New template').click();
  await input('title').fill('library test handoff');
  await button('Save template').click();
  await page.getByText('Choose a different template name.', { exact: true }).waitFor();
  assert.ok(await input('title').evaluate(el => document.activeElement === el));
  await page.keyboard.press('Escape');
  await screen.waitFor({ state: 'hidden' });

  await page.setViewportSize({ width: 1280, height: 850 });
  await open(2);
  await button('Read action').first().click();
  await screen.getByText('This action provides instructions for an SOP. It has no built-in runner.').waitFor();
  await page.keyboard.press('Escape');

  await open(3);
  await button('New skill').click();
  await button('Blank skill').click();
  await input('title').fill('Uppercase Skill');
  await input('summary').fill('Read fictional notes when reviewing a release.');
  await input('body').fill('Review the notes and cite the source.');
  await button('Save skill').click();
  await page.getByText(/^Use lowercase words separated by hyphens/).waitFor();
  assert.equal(await input('body').inputValue(), 'Review the notes and cite the source.');
  await input('title').fill('review-fictional-notes');
  await button('Save skill').click();
  await synced(page);
  await row('review-fictional-notes').waitFor();
  await button('New skill').click();
  await button('Blank skill').click();
  await input('title').fill('review-fictional-notes');
  await input('summary').fill('A duplicate.');
  await input('body').fill('Unsaved copy.');
  await button('Save skill').click();
  await page.getByText('Choose a different name.', { exact: true }).waitFor();
  assert.equal(await input('body').inputValue(), 'Unsaved copy.');
  await page.keyboard.press('Escape');
  await screen.waitFor({ state: 'hidden' });

  await open(4);
  for (const [name, allowed] of [['Fictional reference', true], ['fictional reference', false]]) {
    await button('New reference').click();
    await input('title').fill(name);
    await input('summary').fill('Routing notes for the fictional release.');
    await input('body').fill('Keep the notes as entered.');
    await button('Save reference').click();
    if (allowed) await synced(page);
    else {
      await page.getByText('Choose a different name.', { exact: true }).waitFor();
      assert.equal(await input('body').inputValue(), 'Keep the notes as entered.');
      await page.keyboard.press('Escape');
    }
    await screen.waitFor({ state: 'hidden' });
  }

  await open(5);
  await button('New workflow').click();
  await screen.getByLabel('Workflow name').fill('Library test workflow');
  await button('Save workflow').click();
  await row('Library test workflow').waitFor();
  await synced(page);
  await row('Library test workflow').getByRole('button', { name: 'Archive', exact: true }).click();
  await synced(page);
  await page.getByText('Archive (1)', { exact: true }).click();
  await row('Library test workflow').getByRole('button', { name: 'Open workflow' }).click();
  await screen.getByText('Changes in this preview stay in the tab. The saved edition stays as it was.').waitFor();
  assert.equal(await screen.locator('[data-schedules], [data-store]').count(), 0);
  await page.keyboard.press('Escape');
  const restore = row('Library test workflow').getByRole('button', { name: 'Restore', exact: true });
  if (!await restore.isVisible()) await page.getByText('Archive (1)', { exact: true }).click();
  await restore.click();
  await synced(page);
  await row('Library test workflow').getByRole('button', { name: 'Edit workflow' }).click();
  await button('Save new edition').waitFor();
  assert.deepEqual(denied, []);
});

test('Library roles and the owner-only Chat action use the saved board authority', async (t) => {
  assert.ok(process.env.VERITAS_TEST_NATIVE, 'Choose an absolute path to the native host.');
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const owner = await browser.newPage({ viewport: { width: 320, height: 820 }, colorScheme: 'light' });
  const participant = await browser.newPage({ viewport: { width: 390, height: 820 }, colorScheme: 'dark' });
  const outside = [];
  for (const page of [owner, participant]) {
    watchPage(t, page);
    await page.context().route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === server.url) return route.continue();
      outside.push(url.origin);
      return route.abort();
    });
  }
  await openBoard(owner, server.url, false);
  const participantCode = await owner.evaluate(async () => {
    const reference = {
      id: crypto.randomUUID(), name: 'Fictional launch brief', kind: 'Reference',
      body: 'Check reviewed release notes.', summary: 'Release scope', sops: [], references: [], examples: '', tests: '',
    };
    db.resources = [reference, {
      id: crypto.randomUUID(), name: 'check-fictional-launch', kind: 'Skill',
      body: 'Read the launch brief.', summary: 'Launch checklist', sops: [], references: [reference.id], examples: '', tests: '',
    }];
    db.actions = [...toolsCatalog(), {
      name: 'Phone checklist', usage: 'Check open items.', effect: 'Read only',
      approval: 'Ask before each use', runner: 'checklist.open',
      inputs: 'Pasted checklist', output: 'Open items', limits: 'Read pasted text only', failure: 'Stop and ask',
    }];
    db.workflows = [{ id: crypto.randomUUID(), archived: false, editions: [{
      name: 'Fictional workflow', edition: 1, trigger: 'manual',
      steps: [{ kind: 'result', field: 'title', label: 'Outcome' }],
    }] }];
    db.tasks.push({
      id: 1, title: 'Fictional launch task', desc: 'Private task notes are not worker inputs.',
      p: 0, s: 0, owner: 0, reviewer: -1, type: 0, bin: '', checks: [], events: [], date: '', minutes: 0, output: '',
    });
    commit();
    return (await api('invite', { label: 'Eli Park', workspace: session.workspace })).code;
  });
  await synced(owner);
  await joinAsEli(participant, server.url, participantCode);
  const entered = await participant.evaluate(() => db.accounts[me].id);

  const stale = await participant.evaluate(() => api('state'));
  await owner.evaluate(() => go('library', 5));
  await owner.getByRole('button', { name: 'Edit workflow', exact: true }).click();
  await owner.getByLabel('Workflow name').fill('Fictional workflow revised');
  await owner.getByRole('button', { name: 'Save new edition', exact: true }).click();
  await synced(owner);
  const conflict = await participant.evaluate(async stale => {
    const data = { ...stale.shared, ...stale.prefs };
    const editions = data.workflows[0].editions;
    editions.push({ ...editions[0], name: 'Stale competing edition', edition: 2 });
    try {
      await api('save', { workspace: stale.workspace, revision: stale.revision, version: stale.version,
        name: stale.accounts[stale.slot].name, mutation: crypto.randomUUID(), data });
      return 200;
    } catch (error) { return error.status; }
  }, stale);
  assert.equal(conflict, 409);
  assert.deepEqual(await owner.evaluate(async () => (await api('state')).shared.workflows[0].editions.map(row => row.name)),
    ['Fictional workflow', 'Fictional workflow revised']);

  const actionControl = page => page.getByRole('button', { name: 'Run Library action', exact: true });
  const ownerGrant = await owner.evaluate(async () => {
    const call = (command, values) => api('connections/owner', { workspace: session.workspace, version: 1, command, ...values });
    const { grantId } = await call('addWorker', { worker: 'Open items', project: 0, label: db.projects[0], libraryAction: db.actions.length - 1 });
    await call('resume', { grantId });
    return grantId;
  });

  const tabs = [
    ['Tasks', 'New template', 'Read template'],
    ['SOPs', 'New SOP', 'Read SOP'],
    ['Actions', 'Add action', 'Read action'],
    ['Skills', 'New skill', 'Read skill'],
    ['References', 'New reference', 'Read reference'],
    ['Workflows', 'New workflow', 'Open workflow'],
  ];
  let prior = 'member';
  for (const role of ['member', 'admin', 'reviewer', 'viewer']) {
    await participant.evaluate(() => { closeChat(); go('library'); });
    if (role !== prior) {
      await owner.evaluate(({ id, role, previous }) => api('role', { workspace: session.workspace, id, role, previous }), {
        id: entered, role, previous: prior,
      });
    }
    prior = role;
    await participant.waitForFunction(role => db.accounts[me].role === role, role);
    const editable = role === 'member' || role === 'admin';
    for (const [tab, create, read] of tabs) {
      const button = name => participant.getByRole('button', { name, exact: true });
      await button(tab).click();
      assert.equal(await button(create).count(), +editable, `${role} on ${tab}`);
      if (editable && tab !== 'Workflows') continue;
      const opener = button(editable ? 'Edit workflow' : read).first();
      await opener.press('Enter');
      const screen = participant.locator('.screen');
      await screen.waitFor();
      if (!editable) {
        assert.equal(await screen.getByRole('button', { name: /^(Use template|Start SOP|Save|Restore|Edit)/ }).count(), 0, `${role} on ${tab}`);
        assert.equal(await screen.locator('[data-store], [data-schedules]').count(), 0);
      }
      await participant.keyboard.press('Escape');
      await screen.waitFor({ state: 'hidden' });
    }
    await participant.evaluate(() => { openTask(1); openChat(); });
    await participant.getByRole('region', { name: 'Ask AI', exact: true }).waitFor();
    assert.equal(await actionControl(participant).count(), 0, role);
    const denied = await participant.evaluate(async ({ edit, grantId }) => {
      const attempt = async (path, body) => {
        try { await api(path, body); return 200; }
        catch (error) { return error.status; }
      };
      const state = await api('state');
      const workspace = state.workspace;
      const connection = await attempt('connections/owner', { workspace, version: 1, command: 'requests', grantId });
      if (edit) return [connection];
      const data = { ...state.shared, ...state.prefs };
      data.resources[0].summary = 'Denied role update';
      const save = await attempt('save', { workspace, revision: state.revision, version: state.version,
        name: state.accounts[state.slot].name, mutation: crypto.randomUUID(), data });
      return [connection, save];
    }, { edit: editable, grantId: ownerGrant });
    assert.deepEqual(denied, editable ? [403] : [403, 403], role);
  }

  const outbound = [];
  owner.on('request', request => {
    if (request.method() !== 'POST' || !request.url().endsWith('/api/connections/owner')) return;
    const body = request.postDataJSON();
    if (['previewWorker', 'runWorker'].includes(body.command)) outbound.push(body);
  });
  await owner.evaluate(() => { openTask(1); openChat(); });
  for (const width of [320, 390]) {
    await owner.setViewportSize({ width, height: 820 });
    await actionControl(owner).press('Enter');
    const pick = owner.getByRole('button', { name: 'Phone checklist · Open items', exact: true });
    await pick.waitFor();
    assert.ok(await pick.evaluate(el => document.activeElement === el));
    await owner.keyboard.press('Enter');
    const checklist = owner.getByLabel('Checklist', { exact: true });
    await checklist.waitFor();
    assert.ok(await checklist.evaluate(el => document.activeElement === el));
    const panel = owner.locator('.screen');
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 2 && document.documentElement.scrollWidth <= innerWidth + 2));
    await checklist.fill('- [ ] Check approved fictional notes');
    await owner.getByRole('button', { name: 'Preview checklist', exact: true }).press('Enter');
    const run = owner.getByRole('button', { name: 'Run checklist', exact: true });
    await run.waitFor();
    assert.ok(await run.evaluate(el => document.activeElement === el));
    await owner.keyboard.press('Tab');
    await owner.keyboard.press('Enter');
    assert.ok(await checklist.evaluate(el => document.activeElement === el));
    await owner.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    if (width === 320) await owner.getByRole('button', { name: /^Resume chat/ }).press('Enter');
  }
  assert.deepEqual(outbound.map(body => body.command), ['previewWorker', 'previewWorker']);
  assert.ok(outbound.every(body => body.grantId === ownerGrant && body.input.text === '- [ ] Check approved fictional notes'));
  assert.deepEqual(outside, []);
});
