import { start, launch } from './support.js';
import { starters } from '../public/pilot-skills.js';
import test from 'node:test';
import assert from 'node:assert/strict';
test('all eleven draft skills open from the keyboard without creating Library entries', async (t) => {
  const host = await start();
  t.after(() => host.close());
  const b = await launch();
  t.after(() => b.close());
  assert.equal(starters.length, 11);
  for (const colorScheme of ['dark', 'light']) {
    const p = await b.newPage({ colorScheme, viewport: { width: 320, height: 800 } });
    p.setDefaultTimeout(3000);
    await p.goto(host.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate(() => go('library', 3));
    for (const s of starters) {
      await p.locator('[aria-controls=skill-options]').press('Enter');
      await p.getByLabel('Skill example').selectOption(s.code);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await p.getByText('Start with an example').press('Enter');
      assert.equal(await p.inputValue('.screen [name=title]'), s.name);
      assert.equal((await p.inputValue('.screen [name=tests]')).split('\n').length, 4);
      const file = await p.evaluate((s) => skillFile(s), s);
      assert.ok(
        file.includes(s.examples) && file.includes(s.tests) && file.includes('missing references')
      );
      await p.locator('.screen [data-a=close]').first().click();
    }
    assert.equal(await p.evaluate(() => db.resources?.length ?? 0), 0);
    await p.close();
  }
});

import { pilots } from '../public/pilot-procedures.js';
import { choices, starterDraft, starterWarning } from '../public/catalog.js';
test('five pilot procedures use editable copies, include every skill and open without running work', async (t) => {
  const host = await start();
  t.after(() => host.close());
  const b = await launch();
  t.after(() => b.close());
  const p = await b.newPage({ viewport: { width: 390, height: 850 } });
  p.setDefaultTimeout(3000);
  await p.goto(host.url + '/?personal');
  await p.waitForSelector('header');
  await p.evaluate(() => go('library', 1));
  assert.equal(pilots.length, 5);
  const skills = new Set();
  for (const item of pilots) {
    const draft = starterDraft(item, ['Planning']);
    assert.equal(starterWarning(draft), '');
    assert.match(starterWarning({ ...draft, references: '' }), /Review/);
    draft.references.split('\n').forEach((s) => skills.add(s));
    await p.evaluate(() => openCatalog());
    await p.locator('[data-a="starter:' + choices.indexOf(item) + '"]').press('Enter');
    const form = p.locator('.screen form').last();
    assert.equal(await form.evaluate((f) => f.starterSource.name), item.name);
    assert.equal(await form.locator('[name=references]').inputValue(), item.references);
    await form.locator('[value=draft]').click();
    await p.waitForFunction(
      (id) => db.procedureDrafts?.some((d) => d.starterId === id) && !saving && !queued,
      item.id
    );
  }
  assert.deepEqual(skills, new Set(starters.map((s) => s.name + ' · Draft 1')));
  assert.equal(await p.evaluate(() => db.tasks.length), 0);
});
