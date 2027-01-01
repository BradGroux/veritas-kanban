import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch } from './support.js';
test('offline video plays, shares bytes, survives retries and removal of one link', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const p = await browser.newPage();
  await p.goto(server.url + '/?personal');
  await p.waitForSelector('header');
  await p.evaluate(async () => {
    const { openRecordingStore } = await import('/recording-store.js');
    window.openClips = openRecordingStore;
  });
  await p.context().setOffline(true);
  const report = await p.evaluate(async () => {
    let enabled = true;
    const allow = () => enabled;
    let store = await openClips('demo', allow);
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(30);
    const chunks = [];
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 8000000 });
    rec.ondataavailable = (e) => chunks.push(e.data);
    const finished = new Promise((r) => (rec.onstop = r));
    rec.start();
    const img = ctx.createImageData(640, 360);
    for (let i = 0; i < 35; i++) {
      for (let j = 0; j < img.data.length; j += 4) {
        img.data[j] = Math.random() * 255;
        img.data[j + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      await new Promise((r) => setTimeout(r, 40));
    }
    rec.stop();
    await finished;
    stream.getTracks().forEach((t) => t.stop());
    const clip = new Blob(chunks, { type: 'video/webm' });
    const refs = await Promise.all([1, 2, 1].map((task) => store.save(task, clip)));
    const video = document.createElement('video');
    video.muted = true;
    video.src = URL.createObjectURL(await store.access(refs[0]));
    await video.play();
    const width = video.videoWidth;
    video.pause();
    URL.revokeObjectURL(video.src);
    const fail = async (fn) => {
      try {
        await fn();
        return false;
      } catch {
        return true;
      }
    };
    const canceled = await fail(() => store.save(3, clip, AbortSignal.abort()));
    await store.access(refs[0], 'unlink');
    const removed = await fail(() => store.access(refs[0]));
    const retained = (await store.access(refs[1])).size;
    enabled = false;
    const denied = await Promise.all(
      ['play', 'seek', 'export', 'thumbnail', 'unlink'].map((a) =>
        fail(() => store.access(refs[1], a))
      )
    );
    enabled = true;
    const estimate = navigator.storage.estimate;
    navigator.storage.estimate = async () => ({ quota: 1, usage: 1 });
    const full = await fail(() => store.save(3, new Blob([clip, 'x'], { type: clip.type })));
    navigator.storage.estimate = estimate;
    const measurements = [];
    await store.access(refs[1], 'unlink');
    for (const n of [1, 10, 100]) {
      const begin = performance.now();
      for (let i = measurements.at(-1)?.n || 0; i < n; i++)
        await store.save(2, new Blob([clip, String(i)], { type: clip.type }));
      const saved = performance.now();
      store.close();
      store = await openClips('demo', allow);
      const rows = await store.list(2);
      const elapsed = performance.now() - saved;
      const blobs = await Promise.all(rows.map((ref) => store.access(ref)));
      measurements.push({
        n,
        count: rows.length,
        bytes: blobs.reduce((s, b) => s + b.size, 0),
        saveBatchMs: saved - begin,
        reopenListMs: elapsed,
      });
    }
    store.close();
    return {
      width,
      retained,
      canceled,
      removed,
      denied,
      full,
      measurements,
      ids: refs.map((r) => r.id),
    };
  });
  console.log(report.measurements);
  assert.ok(report.retained > 262144);
  assert.equal(report.width, 640);
  assert.ok(report.canceled && report.removed && report.denied.every(Boolean) && report.full);
  assert.equal(new Set(report.ids).size, 1);
  assert.deepEqual(
    report.measurements.map((m) => m.count),
    [1, 10, 100]
  );
});

test('offline backup restores shared links atomically and rejects corrupted or misplaced files', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const p = await browser.newPage();
  await p.goto(server.url + '/?personal');
  await p.waitForSelector("header");
  await p.evaluate(async () => {
    window.openClips = (await import('/recording-store.js')).openRecordingStore;
  });
  await p.context().setOffline(true);
  const result = await p.evaluate(async () => {
    let enabled = true;
    const store = await openClips('a', (task) => enabled || task === 1);
    const other = await openClips('b', () => true);
    const video = (text) => new Blob([text], { type: 'video/webm' });
    const one = await store.save(1, video('shared'));
    const two = await store.save(2, video('shared'));
    const three = await store.save(2, video('second'));
    const file = await store.backup([1, 2]);
    for (const ref of [one, two, three]) await store.access(ref, 'unlink');
    const failed = async (promise) =>
      promise.then(
        () => false,
        () => true
      );
    const wrong = await failed(other.restore(file));
    const corrupt = await failed(store.restore(new Blob([file.slice(0, -1), '!'])));
    const canceled = await failed(store.restore(file, AbortSignal.abort()));
    enabled = false;
    const denied = await failed(store.restore(file));
    enabled = true;
    const before = (await store.list(1)).length + (await store.list(2)).length;
    const count = await store.restore(file);
    await store.restore(file);
    await store.access(one, 'unlink');
    const text = await (await store.access(two)).text();
    const after = (await store.list(2)).length;
    store.close();
    other.close();
    return { wrong, corrupt, canceled, denied, before, count, text, after };
  });
  assert.deepEqual(result, {
    wrong: true,
    corrupt: true,
    canceled: true,
    denied: true,
    before: 0,
    count: 2,
    text: 'shared',
    after: 2,
  });
});
