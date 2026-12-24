import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { launch } from './support.js';

test('every browser demo has playback, a text alternative and handbook coverage', async (t) => {
  const dir = new URL('../../docs/v7/demos/', import.meta.url);
  const files = await readdir(dir);
  const handbook = await readFile(new URL('README.md', dir), 'utf8');
  const browser = await launch();
  t.after(() => browser.close());
  await checkPublicPages(browser);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(new URL('../../docs/demo/index.html', import.meta.url).href);
  const videos = await page.locator('video').evaluateAll((videos) =>
    videos.map((video) => {
      const steps = video.closest('section')?.querySelector('p');
      if (
        !video.controls ||
        !video.getAttribute('aria-label') ||
        !steps?.textContent.trim() ||
        document.getElementById(video.getAttribute('aria-describedby')) !== steps
      )
        throw Error('Missing video controls, name or transcript');
      return video.src.split('/').pop();
    })
  );
  assert.deepEqual(videos.sort(), files.filter((f) => f.endsWith('.mp4')).sort());
  assert.ok(videos.includes('github-review.mp4'));
  for (const file of videos) {
    assert.ok(handbook.includes('](' + file + ')'), file);
    await page.locator('video[src$="/' + file + '"]').evaluate(async (v) => {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error("Playback stalled: " + v.src)), 90000);
        v.onended = () => {
          clearTimeout(timeout);
          resolve();
        };
        v.onerror = () => reject(Error("Failed to play " + v.src));
        v.muted = true;
        v.playbackRate = 4;
        v.play().catch(reject);
      });
      if (!v.videoWidth || !v.videoHeight || !(v.duration > 0)) throw Error(v.src);
    });
  }
  for (const gif of files.filter((f) => f.endsWith('.gif'))) {
    assert.ok(handbook.includes('](' + gif + ')'), gif);
    await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
    }, new URL(gif, dir).href);
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

async function checkPublicPages(browser) {
  const axe = await readFile(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8');
  const pages = ['index', 'demo/index', 'mac/index', 'mac/privacy', '404'];
  for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({ colorScheme, reducedMotion: 'reduce' });
    await page.route(/^https?:/, (route) => route.abort());
    for (const name of pages) {
      await page.goto(new URL('../../docs/' + name + '.html', import.meta.url).href);
      await page.addScriptTag({ content: axe });
      for (const width of [320, 390, 640, 768, 1040, 1440]) {
        await page.setViewportSize({ width, height: 860 });
        const issues = await page.evaluate(async () => {
          const { violations } = await window.axe.run(document, {
            runOnly: {
              type: 'tag',
              values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'],
            },
          });
          const failures = violations.map(({ id, nodes }) => [id, nodes.map(n => n.target)]);
          if (document.documentElement.scrollWidth > innerWidth) failures.push(['overflow']);
          return failures;
        });
        assert.deepEqual(issues, [], [name, colorScheme, width].join(' '));
      }
    }
    await page.close();
  }
}
