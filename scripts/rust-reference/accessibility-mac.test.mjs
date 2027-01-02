import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const { webkit } = createRequire(new URL('../../standalone/package.json', import.meta.url))('playwright');
const mac = fileURLToPath(new URL('../../mac/', import.meta.url));

test('Assembled Mac Personal returns keyboard focus after saving a title', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'vk-mac-accessibility-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const html = join(profile, 'Personal.html');
  execFileSync(process.execPath, ['script/assemble.mjs', html], {
    cwd: mac, env: { ...process.env, ESBUILD: join(mac, 'node_modules/.bin/esbuild') }, timeout: 10000,
  });
  const body = await readFile(html);
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 820 }, colorScheme: 'dark' });
  const url = 'https://personal.veritas.invalid/?personal';
  const unexpected = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (route.request().url() === url && route.request().isNavigationRequest()) {
      return route.fulfill({ contentType: 'text/html', body });
    }
    unexpected.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  await page.goto(url);
  await page.locator('body.dark header').first().waitFor();
  const synced = () => page.waitForFunction(() => !saving && !queued && !failed);
  await page.keyboard.press('n');
  await page.keyboard.insertText('Fictional Mac keyboard task');
  await page.getByRole('button', { name: 'Create task', exact: true }).press('Enter');
  await synced();
  const heading = page.locator('.detail h1');
  await heading.press('F2');
  const field = page.getByRole('form', { name: 'Edit title' }).getByRole('textbox', { name: 'Task title' });
  assert.ok(await field.evaluate(element => element === document.activeElement));
  await page.keyboard.insertText('Fictional Mac keyboard task revised');
  await page.keyboard.press('Enter');
  await synced();
  await page.waitForFunction(() => document.activeElement.matches('.detail [data-a=edit]'));
  assert.equal(await heading.innerText(), 'Fictional Mac keyboard task revised');
  await page.reload();
  await page.locator('header [data-a=new], .detail h1').first().waitFor();
  const saved = await page.evaluate(async () => (await api('state')).shared.tasks.map(task => task.title));
  assert.deepEqual(saved, ['Fictional Mac keyboard task revised']);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
});
