// Run from mac after installing mac and standalone dependencies.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
const { chromium } = createRequire(resolve('../standalone/package.json'))('playwright');
test('Task actions load the packaged planner without a web server', async (t) => {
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
    await page.click('header [data-a=new]');
    await page.fill('.screen [name=title]', 'Review launch');
    await page.click('.screen .primary');
    for (const name of ['Task actions', 'Record demo'])
      await page.getByRole('button', { name, exact: true }).click();
    await page.locator('[data-clip]').waitFor({state:'attached'});
    await page.getByRole('button', { name: 'Suggest steps' }).waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
});
