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
