import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Discussion, legacy routes, project actions and private drafts ' + dark, async (t) => {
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
          text = () => document.querySelector('#toast').textContent;
        go('inbox', 1);
        const form = document.querySelector('[data-form=message]');
        form.elements.title.value = 'Ready';
        form.requestSubmit();
        await savingDone;
        out.push(db.messages.at(-1)[1]);
        for (const name of ['operations', 'evidence', 'drift', 'scoring', 'policies']) {
          history.replaceState(null, '', '#legacy/' + name);
          openWorkspaceLink();
          out.push(
            !!document.querySelector('[data-a=close]') &&
              document.body.innerText.includes('Return to workspace')
          );
          returnFromScreen();
        }
        history.replaceState(null, '', location.pathname + location.search);
        go('library', 1);
        db.procedureDrafts = [{ ...procedures()[0] }];
        action('readSop:0');
        action('sopActions:0');
        out.push(document.querySelector('#actions')?.innerText.includes('Retire SOP'));
        closeActions();
        returnFromScreen();
        const sop = reopenEditor({ route: 'sop', draft: '0', fields: [] });
        out.push(!!sop);
        returnFromScreen();
        const link = URL.revokeObjectURL;
        let released = false;
        const timer = window.setTimeout;
        URL.revokeObjectURL = (url) => {
          released = url.startsWith('blob:');
          link(url);
        };
        window.setTimeout = (cb, ms, ...args) => (ms === 30000 ? cb() : timer(cb, ms, ...args));
        openResource('exportSkill', undefined, skillExample);
        window.setTimeout = timer;
        URL.revokeObjectURL = link;
        out.push(released);
        const row = db.tasks[0];
        p = row.p;
        go('project');
        db.archived = db.projects.map((_, i) => i).filter((i) => i !== p);
        boardKey({
          target: app.querySelector('main'),
          code: 'Digit2',
          altKey: true,
          preventDefault() {},
        });
        out.push(text());
        openTask(row.id);
        session.holders = { [row.id]: { state: 'Working' } };
        action('defer');
        out.push(text());
        delete session.holders;
        row.briefs = [
          { kind: 'draft', values: {}, outcomes: [], actor: 1, edition: 1 },
          { kind: 'submit', edition: 1, actor: 1 },
        ];
        row.reviewer = me;
        session.personal = false;
        briefEditor.openBrief('briefPreview', row.id);
        out.push(!document.querySelector('[name=reason]') &&
          document.body.innerText.includes('This decision history belongs to the original board.'));
        row.briefs.forEach(entry => { entry.workspace = session.workspace; });
        briefEditor.openBrief('briefPreview', row.id);
        out.push(!!document.querySelector('[name=reason]'));
        return out;
      }),
      [
        'Ready',
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        'Project unavailable.',
        'Finish or cancel the agent session before moving or archiving this task.',
        true,
        true,
      ]
    );
  });
