import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Failed moves and role changes ' + dark, async (t) => {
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
    assert.deepEqual(await p.evaluate(() => {
      const t = db.tasks[0];
      openTask(t.id);
      const original = t.events;
      const counts = [0, 1, 2].map(n => {
        t.events = Array.from({ length: n }, () => [me, 'Edited', 'Today']);
        switchSection('History');
        return document.querySelector('.task-metrics').textContent.split(' · ').pop();
      });
      t.events = original;
      go('project');
      return [counts, [0, 1, 2, 3].map(n => historyDisplay('s', n)),
        historyDisplay('p', 0) === db.projects[0]];
    }), [['0 updates', '1 update', '2 updates'], ['To do', 'In progress', 'In review', 'Done'], true]);
    const result = await p.evaluate(async () => {
      const out = [],
        row = db.tasks[0];
      row.bin = 'backlog';
      returnToBoard(row);
      const form = document.querySelector('dialog[open] form'),
        dest = form.elements.destination;
      async function submit() {
        await form.onsubmit({ preventDefault() {} });
        out.push(form.querySelector('[role=alert]').textContent);
      }
      failed = true;
      await submit();
      failed = false;
      dest.selectedIndex = -1;
      await submit();
      dest.selectedIndex = 0;
      row.bin = ''; // change the saved record independently of the open form
      form.closest('dialog').remove();
      returnToBoard({ ...row, bin: 'backlog' });
      const other = document.querySelector('dialog[open] form');
      await other.onsubmit({ preventDefault() {} });
      out.push(other.querySelector('[role=alert]').textContent);
      row.bin = 'backlog';
      const ids = [];
      api = async (path, data) => {
        if (path === 'state') throw Error('Unavailable');
        ids.push(data.mutation);
        throw Object.assign(Error('Conflict'), { status: 409 });
      };
      await other.onsubmit({ preventDefault() {} });
      out.push(
        other.querySelector('[role=alert]').textContent,
        other.querySelector('button').textContent,
        other.elements.destination.disabled
      );
      latestWorkspace = async () => ({ shared: { tasks: [] } });
      await other.onsubmit({ preventDefault() {} });
      out.push(
        ids.length === 2 && ids[0] === ids[1],
        other.querySelector('button').disabled,
        document.activeElement.textContent
      );
      return out;
    });
    assert.deepEqual(result, [
      'Finish saving your other changes first.',
      'Choose an active project.',
      'Reload to see the current task.',
      'Couldn’t confirm the move. Retry to check the same request.',
      'Retry',
      true,
      true,
      true,
      'Close',
    ]);
    await p.reload();
    await p.waitForSelector('header');
    await synced(p);
    assert.deepEqual(
      await p.evaluate(async () => {
        const out = [];
        let lost = 0;
        leaveSession = () => lost++;
        api = async () => ({ login: true });
        try {
          await latestWorkspace();
        } catch (e) {
          out.push(e.message, lost);
        }
        const row = db.tasks[0];
        openTask(row.id);
        const info = {
          ...session,
          accounts: structuredClone(db.accounts),
          slot: me,
          shared: { tasks: [] },
        };
        api = async () => info;
        info.accounts[me].role = 'viewer';
        try {
          await latestWorkspace({
            close() {
              out.push('closed');
            },
          });
        } catch (e) {
          out.push(e.message);
        }
        info.accounts[me].role = db.accounts[me].role;
        api = async (path) =>
          path === 'history'
            ? { rows: [{ delta: { title: ['Original', 'Updated'] }, at: Date.now(), revision: 1 }] }
            : info;
        await fieldHistory();
        const panel = document.querySelector('[data-field-history]');
        const compare = panel.querySelector('.history-list button');
        await compare.onclick();
        out.push(panel.querySelector('[role=status]').textContent);
        info.shared = structuredClone(db);
        await compare.onclick();
        await panel.querySelector('.history-list button').onclick();
        out.push(document.querySelector('#toast').textContent);
        return out;
      }),
      ['Access changed.', 1, 'closed', 'Access changed.', 'Task unavailable.', 'Title restored.']
    );
  });
