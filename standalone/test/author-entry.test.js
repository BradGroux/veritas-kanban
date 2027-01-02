import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced } from './support.js';

test('documentation and recording entry points use the current context without changing work', async (t) => {
  const b = await launch();
  t.after(async () => {
    await b.close();
  });
  for (const personal of [true, false])
    for (const dark of [false, true]) {
      const s = await start();
      t.after(() => s.close());
      const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
      p.setDefaultTimeout(3200);
      const errors = [];
      p.on('pageerror', (err) => errors.push(err.message));
      if (personal) {
        await p.goto(s.url + '/?personal');
        await p.waitForSelector('header');
        await p.waitForFunction(() => navigator.serviceWorker.controller);
        await p.context().setOffline(true);
      } else await signup(p, s.url);
      const button = (name) => p.getByRole('button', { name, exact: true });
      await p.evaluate((d) => {
        if (isDark(db) !== d) action('theme');
      }, dark);
      await p.click('header [data-a=new]');
      await p.fill('.screen [name=title]', 'Check launch pricing');
      await p.click('.screen .primary');
      await synced(p);
      const snapshot = () =>
        p.evaluate(() => JSON.parse(JSON.stringify([db.tasks, db.sops, db.resources])));
      const before = await snapshot();
      for (const [start, menu] of [
        ['task', 'Task actions'],
        ['project', 'Project options'],
        ['library', null],
      ]) {
        if (start === 'project') await button('My project').first().click();
        if (start === 'library') {
          await button('Library').click();
          await button('Skills').click();
        }
        // A project guide belongs to the project, so a task's menu doesn't offer it.
        for (const demo of start === 'task' ? [true] : [false, true]) {
          if (menu) await button(menu).click();
          await button(demo ? 'Record demo' : 'Document this project').press('Enter');
          if (demo) {
            await p.locator('[name=goal]').waitFor();
            assert.equal(await p.locator('[name=start]').inputValue(), start);
          } else {
            await p.getByLabel(/Check launch pricing/).waitFor();
            await button('Create reusable skill').waitFor();
          }
          assert.equal(
            await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true
          );
          await button('Back').click();
          assert.deepEqual(await snapshot(), before);
        }
      }
      assert.deepEqual(errors, []);
      await p.close();
    }
});

test('record snapshots ignore key order but detect changed step order', async (t) => {
  const s = await start(),
    b = await launch();
  t.after(async () => {
    await b.close();
    await s.close();
  });
  const p = await b.newPage();
  await p.goto(s.url + '/?personal');
  await p.waitForSelector('header');
  const [original, equivalent, changed] = await p.evaluate(async () => {
    const item = { name: 'Launch', owner: 'Jo', location: 'Launch', facts: [] };
    const read = async (edition) =>
      (await projectInventory.inspect([{ ...item, edition }], []))[0].hash;
    return Promise.all([
      read({ owner: 1, steps: ['A', 'B'] }),
      read({ steps: ['A', 'B'], owner: 1 }),
      read({ owner: 1, steps: ['B', 'A'] }),
    ]);
  });
  assert.equal(original, equivalent);
  assert.notEqual(original, changed);
});

test('identically titled imported issues remain distinct in guide and demo tools',async t=>{
  const b=await launch();
  t.after(()=>b.close());
  const labels=['Jira · OPS-8','Linear · OPS-8','GitHub · org/one#8','GitHub · org/two#8'];
  for(const personal of [true,false]) {
    const s=await start();
    t.after(()=>s.close());
    const p=await b.newPage({viewport:{width:390,height:844}});
    p.setDefaultTimeout(3400);
    if(personal) {
      await p.goto(s.url+'/?personal');
      await p.waitForSelector('header');
      await p.waitForFunction(()=>navigator.serviceWorker.controller);
      await p.context().setOffline(true);
    } else await signup(p,s.url);
    const ids=await p.evaluate(async()=>{
      const {parseIssues,applyIssues}=await import('/imports.js');
      const ids=[];
      for (const [origin,text,repo] of [
        ['jira','Issue key,Summary\nOPS-8,Check price',''],
        ['linear','ID,Title\nOPS-8,Check price',''],
        ['github','[{"number":8,"title":"Check price"}]','org/one'],
        ['github','[{"number":8,"title":"Check price"}]','org/two'],
      ]) {
        const parsed=parseIssues(origin,text);
        ids.push(applyIssues(db,0,parsed,parsed.mapping,repo,crypto.randomUUID())[0].id);
      }
      commit();
      return ids;
    });
    await synced(p);
    const snapshot=()=>p.evaluate(()=>JSON.stringify(db.tasks));
    const before=await snapshot();
    const remote=[];
    p.on('request',r=>{ if(new URL(r.url()).origin!==s.url)remote.push(r.url()); });
    const press=name=>p.getByRole('button',{name,exact:true}).first().press('Enter');
    for(const dark of [false,true]) {
      await p.evaluate(d=>{if(isDark(db)!==d)action('theme')},dark);
      for(const [i,id] of ids.entries()){
        await p.evaluate(n=>openTask(n),id);
        await p.evaluate(()=>{p=task().p;go('project',0)});
        await press('Project options');
        await press('Document this project');
        await p.getByLabel('Who will use the guide?').fill('Pricing team');
        const source=p.locator('[data-workspace-sources] label').filter({hasText:labels[i]});
        await source.locator('input').check();
        await press('Review sources');
        const inventory=p.locator('[data-inventory]');
        await inventory.getByText('Check price · '+labels[i],{exact:true}).waitFor();
        for(const other of labels.filter(x=>x!==labels[i]))assert.ok(!(await inventory.innerText()).includes(other));
        await press('Back');
        await p.evaluate(n=>openTask(n),id);
        await press('Task actions');
        await press('Record demo');
        await p.getByText('My project · VK-'+id+' · '+labels[i]+' · Check price',{exact:true}).waitFor();
        assert.equal(await p.locator('[name=goal]').inputValue(),'');
        assert.equal(await p.locator('[name=start]').inputValue(),'task');
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await press('Back');
      }
    }
    assert.equal(await snapshot(),before);
    assert.deepEqual(remote,[]);
    await p.close();
  }
});
