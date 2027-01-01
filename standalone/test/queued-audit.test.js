import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Conflicting edits during reconciliation ' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    p.setDefaultTimeout(4000);
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    await p.evaluate(() => loadDemo(1));
    await synced(p);
    const out = await p.evaluate(async () => {
      const out = [];
      const original = await api('state');
      const next = structuredClone(original);
      next.revision++;
      next.shared.tasks[0].title = 'Updated remotely';
      api = async (path) => {
        if (path === 'state') return next;
        throw Object.assign(Error('Conflict'), { status: 409 });
      };
      db.tasks[0].title = 'Local price';
      save();
      await savingDone;
      const panel = document.querySelector('[data-save-failure]');
      const choice = panel.querySelector('.conflict-choice input');
      choice.click();
      pending.push({ data: structuredClone(db) });
      panel.querySelector('.primary').click();
      out.push(panel.querySelector('p').textContent);
      panel.remove();
      pending.length = 0;
      queued = null;
      failed = false;
      const entry = { data: structuredClone(db) };
      const dependent = structuredClone(db);
      dependent.projects.push('New project');
      pending.push({ data: dependent });
      const review = await prepareConflict(entry);
      try {
        review.accept(review.plan.changes);
      } catch (e) {
        out.push(e.message);
      }
      pending.length = 0;
      api = async (path) => {
        if (path === 'state') throw Error('Read interrupted');
        throw Object.assign(Error('Conflict'), { status: 409 });
      };
      save();
      await savingDone;
      out.push(document.querySelector('[data-save-failure] p').textContent, failed);
      return out;
    });
    assert.deepEqual(out, [
      'More edits are waiting. Download your copy before reloading.',
      'Another queued edit depends on this change. Download your copy before reloading.',
      'Read interrupted',
      true,
    ]);
  });
