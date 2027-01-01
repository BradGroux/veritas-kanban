import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Goal changes, source references and demo plan ' + dark, async (t) => {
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
    const counts = await p.evaluate(() => {
      const project = db.demoIds.indexOf(1);
      db.archived = [project];
      const n = db.projects.length;
      loadDemo(1);
      return [n, db.projects.length, activeProject(project)];
    });
    assert.deepEqual(counts, [counts[0], counts[0], true]);
    await synced(p);
    const values = await p.evaluate(async () => {
      const { visibleControls } = await import('/demo-controls.js');
      const result = [];
      try {
        visibleControls('https://other.invalid');
      } catch (e) {
        result.push(e.message);
      }
      const row = db.tasks[0];
      openTask(row.id);
      const event = (kind, data) => ({
        id: crypto.randomUUID(),
        at: Date.now(),
        actor: db.accounts[me].id,
        task: row.id,
        kind,
        ...data,
      });
      const g = event('create', { title: 'Correct totals' }),
        check = event('add', { goal: g.id, title: 'Verify price', method: 'Test' });
      db.goalEvents = [g, check];
      row.sources = [{ name: 'report.txt', bytes: 'YQ==' }];
      render();
      switchSection('Goals');
      const edit = () => goalEditor(row, 'edit', g.id, check.id);
      edit();
      const form = document.querySelector('#actions form');
      result.push(form?.querySelector('textarea')?.value);
      if (form) {
        touchedForms.add(form);
        goalEditor(row, 'attach', g.id);
        result.push(
          document.querySelector('#actions form') === form,
          document.querySelector('#toast').textContent
        );
        closeActions();
        goalEditor(row, 'attach', g.id);
        result.push(!!document.querySelector('#actions select[name=target]'));
        closeActions();
      }
      goalEditor(row, 'record', g.id, check.id);
      const record = screens.at(-1).content.querySelector('form');
      result.push(record.querySelector('[name=source]').options[1].text);
      saveGoal(record, { ref0: 'file:///report' }, row);
      result.push(document.querySelector('#toast').textContent);
      const evidence = supportingEvidence(
        row,
        { source: 0, references: { Report: 'https://example.test/' } },
        new Map()
      );
      result.push(
        evidence.includes('report.txt'),
        new DOMParser().parseFromString(evidence, 'text/html').querySelector('a.trace-link')?.href === 'https://example.test/',
        supportingEvidence(row, { source: 4 }, new Map()).includes('File unavailable')
      );
      const missing = { ...row, bin: 'archive' };
      result.push(
        attemptLink(missing, {}),
        verificationPanel(missing).includes('Restore this task')
      );
      return result;
    });
    assert.deepEqual(values, [
      'Page changed.',
      'Verify price',
      true,
      'Save or cancel this edit first.',
      true,
      'report.txt',
      'Use an HTTP or HTTPS link without credentials.',
      true,
      true,
      true,
      'Attempt unavailable',
      true,
    ]);
    await p.reload();
    await p.waitForSelector('header');
    await p.evaluate(async () => {
      const x = document.createElement('button');
      x.disabled = true;
      x.textContent = 'Prepare release';
      document.querySelector('main').append(x);
      (await import('/demo-editor.js')).openPlanner();
    });
    await p.click('[data-plan=add]');
    await p.locator('input[name=control]').first().fill('Prepare release');
    await p.getByText('This control is unavailable.').waitFor();
    await p.setInputFiles('[data-load-plan]', {
      name: 'large.json',
      mimeType: 'application/json',
      buffer: Buffer.alloc(1048577),
    });
    await p.getByText(/Choose a valid version 1 demo plan/).waitFor();
  });
