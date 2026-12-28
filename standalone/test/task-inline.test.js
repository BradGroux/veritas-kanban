import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { start, launch, signup, synced } from './support.js';

for (const personal of [true, false])
  for (const dark of [false, true]) {
    const theme = dark ? 'dark' : 'light';
    test(`Task edits stay in place · ${personal ? 'personal' : 'shared'} · ${theme}`, async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ reducedMotion: 'reduce' });
      page.setDefaultTimeout(4500);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      if (personal) {
        await page.goto(server.url + '/?personal');
        await page.waitForSelector('header');
      } else await signup(page, server.url);
      const click = (key) => page.locator(`[data-a="${key}"]:visible`).first().click();
      if (dark !== (await page.evaluate(() => !!db.dark))) await click('theme');
      await page.click('header [data-a=new]');
      await page.fill('.screen [name=title]', 'Launch');
      await page.click('.screen .primary');
      await synced(page);
      const dir = process.env.VK_INLINE_DIR;
      if (dir) await mkdir(dir, { recursive: true });
      const form = page.locator('article .task-editor form');
      const read = () => page.evaluate(() => JSON.parse(JSON.stringify(task())));
      async function edit(key, value, multi = false) {
        const before = await read();
        if (key === 'edit') await page.locator('button.edit[data-a=edit]').press('F2');
        else await click(key);
        await form.waitFor();
        const field = form.locator(multi ? 'textarea' : 'input');
        assert.equal(await field.evaluate((el) => el === document.activeElement), true);
        await page.keyboard.press('Escape');
        assert.equal(await form.count(), 0);
        assert.equal(await page.evaluate(() => document.activeElement.dataset.a), key);
        await click(key);
        await field.fill('Discard me');
        await form.getByText('Cancel').click();
        assert.deepEqual(await read(), before);
        await click(key);
        if (!multi) {
          await field.fill('  ');
          await field.press('Enter');
          assert.equal(await form.count(), 1);
        }
        await field.fill(value);
        await page.waitForFunction(
          label => draftShelf.records()[0]?.label === label,
          await form.getAttribute("aria-label"),
        );
        assert.equal(
          await page.evaluate(() => draftShelf.records()[0]?.label),
          await form.getAttribute('aria-label')
        );
        await page.reload();
        await field.waitFor();
        assert.equal(await field.inputValue(), value);
        assert.deepEqual(await read(), before);
        assert.equal(await page.locator('.screen').count(), 0);
        for (const width of [320, 390, 694, 1180]) {
          await page.setViewportSize({ width, height: 840 });
          await form.scrollIntoViewIfNeeded();
          assert.equal(
            await form.evaluate((el) => {
              const box = el.getBoundingClientRect();
              return (
                box.left >= 0 &&
                box.right <= innerWidth &&
                el.scrollWidth <= el.clientWidth + 1 &&
                [...el.querySelectorAll('button')].every((b) => b.offsetWidth < el.clientWidth)
              );
            }),
            true,
            key + ' at ' + width
          );
          if (dir && personal)
            await page.screenshot({
              path: dir + '/' + key.replace(':', '-') + '-' + theme + width + '.png',
            });
        }
        if (multi) await form.locator('.primary').click();
        else await field.press('Enter');
        await synced(page);
        assert.equal(await form.count(), 0);
      }
      await edit('edit', 'Launch pricing');
      assert.equal((await read()).title, 'Launch pricing');
      await edit('edit:description', 'Compare both plans.\nCheck the annual price.', true);
      assert.equal((await read()).title, 'Launch pricing');
      assert.equal((await read()).desc, 'Compare both plans.\nCheck the annual price.');
      assert.doesNotMatch(await page.innerText('article'), /0 of 0/);
      await edit('step', 'Confirm price');
      assert.match(await page.innerText('article'), /0 of 1/);
      assert.equal((await read()).checks[0][0], 'Confirm price');
      await edit('editCheck:0', 'Confirm annual price');
      assert.equal((await read()).checks[0][0], 'Confirm annual price');
      await click('section:Results');
      await edit('requirement', 'Pricing sheet');
      assert.equal((await read()).requirements[0].title, 'Pricing sheet');
      await click('taskSections');
      await click('section:Handoff');
      await edit('handoff', 'Ask Sales for the final price.', true);
      assert.equal((await read()).handoff, 'Ask Sales for the final price.');
      assert.deepEqual(errors, []);
    });
  }
