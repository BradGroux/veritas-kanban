import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, start, synced, signup } from './support.js';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { galleryError, entries, currentTask } from '../public/collection.js';
import { reviewEvidence } from '../public/review.js';
test('a project owner can replace an approved edition and withdraw without erasing history', () => {
  const accounts = [
    { id: 'a', role: 'owner' },
    { id: 'b', role: 'member' },
    { id: 'c', role: 'viewer' },
  ];
  const t = {
    id: 7,
    p: 0,
    s: 3,
    output: 'One',
    checks: [],
    owner: 0,
    reviewer: 1,
    decision: 'Approved',
    events: [],
  };
  t.events.push([1, 'Approved', 'now', 'decision', reviewEvidence(t), { product: 1 }]);
  const board = { tasks: [t], projectInfo: [{ owner: 1 }], gallery: [] };
  const e = {
    actor: 'b',
    at: 10,
    audience: 'Sales',
    collection: 'Support',
    edition: 0,
    project: 0,
    task: 7,
    withdraw: false,
  };
  const check = (event) =>
    galleryError(board, { ...board, gallery: [...board.gallery, event] }, accounts, event.actor);
  for (const actor of ['a', 'c']) assert.match(check({ ...e, actor }), /owner/);
  assert.equal(check(e), undefined);
  board.gallery.push(e);
  assert.ok(check(e));
  t.output = 'Two';
  assert.equal(currentTask(board, e, accounts), undefined);
  assert.ok(check({ ...e, edition: 1 }));
  t.versions = ['One'];
  t.events.push([1, 'Approved', 'later', 'decision', reviewEvidence(t), { product: 2 }]);
  const next = { ...e, edition: 1 };
  assert.equal(check(next), undefined);
  board.gallery.push(next);
  assert.equal(entries(board, 0, 'Support').get(7), next);
  assert.ok(check({ ...e, withdraw: true }));
  assert.equal(check({ ...next, withdraw: true }), undefined);
  board.gallery.push({ ...next, withdraw: true });
  assert.equal(entries(board, 0, 'Support').size, 0);
  assert.ok(galleryError(board, { ...board, gallery: [] }, accounts, 'b'));
});
const clip = execFileSync('ffmpeg', [
  '-loglevel',
  'error',
  '-f',
  'lavfi',
  '-i',
  'color=blue:size=320x180:rate=10',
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
const guide = {
  version: 1,
  video: createHash('sha256').update(clip).digest('hex'),
  title: 'Pricing',
  audience: 'Support',
  steps: [
    {
      time: 1,
      title: 'Billing',
      action: 'Choose annual',
      outcome: 'Annual price',
      note: 'Confirm totals',
    },
  ],
};
for (const team of [false, true])
  test(
    'approved chapters, caption playback, private notes and offline export ' +
      (team ? 'team' : 'personal'),
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const b = await launch();
      t.after(() => b.close());
      const page = await b.newPage({ viewport: { width: 390, height: 800 } });
      page.setDefaultTimeout(4000);
      page.on('pageerror', (e) => console.error(e.message));
      if (team) await signup(page, host.url);
      else await page.goto(host.url + '/?personal');
      await page.waitForSelector('header [data-a=new]');
      await synced(page);
      await page.evaluate(async (guide) => {
        const { guideCopy } = await import('/collection.js');
        const row = {
          id: 1,
          p: 0,
          s: 2,
          title: 'Verify rates',
          type: 0,
          desc: 'Internal notes',
          date: '',
          minutes: 0,
          bin: '',
          owner: -1,
          reviewer: -1,
          checks: [],
          events: [],
          output: guideCopy(guide),
        };
        db.tasks.push(row);
        save();
      }, guide);
      await synced(page);
      await page.evaluate(
        async ({ team, guide, clip }) => {
          const store = team
            ? (await import('/team-recordings.js')).teamStore(session.workspace, () => true)
            : await (
                await import('/recording-store.js')
              ).openRecordingStore(session.workspace, () => true);
          await store.save(
            1,
            new Blob([Uint8Array.from(atob(clip), (c) => c.charCodeAt(0))], { type: 'video/mp4' }),
            undefined,
            guide
          );
          store.close();
          const t = db.tasks.find((t) => t.id === 1);
          t.s = 3;
          t.decision = 'Approved';
          log(t, 'Approved · Internal review', 'decision');
          t.events
            .at(-1)
            .push(reviewEvidence(t), {
              at: Date.now(),
              alternatives: 'Private',
              goalCount: db.goalEvents?.length ?? 0,
              product: 1,
            });
          save();
        },
        { team, guide, clip: clip.toString('base64') }
      );
      await synced(page);
      const gallery = async (dark) => {
        await page.evaluate(async (dark) => {
          if (isDark(db) !== dark) action('theme');
        }, dark);
        await synced(page);
        await page.evaluate(async () => {
          (await import('/project-gallery.js')).openGallery(0);
        });
      };
      await gallery(false);
      await page.locator('[data-owner] summary').press('Enter');
      await page.locator('[data-owner] input').fill('Field team');
      await page.getByText('Add to collection', { exact: true }).click();
      await synced(page);
      for (const dark of [false, true]) {
        if (dark) {
          await page.reload();
          await page.waitForSelector('header');
          await gallery(true);
        }
        await page.getByText('Preview as reader', { exact: true }).click();
        await page.locator('[data-search]').fill('Field team');
        await page.locator('[data-list] summary').press('Enter');
        await page.locator('[data-list] button').press('Enter');
        await page.waitForFunction(() => {
          const v = document.querySelector('[data-list] video');
          return v?.currentTime >= 1 && v.textTracks[0]?.activeCues?.[0]?.text === 'Choose annual';
        });
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true
        );
        assert.equal(await page.locator('[data-owner] button').count(), 0);
      }
      const waiting = page.waitForEvent('download');
      await page.getByText('Export visible entries').click();
      const download = await waiting;
      const file = (await download.path()) + '.html';
      await download.saveAs(file);
      const html = await readFile(file, 'utf8');
      assert.doesNotMatch(html, /Internal notes|Internal review|Private/);
      assert.match(html, /Confirm totals/);
      const offline = await b.newPage();
      offline.setDefaultTimeout(4000);
      await offline.context().setOffline(true);
      await offline.goto(pathToFileURL(file).href);
      await offline.waitForFunction(
        () => document.querySelector('video').textTracks[0]?.cues?.length === 1
      );
      await offline.evaluate(() => document.querySelector('video').play());
      await offline.waitForFunction(() => document.querySelector('video').currentTime > 0);
    }
  );
