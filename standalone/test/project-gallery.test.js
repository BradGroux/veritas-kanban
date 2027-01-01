import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, start, synced, signup, credentials } from './support.js';
import { execFileSync } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { workspace } from '../demo-workspace.js';
import { createRunner } from '../demo-runner.js';
import { save } from '../demo-studio.js';
import { clipGuide } from '../public/clip-guide.js';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { galleryError, entries, currentTask, restoredEntries } from '../public/collection.js';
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
  const newer=structuredClone(t);
  newer.id=9;
  newer.events[0][4]=reviewEvidence(newer);
  board.tasks.push(newer);
  const swap={...e,task:9,replaces:0};
  assert.ok(check({...swap,collection:'Release'}));
  assert.ok(check({...swap,replaces:1}));
  assert.ok(check({...swap,withdraw:true}));
  newer.output='Pending';
  assert.ok(check(swap));
  assert.equal(entries(board,0,'Support').get(7),e);
  newer.output=t.output;
  assert.equal(check(swap),undefined);
  const updated={...board,gallery:[e,swap]};
  assert.deepEqual([...entries(updated,0,'Support').keys()],[9]);
  const restore={...e,replaces:1};
  assert.equal(restoredEntries(updated,0,'Support').size,0);
  const history={gallery:[e,swap,restore,{...restore,edition:1}]};
  assert.deepEqual([...restoredEntries(history,0,'Support')],[restore]);
  assert.equal(restoredEntries(history,1,'Support').size,0);
  assert.equal(restoredEntries(history,0,'Release').size,0);
  assert.equal(galleryError(updated,{...updated,gallery:[e,swap,restore]},accounts,'b'),undefined);
  assert.deepEqual([...entries({...updated,gallery:[e,swap,restore]},0,'Support').keys()],[7]);
  assert.ok(galleryError(updated,{...updated,gallery:[e,swap,{...restore,replaces:0}]},accounts,'b'));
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
function quickClip() {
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
  return { clip, guide };
}
async function capture(t, browser, team, page, previous) {
  const root = await mkdtemp(tmpdir() + '/gallery-take-');
  t.after(() => rm(root, { force: true, recursive: true }));
  const title = team ? 'Verify the checkout fix before launch' : 'Schedule the product launch';
  const runner = createRunner(browser, () => workspace({ title }, team ? 'dark' : 'light'));
  const plan = {
    version: 1,
    goal: 'Schedule launch work',
    audience: 'Operations',
    environment: 'local',
    start: 'project',
    fixture: 'example',
    width: 1280,
    height: 800,
    steps: [
      { control: 'New task', expected: 'Create task', caption: 'Choose New task.' },
      { control: 'Task title', input: 'title', expected: title, caption: 'Name the task.' },
      { control: 'Create task', expected: 'Add subtask', caption: 'Create the task.' },
    ],
  };
  await runner.rehearse(plan);
  const take = { ...(await runner.record(plan)), plan };
  const edited = await page.evaluate(async ({chapters, previous}) => {
    const {editGuide} = await import('/demo-guide-editor.js');
    const host = document.createElement('div');
    const read = editGuide(host, {chapters}, document.createElement('video'), previous);
    if (!previous) {
      host.querySelector('[name=note]').value = 'Check the launch date with operations.';
    }
    return read();
  }, {chapters:take.chapters, previous});
  assert.equal(edited[0].fields.note,'Check the launch date with operations.');
  assert.deepEqual(edited.map(row=>row.include), [true,!previous,true]);
  // Only the task title changed. Recheck its outcome before including that step.
  assert.equal(edited[1].fields.outcome,title);
  const selection = edited.map(({index,fields})=>({...fields,index,alt:fields.outcome}));
  const dir = await save(take, root, selection);
  const clip = await readFile(dir + '/demo.mp4');
  const guide = clipGuide(
    JSON.parse(await readFile(dir + '/guide.json', 'utf8')),
    createHash('sha256').update(clip).digest('hex')
  );
  const html = await readFile(dir + '/guide.html', 'utf8');
  for (const [index, step] of guide.steps.entries()) {
    assert.ok(html.includes('demo.mp4#t=' + step.time.toFixed(3)));
    assert.ok(html.includes(step.outcome));
    assert.ok((await readFile(dir + '/step-' + (index + 1) + '.jpg')).length > 0);
  }
  t.diagnostic(
    JSON.stringify({
      title,
      revision: take.revision,
      browser: browser.version(),
      duration: take.duration,
      bytes: clip.length,
      chapters: guide.steps.length,
    })
  );
  return { clip, guide, edited };
}
let recordings;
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
      if (process.env.RECORD_GALLERY === '1' && !recordings) {
        const original = await capture(t,b,false,page);
        const replacement = await capture(t,b,true,page,original.edited);
        assert.notEqual(original.guide.video,replacement.guide.video);
        recordings = [original,replacement];
      }
      const pair = recordings || [quickClip()];
      const {guide} = pair[0];
      await page.evaluate(async ([guide, replacement]) => {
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
        db.tasks.push(row,{...row,id:2,title:'Replacement rates',output:replacement ? guideCopy(replacement) : 'Rates by region',checks:[],events:[]});
        save();
      }, pair.map(item=>item.guide));
      await synced(page);
      await page.evaluate(
        async ({ team, files }) => {
          const store = team
            ? (await import('/team-recordings.js')).teamStore(session.workspace, () => true)
            : await (
                await import('/recording-store.js')
              ).openRecordingStore(session.workspace, () => true);
          for (const [index,{guide,clip}] of files.entries()) await store.save(
            index+1,
            new Blob([Uint8Array.from(atob(clip), (c) => c.charCodeAt(0))], { type: 'video/mp4' }),
            undefined,
            guide
          );
          store.close();
        },
        { team, files:pair.map(({clip,guide})=>({guide,clip:clip.toString('base64')})) }
      );
      for (const id of [1,2]) {
        await page.evaluate(id=>{ openTask(id); switchSection('Results'); },id);
        await page.locator('[data-a=approve]').first().press('Enter');
        await page.locator('.screen textarea').first().fill('Internal review');
        await page.getByRole('button',{name:'Approve',exact:true}).press('Enter');
        await synced(page);
        const task = await page.evaluate(id=>db.tasks.find(t=>t.id===id),id);
        assert.equal(task.decision,'Approved');
        assert.equal(task.events.find(e=>e[3]==='decision')[5].product,1);
      }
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
      for (const [task,target] of [[2,0],[1,1]]) {
        await page.getByText('Collection saved.', {exact:true}).waitFor();
        await page.locator('[data-owner] summary').press('Enter');
        await page.getByLabel('Approved work').selectOption(String(task));
        await page.locator('[data-replace]').selectOption(String(target));
        if(task===1){
          await page.evaluate(()=>{
            const digest=crypto.subtle.digest.bind(crypto.subtle);
            crypto.subtle.digest=async (name,bytes)=>{
              if (bytes.byteLength>1024) {
                crypto.subtle.digest=digest;
                throw Error('Interrupted recording check');
              }
              return digest(name,bytes);
            };
          });
          await page.getByText('Replace VK-2',{exact:true}).click();
          await page.getByText(/Interrupted recording check|Check the recording and guide/).waitFor();
          assert.equal(await page.evaluate(()=>db.gallery.length),2);
          assert.deepEqual(await page.evaluate(async()=>[...(await import('/collection.js')).entries(db,0,'Onboarding').keys()]),[2]);
        }
        await page.getByText('Replace VK-'+(3-task),{exact:true}).click();
        await page.waitForFunction(n=>db.gallery.length===n,target+2);
        await synced(page);
        await page.getByText('Collection saved.',{exact:true}).waitFor();
        const entries=await page.evaluate(async()=>[...(await import('/collection.js')).entries(db,0,'Onboarding').keys()]);
        assert.deepEqual(entries,[task]);
      }
      for (const dark of [false, true]) {
        if (dark) {
          await page.reload();
          await page.waitForSelector('header');
          await gallery(true);
        }
        await page.getByText('Preview as reader', { exact: true }).click();
        await page.locator('[data-search]').fill('Field team');
        await page.locator('[data-list]').getByText(/An earlier edition was restored/).waitFor();
        await page.locator('[data-list] summary').press('Enter');
        for (const [index, step] of guide.steps.entries()) {
          await page.locator('[data-list] button').nth(index).press('Enter');
          await checkCaption(page, step);
        }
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
      assert.match(html, /An earlier edition was restored/);
      assert.doesNotMatch(html, /Internal notes|Internal review|Private/);
      assert.ok(html.includes(guide.steps[0].note));
      if (team) {
        const reader = await b.newPage();
        reader.setDefaultTimeout(5000);
        const code = await page.evaluate(
          async () => (await api('invite', { label: 'Observer' })).code
        );
        await reader.goto(host.url);
        await reader.click('[data-mode=join]');
        for (const [field, value] of Object.entries({
          code,
          name: 'Observer',
          username: 'observer',
          password: credentials.password,
          confirm: credentials.password,
        }))
          await reader.fill('[name=' + field + ']', value);
        await reader.click('.primary');
        await reader.click('text=I saved my key');
        await reader.waitForSelector('header');
        const id = await reader.evaluate(() => db.accounts[me].id);
        await page.evaluate((id) => api('role', { id, role: 'viewer' }), id);
        const readCollection = async () => {
          await reader.reload();
          await reader.waitForFunction(
            () => typeof viewer === 'function' && db?.accounts?.length && viewer()
          );
          await reader.evaluate(async () => (await import('/project-gallery.js')).openGallery(0));
        };
        await readCollection();
        assert.equal(await reader.locator('[data-owner] button,[data-tools] button').count(), 0);
        await reader.locator('[data-list] summary').press('Enter');
        for (const [index, step] of guide.steps.entries()) {
          await reader.locator('[data-list] button').nth(index).press('Enter');
          await checkCaption(reader, step);
        }
        assert.doesNotMatch(
          await reader.locator('[data-list]').innerText(),
          /Private|Internal notes/
        );
        await page.reload();
        await page.waitForSelector('header');
        await synced(page);
        await page.evaluate(() => {
          const task = db.tasks.find((t) => t.id === 1);
          task.s = 1;
          task.versions = [task.output];
          task.output = 'Unreviewed billing procedure';
          delete task.decision;
          log(task, 'Revised the guide');
          save();
        });
        await synced(page);
        await reader.evaluate(() => syncWorkspace());
        await reader.locator('[data-list] video').waitFor({ state: 'detached' });
        await readCollection();
        assert.equal(await reader.locator('[data-list]').innerText(), 'No matching entries.');
        await gallery(false);
        await page.getByText(/Readers cannot see this entry/).waitFor();
        await page.getByText('Withdraw entry', { exact: true }).click();
        await page.getByText('Collection saved.', { exact: true }).waitFor();
        await synced(page);
        assert.deepEqual(await page.evaluate(() => db.gallery.map((e) => e.withdraw)), [
          false, false, false,
          true,
        ]);
      }
      const offline = await b.newPage();
      offline.setDefaultTimeout(4000);
      await offline.context().setOffline(true);
      await offline.goto(pathToFileURL(file).href);
      await enableCaptions(offline, 'video');
      await offline.waitForFunction(
        (count) => document.querySelector('video').textTracks[0]?.cues?.length === count,
        guide.steps.length
      );
      await offline.evaluate(() => document.querySelector('video').play());
      await offline.waitForFunction(() => document.querySelector('video').currentTime > 0);
    }
  );

async function enableCaptions(page, selector) {
  const track = page.locator(selector + ' track').first();
  await track.waitFor({ state: 'attached' });
  assert.equal(await track.evaluate(el => el.default), false);
  await track.evaluate(el => { el.track.mode = 'showing'; });
}

async function checkCaption(page, step) {
  await enableCaptions(page, '[data-list] video');
  await page.waitForFunction(({ time, action }) => {
    const video = document.querySelector('[data-list] video');
    const cues = video.textTracks[0]?.activeCues;
    return !video.seeking && video.currentTime >= time && cues?.length === 1 && cues[0].text === action;
  }, step);
}
