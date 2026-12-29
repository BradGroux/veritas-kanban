import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced, signup } from './support.js';
import { execFileSync } from 'node:child_process';
for (const team of [false, true])
  test(
    (team ? 'team' : 'personal') + ' clips survive reopening, seek and unlink from the task',
    async (t) => {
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
        '6',
        '-vcodec',
        'libx264',
        '-movflags',
        'frag_keyframe+empty_moov',
        '-f',
        'mp4',
        'pipe:1',
      ]);
      const corrected = execFileSync('ffmpeg', [
        '-loglevel','error','-f','lavfi','-i','color=blue:size=320x180:rate=24',
        '-t','2','-vcodec','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'
      ]);
      for (const colorScheme of ['light', 'dark']) {
        const s = await start();
        t.after(() => s.close());
        const p = await browser.newPage({ colorScheme, viewport: { width: 390, height: 820 } });
        p.setDefaultTimeout(4000);
        if (team) await signup(p, s.url);
        else await p.goto(s.url + '/?personal');
        await p.waitForSelector('header [data-a=new]');
        await p.evaluate((dark) => {
          if (isDark(db) !== dark) action('theme');
        }, colorScheme === 'dark');
        let uploads = 0, exports = 0;
        p.on('request', (r) => {
          if (r.url().endsWith('/api/recordings') && r.postDataJSON()?.action === 'export') exports++;
          if (r.url().endsWith('/api/recordings') && r.postDataJSON()?.action === 'save') uploads++;
        });
        const submit = () => p.getByRole('button', { name: 'Save to team' }).click();
        await p.click('header [data-a=new]');
        await p.fill('.screen [name=title]', 'Review launch');
        await p.click('.screen .primary');
        await synced(p);
        const original = await p.evaluate(() => task().id);
        await p.evaluate(() => action('new'));
        await p.fill('.screen [name=title]', 'Review follow-up');
        await p.click('.screen .primary');
        await synced(p);
        const other = await p.evaluate(() => task().id);
        await p.evaluate((n) => openTask(n), original);
        // Hold the first personal store open until we have checked the controls.
        if (!team) await p.evaluate(() => {
          const open = indexedDB.open.bind(indexedDB);
          indexedDB.open = (name, ...args) => {
            const request = open(name, ...args);
            if (name === 'veritas-recordings-v1') {
              delete indexedDB.open;
              request.addEventListener('success', (event) => {
                event.stopImmediatePropagation();
                window.finishOpeningClips = () => request.onsuccess(event);
              }, { once: true });
            }
            return request;
          };
        });
        const open = async (hold = false) => {
          await p.getByRole('button', { name: 'Task actions', exact: true }).click();
          await p.getByRole('button', { name: 'Record demo', exact: true }).click();
          if (hold) {
            await p.waitForFunction(() => typeof window.finishOpeningClips === 'function');
            const controls = p.locator('[data-clip],[data-backup],[data-restore]');
            assert.deepEqual(await controls.evaluateAll(els => els.map(el => el.disabled)), [true, true, true]);
            await p.evaluate(() => window.finishOpeningClips());
          }
          await p.waitForSelector('[data-clip]:enabled');
          if (hold) assert.equal(await p.locator('[data-backup]:enabled,[data-restore]:enabled').count(), 2);
        };
        await open(!team);
        const movie = { name: 'test.mp4', mimeType: 'video/mp4', buffer: clip };
        const json = (video) => ({
          name: 'guide.json',
          mimeType: 'application/json',
          buffer: Buffer.from(
            JSON.stringify({
              version: 1,
              video,
              title: 'Launch task',
              audience: 'Owners',
              steps: [
                {
                  title: 'Check pricing',
                  action: 'Open pricing',
                  outcome: 'Saved',
                  note: 'Verify the annual plan.',
                  time: 2,
                },
              ],
            })
          ),
        });
        await p.locator('[data-clip]').setInputFiles([movie, json('wrong')]);
        assert.equal(uploads, 0);
        if (team) await submit();
        await p.getByText('Choose the guide.json saved with this video.').waitFor();
        assert.equal(uploads, 0);
        assert.ok(clip.length > 256 * 1024);
        for (const text of ['null', '{']) {
          await p
            .locator('[data-clip]')
            .setInputFiles([movie, { ...json('wrong'), buffer: Buffer.from(text) }]);
          if (team) await submit();
          await p.getByText('Choose the guide.json saved with this video.').waitFor();
          assert.equal(uploads, 0);
        }
        assert.equal(await p.locator('[data-play]').count(), 0);
        for (let i = 0; i < 2; i++) {
          await p
            .locator('[data-clip]')
            .setInputFiles(
              i ? movie : [movie, json(createHash('sha256').update(clip).digest('hex'))]
            );
          if (team) await submit();
          await p.getByText('Video attached.', { exact: true }).waitFor();
        }
        await p.reload();
        await open();
        await p.getByText('Attach to another issue').click();
        await p.locator('[data-target]').selectOption(String(other));
        await p.locator('[data-moment]').selectOption('2');
        for (let retry = 0; retry < 2; retry++) {
          await p.getByRole('button', { name: 'Attach recording' }).click();
          await p.getByText('Attached to VK-' + other + '.', { exact: true }).waitFor();
        }
        await p.locator('[data-target]').selectOption('new');
        await p.getByLabel('New task title').fill('Review new take');
        let dropped=false;
        if (team) await p.route('**/api/recordings',async route=>{
          if(!dropped && route.request().postDataJSON()?.action==='link'){
            const response=await route.fetch();
            assert.equal(response.ok(),true);
            dropped=true;
            return route.abort('failed');
          }
          return route.continue();
        });
        await p.getByRole('button',{name:'Create task and attach'}).click();
        await p.waitForFunction(()=>db.tasks.some(t=>t.title==='Review new take'));
        const added=await p.evaluate(()=>db.tasks.find(t=>t.title==='Review new take').id);
        if(team){
          await p.getByText(/was saved. Check the recording and retry/).waitFor();
          assert.ok(dropped);
          assert.equal(await p.locator('[data-target]').inputValue(),String(added));
          await p.getByRole('button',{name:'Attach recording'}).click();
        }
        await p.getByText('Attached to VK-'+added+'.',{exact:true}).waitFor();
        await p.getByRole('button',{name:'Attach recording'}).click();
        assert.equal(await p.evaluate(()=>db.tasks.filter(t=>t.title==='Review new take').length),1);
        await p.getByText('Launch task · Owners').click();
        await p.getByText('Verify the annual plan.').waitFor();
        await p.getByText('Play at 00:00:02').click();
        await p.waitForFunction(() => document.querySelector('video')?.currentTime >= 2);
        await p.waitForFunction(() => document.querySelector('video')?.videoWidth);
        assert.equal(await p.locator('[data-play]').count(), 1);
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.equal(uploads, team ? 2 : 0);
        const player = p.locator('[data-clips] video');
        await player.evaluate(async video => {
          video.pause();
          const done = new Promise(resolve => video.addEventListener('seeked', () => resolve(), {once:true}));
          video.currentTime = 4;
          await done;
        });
        await p.reload();
        await p.waitForSelector('header');
        await p.evaluate(n => openTask(n), original);
        await open();
        await p.locator('[data-play]').click();
        await p.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
        const resumed = await player.evaluate(video => { video.pause(); return video.currentTime; });
        assert.ok(resumed >= 4 && resumed < 5, 'Expected resume at 4s, got ' + resumed);
        await p.click('[data-clips] [data-remove]');
        await p.getByText('Link removed.', { exact: true }).waitFor();
        assert.equal(await p.locator('[data-play]').count(), 0);
        await p.reload();
        await p.waitForSelector('header');
        await p.evaluate(n=>openTask(n),added);
        await open();
        await p.locator('[data-play]').waitFor();
        assert.equal(await p.locator('[data-play]').count(),1);
        await p.reload();
        await p.waitForSelector('header');
        await p.evaluate((n) => {
          openTask(n);
          switchSection('Results');
        }, other);
        await p.evaluate(()=>{task().importRef={origin:'github',repo:'example/launch',externalId:'23'};});
        await p.getByRole('button', { name: 'Task recordings', exact: true }).click();
        await p.getByText('Prepare GitHub update').click();
        await p.getByText('https://github.com/example/launch/issues/23',{exact:true}).waitFor();
        const comment=await p.getByLabel('Issue comment').inputValue();
        const base='demo-'+createHash('sha256').update(clip).digest('hex').slice(0,8);
        assert.equal(comment,'Watch '+base+'.mp4 at 00:00:02. Follow the steps in '+base+'.txt.');
        const guide=await p.getByLabel('Guide without notes').inputValue();
        assert.match(guide,/Check pricing/);
        assert.doesNotMatch(guide,/Verify the annual plan/);
        const saved=p.waitForEvent('download');
        await p.getByText('Download '+base+'.txt').click();
        assert.equal((await saved).suggestedFilename(),base+'.txt');
        assert.equal(exports, 0);
        const movieDownload = p.waitForEvent('download');
        await p.getByText('Download '+base+'.mp4').click();
        const { readFile } = await import('node:fs/promises');
        assert.deepEqual(await readFile(await (await movieDownload).path()), clip);
        assert.equal(exports, team ? 1 : 0);
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await p.getByText('Prepare GitHub update').click();
        await p.locator('[data-play]').click();
        await p.waitForFunction(() => document.querySelector('video')?.currentTime >= 2);
        assert.equal(await p.locator('[data-play]').count(), 1);
        assert.equal(uploads, team ? 2 : 0);
        const video = p.locator('[data-clips] video');
        await video.evaluate(v=>{v.pause(); v.currentTime=3;});
        await p.getByRole('button',{name:'Reference this moment'}).press('Enter');
        const reference = p.getByLabel('Review reference');
        await reference.waitFor();
        assert.equal(await reference.inputValue(),'VK-'+other+' · Video '+base.slice(5)+' · 00:00:03');
        assert.ok(await reference.evaluate(el=>document.activeElement===el&&el.selectionEnd===el.value.length));
        await p.locator('[data-clip]').setInputFiles({...movie,buffer:corrected});
        if (team) await submit();
        await p.getByText('Video attached.',{exact:true}).waitFor();
        assert.equal(await p.locator('[data-play]').count(),2);
        const list = await p.locator('[data-clips]').innerText();
        for(const bytes of [clip,corrected]) assert.ok(list.includes(createHash('sha256').update(bytes).digest('hex').slice(0,8)));
        await p.close();
      }
    }
  );

test('the manual issue handoff catches local paths inside guide text', async () => {
  const { hasLocalPath } = await import('../public/clip-guide.js');
  for (const text of ['See “/Users/Sam/draft”', 'Open (~/Movies/demo)', 'File=../draft',
    'View file:///tmp/check', 'Save to C:/Work', 'See ./draft']) assert.ok(hasLocalPath(text), text);
  assert.equal(hasLocalPath('Open https://example.org/help and select Review.'), false);
});
