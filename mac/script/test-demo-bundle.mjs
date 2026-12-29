// Run from mac after installing mac and standalone dependencies.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
const { chromium } = createRequire(resolve('../standalone/package.json'))('playwright');
test('The offline Mac bundle exports presentations and keyboard-created demo plans', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'veritas-offline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'app.html');
  execFileSync(process.execPath, ['script/assemble.mjs', file], {
    env: { ...process.env, ESBUILD: process.env.ESBUILD || resolve('node_modules/.bin/esbuild') },
  });
  const body = await readFile(file);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({ colorScheme, offline: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.route('**/*', (route) => route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html', body }) : route.abort());
    await page.goto('https://personal.veritas.invalid/?personal');
    // Verify the presentation library uses browser APIs inside the offline bundle.
    const magic = await page.evaluate(async () => {
      const { buildSlides } = await window.vkModules['./report-slides.js']();
      const file = await buildSlides(
        { groups: Array.from({ length: 4 }, () => ({ items: [] })), open: 1,
          asOf: '2026-12-28', first: '2026-12-01', last: '2026-12-28' },
        'Leadership',
        [{ id: 0, title: 'Launch', text: 'Review schedule' },
          { id: 1, title: 'Progress', text: 'Done' }]
      );
      return file.slice(0, 2).text();
    });
    assert.equal(magic, 'PK');
    await page.locator('header [data-a=new]').press('Enter');
    await page.fill('.screen [name=title]', 'Review launch');
    await page.locator('.screen .primary').press('Enter');
    for (const name of ['Task actions', 'Record demo'])
      await page.getByRole('button', { name, exact: true }).press('Enter');
    await page.locator('[data-clip]').waitFor({state:'attached'});
    await page.getByText(/open it in the separate local studio/).waitFor();
    assert.equal(await page.evaluate(() => typeof window.demoStudio), 'undefined');
    assert.equal(await page.locator('[data-plan=rehearse],[data-plan=record]').count(), 0);
    await page.fill('[name=goal]', 'Send a task to review');
    await page.fill('[name=audience]', 'Project owners');
    await page.getByRole('button', { name: 'Suggest steps' }).press('Enter');
    const saved = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download plan' }).press('Enter');
    const download = await saved;
    assert.equal(download.suggestedFilename(), 'veritas-demo-plan.json');
    const plan = JSON.parse(await readFile(await download.path(), 'utf8'));
    assert.deepEqual(plan.steps, [{
      control: 'Send to review', expected: 'In review',
      caption: 'Send the task to review.', recovery: false,
    }]);
    await page.reload();
    await page.getByText('Review launch', { exact: true }).first().waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
});
