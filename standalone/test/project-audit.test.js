import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Recovery after editing projects and losing access ' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const page = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    page.setDefaultTimeout(4500);
    await page.goto(s.url + '/?personal');
    await page.waitForSelector('header');
    await synced(page);
    await page.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    await page.evaluate(() => {
      go('project');
      projectForm(false);
    });
    await page.evaluate(() => document.querySelector('#project-name').setCustomValidity('Missing'));
    await page.fill('#project-name', 'Review beta');
    assert.equal(
      await page.evaluate(() => document.querySelector('#project-name').validationMessage),
      ''
    );
    await page.click('.project-trigger');
    await page.locator('.project-tones button').last().click();
    await page.keyboard.press('Escape');
    await page.waitForSelector('.project-appearance', { state: 'hidden' });
    await page.fill('.screen input[name=start]', '2027-02-01');
    const choice = await page.getAttribute('.project-trigger', 'aria-description');
    await page.reload();
    await page.waitForSelector('#project-name');
    assert.equal(await page.getAttribute('.project-trigger', 'aria-description'), choice);
    assert.equal(await page.getAttribute('.screen input[name=end]', 'min'), '2027-02-01');
    await page.evaluate(() => showProjects());
    await page.click('.project-picker .import-start');
    await page.getByText('Finish or cancel your current edit first.').waitFor();
    await page.keyboard.press('Escape');
    await page.waitForSelector('.project-picker', { state: 'hidden' });
    await page.click('.screen button.primary');
    await synced(page);
    assert.equal(await page.evaluate(() => db.projects.at(-1)), 'Review beta');
    const result = await page.evaluate(async (d) => {
      go('settings');
      refreshAppearance();
      const out = [
        Array.from(document.querySelectorAll('#highlights button')).every(
          (b, i) => b.style.getPropertyValue('--tone') === highlights[i][d ? 2 : 1]
        ),
        document.querySelectorAll('#highlights button').length,
      ];
      const old = toast,
        apiOrig = api,
        write = Storage.prototype.setItem;
      try {
        toast = (msg) => out.push(msg);
        saveAction(999, false, {});
        openResource('readReference', 'missing');
        saveResource('editSkill', 'missing', null, {});
        Storage.prototype.setItem = () => {
          throw Error('unavailable');
        };
        toggleFavorite('item');
        Storage.prototype.setItem = write;
        const orig = localStorage.getItem('bad');
        failed = true;
        try {
          await shiftSummary(0, Date.now());
        } catch (e) {
          out.push(e.message);
        } finally {
          failed = false;
        }
        let counter = 0;
        api = async (k, x) => {
          const data = await apiOrig(k, x);
          if (k === 'state' && ++counter > 1) data.revision++;
          return data;
        };
        try {
          await shiftSummary(0, Date.now());
        } catch (e) {
          out.push(e.message);
        }
        api = async () => {
          throw Error('offline');
        };
        const act = document.createElement('vk-activity');
        document.body.append(act);
        await act.open(act);
        act.remove();
        const report = document.createElement('vk-trends');
        document.body.append(report);
        await report.load();
        out.push(report.status.textContent);
        const date = report.querySelector('.report-controls input[type=date]');
        date.value = '';
        date.dispatchEvent(new Event('change', { bubbles: true }));
        out.push(report.status.textContent);
        report.remove();
      } finally {
        toast = old;
        api = apiOrig;
        Storage.prototype.setItem = write;
      }
      return out;
    }, dark);
    assert.deepEqual(result.slice(0, 9), [
      true,
      6,
      'Action unavailable.',
      'This item is unavailable.',
      'Item unavailable.',
      'Browser storage unavailable.',
      'Save your changes before preparing a handoff.',
      'Work changed. Refresh the handoff.',
      'Couldn’t verify access. Try again.',
    ]);
    assert.match(result[9], /Couldn’t load/);
    assert.match(result[10], /date/i);
  });
