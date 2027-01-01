import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch } from './support.js';

for (const theme of ['light', 'dark'])
  test('Recording changes respect cancellation and task removal in ' + theme, async (t) => {
    const server = await start();
    t.after(() => server.close());
    const browser = await launch();
    t.after(() => browser.close());
    const p = await browser.newPage({ colorScheme: theme });
    await p.goto(server.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate((dark) => {
      if (isDark(db) !== dark) action('theme');
    }, theme === 'dark');
    await p.waitForSelector(theme === 'dark' ? 'body.dark' : 'body:not(.dark)');
    const result = await p.evaluate(async () => {
      const { openRecordingStore: open } = await import('/recording-store.js');
      const failure = async (p) =>
        p.then(
          () => 'unexpected success',
          (e) => e.message
        );
      let active = true;
      const store = await open('draft', () => active);
      const clip = new Blob(['sample'], { type: 'video/mp4' });
      const invalid = await failure(open('', () => true));
      const empty = await failure(store.save(2, new Blob()));
      const unknown = await failure(store.access({}));
      const original = navigator.storage.estimate;
      navigator.storage.estimate = async () => ({});
      const estimate = await failure(store.save(2, clip));
      navigator.storage.estimate = original;
      const ref = await store.save(2, clip);
      const backup = await store.backup([2]);
      await store.access(ref, 'unlink');
      const race = async (op, change) => {
        const previous = IDBObjectStore.prototype.getKey;
        IDBObjectStore.prototype.getKey = function (...args) {
          const request = previous.apply(this, args);
          queueMicrotask(change);
          return request;
        };
        try {
          return await failure(op());
        } finally {
          active = true;
          IDBObjectStore.prototype.getKey = previous;
        }
      };
      const cancelled = [];
      for (const op of [(s) => store.save(2, clip, s), (s) => store.restore(backup, s)]) {
        const controller = new AbortController();
        cancelled.push(
          await race(
            () => op(controller.signal),
            () => controller.abort()
          )
        );
      }
      const restore = await race(
        () => store.restore(backup),
        () => (active = false)
      );
      const save = await race(
        () => store.save(2, clip),
        () => (active = false)
      );
      const after = (await store.list(2)).length;
      await store.restore(backup);
      const unlink = await race(
        () => store.access(ref, 'unlink'),
        () => (active = false)
      );
      const retained = (await store.list(2)).length;
      store.close();
      return {
        invalid,
        empty,
        unknown,
        estimate,
        cancelled,
        restore,
        save,
        after,
        unlink,
        retained
      };
    });
    const stopped = 'Recording change canceled.';
    assert.deepEqual(result, {
      invalid: 'Choose a personal board.',
      empty: 'Choose a video.',
      unknown: 'Unknown recording.',
      estimate: 'Storage estimate unavailable.',
      cancelled: [stopped, stopped],
      restore: stopped,
      save: stopped,
      after: 0,
      unlink: stopped,
      retained: 1
    });
  });
