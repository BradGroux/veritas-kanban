// Run from mac with the standalone Playwright WebKit browser installed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const { webkit } = createRequire(resolve('../standalone/package.json'))('playwright');

test('Offline Mac Personal uses the shared Library editors and restores saved defaults', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'veritas-mac-library-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const html = join(dir, 'Personal.html');
  execFileSync(process.execPath, ['script/assemble.mjs', html], {
    env: { ...process.env, ESBUILD: resolve('node_modules/.bin/esbuild') },
  });
  const body = await readFile(html);
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 820 } });
  page.setDefaultTimeout(7000);
  const url = 'https://personal.veritas.invalid/?personal';
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (route.request().url() === url && route.request().isNavigationRequest()) {
      return route.fulfill({ contentType: 'text/html', body });
    }
    errors.push('Unexpected request');
    return route.abort();
  });
  const open = tab => page.evaluate(tab => go('library', tab), tab);
  const command = name => page.getByRole('button', { name, exact: true });
  const panel = page.locator('.screen');
  const ready = () => page.locator('header [data-a=new]').waitFor();
  await page.goto(url);
  await ready();
  assert.equal(await page.evaluate(() => typeof window.bindChatWork), 'undefined');
  for (const [index, name] of ['New template', 'New SOP', 'Add action', 'New skill', 'New reference', 'New workflow'].entries()) {
    await open(index);
    t.diagnostic(name);
    await command(name).press('Enter');
    if (index === 1) await command('Start from scratch').press('Enter');
    if (index === 3) await command('Blank skill').press('Enter');
    await panel.locator('.library-name input').first().waitFor();
    if (index === 1) {
      const fields = panel.locator('fieldset:not([hidden]) :is([name=approver], [name=effective], [name=reviewDate])');
      for (const width of [1120, 390, 320]) {
        await page.setViewportSize({ width, height: 820 });
        const tops = await fields.evaluateAll(list => list.map(el => el.getBoundingClientRect().top));
        assert.equal(tops.length, 3);
        assert.equal(new Set(tops).size, width === 1120 ? 1 : 3, 'SOP review fields at ' + width);
        assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      }
      await page.setViewportSize({ width: 1120, height: 820 });
    }
    await page.keyboard.press('Tab');
    assert.ok(await panel.evaluate(el => el.contains(document.activeElement)), name);
    await page.keyboard.press('Escape');
    if (index === 1 && await command('Start from scratch').isVisible()) await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
  }
  await open(0);
  await command('New template').click();
  await panel.locator('[name=title]').fill('Offline checklist');
  await panel.locator('[name=taskTitle]').fill('Check the Mac');
  await panel.locator('[name=text]').fill('First step\nSecond step');
  await command('Save template').click();
  await panel.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !saving && !queued && !failed);
  await page.reload();
  await ready();
  await open(0);
  const row = page.locator('.library-row').filter({ hasText: 'Offline checklist' });
  await row.getByRole('button', { name: 'Read template' }).click();
  await panel.getByText('Second step', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Use template', exact: true }).click();
  assert.equal(await panel.locator('[name=title]').inputValue(), 'Check the Mac');
  assert.deepEqual(errors, []);
});
