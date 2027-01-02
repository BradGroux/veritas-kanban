import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced } from './support.js';
test('on-device dictation stays editable, never assigns or sends, and speaks only the saved status', async (t) => {
  const b = await launch();
  t.after(() => b.close());
  for (const personal of [true, false]) {
    const s = await start();
    t.after(() => s.close());
    const p = await b.newPage({ viewport: { width: personal ? 390 : 1280, height: 820 } });
    p.setDefaultTimeout(3500);
    await p.addInitScript(() => {
      window.SpeechRecognition = class {
        static available(options) {
          if (!options.processLocally) throw Error();
          return window.support ?? 'available';
        }
        get processLocally() {
          return this.local;
        }
        set processLocally(value) {
          this.local = value;
        }
        start() {
          if (!this.local) throw Error();
          window.listener = this;
          this.onstart();
        }
        abort() {
          this.aborted = true;
          this.onend();
        }
      };
      Object.defineProperty(window, 'speechSynthesis', {
        value: {
          getVoices: () => [
            { lang: 'en-US', localService: false },
            { lang: 'en-US', localService: true },
          ],
          speak(u) {
            window.said = u;
          },
          cancel() {
            window.stopped = true;
          },
        },
      });
      window.SpeechSynthesisUtterance = class {
        constructor(text) {
          this.text = text;
        }
      };
      window.say = (text) =>
        listener.onresult({
          results: [{ isFinal: true, 0: { confidence: 0.52, transcript: text } }],
        });
    });
    if (personal) {
      await p.goto(s.url + '/?personal');
      await p.waitForFunction(() => navigator.serviceWorker.controller);
      await p.context().setOffline(true);
    } else await signup(p, s.url);
    await p.evaluate((d) => {
      if (isDark(db) !== d) action('theme');
    }, personal);
    await p.click('header [data-a=new]');
    const click = (name) => p.getByRole('button', { name, exact: true }).press('Enter');
    const title = p.locator('.screen [name=title]');
    await title.fill('Check');
    await click('Dictate title');
    await p.getByText(/Listening for/).waitFor();
    await click('Cancel dictation');
    await p.evaluate(() => say('Late reply'));
    assert.equal(await title.inputValue(), 'Check');
    await click('Dictate title');
    await p.evaluate(() => listener.onerror({ error: 'not-allowed' }));
    await p.getByText(/Microphone access denied/).waitFor();
    await click('Dictate title');
    await click('Create task');
    await p.getByText(/Finish or cancel/).waitFor();
    await title.fill('Keep changes');
    await p.evaluate(() => say('Ignored'));
    assert.equal(await title.inputValue(), 'Keep changes');
    await title.fill('Check');
    await click('Dictate title');
    await p.evaluate(() => say('launch pricing for Jo'));
    await p.getByText(/Is this the right title/).waitFor();
    assert.equal(await title.inputValue(), 'Check launch pricing for Jo');
    assert.equal(await p.evaluate(() => db.tasks.length), 0);
    const owner = p.locator('.screen [name=assignee]');
    if (personal) {
      // The board has one person, so there is no owner to ask about.
      assert.equal(await p.getByText(/own this task/).count(), 0);
      assert.equal(await owner.inputValue(), '0');
    } else {
      await p.getByText(/Who should own this task/).waitFor();
      await owner.selectOption('0');
      await p.getByText(/Should .+ own this task/).waitFor();
      await owner.selectOption('-1');
    }
    await title.fill('Check launch pricing');
    const receipts = [];
    if (!personal) {
      await synced(p);
      p.on('response', response => {
        if (response.url().endsWith('/api/save') && response.ok())
          receipts.push(response.request().postDataJSON().mutation);
      });
      await p.context().setOffline(true);
    }
    await click('Create task');
    if (!personal) {
      await p.getByText(/Offline. Keep this tab open/).waitFor();
      assert.deepEqual(receipts, []);
      await p.context().setOffline(false);
      await p.locator('[data-save-failure]').waitFor({ state: 'detached' });
    }
    await synced(p);
    if (!personal) {
      assert.equal(receipts.length, 1);
      assert.ok(receipts[0]);
    }
    assert.deepEqual(await p.evaluate(() => db.tasks.map((t) => [t.title, t.owner])), [
      ['Check launch pricing', personal ? 0 : -1],
    ]);
    await click('Task actions');
    await click('Read status aloud');
    assert.deepEqual(await p.evaluate(() => [said.text, said.voice.localService]), [
      'VK-1 · To do',
      true,
    ]);
    await click('Stop reading');
    assert.ok(await p.evaluate(() => stopped));
    await click('Read status aloud');
    await p.evaluate(() => said.onerror());
    await p.getByText(/Stopped. VK-1/).waitFor();
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.close();
  }
});

test('a blocked browser microphone leaves an editable private draft without an install or upload', async t => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const colorScheme of ['light','dark']) {
    const context = await browser.newContext({permissions:[], colorScheme, viewport:{width:390,height:820}});
    const p = await context.newPage();
    p.setDefaultTimeout(3500);
    await p.goto(host.url+'/?personal');
    await p.waitForFunction(() => navigator.serviceWorker.controller);
    await p.click('header [data-a=new]');
    const title = p.locator('.screen [name=title]');
    await title.fill('Review invoice');
    assert.equal(await p.evaluate(async () => (await navigator.permissions.query({name:'microphone'})).state), 'denied');
    await context.setOffline(true);
    const attempts = [];
    p.on('request', req => { if (req.method() !== 'GET') attempts.push(req.url()); });
    const dictate = p.getByRole('button',{name:'Dictate title'});
    const supported = await p.evaluate(() => {
      const api = window.SpeechRecognition || window.webkitSpeechRecognition;
      return Boolean(api?.available && 'processLocally' in api.prototype);
    });
    assert.equal(await dictate.isVisible(), supported);
    t.diagnostic(colorScheme + (supported ? ' · on-device API, permission denied' : ' · text only'));
    if (supported) {
      await dictate.press('Enter');
      await p.getByRole('status').filter({hasText:/Microphone access denied/}).waitFor();
    }
    assert.equal(await title.inputValue(), 'Review invoice');
    await title.fill('Review invoice total');
    assert.equal(await p.evaluate(() => db.tasks.length), 0);
    assert.deepEqual(attempts, []);
    await context.close();
  }
});
