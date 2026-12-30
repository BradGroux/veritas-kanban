import { readRegular } from './regular-file.js';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { z } from 'zod';
import { browserWork } from './browser-work.js';

const bundle = z.strictObject({
  version: z.literal(1),
  plan: z.unknown(),
  pages: z.record(z.string(), z.string().max(1000000)),
});

export async function rehearse(file, consent) {
  let bytes;
  try {
    bytes = await readRegular(file, 4 * 1024 * 1024);
  } catch {
    throw Error('Choose a readable rehearsal file up to 4 MB.');
  }
  let data;
  try {
    data = bundle.parse(JSON.parse(bytes.toString('utf8')));
  } catch {
    throw Error('Check the rehearsal version, plan and test pages.');
  }
  const dir = join(homedir(), '.veritas-browser-work');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] });
  try {
    const runner = browserWork(browser, join(dir, 'receipts.sqlite'), site => data.pages[site]);
    try {
      const result = await runner.run(data.plan, consent);
      if (result.status === 'confirm') {
        return { ...result, next: 'Check the site, button and expected result. To rehearse just this step, repeat the command with --confirm and the key.' };
      }
      return result;
    } finally {
      runner.close();
    }
  } finally {
    await browser.close();
  }
}
