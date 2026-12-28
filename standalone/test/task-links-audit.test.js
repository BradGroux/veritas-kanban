import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Missing links and handoff state ' + dark, async (t) => {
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
    const messages = await p.evaluate(async () => {
      const result = [],
        old = toast;
      toast = (x) => result.push(x);
      const row = db.tasks[0];
      const link = (k) => {
        history.replaceState(null, '', '#task/' + row.id + '?tab=' + k);
        openTaskLink();
      };
      try {
        for (const k of [
          'results&attempt=missing',
          'results&check=missing',
          'history&decision=missing',
          'bad-tab',
        ])
          link(k);
        const dialog = document.createElement('dialog');
        document.body.append(dialog);
        dialog.showModal();
        link('plan');
        history.replaceState(null, '', '#legacy/evidence');
        openWorkspaceLink();
        dialog.close();
        dialog.remove();
        action('homeTask:999999:Run');
        action('openDeliverySource:missing');
        const original = db.accounts[me].role;
        db.accounts[me].role = 'viewer';
        action('newSop');
        result.push(libraryContentForReviewer());
        function libraryContentForReviewer() {
          const v = view;
          view = 1;
          const value = libraryContent().includes('data-a="catalog"');
          view = v;
          return value;
        }
        db.accounts[me].role = original;
        const click = HTMLInputElement.prototype.click,
          read = FileReader.prototype.readAsDataURL;
        try {
          HTMLInputElement.prototype.click = function () {
            Object.defineProperty(this, 'files', { value: [new File(['demo'], 'notes.txt')] });
            this.onchange();
          };
          FileReader.prototype.readAsDataURL = function () {
            this.onerror();
          };
          chooseSource(task());
          FileReader.prototype.readAsDataURL = function () {
            db.accounts[me].role = 'viewer';
            this.onload();
          };
          chooseSource(task());
        } finally {
          db.accounts[me].role = original;
          HTMLInputElement.prototype.click = click;
          FileReader.prototype.readAsDataURL = read;
        }
        result.push(
          decisionChecks(task(), { goalCount: 9999 }).includes('unavailable'),
          handoffPanel({ ...task(), bin: 'archive' }).includes('Restore')
        );
        const backup = task().bin;
        for (const bin of ['backlog', 'archive']) {
          task().bin = bin;
          action('more');
          result.push(document.querySelector('#actions [data-a=restore]')?.textContent.trim());
          closeActions();
        }
        task().bin = backup;
        const h = {
          session: 'trial',
          state: 'Working',
          browser: 'local',
          mine: false,
          agent: 'test',
          transfers: [
            {
              mine: true,
              requester: 'Sam',
              id: 'ticket',
              created: Date.now() - 35000,
              status: 'Pending',
            },
          ],
        };
        session.holders = { [id]: h };
        const panel = document.createElement('vk-transfer');
        panel.dataset.task = id;
        document.body.append(panel);
        const originalApi = api,
          sync = syncWorkspace;
        let actions = [];
        try {
          api = async (k, v) => {
            actions.push([k, v.action, v.id]);
            throw Error('Request failed');
          };
          syncWorkspace = async () => {};
          for (const kind of ['cancel', 'recover'])
            await panel.onclick({ target: panel.querySelector('[data-transfer=' + kind + ']') });
          result.push(actions, !panel.busy);
        } finally {
          api = originalApi;
          syncWorkspace = sync;
          panel.remove();
        }
        p = -1;
        history.replaceState(null, '', '#legacy/backlog');
        openWorkspaceLink();
        result.push(page);
      } finally {
        toast = old;
      }
      return result;
    });
    assert.deepEqual(messages, [
      'Evidence unavailable.',
      'Evidence unavailable.',
      'Decision unavailable.',
      'This section is unavailable. Opened Plan.',
      'Finish your edit before opening a task link.',
      'Finish your edit before opening a workspace link.',
      'Task unavailable.',
      'The source is unavailable.',
      'Your role cannot edit shared work.',
      true,
      'Unable to read this file.',
      'Task changed. Choose the file again.',
      true,
      true,
      'Plan task',
      'Restore to board',
      'Request failed',
      'Request failed',
      [
        ['agent/handoff', 'cancel', 'ticket'],
        ['agent/handoff', 'recover', 'ticket'],
      ],
      true,
      'Choose an active project to see its tasks.',
      'archive',
    ]);
  });
