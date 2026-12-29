import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { clipGuide } from '../public/clip-guide.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createRunner } from '../demo-runner.js';
const base = {
  version: 1,
  goal: 'Prepare launch',
  audience: 'Owners',
  environment: 'local',
  start: 'project',
  fixture: 'example',
  width: 900,
  height: 640,
  steps: [
    { control: 'New task', expected: 'Title' },
    { control: 'Title', input: 'title', expected: 'Check pricing' },
    { control: 'Priority', input: 'level', expected: 'High' },
    { control: 'Save', expected: 'Saved', caption: 'Save your task' },
  ],
};
const html =
  '<button onclick="hidden=true;document.querySelector(\'div\').hidden=false">New task</button><div hidden><label>Title<input></label><label>Priority<select><option>Low</option><option>High</option></select></label><button onclick="document.body.innerHTML=\'Saved\'">Save</button></div>';
test('offline rehearsal, edits, failure, cancellation, capture and playback', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const fixture = {
    ...base,
    entry: '/',
    version: '1',
    values: { title: 'Check pricing', level: 'High' },
    files: new Map([['/', html]]),
  };
  const runner = createRunner(browser, () => fixture);
  const run = (plan = base) => runner.rehearse(plan, { timeout: 700 });
  await assert.rejects(runner.record(base), /Rehearse/);
  await run();
  fixture.version = '2';
  await assert.rejects(runner.record(base), /data/);
  await run();
  await assert.rejects(runner.record({ ...base, width: 360 }), /viewport/);
  await assert.rejects(
    run({ ...base, steps: [{ control: 'New task', expected: 'wrong' }] }),
    /Step 1/
  );
  await assert.rejects(runner.record(base), /Rehearse/);
  fixture.values.level = 'Other';
  await assert.rejects(run(), /Step 3.*option/);
  fixture.values.level = 'High';
  const cancel = new AbortController();
  await assert.rejects(
    runner.rehearse(base, { signal: cancel.signal, progress: () => cancel.abort() }),
    /Stopped/
  );
  for (const width of [900, 390]) {
    fixture.theme = width === 390 ? 'dark' : 'light';
    const plan = { ...base, width };
    await run(plan);
    const take = await runner.record(plan);
    assert.equal(take.stills.length, 4);
    assert.match(take.captions, /Save your task/);
    assert.ok(take.duration > 5);
    const page = await browser.newPage();
    await page.route('**/*', (r) => r.fulfill({ contentType: 'video/mp4', body: take.video }));
    await page.setContent('<video muted src="http://127.0.0.1:7831/video"></video>');
    await page.evaluate(
      async (times) => {
        const v = document.querySelector('video');
        await v.play();
        v.pause();
        for (const time of times) {
          await new Promise((resolve, reject) => {
            v.onseeked = resolve;
            v.onerror = reject;
            v.currentTime = time;
          });
        }
        if (!v.videoWidth) throw Error('No playback');
      },
      take.chapters.map((c) => c.time + 0.1)
    );
    await page.close();
  }
});
import { workspace } from '../demo-workspace.js';
test('actual VERITAS personal project', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const runner = createRunner(browser, () => workspace({ title: 'Launch schedule' }));
  const sample = new URL('../../docs/v7/examples/launch-demo.json', import.meta.url);
  const plan = JSON.parse(await readFile(sample, 'utf8'));
  assert.equal(plan.start, 'project');
  assert.deepEqual(plan.steps.map(step => step.control), [
    'New task',
    'Task title',
    'Create task',
  ]);
  assert.ok(plan.steps.every(step => step.caption?.trim()));
  assert.equal(plan.steps[1].input, 'title');
  const dir = await mkdtemp(tmpdir() + '/veritas-guide-plan-');
  t.after(() => rm(dir,{recursive:true,force:true}));
  const desktop = await runner.rehearse(plan, {timeout:2000});
  const take = await runner.record(plan);
  const root = await save({...take,plan}, dir, plan.steps.map(({control,expected},index) => ({
    index,title:control,action:control,outcome:expected,note:'',alt:index === 2 ? 'Task with an Add subtask control' : '',
  })));
  const html = await readFile(root+'/guide.html','utf8');
  assert.ok(html.includes('Browser recording · '+desktop.viewport+' · App fingerprint '+desktop.revision.slice(0,12)));
  const narrow = JSON.parse(await readFile(root+'/guide-plan.json','utf8'));
  narrow.width = 390;
  await assert.rejects(runner.record(narrow), /Rehearse again/);
  const retry = await runner.rehearse(narrow, {timeout:2000});
  assert.equal(retry.source,'Browser');
  assert.equal(retry.revision, desktop.revision);
  assert.equal(retry.steps,3);
  const second = await runner.record(narrow);
  assert.match(second.viewport,/^390 ×/);
  assert.equal(second.chapters.length,3);
  assert.deepEqual(await readFile(root+'/demo.mp4'),take.video);
  assert.equal((await readdir(root)).filter(f=>f.endsWith('.jpg')).join(''),'step-3.jpg');
});
import { studio, save } from '../demo-studio.js';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
test('author reviews VERITAS recording before saving', async (t) => {
  const dir = await mkdtemp(tmpdir() + '/veritas-demo-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const recovery = await mkdtemp(tmpdir() + '/veritas-takes-');
  t.after(() => rm(recovery, { recursive: true, force: true }));
  let p = await studio(browser, browser, dir, undefined, recovery);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.setDefaultTimeout(4500);
  const plan = {
    ...base,
    width: 1280,
    height: 800,
    steps: [
      { control: 'New task', expected: 'Create task' },
      { control: 'Task title', input: 'title', expected: 'Launch schedule' },
      { control: 'Create task', expected: 'Add subtask' },
    ],
  };
  try {
    await p.locator('[data-load-plan]').setInputFiles({
      name: 'demo.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(plan)),
    });
    await p.locator('[name=sourceEdition]').first().fill('Launch rules 1');
    await p.locator('[data-key=title] input').fill('Launch schedule');
    await p.locator('[data-plan=rehearse]').press('Enter');
    await p.waitForSelector('[data-plan=record]:visible');
    assert.equal(await p.evaluate(() => document.activeElement.dataset.plan), 'record');
    await p.keyboard.press('Enter');
    await p.waitForSelector('[data-plan=stop]:focus');
    await p.waitForSelector('video:focus', { timeout: 60000 });
    await p.locator('video').evaluate(async (v) => {
      v.muted = true;
      await v.play();
      v.pause();
      if (!v.videoWidth) throw Error('No video');
    });
    assert.deepEqual(await readdir(dir), []);
    assert.equal((await readdir(recovery)).length, 1);
    assert.deepEqual(await p.evaluate(() => window.demoStudio('drafts')), []);
    await p.getByText('Save recording and files', { exact: true }).press('Enter');
    await p.getByText(/^Saved in /).waitFor();
    assert.equal(await p.locator('[data-plan-status]:focus').count(), 1);
    assert.deepEqual(await readdir(recovery), []);
    const saved = await readdir(dir);
    assert.equal(saved.length, 1);
    assert.equal((await readdir(dir + '/' + saved[0])).length, 8);
    const root = dir + '/' + saved[0] + '/';
    const guide = JSON.parse(await readFile(root + 'guide.json', 'utf8'));
    const hash = createHash('sha256')
      .update(await readFile(root + 'demo.mp4'))
      .digest('hex');
    const steps = clipGuide(guide, hash).steps;
    assert.deepEqual(
      steps.map((s) => s.outcome),
      plan.steps.map((s) => s.expected)
    );
    const html = await readFile(root + 'guide.html', 'utf8');
    for (const s of steps) assert.ok(html.includes('demo.mp4#t=' + s.time.toFixed(3)));
    const offline = await browser.newPage({ offline: true });
    await offline.goto(pathToFileURL(root + 'guide.html').href);
    await offline.evaluate(() => {
      document.querySelector('video').textTracks[0].mode = 'showing';
    });
    await offline.waitForFunction(() => document.querySelector('track').readyState >= 2, null, {
      timeout: 4000,
    });
    const cues = await offline.evaluate(() =>
      Array.from(document.querySelector('video').textTracks[0].cues, (cue) => cue.startTime)
    );
    assert.equal(cues.length, steps.length);
    for (const [i, time] of cues.entries()) assert.ok(Math.abs(time - steps[i].time) < 0.002);
    await offline.close();
    await p.locator('[name=note]').first().fill('Check the annual price twice.');
    await p.getByText('Save recording and files', { exact: true }).click();
    await p.getByText(/^Saved in /).waitFor();
    const editions = await readdir(dir);
    assert.equal(editions.length, 2);
    assert.equal(JSON.parse(await readFile(root + 'guide.json', 'utf8')).steps[0].note, '');
    assert.match(
      await readFile(dir + '/' + editions.find((n) => n !== saved[0]) + '/guide.html', 'utf8'),
      /Check the annual price twice/
    );

    await p.locator('[data-down]').first().press('Enter');
    assert.ok(await p.locator('[data-preview] [name=title]').nth(1).evaluate(el => el === document.activeElement));
    await p.locator('[data-preview] input[type=checkbox]').last().uncheck();
    await p.getByText('Save recording and files', { exact: true }).click();
    await p.waitForFunction(
      (names) =>
        document.querySelector('[data-plan-status]').textContent.startsWith('Saved in ') &&
        names.every((n) => !document.querySelector('[data-plan-status]').textContent.endsWith(n)),
      editions
    );
    const newest = (await readdir(dir)).find((n) => !editions.includes(n));
    assert.ok(newest);
    await p.close();
    p = await studio(browser, browser, dir, undefined, recovery);
    p.setDefaultTimeout(4500);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.locator('[data-load-plan]').setInputFiles(dir + '/' + newest + '/receipt.json');
    await p.getByText(/Previous take opened/).waitFor({ timeout: 4000 });
    await p.locator('[data-key=title] input').fill('Launch schedule');
    const source = p.locator('[name=sourceEdition]').first();
    assert.equal(await source.inputValue(), 'Launch rules 1');
    await source.fill('Launch rules 2');
    await p.locator('[name=caption]').first().fill('Open the task editor');
    assert.equal(await p.locator('[data-plan=record]:visible').count(), 0);
    await p.click('[data-plan=rehearse]');
    await p.getByText(/Step 1 .*Changed caption, source edition/).waitFor();
    await p.click('[data-plan=record]');
    await p.getByText(/Compare your edits with the new recording/).waitFor({ timeout: 60000 });
    const refreshed=p.locator('[data-preview] [data-index="0"]');
    assert.equal(await refreshed.locator('[type=checkbox]').isChecked(),false);
    assert.equal(await refreshed.locator('[name=action]').inputValue(),'Open the task editor');
    assert.equal(await p.locator('[data-preview] [data-index="1"] [type=checkbox]').isChecked(),true);
    assert.equal(
      await p.locator('[name=note]').nth(1).inputValue(),
      'Check the annual price twice.'
    );
    assert.equal(await p.locator('[data-preview] input[type=checkbox]').last().isChecked(), false);
    assert.equal((await readdir(dir)).length, 3);
    assert.equal(
      createHash('sha256')
        .update(await readFile(root + 'demo.mp4'))
        .digest('hex'),
      hash
    );
    assert.deepEqual(errors, []);
  } catch (e) {
    console.log(await p.locator('[data-plan-status]').innerText(), errors);
    throw e;
  }
});
test('rejects ambiguity, renamed controls, external actions, changed results and private fields', async (t) => {
  const b = await chromium.launch({ channel: 'chrome' });
  t.after(() => b.close());
  const f = { ...base, files: new Map(), entry: '/', values: {}, version: 1 };
  const runner = createRunner(b, () => f);
  const plan = { ...base, steps: [base.steps[0]] };
  const check = (html) => {
    f.files.set('/', html);
    return runner.rehearse(plan, { timeout: 500 });
  };
  for (const [page, error] of [
    ['<button>Start task</button>', /Control missing/],
    ['<button>New task</button>'.repeat(2), /More than one/],
    ['<button disabled>New task</button>', /unavailable/],
    ['<button>New task</button><input type=password>', /private fields/],
    ['<button onclick="document.querySelector(\'section\').hidden=false">New task</button><section data-private hidden>Title</section>', /private fields/],
    [
      "<button onclick=\"fetch('/send',{method:'POST'})\">New task</button>",
      /local test workspace/,
    ],
    [
      '<button onclick="this.textContent=\'Task name\'">New task</button>',
      /expected result did not appear/,
    ],
  ])
    await assert.rejects(check(page), error);
  await check(html);
  f.files.set('/', html + ' ');
  await assert.rejects(runner.record(plan), /revision/);
});
test('task and library test pages reset without recording setup', async (t) => {
  const b = await chromium.launch({ channel: 'chrome' });
  t.after(() => b.close());
  const runner = createRunner(b, (p) => workspace({}, 'dark', p.start));
  for (const [start, control, expected] of [
    ['task', 'Task actions', 'Record demo'],
    ['library', 'Skills', 'New skill'],
  ]) {
    await runner.rehearse({ ...base, start, steps: [{ control, expected }] }, { timeout: 1700 });
  }
});

test('task review checks visible status beside a badge without relying on the properties selector', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  for (const theme of ['light', 'dark']) {
    const runner = createRunner(browser, () => workspace({}, theme, 'task'));
    for (const width of [390, 1180]) {
      const plan = {
        ...base,
        start: 'task',
        width,
        height: 820,
        steps: [{ control: 'Send to review', expected: 'In review' }],
      };
      assert.equal((await runner.rehearse(plan)).steps, 1);
    }
  }
});

import { recoveryShelf } from '../demo-recovery.js';
import { writeFile } from 'node:fs/promises';
test('Stop restores only verified steps after a restart and failed export', async (t) => {
  const dir = await mkdtemp(tmpdir() + '/veritas-stopped-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = dir + '/takes';
  const shelf = recoveryShelf(root, dir + '/missing');
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const runner = createRunner(browser, () => ({
    ...base,
    entry: '/',
    version: '1',
    values: { title: 'Check pricing', level: 'High' },
    files: new Map([['/', html]]),
  }));
  await runner.rehearse(base);
  const c = new AbortController();
  await assert.rejects(
    runner.record(base, {
      shelf,
      signal: c.signal,
      progress: ({ step }) => {
        if (step === 2) c.abort();
      },
    }),
    /Stopped/
  );
  const [draft] = await shelf.list();
  assert.equal(draft.steps, 1);
  await assert.rejects(shelf.recover(draft.id, c.signal), /abort/i);
  assert.deepEqual(await shelf.list(), [draft]);
  await assert.rejects(shelf.recover(draft.id), /ENOENT/);
  const file = root + '/' + draft.id + '/0.jpg',
    original = await readFile(file);
  await writeFile(file, 'bad');
  await assert.rejects(shelf.recover(draft.id), /changed/);
  await writeFile(file, original);
  const p = await studio(browser, browser, dir, undefined, root);
  const drafts = p.locator('[data-drafts]');
  await drafts.getByText('Delete draft', { exact: true }).press('Enter', { timeout: 5000 });
  assert.equal(await drafts.locator(':focus').innerText(), 'Cancel');
  await p.keyboard.press('Enter');
  assert.equal(await drafts.locator(':focus').innerText(), 'Delete draft');
  await drafts.getByText('Recover draft', { exact: true }).press('Enter');
  await p.getByText(/Draft saved in/).waitFor({ timeout: 8000 });
  assert.equal(await p.locator('[data-plan-status]:focus').count(), 1);
  const out = dir + '/' + (await readdir(dir)).find((n) => n.startsWith('recovered-draft-'));
  assert.deepEqual((await readdir(out)).sort(), ['README.txt', 'captions.vtt', 'draft.mp4', 'steps.txt']);
  assert.match(await readFile(out + '/README.txt', 'utf8'), /App fingerprint [a-f0-9]{64}\nPlan edition [a-f0-9]{64}\nScreen /);
  const text = await readFile(out + '/steps.txt', 'utf8');
  assert.match(text, /^1\. 00:/);
  assert.doesNotMatch(text, /undefined|\n2\. /);
  assert.match(await readFile(out + '/README.txt', 'utf8'), /1 of 4/);
  assert.equal((await readFile(out + '/captions.vtt', 'utf8')).split('-->').length, 2);
  assert.deepEqual(await shelf.list(), []);
});

test('movie crosses navigation, text entry and a modal without targeting background controls', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const plan = {
    ...base,
    steps: [
      { control: 'Request materials', expected: 'Request details' },
      { control: 'Event name', input: 'name', expected: 'Launch day' },
      { control: 'Review request', expected: 'Check request' },
      { control: 'Confirm', expected: 'Request saved' },
    ],
  };
  const fixture = {
    ...base,
    entry: '/',
    version: '1',
    values: { name: 'Launch day' },
    files: new Map([
      ['/', '<a href="/request.html">Request materials</a>'],
      [
        '/request.html',
        `<h1>Request details</h1><label>Event name<input></label>
 <button onclick="document.querySelector('dialog').showModal()">Review request</button>
 <button onclick="document.body.innerHTML='Wrong action'">Confirm</button>
 <dialog><h2>Check request</h2><button onclick="this.closest('dialog').close();document.body.innerHTML='<h2>Request saved</h2>'">Confirm</button></dialog>`,
      ],
    ]),
  };
  const runner = createRunner(browser, () => fixture);
  await runner.rehearse(plan);
  const take = await runner.record(plan);
  assert.equal(take.chapters.length, 4);
  assert.equal(take.stills.length, 4);
  assert.equal(take.captions.split('-->').length, 5);
  assert.ok(take.duration > take.chapters[3].time);
  if (process.env.VK_MOVIE_CHECK)
    await writeFile(process.env.VK_MOVIE_CHECK, take.video, { mode: 0o600 });
});

test('replay stops when a matching confirmation belongs to a different destination', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  let destination = '/done';
  const fixture = {
    ...base,
    entry: '/',
    version: '1',
    values: {},
    files: new Map([
      ['/', '<button onclick="location.assign(window.nextPage)">Submit</button>'],
      ['/done', '<p>Saved</p>'],
      ['/other', '<p>Saved</p>'],
    ]),
    prepare: (page) =>
      page.evaluate((url) => {
        window.nextPage = url;
      }, destination),
  };
  const runner = createRunner(browser, () => fixture);
  const plan = { ...base, steps: [{ control: 'Submit', expected: 'Saved' }] };
  await runner.rehearse(plan);
  destination = '/other';
  await assert.rejects(runner.record(plan), /Step 1.*different page/);
  await assert.rejects(runner.record(plan), /Rehearse/);
  destination = '/done';
  assert.equal((await runner.rehearse(plan)).outcomes.length, 1);
  fixture.files.set(
    '/',
    '<label>Priority<select><option>Low</option><optgroup disabled label="Unavailable"><option>High</option></optgroup></select></label>'
  );
  fixture.values.level = 'High';
  await assert.rejects(runner.rehearse({ ...base, steps: [base.steps[2]] }), /Step 1.*option/);
});

test('captions stay clear of the subject across the whole pointer path and stop before a blocked take', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const { overlay } = await import('../demo-runner.js');
  for (const colorScheme of ['light', 'dark']) {
    const p = await browser.newPage({ colorScheme, viewport: { width: 320, height: 320 } });
    await p.evaluate(overlay);
    for (const [y, height] of [
      [0, 120],
      [105, 92],
      [231, 89],
    ]) {
      const positions = await p.evaluate(
        ({ y, height }) =>
          Array.from({ length: 13 }, (_, step) =>
            window.paintScene({
              x: 120,
              y: step * 25,
              area: { y, height },
              caption: 'Check the selected price.',
            })
          ),
        { y, height }
      );
      assert.equal(new Set(positions).size, 1);
      const top = parseFloat(positions[0]);
      assert.ok(top >= y + height + 12 || top + 39 <= y - 12);
    }
    await p.close();
  }
  const fixture = {
    ...base,
    entry: '/',
    version: '1',
    values: {},
    files: new Map([
      [
        '/',
        '<button style="position:fixed;inset:0" onclick="document.body.innerHTML=\'Done\'">Submit</button>',
      ],
    ]),
  };
  const runner = createRunner(browser, () => fixture);
  const plan = {
    ...base,
    width: 320,
    height: 320,
    steps: [{ control: 'Submit', expected: 'Done' }],
  };
  await assert.rejects(runner.rehearse(plan), /Step 1.*taller screen/);
  await assert.rejects(runner.record(plan), /Rehearse/);
});

test('Chapter links and captions follow decoded frames after fast capture and recovery', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const { encode } = await import('../demo-media.js');
  const dir = await mkdtemp(tmpdir() + '/veritas-cue-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const shelf = recoveryShelf(dir + '/drafts', dir);
  const draft = await shelf.begin();
  const colors = ['black', 'white'].map(color => execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=' + color + ':s=64x64',
    '-frames:v', '1', '-f', 'mjpeg', '-',
  ]));
  // Twenty quick pictures take 200 ms to capture but need 800 ms at 25 fps.
  const frames = Array.from({ length: 25 }, (_, i) => i * 10);
  const images = frames.map((_, i) => colors[Number(i >= 20)]);
  const chapters = [{ time: 0, caption: 'First' }, { time: 0.195, caption: 'Second' }];
  await Promise.all(images.map((image, i) => writeFile(draft.dir + '/' + i + '.jpg', image)));
  // Stop at the same instant for the exported take and the recovery copy.
  const clock = t.mock.method(performance, "now", () => 900);
  const hashes = images.map(image => createHash('sha256').update(image).digest('hex'));
  await draft.checkpoint(frames, hashes, chapters, 2);
  clock.mock.restore();
  const take = await encode(draft.dir, frames, chapters, undefined, 900);
  const pixels = execFileSync('ffmpeg', [
    '-v', 'error', '-i', draft.dir + '/demo.mp4', '-vf', 'scale=1:1',
    '-pix_fmt', 'gray', '-f', 'rawvideo', '-',
  ]);
  const transition = pixels.findIndex(value => value > 128) / 25;
  assert.equal(transition, 0.8);
  assert.equal(take.chapters[1].time, transition);
  assert.ok(take.captions.includes('00:00:00.000 --> 00:00:00.799'));
  assert.match(take.captions, /00:00:00\.800 --> [^\n]+\nSecond/);
  assert.match(take.walkthrough, /2\. 00:00:00\.800 Second/);
  await draft.finish();
  const recovered = await shelf.recover(draft.id);
  assert.match(await readFile(recovered + '/captions.vtt', 'utf8'), /00:00:00\.800 --> [^\n]+\nSecond/);
  assert.match(await readFile(recovered + '/steps.txt', 'utf8'), /2\. 00:00:00\.800 Second/);

  // Sparse frames used to shift both transitions and extend the last pause.
  for (const [i, image] of [colors[0], colors[1], colors[0]].entries())
    await writeFile(dir + '/' + i + '.jpg', image);
  const paused = await encode(dir, [0, 3000, 7000], [
    { time: 0, caption: 'Before' },
    { time: 3, caption: 'Preview' },
    { time: 7, caption: 'Back' },
  ], undefined, 12000);
  const pausedPixels = execFileSync('ffmpeg', [
    '-v', 'error', '-i', dir + '/demo.mp4', '-vf', 'scale=1:1',
    '-pix_fmt', 'gray', '-f', 'rawvideo', '-',
  ]);
  assert.equal(pausedPixels.length, 12 * 25);
  assert.equal(pausedPixels.findIndex(value => value > 128), 3 * 25);
  assert.equal(pausedPixels.findLastIndex(value => value > 128), 7 * 25 - 1);
  assert.equal(paused.duration, 12);
  assert.match(paused.captions, /00:00:07[.]000 --> 00:00:12[.]000\nBack/);
});
