import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Inline forms, stale permissions and backlog keyboard focus ' + dark, async (t) => {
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
    await p.getByRole('button', { name: 'New task', exact: true }).first().click();
    const form = p.locator('.screen form').first();
    await form.locator('[name=title]').fill('Verify tax codes');
    await form.locator('[name=kind]').selectOption('add');
    await form.locator('.type-editor input').fill('Finance review');
    await form.evaluate((f) => f.requestSubmit());
    assert.equal(await form.locator('[name=kind] option:checked').textContent(), 'Finance review');
    await synced(p);
    await form.locator('[data-private]').evaluate((b) => {
      b.closest('details').open = true;
      db.accounts[me].role = 'viewer';
      b.click();
      db.accounts[me].role = 'owner';
    });
    assert.ok(await form.locator('[data-share]').isHidden());
    await form.locator('[value=backlog]').click();
    await synced(p);
    assert.deepEqual(
      await p.evaluate(() => [
        page,
        view,
        document.activeElement.innerText.includes('Verify tax codes'),
      ]),
      ['project', 2, true]
    );
    const result = await p.evaluate(async () => {
      const out = [];
      const row = db.tasks.find((t) => !t.bin);
      p = row.p;
      go('project');
      openTask(row.id);
      for (const route of ['step', 'requirement']) {
        switchSection(route === 'step' ? 'Plan' : 'Results');
        action(route);
        const form = document.querySelector('[data-form="' + route + '"]');
        if (!form) throw Error(route + ' ' + taskSection);
        form.elements.title.value = 'Check tax';
        form.requestSubmit();
        await savingDone;
      }
      out.push(row.checks.at(-1)[0], row.requirements.at(-1).title);
      const link = reopenEditor({ route: 'linkTask', fields: [] });
      link.elements.target.selectedIndex = 1;
      db.accounts[me].role = 'viewer';
      link.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      out.push(document.querySelector('#toast').textContent);
      const count = db.tasks.length;
      addChild(row, { title: 'New item' });
      bulk = true;
      selected = [row.id];
      applyBulk({ owner: 0 });
      bulk = false;
      out.push(db.tasks.length === count);
      db.accounts[me].role = 'owner';
      go('project');
      const stale = reopenEditor({ route: 'bulkEdit', selection: [row.id], revision: -1 });
      out.push(!stale && !bulk);
      action('saveview');
      const f = document.querySelector('[data-form=saveview]');
      f.elements.title.value = 'Review';
      f.requestSubmit();
      await savingDone;
      out.push(db.views.at(-1).title);
      go('settings', 1);
      const edit = reopenEditor({ route: 'type:0' });
      const fields = draftValues(edit);
      fields.find((x) => x.name === 'title').value = 'New label';
      out.push(fillDraft(edit, { fields, route: 'type:0' }), edit.elements.title.value);
      return out;
    });
    assert.deepEqual(result, [
      'Check tax',
      'Check tax',
      'Your role cannot edit shared work.',
      true,
      true,
      'Review',
      true,
      'New label',
    ]);
  });
