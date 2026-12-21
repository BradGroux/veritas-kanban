import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { launch, start, signup, synced } from './support.js';
import {
  guidance,
  starters,
  starterDraft,
  referenceStatus,
  starterWarning,
  checkedOn,
  sourceRevision,
} from '../public/catalog.js';
import { playbookError } from '../public/playbooks.js';

test('Every published SOP has a catalog entry and each starter has its own version', async () => {
  const files = (await readdir('../docs')).filter((file) => /^SOP-.*\.md$/.test(file)).sort();
  assert.deepEqual(guidance.map((r) => r.file).sort(), files);
  const then = new Date(checkedOn);
  for (const r of guidance) {
    assert.ok(r.owner && r.days > 0 && (!r.starter || starters.some((s) => s.id === r.starter)));
    assert.equal(referenceStatus(r, then), '');
    assert.equal(referenceStatus(r, then, null), 'Missing reference');
    assert.equal(referenceStatus(r, then, 'different'), 'Reference changed');
    assert.equal(referenceStatus(r, new Date(+then + r.days * 86400000)), 'Review due');
  }
  for (const s of starters) {
    const copy = starterDraft(s, [s.type]);
    assert.ok(copy.roles && copy.success && copy.inputs && copy.proof && copy.references);
    assert.equal(starterWarning(copy, then), '');
    assert.match(starterWarning({ ...copy, references: '' }, then), /Review/);
    assert.match(starterWarning({ ...copy, starterVersion: 0 }, then), /version changed/);
    const customized = { ...copy, starterVersion: 1, steps: ['Local check'] };
    assert.match(starterWarning(customized, then), /version changed/);
    assert.deepEqual(customized.steps, ['Local check']);
    const published = {
      ...copy,
      version: 1,
      author: 'owner',
      history: [],
      allowed: [],
    };
    const old = {
      sops: [published],
      tasks: [{ id: 1, procedure: { ...copy, version: 1 } }],
    };
    const updated = structuredClone(old);
    updated.sops[0] = {
      ...published,
      version: 2,
      history: [{ ...published }],
      steps: ['Changed'],
    };
    delete updated.sops[0].history[0].history;
    assert.equal(playbookError(null, { sops: [published], tasks: [] }, 'owner'), undefined);
    assert.equal(playbookError(old, updated, 'owner'), undefined);
    updated.tasks[0].procedure.steps = ['Changed'];
    assert.match(playbookError(old, updated, 'owner'), /fixed/);
    copy.steps.length = 0;
    assert.ok(s.steps.length);
  }
});

for (const personal of [true, false])
  test(
    'Search sources, inspect a starter and save without launch on ' +
      (personal ? 'phone' : 'desktop'),
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: personal ? 320 : 1280, height: 900 },
        colorScheme: personal ? 'dark' : 'light',
      });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (req) => {
        if (/\/api\/agent|github.com/.test(req.url())) errors.push(req.url());
      });
      t.after(() => assert.deepEqual(errors, []));
      if (personal) {
        await page.goto(server.url + '/?personal');
        await page.waitForSelector('header');
        await synced(page);
      } else await signup(page, server.url);
      const press = (a) =>
        page
          .locator('[data-a="' + a + '"]:visible')
          .first()
          .press('Enter');
      await page.evaluate(() => go('library', 1));
      await press('newSop');
      await press('catalog');
      const search = page.getByRole('searchbox');
      assert.deepEqual(
        await page
          .locator('.sop-catalog a')
          .evaluateAll((links) => links.map((a) => a.href).sort()),
        guidance
          .map(
            (row) =>
              'https://github.com/BradGroux/veritas-kanban/blob/' +
              sourceRevision +
              '/docs/' +
              row.file
          )
          .sort()
      );
      assert.ok(await search.evaluate((el) => el === document.activeElement));
      await search.fill('security');
      await page.getByText('Agent policy checks').waitFor();
      await search.fill('no-such-entry');
      await page.getByText(/No matches. Try/).waitFor();
      await search.fill('');
      await page.locator('.sop-catalog summary').first().press('Enter');
      await page.getByText('Developer view').first().press('Enter');
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false
      );
      await page.getByText('Developer view').first().press('Enter');
      await page.evaluate(await readFile('node_modules/axe-core/axe.min.js', 'utf8'));
      assert.deepEqual(
        await page.evaluate(async () =>
          (
            await axe.run(document, {
              runOnly: {
                type: 'tag',
                values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
              },
            })
          ).violations.map((v) => v.id)
        ),
        []
      );
      if (process.env.CATALOG_DIR) {
        await mkdir(process.env.CATALOG_DIR, { recursive: true });
        await page.screenshot({
          path: process.env.CATALOG_DIR + '/' + (personal ? 'phone' : 'desktop') + '.png',
        });
      }
      await press('starter:0');
      await page.click('.screen [value=draft]');
      await synced(page);
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
      await press('resumeSop:0');
      await page.click('.screen button.primary');
      await synced(page);
      for (const i of [1, 2]) {
        await press('newSop');
        await press('catalog');
        await press('starter:' + i);
        await page.click('.screen button.primary');
        await synced(page);
      }
      assert.deepEqual(
        await page.evaluate(() => db.sops.slice(-3).map((s) => s.starterId)),
        starters.map((s) => s.id)
      );
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
      await press('startSop:3');
      await page.click('.screen button.primary');
      await synced(page);
      await page.evaluate(() => go('library', 1));
      await press('sop:3');
      await page.fill('.screen [name=text]:visible', 'Replacement step');
      await page.click('.screen button.primary');
      await page.click('dialog.sop-save [value=publish]');
      await synced(page);
      await page.reload();
      await page.waitForSelector('header');
      assert.deepEqual(await page.evaluate(() => db.tasks[0].procedure.steps), starters[0].steps);
      assert.equal(await page.evaluate(() => db.sops[3].version), 2);
    }
  );
