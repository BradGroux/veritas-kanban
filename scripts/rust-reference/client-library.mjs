import assert from 'node:assert/strict';

export async function captureLibrary(page, settle, referenceTitle) {
  const open = tab => page.evaluate(index => go('library', index), tab);
  const button = name => page.getByRole('button', { name, exact: true }).first();
  const tabs = ['Tasks', 'SOPs', 'Actions', 'Skills', 'References', 'Workflows'];
  const library = [];
  for (const [index, title] of tabs.entries()) {
    await open(index);
    const tab = page.getByRole('button', { name: title, exact: true });
    await tab.waitFor();
    library.push(await tab.innerText());
  }
  await open(3);
  const newSkill = button('New skill');
  await newSkill.press('Enter');
  await page.keyboard.press('Escape');
  const keyboardFocus = await newSkill.evaluate(element => element === document.activeElement);
  await newSkill.press('Enter');
  await page.locator('[data-a="editSkill:example"]').click();
  const editorFits = await page.locator('.screen').evaluate(panel => panel.scrollWidth <= panel.clientWidth + 2);
  await page.getByLabel(referenceTitle, { exact: true }).check();
  await page.locator('.screen button.primary').click();
  await settle(page);
  const links = () => page.evaluate(() => {
    const skill = db.resources.find(item => item.kind === 'Skill');
    return skill.references.map(id => db.resources.find(item => item.id === id)?.name ?? null);
  });
  const linked = await links();
  assert.deepEqual(linked, [referenceTitle]);
  await open(4);
  await button('Remove').click();
  await page.locator('.screen button.primary').click();
  await settle(page);
  const archived = await links();
  assert.deepEqual(archived, []);
  await page.getByText('Archive (1)', { exact: true }).click();
  await button('Restore').click();
  await settle(page);
  const restored = await links();
  assert.deepEqual(restored, linked);
  const skills = [
    { status: 'library-opened', tabs: library },
    { status: 'skill-editor-opened', keyboardFocus, editorFits },
    { status: 'saved-skill-link', names: linked },
    { status: 'archived-reference', names: archived },
    { status: 'restored-reference', names: restored },
  ];

  const workflowName = page.getByLabel('Workflow name', { exact: true });
  await open(5);
  await button('New workflow').click();
  await workflowName.fill('Offline workflow');
  await button('Save workflow').click();
  await settle(page);
  await button('Edit workflow').click();
  await workflowName.fill('Offline workflow revised');
  await button('Save new edition').click();
  await settle(page);
  const editions = await page.evaluate(() => db.workflows[0].editions.map(
    ({ name, edition, trigger }) => ({ name, edition, trigger }),
  ));
  await button('Edit workflow').click();
  await page.getByText('Previous editions', { exact: true }).press('Enter');
  await button('Edition 1').click();
  await page.getByRole('heading', { name: 'Offline workflow · Edition 1', exact: true }).waitFor();
  const current = await workflowName.inputValue();
  return {
    skills,
    workflows: [
      { status: 'saved-offline-editions', editions },
      { status: 'reopened-original-edition', name: current,
        saveControls: await page.locator('[data-store], [data-schedules]').count() },
    ],
  };
}
