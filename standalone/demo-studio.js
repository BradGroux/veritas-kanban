import { recoveryShelf } from './demo-recovery.js';
import { createHash } from 'node:crypto';
import { guide } from './demo-guide.js';
import { spec } from './demo-plan.js';
import { chromium } from 'playwright';
import { statfs, mkdtemp, writeFile, rm, rename } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { testApp } from './demo-fixture.js';
import { workspace } from './demo-workspace.js';
import { createRunner } from './demo-runner.js';
const origin = 'http://127.0.0.1:7832';
async function capacity(path) {
  let disk;
  try {
    disk = await statfs(path);
  } catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error;
    return capacity(dirname(path));
  }
  return Math.floor((disk.bavail * disk.bsize) / 1048576);
}
export async function save(take, parent, selection) {
  const doc = guide(take, selection);
  spec.parse(doc.plan);
  const { video, captions, walkthrough, stills, ...report } = take;
  const dir = await mkdtemp(join(parent, '.veritas-saving-'));
  const destination = join(parent, take.name + '-' + dir.slice(-6));
  try {
    for (const [file, content] of [
      ['demo.mp4', video],
      ['plan.json', JSON.stringify(report.plan, null, 2)],
      ['captions.vtt', captions],
      ['steps.txt', walkthrough],
      ['guide.html', doc.html],
      ['guide-plan.json', JSON.stringify(doc.plan, null, 2)],
      [
        'guide.json',
        JSON.stringify(
          {
            version: 1,
            video: createHash('sha256').update(video).digest('hex'),
            title: take.plan.goal,
            audience: take.plan.audience,
            steps: doc.steps.map((s) => ({ ...s, time: take.chapters[s.index].time })),
          },
          null,
          2
        ),
      ],
      ...doc.images,
      ['receipt.json', JSON.stringify({ ...report, guideSelection: doc.steps }, null, 2)],
    ]) {
      await writeFile(join(dir, file), content, { mode: 0o600, flush: true, flag: 'wx' });
    }
    await rename(dir, destination);
    return destination;
  } catch {
    await rm(dir, { recursive: true, force: true });
    throw Error('Check the free space and try saving again.');
  }
}
export async function studio(browser, player, parent = homedir(), manifest, recoveryRoot) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    serviceWorkers: 'block',
    offline: true,
  });
  const { files } = await workspace();
  let controller, take, values, theme, saved, recoveryId;
  const shelf = recoveryRoot ? recoveryShelf(recoveryRoot, parent) : null;
  const runner = createRunner(player, (plan) =>
    manifest ? testApp(manifest, values, theme) : workspace(values, theme, plan.start)
  );
  let initial;
  if (manifest) {
    const { environment, start, fixture, width, height } = await testApp(manifest);
    initial = {
      environment,
      start,
      fixture,
      state: await runner.inspect({ environment, start, fixture, width, height }),
    };
  }
  await page.route('**/*', (r) => {
    const url = new URL(r.request().url());
    if (url.origin !== origin || r.request().method() !== 'GET') return r.abort();
    if (take && url.pathname === '/' + take.name + '.mp4') {
      const range = /^bytes=(\d+)-(\d*)$/.exec(r.request().headers().range || '');
      const size = take.video.length;
      const start = range ? Number(range[1]) : 0,
        end = Math.min(size - 1, Number(range?.[2] || size - 1));
      if (start > end) return r.fulfill({ status: 416 });
      return r.fulfill({
        status: range ? 206 : 200,
        headers: {
          'Cache-Control': 'no-store',
          'Accept-Ranges': 'bytes',
          ...(range ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + size } : {}),
        },
        contentType: 'video/mp4',
        body: take.video.subarray(start, end + 1),
      });
    }
    if (take && url.pathname === '/' + take.name + '.vtt')
      return r.fulfill({ contentType: 'text/vtt', body: take.captions });
    if (!files.has(url.pathname)) return r.abort();
    return r.fulfill({
      body: files.get(url.pathname),
      contentType:
        { css: 'text/css', js: 'text/javascript', png: 'image/png' }[
          url.pathname.split('.').at(-1)
        ] || 'text/html',
    });
  });
  page.on('close', () => controller?.abort());
  await page.exposeBinding('demoStudio', async ({ frame }, action, data) => {
    if (frame !== page.mainFrame() || page.url().split('#')[0] !== origin + '/?personal')
      throw Error('Open the local planner.');
    if (action === 'drafts')
      return ((await shelf?.list()) ?? []).filter((item) => item.id !== recoveryId);
    if (action === 'stop') {
      controller?.abort();
      return;
    }
    if (controller) throw Error('A run is in progress.');
    controller = new AbortController();
    try {
      if (shelf && ['recover', 'discard'].includes(action)) {
        if (!(await shelf.list()).some((item) => item.id === data.id && data.id !== recoveryId))
          throw Error('This draft is no longer available.');
        return await shelf[action](data.id, controller.signal);
      }
      if (action === 'save' && take && data.name === take.name) {
        const edition = JSON.stringify(data.selection);
        if (saved?.edition !== edition)
          saved = { edition, path: await save(take, parent, data.selection) };
        if (recoveryId) {
          await shelf.discard(recoveryId).catch((e) => {
            if (e.code !== 'ENOENT') throw e;
          });
          recoveryId = null;
        }
        return saved.path;
      }
      if (action === 'capacity' || action === 'record') {
        const locations = new Set([tmpdir(), parent, recoveryRoot].filter(Boolean));
        const mb = Math.min(...await Promise.all([...locations].map(capacity)));
        if (action === 'capacity') return mb;
        if (mb < 256) throw Error('Free at least 256 MB to start recording.');
      }
      if (!['inspect', 'rehearse', 'record'].includes(action))
        throw Error('Review a completed take first.');
      values = data.values;
      theme = data.theme === 'dark' ? 'dark' : 'light';
      const result = await runner[action](data.plan, {
        shelf,
        signal: controller.signal,
        progress: ({ step, total }) =>
          page
            .evaluate(
              (info) => window.dispatchEvent(new CustomEvent('demoProgress', { detail: info })),
              { step, total }
            )
            .catch(() => {}),
      });
      if (action !== 'record') return result;
      const { recoveryId: id, ...recorded } = result;
      recoveryId = id;
      take = { ...recorded, plan: data.plan };
      saved = null;
      return { name: take.name, duration: take.duration, chapters: take.chapters };
    } finally {
      controller = null;
    }
  });
  await page.goto(origin + '/?personal');
  await page.waitForSelector('header');
  await page.evaluate(
    (config) => import('./demo-editor.js').then((m) => m.openPlanner(config)),
    initial
  );
  return page;
}
if (import.meta.main) {
  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  try {
    const player = await chromium.launch({ channel: 'chrome' });
    try {
      const page = await studio(
        browser,
        player,
        homedir(),
        process.argv[2],
        join(homedir(), '.veritas-demo-recovery')
      );
      await page.waitForEvent('close', { timeout: 0 });
    } finally {
      await player.close();
    }
  } finally {
    await browser.close();
  }
}
