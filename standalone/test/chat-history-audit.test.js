import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Task context, review preview and history retries ' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    p.setDefaultTimeout(5000);
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    await p.evaluate(() => loadDemo(1));
    await synced(p);
    const checks = await p.evaluate(async () => {
      const { preview } = await import('/brief-model.js');
      const [one, two, three] = db.tasks;
      // Keep the dependency graph independent of the demo's task states.
      const taskSet = db.tasks.slice(0, 3).map(({ id, title, p }) =>
        ({ id, title, p, s: 0, bin: '', block: '' }));
      const dep = (target) => ({ kind: 'dependsOn', target });
      taskSet[0].links = [dep(two.id)];
      taskSet[1].links = [dep(three.id)];
      taskSet[2].links = [dep(98765)];
      const review = () =>
        preview({ ...db, tasks: taskSet }, { outcomes: [{ targets: [one.id] }] });
      const missing = review()['Needs a decision'][0].reason;
      taskSet[2].links = [dep(one.id)];
      const cycle = review()['Needs a decision'][0].reason;
      taskSet[2].links = [];
      taskSet[2].block = 'Awaiting confirmation';
      const blocked = review()['Needs a decision'][0].reason;
      taskSet[2].block = '';
      const ready = review().Reuse[0].reason;
      go('mine');
      go('chat');
      const workspace = chatOpen;
      closeChat();
      go('project', 5);
      const project = chatOpen;
      closeChat();
      openTask(one.id);
      go('chat');
      openTask(two.id);
      const follow = chatTask === two.id;
      minimizeChat();
      openTask(one.id);
      chatAction('chatResume');
      const resumed = chatTask === one.id;
      minimizeChat();
      chatScope = 98765;
      chatAction('chatResume');
      const stale = chatScope !== 98765;
      closeChat();
      go('chat');
      db.chats.push({
        id: 'arch',
        project: chatProject(),
        task: chatTask,
        title: 'Saved conversation',
        messages: [],
        archived: true,
      });
      chatAction('thread', 'arch');
      return [missing, cycle, blocked, ready, workspace, project, follow, resumed, stale];
    });
    assert.match(checks[0], /unavailable/);
    assert.match(checks[1], /cycle/);
    assert.match(checks[2], /Resolve the blocker/);
    assert.match(checks[3], /Wait for/);
    assert.deepEqual(checks.slice(4), [true, true, true, true, true]);
    await p.getByText('Restore to reply').click();
    await synced(p);
    assert.equal(await p.evaluate(() => selectedChat().archived), false);
    await p.evaluate(() => {
      const base = api;
      let n = 0;
      api = async (path, data) => {
        if (path === 'agent/controls') {
          if (!n++) throw Error('offline');
          return { instructions: 'Only review', revision: 1 };
        }
        return base(path, data);
      };
      engine = 'Local test';
      const f = dock.querySelector('form[data-form=chat]');
      f.querySelector('.cloud-preview')?.remove();
      addProviderPreview(f);
    });
    const summary = p.locator('.cloud-preview summary');
    await summary.click();
    await p.getByText('Preview unavailable. Reopen to retry.').waitFor();
    await summary.click();
    await summary.click();
    await p.locator('.cloud-preview pre').filter({ hasText: 'Only review' }).waitFor();
    await p.evaluate(() => {
      closeChat();
      const old = api;
      let next = 0;
      window.auditHistory = [];
      api = async (path, data) => {
        if (path !== 'history') return old(path, data);
        window.auditHistory.push(data.before ?? null);
        if (data.before && !next++) throw Error('Retry this page');
        return {
          rows: [{ seq: data.before ? 1 : 2, created: true, revision: 1, at: Date.now() }],
          more: !data.before,
        };
      };
      fieldHistory();
    });
    const older = p.getByText('Older changes', { exact: true });
    await older.click();
    await p.getByText('Retry this page').waitFor();
    await older.click();
    await older.waitFor({ state: 'detached' });
    assert.equal(await p.locator('.history-list section').count(), 2);
    assert.deepEqual(await p.evaluate(() => window.auditHistory), [null, 2, 2]);
  });
