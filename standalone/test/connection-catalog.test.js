import { test } from 'node:test';
import assert from 'node:assert/strict';
import { description } from '../public/connection-catalog.js';
import { start, launch, signup, synced } from './support.js';
const app = {
  name: 'Trial planner',
  version: 1,
  actions: ['task.update', 'events.read', 'review.respond', 'work.run'],
};
test('manifest never grants access or imports settings', () => {
  assert.deepEqual(description(app), { name: app.name, actions: app.actions });
  for (const bad of [
    { version: 2 },
    { code: 'example' },
    { actions: [] },
    { actions: ['unknown'] },
    { actions: ['task.update', 'task.update'] },
  ])
    assert.throws(() => description({ ...app, ...bad }), /version 1/);
});
test('separate owner discovery, role preview and paused activation in both themes', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await signup(page, s.url);
  await synced(page);
  for (const dark of [false, true]) {
    await page.setViewportSize({ width: dark ? 320 : 1100, height: 800 });
    await page.evaluate((dark) => {
      if (isDark(db) !== dark) action('theme');
      go('settings');
    }, dark);
    await synced(page);
    await page.getByRole('button', { name: 'Access', exact: true }).click();
    const panel = page.locator('vk-callers:not([data-inbox])');
    const press = (name) => panel.getByRole('button', { name, exact: true }).press('Enter');
    await press('View connections');
    await press('Browse connections');
    await panel.getByRole('heading', { name: 'Connection catalog' }).waitFor();
    const routes = {
      caller: ['project.summary', 'task.create', 'task.update', 'quorum.request', 'guide.generate', 'prd.generate', 'demo.record', 'workflow.start'],
      subscriber: ['events.read'],
      worker: ['work.run'],
      reviewer: ['review.respond'],
    };
    const labels = await panel.locator('small').allTextContents();
    const expected = Object.entries(routes).flatMap(([role, actions]) =>
      actions.map(action => role + ' · ' + action + ' · App compatibility unverified')
    );
    assert.deepEqual(labels.filter(label => label.includes(' · App compatibility')), expected);
    for (const label of expected) {
      const row = panel.locator('section').filter({ has: page.getByText(label, { exact: true }) }).last();
      if (label.includes(' · demo.record · ')) {
        assert.match(await row.innerText(), /Demo recording is unavailable on this host/);
        assert.equal(await row.getByRole('button').count(), 0);
      } else if (/^(worker|reviewer) ·/.test(label)) {
        assert.match(await row.innerText(), /Unavailable until this role passes verification/);
        assert.equal(await row.getByRole('button').count(), 0);
      } else {
        assert.deepEqual(await row.getByRole('button').allTextContents(), ['Check local access']);
      }
    }
    const file = panel.locator('[type=file]');
    const select = async (data) =>
      file.setInputFiles({
        name: 'trial.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(data)),
      });
    await select({ ...app, version: 3 });
    await panel.getByText(/Use version 1/).waitFor();
    await select(app);
    await panel.getByText(/Requested actions only/).waitFor();
    assert.equal(await panel.getByText(/Unavailable until/).count(), 2);
    assert.equal(await panel.getByRole('button', { name: 'Check local access' }).count(), 2);
    const search = panel.getByRole('searchbox');
    await search.fill(dark ? 'subscriber' : 'caller');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const endpoint = '**/api/connections/owner';
    await page.route(endpoint, route => dark
      ? route.fulfill({status:403,json:{error:'example private detail'}})
      : route.abort('failed'), {times:1});
    await press('Check local access');
    await panel.getByText(dark ? /Sign in as the local owner/ : /Could not reach the local host/).waitFor();
    assert.doesNotMatch(await panel.innerText(), /example private detail|Checking requests/);
    await page.route(endpoint, route => route.fulfill({
      json: { version: 1, caller: 'task.update', subscriber: 'events.read' },
    }), { times: 1 });
    await press('Check local access');
    await panel.getByText('This host does not offer that action.', { exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: 'Preview access' }).count(), 0);
    await press('Check local access');
    await press('Preview access');
    assert.equal(await panel.getByLabel('App name').inputValue(), app.name);
    const count = () =>
      page.evaluate(
        async () =>
          (
            await api('connections/owner', {
              workspace: session.workspace,
              version: 1,
              command: 'list',
            })
          ).entries.length
      );
    assert.equal(await count(), dark ? 1 : 0);
    if (dark) await panel.getByLabel('Task created').check();
    else assert.equal(await panel.getByLabel('Allow requests to').inputValue(), 'task.update');
    await press('Create connection');
    await press('Done');
    await panel.getByText('Trial planner · paused').first().waitFor();
    assert.equal(await count(), dark ? 2 : 1);
    const item = panel.locator('section').filter({has:page.getByText('Trial planner · paused',{exact:true})}).last();
    await item.getByRole('button',{name:'Resume connection'}).press('Enter');
    await panel.getByText('Trial planner · active',{exact:true}).first().waitFor();
    if (dark) await panel.getByText(/0 of 5 notifications/).waitFor();
    if (!dark) {
      await page.reload();
      await page.waitForSelector('header');
      await synced(page);
    }
  }
});

test('blocked workflow retains history and revocation controls in both themes', async t => {
  const s = await start();
  t.after(() => s.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  await signup(page,s.url);
  await synced(page);
  // The HTTP test exercises a real upgrade. Render its blocked state in isolation.
  await page.route('**/api/connections/owner',route=>route.fulfill({json:{
    paused:false,entries:[{
      caller:'Field team',action:'workflow.start',workflowBlocked:true,workflow:{name:'Quote',version:1},
      grantId:'example',project:'0',expires:Date.now()+60000,used:1,maxRequests:5,active:0,
      fields:['title','revision'],state:'paused'
    }]
  }}));
  for (const dark of [false,true]) {
    await page.setViewportSize({width:dark?320:1180,height:800});
    await page.evaluate(dark=>{
      if(isDark(db)!==dark) action('theme');
      go('settings');
    },dark);
    await synced(page);
    await page.getByRole('button',{name:'Access',exact:true}).click();
    const panel = page.locator('vk-callers:not([data-inbox])');
    await panel.getByRole('button',{name:/^(View|Refresh) connections$/}).press('Enter');
    await panel.getByText('Field team · blocked').waitFor();
    await panel.getByText(/The procedure changed/).waitFor();
    assert.equal(await panel.getByRole('button',{name:/Resume connection|Replace code/}).count(),0);
    assert.equal(await panel.getByRole('button',{name:/View requests|Revoke access/}).count(),2);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
});

test('failed review shows only the attempt and estimate in both themes', async t => {
  const s = await start();
  t.after(() => s.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  await signup(page,s.url);
  await synced(page);

  await page.route('**/api/connections/owner', route => {
    const {command}=route.request().postDataJSON();
    const row = command==='requests'
      ? {id:'trial-7',requestKey:'hidden',result:'private note',status:'failed',cents:3}
      : {caller:'Editor',action:'review.read',fields:['payload','binding'],state:'active',
         grantId:'example',project:'0',expires:Date.now()+60000,used:1,maxRequests:5,active:0};
    return route.fulfill({json:{paused:false,entries:[row]}});
  });
  for (const dark of [false,true]) {
    await page.setViewportSize({width:dark?320:1180,height:800});
    await page.evaluate(dark=>{
      if(isDark(db)!==dark) action('theme');
      go('settings');
    },dark);
    await synced(page);
    await page.getByRole('button',{name:'Access',exact:true}).click();
    const panel = page.locator('vk-callers:not([data-inbox])');
    await panel.getByRole('button',{name:/^(View|Refresh) connections$/}).press('Enter');
    await panel.getByText(/Read-only review/).waitFor();
    await panel.getByRole('button',{name:'View requests'}).press('Enter');
    await panel.getByText('Attempt trial-7 · failed').waitFor();
    assert.match(await panel.innerText(),/Estimate 3 cents/);
    assert.doesNotMatch(await panel.innerText(),/private note|hidden|Replace code|Create tasks/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
});
