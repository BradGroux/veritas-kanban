import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserFor } from './browser-fixture.js';
import { start, signup, synced } from './support.js';

test('Library archive and recovery preserve each item and its required links', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await signup(page, server.url);
  const ids = await page.evaluate(() => {
    const [skill, reference, workflow] = Array.from({ length: 3 }, () => crypto.randomUUID());
    db.resources = [
      { id: skill, kind: 'Skill', name: 'review-release', body: 'Check the release.', summary: 'Release check', examples: '', tests: '', sops: [], references: [reference] },
      { id: reference, kind: 'Reference', name: 'Release checklist', body: 'Review launch.', summary: 'Release checklist', examples: '', tests: '', sops: [], references: [] },
    ];
    db.workflows = [{ id: workflow, archived: false, editions: [{
      name: 'Review launch', edition: 1, trigger: 'manual', steps: [{ kind: 'result', label: 'Ready', field: 'title' }],
    }] }];
    commit();
    return { skill, reference, workflow };
  });
  await synced(page);
  const searchFixtures = await page.evaluate(() => {
    const kinds = ['Task template', 'SOP', 'Action', 'Skill', 'Reference', 'Workflow'];
    return kinds.map(kind => {
      const item = libraryEntries().find(row => row.kind === kind);
      return { name: item.name, kind, action: item.action, key: item.key ?? item.action };
    });
  });
  for (const item of searchFixtures) {
    assert.ok(await page.evaluate(item => commandResults(item.name)
      .some(row => row.group === 'Library' && row.detail === item.kind && row.action === item.action), item));
    assert.ok(await page.evaluate(item => {
      toggleFavorite(item.key);
      const shown = libraryFavorites().includes(item.action);
      toggleFavorite(item.key);
      return shown;
    }, item));
  }

  async function open(tab) { await page.evaluate(index => go('library', index), tab); }
  async function operate(action) { await page.locator('[data-a="' + action + '"]').first().click(); }
  async function confirm() { await page.locator('.screen button.primary').click(); await synced(page); }
  async function openArchive() { await page.getByText('Archive (1)', { exact: true }).click(); }

  // Template accepts a single restore, preserving the original content.
  await open(0);
  const template = await page.evaluate(() => JSON.stringify(db.templates[0]));
  await operate('archiveTemplate:0');
  await synced(page);
  await page.evaluate(() => {
    db.templates.push(structuredClone(db.templateArchive[0]));
    commit();
  });
  await synced(page);
  await openArchive();
  const restore = page.getByRole('button', { name: 'Restore', exact: true });
  await restore.click();
  await page.getByText('An active item already uses this name. Rename it first.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => db.templateArchive.length), 1);
  await page.evaluate(() => {
    db.templates.at(-1)[0] += ' (renamed)';
    commit();
  });
  await synced(page);
  await openArchive();
  await restore.click();
  await synced(page);
  assert.equal(await page.evaluate(() => JSON.stringify(db.templates.at(-1))), template);
  await page.evaluate(() => action('restoreLibrary:99'));
  await page.getByText('Archived template unavailable.', { exact: true }).waitFor();

  // SOP retirement and restore are separate editions.
  await open(1);
  await page.evaluate(() => action('retireSop:0'));
  await confirm();
  assert.equal(await page.evaluate(() => procedures()[0].retired), true);
  await page.evaluate(() => action('retireSop:0'));
  await confirm();
  assert.equal(await page.evaluate(() => procedures()[0].retired), false);

  await open(2);
  await operate('removeAction:0');
  await confirm();
  await openArchive();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await synced(page);
  assert.ok(!(await page.evaluate(() => db.removedActions.includes(0))));

  // Restoring a reference also restores the saved incoming skill link.
  await open(4);
  await operate('removeReference:' + ids.reference);
  await confirm();
  assert.deepEqual(await page.evaluate(id => db.resources.find(item => item.id === id).references, ids.skill), []);
  await openArchive();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await synced(page);
  assert.deepEqual(await page.evaluate(id => db.resources.find(item => item.id === id).references, ids.skill), [ids.reference]);

  await open(3);
  await operate('removeSkill:' + ids.skill);
  await confirm();
  await openArchive();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await synced(page);
  assert.equal(await page.evaluate(id => db.resources.find(item => item.id === id).name, ids.skill), 'review-release');

  const tabs = { Skill: 3, Reference: 4 };
  const resourceIds = { Skill: ids.skill, Reference: ids.reference };
  const readLinks = () => page.evaluate(id => db.resources.find(item => item.id === id).references, ids.skill);
  for (const archiveOrder of [['Skill', 'Reference'], ['Reference', 'Skill']]) {
    for (const restoreOrder of [['Skill', 'Reference'], ['Reference', 'Skill']]) {
      for (const kind of archiveOrder) {
        await open(tabs[kind]);
        await operate('remove' + kind + ':' + resourceIds[kind]);
        await confirm();
      }
      for (const kind of restoreOrder) {
        await open(tabs[kind]);
        await openArchive();
        await page.getByRole('button', { name: 'Restore', exact: true }).click();
        await synced(page);
      }
      assert.deepEqual(await readLinks(), [ids.reference], archiveOrder.join(',') + ' → ' + restoreOrder.join(','));
    }
  }

  await open(5);
  await operate('toggleLibraryWorkflow:' + ids.workflow);
  await synced(page);
  await openArchive();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await synced(page);
  assert.equal(await page.evaluate(id => db.workflows.find(item => item.id === id).archived, ids.workflow), false);
});

test('Library brief, unavailable template destination and duplicate Action recover in context', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await signup(page, server.url);
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  await click('Library');
  await click('Prepare a brief');
  await page.getByText('Create a task first.', { exact: true }).waitFor();
  await page.evaluate(() => action('close'));

  await click('My project');
  await click('New task');
  await page.locator('.screen [name=title]').fill('Review launch');
  await click('Create task');
  await synced(page);
  await click('Library');
  await click('Prepare a brief');
  await page.getByRole('button', { name: /^Review launch · VK-/ }).click();
  await page.locator('.screen [name=audience]').waitFor();
  assert.equal(await page.evaluate(() => db.tasks.length), 1);
  await page.evaluate(() => {
    action('close');
    action('close');
    db.projects.push('Archived launch');
    const archived = db.projects.length - 1;
    db.archived = [...(db.archived ?? []), archived];
    db.templates.push(['Launch checklist', 'Check the launch.', {
      taskTitle: 'Run the checklist', projectId: archived, kind: 0,
      assignee: -1, reviewBy: -1, description: '', days: '',
    }]);
    commit();
  });
  await synced(page);
  const row = page.locator('.library-row').filter({ hasText: 'Launch checklist' });
  await row.getByRole('button', { name: 'Use template' }).click();
  await page.getByText('The template project is unavailable. Choose another project.', { exact: true }).waitFor();
  const project = page.locator('.screen [name=projectId]');
  assert.equal(await project.inputValue(), '');
  assert.equal(await project.evaluate(field => document.activeElement === field), true);
  await project.selectOption({ label: 'My project' });
  await click('Create task');
  await synced(page);
  assert.equal(await page.evaluate(() => db.tasks.length), 2);

  await click('Library');
  await click('Actions');
  await click('Add action');
  const form = page.locator('.screen form');
  await form.getByRole('textbox', { name: 'Action name' }).fill('Project records');
  await form.locator('[name=text]').fill('Read the permitted launch.');
  await form.getByRole('button', { name: 'Add action', exact: true }).click();
  await page.getByText('Choose a different action name.', { exact: true }).waitFor();
  assert.equal(await form.locator('[name=text]').inputValue(), 'Read the permitted launch.');
  await form.getByRole('textbox', { name: 'Action name' }).fill('Check launch status');
  await form.getByRole('button', { name: 'Add action', exact: true }).click();
  await page.getByRole('heading', { name: 'Check launch status', exact: true }).waitFor();
});
