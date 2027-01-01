// Exercise the three browser modules embedded in the native candidate. A fresh
// context without service workers prevents cached code from satisfying a check.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workspaceFixture } from './identity-support.mjs';
import { migration, products } from './products.mjs';

const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const { chromium } = require('playwright');

export async function captureProducts(binary) {
  const root = await mkdtemp(join(tmpdir(), 'vk-products-'));
  let host, browser;
  try {
    host = await workspaceFixture(root, 'native', binary);
    await host.start({ teamMode: false });
    browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] });
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const pending = new Set(['/migrate.js', '/guide-draft.js', '/recording-store.js']);
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.origin === host.origin && response.ok() && !response.fromServiceWorker()) {
        pending.delete(url.pathname);
      }
    });
    await page.goto(host.origin + '/personal/');
    await page.locator('header').first().waitFor();
    const preview = await page.evaluate(migration);
    const result = [preview, ...await products(page)];
    assert.equal(pending.size, 0, 'Missing native product modules');
    return result;
  } finally {
    try { await browser?.close(); } finally {
      try { await host?.stop(); } finally { await rm(root, { recursive: true, force: true }); }
    }
  }
}
