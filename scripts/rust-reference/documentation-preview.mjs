// Check every tracked public HTML page and every retained illustration locally.
// Playwright routes all requests to the checkout. No publication or remote reads.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { markdownHeadingIds } from '../markdown-fragments.mjs';
const require = createRequire(resolve('standalone/package.json'));
const { chromium } = require('playwright');
const tracked = new Set(
  execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
);
const scope = [...tracked].filter((p) =>
  /^(docs|site|assets|packaging|standalone\/examples)\//.test(p)
);
const html = scope.filter((p) => /^(docs|site)\/.*\.html?$/.test(p));
const media = scope.filter((p) => /\.(png|jpe?g|gif|mp4|webm|webp|svg)$/i.test(p));
const report = {
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  files: {},
  media: [],
  pages: [],
  errors: [],
};
const check = (value, reason) => {
  if (!value) report.errors.push(reason);
};
const bytes = (path) => {
  const body = readFileSync(path);
  report.files[path] = createHash('sha256').update(body).digest('hex');
  return body;
};
const origin = 'http://127.0.0.1:7599';
const repo = '/BradGroux/veritas-kanban/';
function localFile(link) {
  const url = new URL(link);
  let path;
  if (url.origin === origin) path = url.pathname.slice(1);
  if (url.hostname === 'raw.githubusercontent.com' && url.pathname.startsWith(repo + 'main/'))
    path = url.pathname.slice(repo.length + 5);
  if (url.hostname === 'github.com' && url.pathname.startsWith(repo + 'blob/main/'))
    path = url.pathname.slice(repo.length + 10);
  if (path === undefined) return null;
  path = decodeURIComponent(path);
  return path.endsWith('/') ? path + 'index.html' : path;
}
for (const path of media) {
  try {
    bytes(path);
    const streams = JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,duration',
        '-of',
        'json',
        path,
      ])
    ).streams;
    const video = streams.find((s) => s.codec_type === 'video');
    check(video?.width > 0 && video?.height > 0, path + ' has no dimensions');
    if (path.endsWith('.mp4'))
      check(
        video?.duration > 0 && streams.every((s) => s.codec_type !== 'audio'),
        path + ' duration or sound differs from the guide'
      );
    execFileSync(
      'ffmpeg',
      ['-nostdin', '-v', 'error', '-xerror', '-threads', '2', '-i', path, '-f', 'null', '-'],
      { timeout: 90000 }
    );
    report.media.push({ path, streams });
  } catch {
    report.errors.push(path + ' could not be decoded');
  }
}
const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-gpu'] });
try {
  for (const path of html)
    for (const [width, height, colorScheme] of [
      [1440, 900, 'light'],
      [320, 820, 'dark'],
    ]) {
      const label = path + ' ' + width;
      const page = await browser.newPage({
        viewport: { width, height },
        colorScheme,
        serviceWorkers: 'block',
      });
      page.setDefaultTimeout(7000);
      page.on('pageerror', (e) => report.errors.push(label + ' ' + e.message));
      await page.route('**/*', async (route) => {
        const file = localFile(route.request().url());
        if (!file || !tracked.has(file) || !scope.includes(file)) {
          report.errors.push(label + ' unexpected request ' + route.request().url());
          return route.abort();
        }
        const type = {
          html: 'text/html; charset=utf-8',
          css: 'text/css',
          png: 'image/png',
          mp4: 'video/mp4',
        }[file.split('.').at(-1)];
        return route.fulfill({ body: bytes(file), contentType: type });
      });
      try {
        await page.goto(origin + '/' + path);
        const data = await page.evaluate(() => {
          const links = [...document.querySelectorAll('a[href]')].filter(
            (a) => a.getClientRects().length > 0
          );
          return {
            title: document.title,
            h1: document.querySelectorAll('h1').length,
            overflow: document.documentElement.scrollWidth > innerWidth,
            links: links.map((a) => ({ url: a.href, text: a.innerText.trim() })),
            images: [...document.images].map((i) => ({
              alt: i.alt,
              ok:
                i.complete &&
                i.naturalWidth === Number(i.getAttribute('width')) &&
                i.naturalHeight === Number(i.getAttribute('height')),
            })),
            videos: [...document.querySelectorAll('video')].map((v) => ({
              url: v.src,
              width: v.width,
              height: v.height,
              label: v.getAttribute('aria-label'),
              details: document
                .getElementById(v.getAttribute('aria-describedby'))
                ?.innerText.trim(),
              controls: v.controls,
            })),
          };
        });
        check(
          data.title && data.h1 === 1 && !data.overflow,
          label + ' check title, heading and width'
        );
        for (const a of data.links) {
          const file = localFile(a.url);
          check(
            a.text && (file ? tracked.has(file) : /^(https:|mailto:)/.test(a.url)),
            label + ' invalid link ' + a.url
          );
          if (file?.endsWith('.md') && tracked.has(file) && new URL(a.url).hash)
            check(
              markdownHeadingIds(bytes(file).toString()).has(
                decodeURIComponent(new URL(a.url).hash.slice(1))
              ),
              label + ' missing fragment ' + a.url
            );
        }
        for (const image of data.images)
          check(image.ok && image.alt, label + ' check image dimensions or alternative');
        for (const video of data.videos) {
          const info = report.media
            .find((m) => m.path === localFile(video.url))
            ?.streams.find((s) => s.codec_type === 'video');
          check(
            video.label &&
              video.details &&
              video.controls &&
              info?.width === video.width &&
              info?.height === video.height,
            label + ' check video ' + video.url
          );
        }
        const seen = new Set();
        for (
          let i = 0;
          i < data.links.length + data.videos.length * 12 + 3 && seen.size < data.links.length;
          i++
        ) {
          await page.keyboard.press('Tab');
          const focused = await page.evaluate(() => {
            const a = document.activeElement;
            if (a.tagName !== 'A') return null;
            const style = getComputedStyle(a);
            const links = [...document.querySelectorAll('a[href]')].filter(
              (x) => x.getClientRects().length > 0
            );
            return [
              links.indexOf(a),
              style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
            ];
          });
          if (focused) {
            seen.add(focused[0]);
            check(focused[1], label + ' missing focus ' + focused[0]);
          }
        }
        check(
          seen.size === data.links.length,
          label + ' reachable links ' + seen.size + '/' + data.links.length
        );
        report.pages.push({ path, width, colorScheme, ...data, keyboardLinks: seen.size });
      } catch (e) {
        report.errors.push(label + ' ' + e.message);
      } finally {
        await page.close();
      }
    }
} finally {
  await browser.close();
}
check(html.length > 0 && report.pages.length === html.length * 2, 'Incomplete page coverage');
check(media.length > 0 && report.media.length === media.length, 'Incomplete media coverage');
console.log(JSON.stringify(report, null, 2));
if (report.errors.length) process.exitCode = 1;
