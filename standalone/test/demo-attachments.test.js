import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
import { execFileSync } from 'node:child_process';
test('local clips survive reopening, seek and unlink from the task', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const browser = await launch();
  t.after(() => browser.close());
  const clip = execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=25',
    '-t',
    '4',
    '-vcodec',
    'libx264',
    '-movflags',
    'frag_keyframe+empty_moov',
    '-f',
    'mp4',
    'pipe:1',
  ]);
  for (const colorScheme of ['light', 'dark']) {
    const p = await browser.newPage({ colorScheme, viewport: { width: 390, height: 820 } });
    p.setDefaultTimeout(4000);
    await p.goto(s.url + '/?personal');
    await p.click('header [data-a=new]');
    await p.fill('.screen [name=title]', 'Review launch');
    await p.click('.screen .primary');
    await synced(p);
    const open = async () => {
      await p.getByRole('button', { name: 'Task actions', exact: true }).click();
      await p.getByRole('button', { name: 'Record demo', exact: true }).click();
      await p.waitForSelector('[data-clip]');
    };
    await open();
    for (let i = 0; i < 2; i++) {
      await p
        .locator('[data-clip]')
        .setInputFiles({ name: 'test.mp4', mimeType: 'video/mp4', buffer: clip });
      await p.getByText('Video attached.', { exact: true }).waitFor();
    }
    await p.reload();
    await open();
    await p.click('[data-play]');
    await p.waitForFunction(() => document.querySelector('video')?.videoWidth);
    assert.equal(await p.locator('[data-play]').count(), 1);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.click('[data-clips] [data-remove]');
    await p.getByText('Link removed.', { exact: true }).waitFor();
    assert.equal(await p.locator('[data-play]').count(), 0);
    await p.close();
  }
});
