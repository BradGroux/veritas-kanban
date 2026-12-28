import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Interrupted chat and offline handoff ' + dark, async (t) => {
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
    assert.deepEqual(
      await p.evaluate(async () => {
        const out = [],
          c = {
            id: 77,
            project: chatProject(),
            messages: [{ role: 'user', body: 'Check' }],
            archived: true,
          };
        db.chats = [c];
        threadId = c.id;
        archivedChats = true;
        drawChat();
        out.push(document.activeElement.dataset.a);
        closeChat();
        c.archived = false;
        archivedChats = false;
        let reject,
          actions = [];
        window.webkit = {
          messageHandlers: {
            personalAgent: {
              postMessage: ({ action }) => {
                actions.push(action);
                if (action === 'send') return new Promise((_, r) => (reject = r));
              },
            },
          },
        };
        c.pending = { requestId: crypto.randomUUID(), engine: 'Pi', mode: 'chat' };
        const wait = watchTurn(c, { tasks: [] });
        await cancelTurn(c);
        reject(Error('Agent quit'));
        await wait;
        out.push(actions, c.notice, !c.pending, !pendingTurns.has(c.id));
        api = async () => {
          throw Error('Disconnected');
        };
        showShift();
        return out;
      }),
      ['toggleChat', ['send', 'cancel'], 'Agent quit', true, true]
    );
    await p.getByText(/Could not verify or copy/).waitFor();
    await p.reload();
    await p.waitForSelector('header');
    await synced(p);
    await p.keyboard.press('Alt+p');
    await p.click('.import-start');
    await p.fill('.issue-import textarea', 'Issue key,Summary\nQA-1,Check launch');
    await p.click('#preview-import');
    assert.deepEqual(
      await p.evaluate(async () => {
        const select = document.querySelectorAll('#mapping select');
        select[0].value = select[1].value;
        select[0].dispatchEvent(new Event('change', { bubbles: true }));
        const alert = document.querySelector('.issue-import [role=alert]');
        const out = [alert.textContent];
        select[0].value = '0';
        select[0].dispatchEvent(new Event('change', { bubbles: true }));
        const apply = document.querySelector('#apply-import');
        const { parseIssues, applyIssues } = await import('/imports.js');
        const source = parseIssues(
          document.querySelector('.issue-import [name=format]').value,
          'Issue key,Summary\nQA-1,Check launch'
        );
        applyIssues(
          db,
          +document.querySelector('.issue-import [name=destination]').value,
          source,
          [0, 1],
          '',
          crypto.randomUUID()
        );
        await apply.onclick();
        out.push(alert.textContent);
        const dest = document.querySelector('.issue-import [name=destination]');
        dest.onchange();
        document.querySelector('#past button').click();
        db.tasks.find((t) => t.importRef).title = 'Edited after preview';
        await apply.onclick();
        out.push(alert.textContent);
        return out;
      }),
      ['Map two different columns.', 'No new issues to import.', 'Review the batch again.']
    );
  });
