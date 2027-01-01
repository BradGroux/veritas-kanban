import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Task controls, workflow state and unavailable records ' + dark, async (t) => {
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
      const out = [],
        toastText = () => document.querySelector('#toast').textContent;
      const row = db.tasks[0];
      p = row.p;
      go('project');
      const rows = orderedTasks();
      openTask(rows.at(-2).id);
      adjacentTask(1);
      out.push(document.activeElement.closest('.task-nav') !== null);
      openTask(row.id);
      row.minutes = 17;
      view = 2;
      reportProject = -1;
      out.push(reports().includes('17 min'));
      row.s = 2;
      row.checks = [];
      row.block = '';
      row.reviewer = 999;
      row.requirements = [];
      delete row.gate;
      delete row.links;
      out.push(detail().includes('Assign an eligible reviewer'));
      move(row, 3);
      out.push(toastText());
      row.s = 1;
      row.reviewer = -1;
      row.procedure = procedures()[0];
      row.events.push([me, 'Stopped', Date.now(), 'work-cancelled']);
      taskSection = 'Plan';
      render();
      out.push(drawerSummary(row).includes('section:Workflow'));
      action('more');
      out.push(!!document.querySelector('#actions [data-a="section:Workflow"]'));
      closeActions();
      move(row, 2);
      out.push(toastText());
      row.events.pop();
      row.checks = [['Check price', true, 'Veritas']];
      out.push(workflowPanel(row).includes('Send to review'));
      taskSection = 'Run';
      out.push(drawerPanel(row).includes('taskSop'));
      taskSection = 'Plan';
      render();
      action('editCheck:0');
      out.push(!!document.querySelector('[name=stepHelper]'));
      const form = document.querySelector('[name=stepHelper]').form;
      form.requestSubmit();
      // Native focus restoration follows the board submit listener's redraw.
      await new Promise(resolve => setTimeout(resolve, 0));
      out.push(document.activeElement.dataset.a);
      await savingDone;
      row.bin = 'archive';
      switchSection('Chat');
      out.push(toastText());
      row.bin = '';
      api = async () => {
        throw Error('Offline');
      };
      switchSection('Handoff');
      await copyBrief(row);
      out.push(document.querySelector('[data-brief-status]')?.textContent);
      briefEditor.openBrief('brief', -1);
      out.push(toastText());
      out.push(
        sopForm({ ...procedures()[0], starterId: 'obsolete' }).includes('Starter version changed')
      );
      return out;
    });
    assert.deepEqual(out, [
      true,
      true,
      true,
      'Review the work before completing it.',
      true,
      true,
      'Resume the workflow first.',
      true,
      true,
      true,
      'editCheck:0',
      'Restore this task to start a chat.',
      'Couldn’t verify the current task. Reconnect and try again.',
      'Task unavailable.',
      true,
    ]);
  });
