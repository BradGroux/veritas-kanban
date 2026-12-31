import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserFor } from './browser-fixture.js';
import { start } from './support.js';

test('Every Library editor opens and fits at narrow and desktop widths in both themes', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('header');
  const ids = await page.evaluate(() => {
    const [skill, reference, workflow] = Array.from({ length: 3 }, () => crypto.randomUUID());
    db.resources = [
      { id: skill, kind: 'Skill', name: 'check-rollout', body: 'Read the rollout brief.', summary: 'Check the release.', references: [], sops: [] },
      { id: reference, kind: 'Reference', name: 'Rollout brief', body: 'Use the release checklist.', summary: 'Release instructions.', references: [], sops: [] },
    ];
    db.workflows = [{ id: workflow, archived: false, editions: [{ name: 'Rollout workflow',
      edition: 1, trigger: 'manual', steps: [{ kind: 'result', label: 'Ready', field: 'title' }] }] }];
    return { skill, reference, workflow };
  });
  const editors = [
    [0, 'template', 'New template'], [0, 'template:0', 'Edit template'],
    [1, 'sop', 'New SOP'], [1, 'sop:0', 'Edit SOP'],
    [2, 'addAction', 'Add action'], [2, 'addAction:0', 'Edit action'],
    [3, 'editSkill', 'New skill'], [3, 'editSkill:' + ids.skill, 'Edit skill'],
    [4, 'editReference', 'New reference'], [4, 'editReference:' + ids.reference, 'Edit reference'],
    [5, 'openLibraryWorkflow:library', 'New workflow'],
    [5, 'openLibraryWorkflow:library:' + ids.workflow, 'Rollout workflow'],
  ];
  for (const dark of [false, true]) {
    await page.evaluate(dark => { db.dark = dark; db.systemTheme = false; render(); }, dark);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      for (const [tab, command, heading] of editors) {
        await page.evaluate(({ tab, command }) => { go('library', tab); action(command); }, { tab, command });
        await page.getByRole('heading', { name: heading, exact: true }).waitFor();
        const layout = await page.locator('.screen').evaluate(panel => ({
          available: panel.clientWidth, content: panel.scrollWidth, fields: panel.querySelectorAll('input,textarea,select').length,
        }));
        assert.ok(layout.fields > 0 && layout.content <= layout.available + 2,
          heading + ' · ' + width + ' px · ' + (dark ? 'dark' : 'light') + ' · ' + JSON.stringify(layout));
        const panel = page.locator('.screen');
        await page.keyboard.press('Tab');
        assert.ok(await panel.evaluate(el => el.contains(document.activeElement)),
          heading + ' should keep keyboard focus in the editor');
        await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'hidden' });
      }
    }
  }
});
