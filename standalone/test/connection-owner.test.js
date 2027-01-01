import { independentCaller } from './local-caller.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced } from './support.js';

// Reuse the browser and signed-in workspace. Each scenario opens its own page
// and creates its own permission, so a focused run can start with any scenario.
let sOwner, ownerBrowser, cookies;
after(async () => {
  try {
    await ownerBrowser?.close();
  } finally {
    await sOwner?.close();
  }
});
function scenario(label, run) {
  for (const dark of [false, true])
    test(label + (dark ? ' dark' : ' light'), async (t) => {
      const s = (sOwner ??= await start({ VERITAS_HARNESS_URL: 'http://127.0.0.1:1' }));
      const browser = (ownerBrowser ??= await launch());
      const p = await browser.newPage();
      t.after(() => p.close());
      p.setDefaultTimeout(4000);
      if (!cookies) {
        await signup(p, s.url);
        cookies = await p.context().cookies();
      } else {
        await p.context().addCookies(cookies);
        await p.goto(s.url);
        await p.waitForSelector('header');
      }
      const workspace = await p.evaluate((dark) => {
        if (isDark(db) !== dark) action('theme');
        go('settings');
        return session.workspace;
      }, dark);
      await p.getByRole('button', { name: 'Access', exact: true }).click();
      await p.setViewportSize({ width: 390, height: 820 });
      const panel = p.locator('vk-callers');
      const press = (name) =>
        panel.getByRole('button', { name, exact: true }).first().press('Enter');
      await press('View connections');
      await run({ s, p, workspace, dark, panel, press });
    });
}
scenario('owner reviews a real local request by keyboard', async ({ s, p, dark, panel, press }) => {
  const { workspace, code, grantId } = await p.evaluate(async (dark) => {
    const workspace = session.workspace;
    const policy = {
      caller: dark ? 'Dark example' : 'Light example',
      project: '0',
      action: 'task.create',
      edition: '1',
      fields: ['title', 'revision', 'executor'],
      executor: 'My harness',
      maxRequests: 2,
      maxConcurrent: 1,
      maxMillis: 15000,
      maxCents: 0,
      expires: Date.now() + 120000,
      approval: true,
    };
    const grant = await api('connections/owner', {
      command: 'create',
      policy,
      version: 1,
      workspace,
    });
    await api('connections/owner', {
      command: 'resume',
      workspace,
      version: 1,
      grantId: grant.grantId,
    });
    return { ...grant, workspace };
  }, dark);
  const caller = async (command, request) => {
    const res = await fetch(s.url + '/api/connections/caller', {
      method: 'POST',
      headers: { origin: s.url, 'content-type': 'application/json', 'x-veritas-caller': code },
      body: JSON.stringify({ command, request, workspace, version: 1 }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const { revision } = await caller('discover');
  const independent = (...args) => independentCaller(s, workspace, code, ...args);
  const request = {
    project: '0',
    action: 'task.create',
    edition: '1',
    key: 'check',
    fields: {
      executor: 'My harness',
      title: dark ? 'Verify renewal pricing' : 'Verify launch pricing',
      revision: String(revision),
    },
  };
  if (!dark)
    await assert.rejects(
      independent(
        'submit',
        '--request',
        JSON.stringify({
          ...request,
          action: 'workflow.start',
          fields: { title: request.fields.title, revision: request.fields.revision },
        })
      ),
      /40[139]/
    );
  const pending = await caller('submit', request);
  if (!dark)
    assert.deepEqual(await independent('submit', '--request', JSON.stringify(request)), pending);
  assert.equal(pending.status, 'pending approval');
  await press('Refresh connections');
  const access = panel
    .locator('section')
    .filter({
      has: p.getByRole('heading', { name: (dark ? 'Dark' : 'Light') + ' example · active' }),
    })
    .last();
  await access.getByText('App access only · No verified individual sender').waitFor();
  assert.match(await access.innerText(), /Title, Revision, Task agent · My harness/);
  assert.ok(!(await access.innerText()).includes(code));
  await press('Pause all requests');
  await press('Resume all requests');
  await panel.getByText('Local connections', { exact: true }).waitFor();
  await press('View requests');
  await panel
    .getByText('Requests for this connection', { exact: true })
    .waitFor()
    .catch(async (e) => {
      throw Error(await panel.innerText(), { cause: e });
    });
  const checkAttempt = async () => {
    await panel.getByText('Request details', { exact: true }).press('Enter');
    const info = panel.locator('details[open] > p').filter({ hasText: pending.id });
    assert.equal(await info.textContent(),
      'Source · ' + (dark ? 'Dark' : 'Light') + ' example\nRequest attempt · ' + pending.id);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  await checkAttempt();
  await press('Review request');
  await panel.getByText(/No individual sender was verified/).waitFor();
  await checkAttempt();
  await panel.getByText(request.fields.title, { exact: true }).waitFor();
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await panel.getByText(/My harness.*sends no message/).waitFor();
  await panel.getByLabel(/Reason shared/).fill('Matches the current launch plan.');
  await press('Create task');
  await panel.getByText('Task created.', { exact: true }).waitFor();
  const receipt = (await caller('history')).receipts[0];
  assert.equal(receipt.status, 'succeeded');
  if (!dark) assert.deepEqual((await independent('history')).receipts, [receipt]);
  assert.equal(receipt.id, pending.id);
  if (!dark)
    assert.equal(
      (await independent('decision', '--job', receipt.id)).decision.reason,
      'Matches the current launch plan.'
    );
  const tasks = await p.evaluate(
    async (title) => (await api('state')).shared.tasks.filter((t) => t.title === title),
    request.fields.title
  );
  assert.equal(tasks.length, 1);
  assert.equal('VK-' + tasks[0].id, receipt.result.split('@')[0]);
  await p.evaluate(
    async (id) => {
      const current = await api('state');
      current.shared.tasks.find((t) => t.id === id).sources = [{ name: 'rate.txt', bytes: 'VVNE' }];
      await api('save', {
        ...current,
        data: { ...current.shared, ...current.prefs },
        name: current.accounts[current.slot].name,
      });
    },
    Number(receipt.result.split('@')[0].slice(3))
  );
  await press('View requests');
  await press('Manage file access');
  await panel
    .getByText('rate.txt · 3 bytes')
    .waitFor()
    .catch(() =>
      panel.innerText().then((msg) => {
        throw Error(msg);
      })
    );
  await press('Share file');
  await press('Stop sharing');
  await panel.getByRole('button', { name: 'Share file', exact: true }).waitFor();
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await press('Back to requests');
  await checkAttempt();
  await panel.getByRole('button', { name: 'Manage file access' }).waitFor();
  await press('Revoke access');
  await panel
    .getByText((dark ? 'Dark' : 'Light') + ' example · revoked', { exact: true })
    .waitFor();
  if (!dark) await assert.rejects(independent('history'), /40[13]/);
});
scenario(
  'owner maps fields and replaces access by keyboard',
  async ({ s, p, workspace, dark, panel, press }) => {
    await press('Connect an app');
    const label = dark ? 'Night planner' : 'Day planner';
    await panel.getByLabel('App name').fill(label);
    const pick = panel.getByLabel('Allowed task agent');
    await pick.selectOption('My harness');
    await panel.locator('[name=mode]').selectOption('event');
    const agentSample = panel.getByLabel('Fictional event fields');
    const valid = await agentSample.inputValue();
    await agentSample.fill(valid.replace('My harness', 'Veritas'));
    await press('Test mapping');
    await panel.getByText(/Invalid executor/).waitFor();
    await agentSample.fill(valid);
    await press('Test mapping');
    assert.match(
      await panel.locator('[data-mapping] p').innerText(),
      /Project · .*Task agent · My harness/s
    );
    await panel.locator('[name=mode]').selectOption('request');
    await panel.getByLabel('Allow requests to').selectOption('task.update');
    assert.ok(await pick.isHidden());
    await panel.locator('[name=mode]').selectOption('event');
    const sample = panel.getByLabel('Fictional event fields');
    const original = await sample.inputValue();
    await sample.fill('{"number":"0","extra":"unexpected"}');
    await press('Test mapping');
    const result = await panel.locator('[data-mapping] p').innerText();
    for (const issue of ['Invalid task', 'Unexpected field', 'Missing field'])
      assert.ok(result.includes(issue));
    await sample.fill(original);
    await press('Test mapping');
    await panel.getByText(/Preview only/).waitFor();
    await press('Create connection');
    const secret = panel.getByLabel('Connection code');
    await secret.waitFor();
    assert.equal(await secret.getAttribute('type'), 'password');
    const originalCode = await secret.inputValue();
    const discover = async (value) =>
      (
        await fetch(s.url + '/api/connections/caller', {
          method: 'POST',
          headers: { origin: s.url, 'content-type': 'application/json', 'x-veritas-caller': value },
          body: JSON.stringify({ command: 'discover', workspace, version: 1 }),
        })
      ).status;
    assert.equal(await discover(originalCode), 403);
    await press('Show code');
    await panel.getByRole('button', { name: 'Hide code' }).waitFor();
    assert.equal(await secret.getAttribute('type'), 'text');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await press('Done');
    await panel
      .getByText(label + ' · paused', { exact: true })
      .waitFor()
      .catch(async (e) => {
        throw Error(await panel.innerText(), { cause: e });
      });
    assert.equal(await secret.count(), 0);
    const card = panel
      .locator('section')
      .filter({ has: p.getByRole('heading', { name: label + ' · paused', exact: true }) })
      .last();
    const details = await card.innerText();
    assert.ok(details.includes(await p.evaluate(() => db.projects[0])));
    assert.match(details, /0 of [1-9]\d* requests/);
    assert.match(details, /Expires .+No paid calls/);
    for (const field of ['Title', 'Task number', 'Revision', 'No verified individual sender'])
      assert.ok(details.includes(field), field);
    assert.ok(!details.includes(originalCode));
    await press('Resume connection');
    await panel.getByText(label + ' · active', { exact: true }).waitFor();
    assert.equal(await discover(originalCode), 200);
    await press('Replace code');
    await press('Pause and replace');
    await secret.waitFor();
    assert.equal(await secret.getAttribute('type'), 'password');
    const replacement = await secret.inputValue();
    assert.ok(replacement && replacement !== originalCode);
    await press('Done');
    await press('Resume connection');
    await panel.getByText(label + ' · active', { exact: true }).waitFor();
    assert.ok([401, 403].includes(await discover(originalCode)));
    assert.equal(await discover(replacement), 200);
    await press('Revoke access');
    await panel
      .getByText(label + ' · revoked', { exact: true })
      .first()
      .waitFor();
    assert.ok([401, 403].includes(await discover(replacement)));
    assert.ok(!(await panel.innerText()).includes(replacement));
  }
);
scenario('owner chooses subscriber fields by keyboard', async ({ s, workspace, p, dark, panel, press }) => {
  const label = dark ? 'Night planner' : 'Day planner';
  const secret = panel.getByLabel('Connection code');
  await press('Add subscriber');
  await panel.getByLabel('App name').fill('Delivery example ' + label);
  await press('Create connection');
  await panel.getByText('Choose at least one event.').waitFor();
  await panel.getByLabel('Task completed').press('Space');
  await panel.getByLabel('Task number').press('Space');
  await press('Create connection');
  await secret.waitFor();
  const code = await secret.inputValue();
  await press('Done');
  await press('Resume connection');
  const field = panel.getByLabel('Verification number from the receiving app');
  await field.waitFor();
  const {pairing} = await independentCaller(s,workspace,code,'discover');
  await field.fill(pairing.toUpperCase());
  await press('Verify subscriber');
  await panel.getByText('Receiving app verified').waitFor();
  await press('Delivery history');
  await panel.getByText(/0 shown/).waitFor();
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await press('Revoke access');
  await panel.getByText('Delivery example ' + label + ' · revoked', { exact: true }).waitFor();
  await panel
    .getByText(/· revoked/)
    .first()
    .waitFor();
});
;

test('owner returns or rejects requests from Inbox without changing the project', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const browser = await launch();
  t.after(() => browser.close());
  const p = await browser.newPage({ viewport: { width: 390, height: 820 } });
  p.setDefaultTimeout(3800);
  await signup(p, s.url);
  const { workspace, code, revision } = await p.evaluate(async () => {
    const workspace = session.workspace;
    const policy = {
      caller: 'Local orders',
      project: '0',
      action: 'task.create',
      edition: '1',
      fields: ['title', 'revision'],
      maxRequests: 2,
      maxConcurrent: 1,
      maxMillis: 15000,
      maxCents: 0,
      expires: Date.now() + 120000,
      approval: true,
    };
    const grant = await api('connections/owner', {
      command: 'create',
      policy,
      version: 1,
      workspace,
    });
    await api('connections/owner', {
      command: 'resume',
      workspace,
      version: 1,
      grantId: grant.grantId,
    });
    return { workspace, code: grant.code, revision: session.revision };
  });
  const call = async (command, fields) => {
    const res = await fetch(s.url + '/api/connections/caller', {
      method: 'POST',
      headers: { origin: s.url, 'content-type': 'application/json', 'x-veritas-caller': code },
      body: JSON.stringify({ command, workspace, version: 1, ...fields }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  for (const choice of ['return', 'reject']) {
    const request = {
      action: 'task.create',
      edition: '1',
      project: '0',
      key: choice,
      fields: { title: 'Review draft', revision: String(revision) },
    };
    const { id } = await call('submit', { request });
    await p.evaluate((choice) => {
      if (isDark(db) !== (choice === 'reject')) action('theme');
      go('inbox', 0);
    }, choice);
    const panel = p.locator('vk-callers[data-inbox]');
    const press = (name) => panel.getByRole('button', { name, exact: true }).press('Enter');
    await press('View requests');
    await Promise.all([
      p.waitForResponse(
        (res) =>
          res.url().endsWith('/connections/owner') && res.request().postDataJSON().urgent === true
      ),
      panel.getByLabel('Due within five minutes').press('Space'),
    ]);
    await p.waitForFunction(
      () => document.activeElement?.type === 'checkbox' && document.activeElement.checked
    );
    await press('Review request');
    await panel.getByText('Review draft', { exact: true }).waitFor();
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const button = choice === 'return' ? 'Return for changes' : 'Reject';
    await press(button);
    await panel.getByText(/Give the app a reason/).waitFor();
    await panel.getByLabel(/Reason shared/).fill('Missing billing unit.');
    await press(button);
    await panel
      .getByText(choice === 'return' ? 'Returned for changes.' : 'Request rejected.')
      .waitFor();
    const { decision } = await call('decision', { job: id });
    assert.equal(decision.choice, choice);
    assert.equal(decision.reason, 'Missing billing unit.');
    assert.equal((await call('status', { job: id })).status, 'cancelled');
    assert.equal(await p.evaluate(() => db.tasks.length), 0);
  }
});

test('delivery history explains blocked retries and exports only the filtered summary', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const colorScheme of ['light', 'dark']) {
    const p = await browser.newPage({ colorScheme, viewport: { width: 320, height: 800 } });
    p.setDefaultTimeout(3000);
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate(async () => {
      await import('/subscriptions.js');
    });
    await p.context().setOffline(true);
    await p.evaluate(async () => {
      const { history } = await import('/subscriptions.js');
      const parent = document.createElement('main');
      document.body.replaceChildren(parent);
      const event = {
        seq: 1,
        at: Date.now() - 5000,
        firstFailure: Date.now() - 4000,
        next: Date.now() + 60000,
        task: 137,
        revision: 900,
        origin: 'human',
        types: ['task.created'],
        status: 'quarantined',
        attempts: 4,
      };
      const app = {
        grantId: crypto.randomUUID(),
        caller: 'Sales',
        state: 'active',
        expires: Date.now() + 90000,
        fields: ['task'],
        subscription: { history: [event, { ...event, seq: 2, status: 'pending' }] },
      };
      const button = (root, text, run) => {
        const b = document.createElement('button');
        b.textContent = text;
        b.onclick = run;
        root.append(b);
      };
      window.drawHistory = (state, blocked = true) => {
        app.state = state;
        app.subscription.history[1].status = blocked ? 'pending' : 'delivered';
        history(parent, app, button, () => {
          window.resent = true;
        });
      };
      window.drawHistory('active');
    });
    const press = (name) => p.getByRole('button', { name, exact: true }).press('Enter');
    const open = () => p.locator('summary').filter({ hasText: 'quarantined' }).press('Enter');
    assert.match(await p.locator('main').innerText(), /1 awaiting confirmation · Oldest event created less than a minute ago/);
    await p.getByLabel('Since').fill('2099-01-01T00:00');
    assert.equal(await p.locator('summary').count(),0);
    await p.getByLabel('Since').fill('');
    await p.getByLabel('Receipt').fill('.1');
    assert.equal(await p.locator('summary').count(),1);
    await p.getByLabel('Receipt').fill('');
    await p.getByLabel('Outcome').selectOption('quarantined');
    await open();
    assert.match(await p.locator('main').innerText(), /after the current notification/);
    assert.equal(await p.getByText('Preview retry').count(), 0);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const saved = p.waitForEvent('download');
    await press('Export shown history');
    const data = JSON.parse(
      await (await import('node:fs/promises')).readFile(await (await saved).path(), 'utf8')
    );
    assert.equal(data.length, 1);
    assert.equal(data[0].next, null);
    assert.deepEqual(Object.keys(data[0]).sort(), [
      'at',
      'attempts',
      'firstFailure',
      'next',
      'origin',
      'receipt',
      'status',
      'types',
    ]);
    for (const state of ['paused', 'revoked', 'active']) {
      await p.evaluate((state) => window.drawHistory(state, false), state);
      await open();
      if (state === 'active') {
        await press('Preview retry');
        const preview = await p.locator('main').innerText();
        assert.ok(preview.includes('Receipt ' + data[0].receipt + ' · Task number 137.'));
        assert.doesNotMatch(preview, /Board revision 900/);
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.equal(await p.evaluate(() => !!window.resent), false);
        await press('Retry notification');
        assert.ok(await p.evaluate(() => window.resent));
      } else {
        assert.match(await p.locator('main').innerText(), new RegExp(state));
        assert.equal(await p.getByText('Preview retry').count(), 0);
      }
    }
    await p.close();
  }
});

test('Inbox compares original, current and proposed edits and blocks stale approval by keyboard', async t=>{
  const browser=await launch();
  t.after(()=>browser.close());
  for(const dark of [false,true]){
    const host=await start();
    t.after(()=>host.close());
    const p=await browser.newPage({viewport:{width:390,height:800}});
    p.setDefaultTimeout(4000);
    await signup(p,host.url);
    await p.click('header [data-a=new]');
    await p.fill('.screen [name=title]','Review monthly price');
    await p.click('.screen .primary');
    await synced(p);
    const {workspace,code,revision,id}=await p.evaluate(async d=>{
      if(isDark(db)!==d)action('theme');
      const {workspace,revision}=await api('state');
      const policy={caller:'Pricing',project:'0',action:'task.update',edition:'1',
        fields:['title','revision','task'],maxRequests:1,maxConcurrent:1,maxMillis:15000,
        maxCents:0,expires:Date.now()+120000,approval:true};
      const grant=await api('connections/owner',{command:'create',policy,version:1,workspace});
      await api('connections/owner',{command:'resume',grantId:grant.grantId,version:1,workspace});
      return {workspace,revision,id:task().id,code:grant.code};
    },dark);
    const res=await fetch(host.url+'/api/connections/caller',{
      method:'POST', headers:{origin:host.url,'content-type':'application/json','x-veritas-caller':code},
      body:JSON.stringify({workspace,version:1,command:'submit',request:{
        key:'edit',project:'0',action:'task.update',edition:'1',
        fields:{title:'Check team price',revision:String(revision),task:String(id)}}})
    });
    assert.equal(res.status,200);
    await p.evaluate(async()=>{
      task().title='Review annual price';
      commit();
    });
    await synced(p);
    await p.evaluate(()=>go('inbox',0));
    const panel=p.locator('vk-callers[data-inbox]');
    const press=name=>panel.getByRole('button',{name,exact:true}).press('Enter');
    await press('View requests');
    await press('Review request');
    await panel.getByText('When requested',{exact:true}).waitFor();
    const text=await panel.innerText();
    assert.match(text,/When requested\s+Review monthly price\s+Current\s+Review annual price\s+Proposed\s+Check team price/);
    assert.equal(await panel.getByRole('button',{name:'Update task'}).count(),0);
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await panel.getByLabel(/Reason shared/).fill('Check the new title.');
    await press('Return for changes');
    await panel.getByText('Returned for changes.').waitFor();
    assert.equal(await p.evaluate(()=>db.tasks[0].title),'Review annual price');
    await p.close();
  }
});

scenario('approved webhook seeds typed workflow inputs only on request',async ({s,p,panel,press,workspace,dark})=>{
  const label = dark ? 'Review launch capacity' : 'Review launch availability';
  const grant = await p.evaluate(async({workspace,label})=>{
    const owner = (command,fields)=>api('connections/owner',{workspace,version:1,command,...fields});
    const g = await owner('create',{policy:{
      caller:label, project:'0', action:'task.create', edition:'1', fields:['title','revision'],
      maxRequests:2,maxConcurrent:1,maxMillis:15000,maxCents:0,expires:Date.now()+120000,approval:true,
      source:{type:'launch.changed',map:{title:'subject',revision:'rev'}},
    }});
    await owner('resume',{grantId:g.grantId});
    return g;
  },{workspace,label});
  const http = async (command,options={})=>{
    const res=await fetch(s.url+'/api/connections/caller',{method:'POST',
      headers:{origin:s.url,'content-type':'application/json','x-veritas-caller':grant.code},
      body:JSON.stringify({command,workspace,version:1,...options})});
    const response=await res.json();
    assert.equal(res.status,200,response.error);
    return response;
  };
  const {revision}=await http('discover');
  const {id}=await http('event',{event:{id:'launch-42',at:Date.now(),type:'launch.changed',
    fields:{subject:label,rev:String(revision)}}});
  const card = panel.locator('section').filter({has:p.getByRole('heading',{name:label+' · active',exact:true})}).last();
  const select = name=>card.getByRole('button',{name,exact:true}).press('Enter');
  await press('Refresh connections');
  await select('View requests');
  assert.equal(await panel.getByRole('button',{name:'Preview workflow'}).count(),0);
  await select('Review request');
  await panel.getByLabel(/Reason shared/).fill('Ready for owner review');
  await press('Create task');
  await panel.getByText('Task created.',{exact:true}).waitFor();
  const receipt=await http('status',{job:id});
  await select('View requests');
  await select('Preview workflow');
  const source=p.locator('[data-source]');
  await source.getByLabel('Approved webhook task').selectOption({index:1});
  await source.getByRole('button',{name:'Use task inputs'}).press('Enter');
  await p.waitForFunction(()=>document.activeElement?.matches('[data-title]'));
  assert.equal(await p.locator('[data-title]').inputValue(),label);
  assert.equal(await p.locator('[data-units]').inputValue(),'0');
  assert.equal(await p.locator('[data-ready]').isChecked(),false);
  await p.locator('[data-test]').press('Enter');
  await p.locator('[data-report]').getByText(/Incomplete request/).first().waitFor();
  const local = p.locator('[data-exercise]');
  await local.getByRole('button',{name:/Run from VK-/}).press('Enter');
  await local.getByText(/Source · VK-.*webhook/).waitFor();
  await local.getByText('Steps and result matched the preview.').waitFor();
  assert.deepEqual(await http('status',{job:id}),receipt);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});
scenario('owner checks a workflow setup receipt before enabling requests', async ({ s, p, workspace, dark, panel, press }) => {
  await p.evaluate(async () => {
    const { workspace, version, revision, shared } = await api('state');
    if (shared.sops?.some(sop => sop.name === 'Check a quote')) return;
    const sop = {
      name: 'Check a quote', author: session.accounts[me].id, change: 'First edition',
      steps: ['Read the terms'], owner: 0, kind: 0, version: 1, history: [], tools: [], allowed: [],
    };
    await api('workspace', {
      workspace, action: 'replace', resource: 'procedures',
      patch: { sops: [...(shared.sops ?? []), sop] },
      revision, version, mutation: crypto.randomUUID(),
    });
  });
  await p.reload();
  await p.waitForSelector('header');
  await synced(p);
  await p.evaluate(() => go('settings'));
  await p.getByRole('button', { name: 'Access', exact: true }).click();
  await press('View connections');
  await press('Connect an app');
  const name = dark ? 'Quote reader dark' : 'Quote reader light';
  await panel.getByLabel('App name').fill(name);
  await panel.getByLabel('Allow requests to').selectOption('workflow.start');
  await panel.getByLabel('Procedure').selectOption({ label: 'Check a quote · Version 1' });
  await press('Create connection');
  const code = await panel.getByLabel('Connection code').inputValue();
  const receipt = await independentCaller(s, workspace, code, 'testReceipt');
  await panel.getByText('Test receipt · ' + receipt.testReceipt, { exact: true }).waitFor();
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await press('Done');
  await panel.getByText(name + ' · paused', { exact: true }).waitFor();
});

scenario('owner reviews a generated tutorial before sharing it', async ({ s, p, workspace, dark, panel, press }) => {
  const name = dark ? 'Billing support' : 'Billing team';
  await press('Connect an app');
  await panel.getByLabel('App name').fill(name);
  // Switching away from a webhook must not carry a hidden mapping into this request.
  await panel.getByRole('combobox', { name: 'Input', exact: true }).selectOption('event');
  await panel.getByLabel('Event type').waitFor();
  await panel.getByLabel('Allow requests to').selectOption('guide.generate');
  await panel.getByText(/The app supplies the title/).waitFor();
  assert.equal(await panel.locator('[name=scope]').isVisible(), false);
  assert.equal(await panel.getByLabel('Event type').count(), 0);
  await press('Create connection');
  const code = await panel.getByLabel('Connection code').inputValue();
  await press('Done');
  const row = state => panel.locator('section').filter({
    has: p.getByRole('heading', { name: name + ' · ' + state, exact: true }),
  }).last();
  await row('paused').getByRole('button', { name: 'Resume connection' }).press('Enter');
  await row('active').getByText(/Generate a tutorial/).first().waitFor();
  const send = async (action, body = {}) => {
    const response = await fetch(s.url + '/api/connections/caller/v1/' + action, {
      method: 'POST',
      headers: { origin: s.url, 'content-type': 'application/json', 'x-veritas-caller': code },
      body: JSON.stringify({ workspace, ...body }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const { project, revision } = await send('discover');
  const request = await send('guide.generate', {
    project,
    key: 'pricing',
    fields: {
      revision: String(revision), title: 'Check a quote', audience: 'Account owners',
      setup: 'Open a draft quote.', step: 'Select annual billing.', check: 'The total covers 12 months.',
      failure: 'The total covers one month.', recovery: 'Check the billing period and recalculate.',
    },
  });
  await row('active').getByRole('button', { name: 'View requests' }).press('Enter');
  await press('Review request');
  await panel.getByText(/Expected result — The total covers 12 months/).waitFor();
  for (const name of ['Setup', 'Step', 'Check', 'Failure', 'Recovery']) {
    assert.ok(await panel.getByRole('heading', { name, exact: true }).isVisible());
  }
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await panel.getByLabel(/Reason shared/).fill('The account team can edit the guide.');
  await press('Create task with guide');
  await panel.getByText('Task created.', { exact: true }).waitFor();
  const receipt = await send('status', { job: request.id });
  assert.equal(receipt.status, 'succeeded');
  assert.equal(receipt.id, request.id);
});

scenario('owner saves and edits a generated PRD in Plan', async ({ s, p, workspace, dark, panel, press }) => {
  const name = dark ? 'Renewals dark' : 'Renewals light';
  await press('Connect an app');
  await panel.getByLabel('App name').fill(name);
  await panel.getByLabel('Allow requests to').selectOption('prd.generate');
  await panel.getByText(/The app supplies the requirements/).waitFor();
  assert.equal(await panel.locator('[name=scope]').isVisible(), false);
  await press('Create connection');
  const code = await panel.getByLabel('Connection code').inputValue();
  await press('Done');
  const row = state => panel.locator('section').filter({
    has: p.getByRole('heading', { name: name + ' · ' + state, exact: true }),
  }).last();
  await row('paused').getByRole('button', { name: 'Resume connection' }).press('Enter');
  await row('active').getByText(/Draft product requirements/).first().waitFor();
  const { project, revision } = await independentCaller(s, workspace, code, 'discover');
  const request = {
    action: 'prd.generate', edition: '1', project, key: 'renewal',
    fields: {
      revision: String(revision), title: 'Update the renewal page', audience: 'Account owners',
      problem: 'The next charge date is missing.', promise: 'Show a renewal date.',
      exclusions: 'Do not change the charge.', failure: 'The receipt has a different date.',
      outcome: 'Buyers see the renewal date.', proof: 'Compare the receipt.', verifier: 'Billing lead',
      recovery: 'Restore the earlier page.',
    },
  };
  const pending = await independentCaller(s, workspace, code, 'submit', '--request', JSON.stringify(request));
  await row('active').getByRole('button', { name: 'View requests' }).press('Enter');
  await press('Review request');
  for (const [key, value] of Object.entries(request.fields)) {
    if (key !== 'revision') await panel.getByText(value, { exact: true }).first().waitFor();
  }
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await panel.getByLabel(/Reason shared/).fill('The renewal team can edit the requirements.');
  await press('Create task with brief');
  await panel.getByText('Task created.', { exact: true }).waitFor();
  const receipt = await independentCaller(s, workspace, code, 'status', '--job', pending.id);
  assert.equal(receipt.status, 'succeeded');
  const id = /^VK-(\d+)@/.exec(receipt.result)[1];
  await p.goto(s.url + '/task/' + id);
  const click = name => p.getByRole('button', { name, exact: true }).first().press('Enter');
  await click('Edit brief');
  assert.equal(await p.inputValue('.screen [name=proof]'), request.fields.proof);
  await p.fill('.screen [name=proof]', 'Compare the receipt and the order page.');
  await click('Save edition');
  await synced(p);
  await p.reload();
  await p.waitForSelector('header');
  const history = await p.evaluate(() => task().briefs);
  assert.deepEqual(history.map(entry => [entry.kind, entry.edition]), [['draft', 1], ['draft', 2]]);
  assert.equal(history[0].outcomes[0].proof, request.fields.proof);
  assert.equal(history[1].outcomes[0].proof, 'Compare the receipt and the order page.');
  assert.equal(history[1].values.recovery, request.fields.recovery);
});

scenario('owner resolves a pending workflow after a procedure edit', async ({ s, p, workspace, dark, panel, press }) => {
  const caller = dark ? 'Dark brief' : 'Light brief';
  const { code: original, grantId, revision, count, name } = await p.evaluate(async (caller) => {
    const { workspace, version, revision, shared } = await api('state');
    const sop = {
      name: 'Review ' + caller, author: session.accounts[me].id, change: 'First edition',
      steps: ['Check the date'], owner: 0, kind: 0, version: 1, history: [], tools: [], allowed: [],
    };
    const sops = shared.sops ?? [];
    await api('workspace', {
      workspace, action: 'replace', resource: 'procedures', patch: { sops: [...sops, sop] },
      revision, version, mutation: crypto.randomUUID(),
    });
    const state = await api('state');
    const grant = await api('connections/owner', {
      command: 'create', workspace, version: 1, workflow: sops.length,
      workflowVersion: 1, workflowName: sop.name, revision: state.revision,
      policy: {
        caller, project: '0', action: 'workflow.start', edition: '1', fields: ['title', 'revision'],
        maxRequests: 3, maxConcurrent: 1, maxMillis: 15000, maxCents: 0,
        approval: true, expires: Date.now() + 120000,
      },
    });
    await api('connections/owner', { command: 'resume', workspace, version: 1, grantId: grant.grantId });
    return { ...grant, revision: state.revision, count: state.shared.tasks.length, name: sop.name };
  }, caller);
  let code = original;
  const call = (...args) => independentCaller(s, workspace, code, ...args);
  const submit = () => call('submit', '--request', JSON.stringify({
    action: 'workflow.start', edition: '1', project: '0', key: 'review',
    fields: { title: 'Review the launch brief', revision: String(revision) },
  }));
  const pending = await submit();
  assert.equal(pending.status, 'pending approval');
  const request = { workspace, grantId, job: pending.id, version: 1, revision };
  const preview = () => p.evaluate(data => api('connections/owner', { ...data, command: 'preview' }), request);
  assert.deepEqual((await preview()).workflow.steps, ['Check the date']);
  if (dark) {
    await s.restart();
    code = await p.evaluate(async data => {
      const rotated = await api('connections/owner', { ...data, command: 'rotate' });
      await api('connections/owner', { ...data, command: 'resume' });
      return rotated.code;
    }, { workspace, grantId, version: 1 });
    assert.deepEqual(await call('status', '--job', pending.id), pending);
  }
  await p.evaluate(async name => {
    const { workspace, version, revision, shared } = await api('state');
    const sops = shared.sops.map(sop => {
      if (sop.name !== name) return sop;
      const { history, ...edition } = sop;
      return { ...sop, version: 2, history: [edition], steps: ['Check the new budget'], change: 'Review costs' };
    });
    await api('workspace', {
      workspace, action: 'replace', resource: 'procedures', patch: { sops },
      revision, version, mutation: crypto.randomUUID(),
    });
  }, name);
  await assert.rejects(p.evaluate(data => api('connections/owner', {
    ...data, command: 'accept', reason: 'Reviewed the original',
  }), request), /procedure changed/);
  assert.deepEqual((await preview()).workflow.steps, []);
  assert.deepEqual(await submit(), pending);
  await press('Refresh connections');
  const row = panel.locator('section').filter({
    has: p.getByRole('heading', { name: caller + ' · blocked', exact: true }),
  }).last();
  await row.getByRole('button', { name: 'View requests' }).press('Enter');
  await press('Review request');
  await panel.getByText(name + ' · Version 1', { exact: true }).waitFor();
  await panel.getByText(/The procedure changed. Return or reject/).waitFor();
  assert.doesNotMatch(await panel.innerText(), /Check the new budget|Start workflow/);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const reason = 'Review costs in a new request.';
  await panel.getByLabel(/Reason shared/).fill(reason);
  await press(dark ? 'Reject' : 'Return for changes');
  await panel.getByText(dark ? 'Request rejected.' : 'Returned for changes.', { exact: true }).waitFor();
  const receipt = await call('status', '--job', pending.id);
  assert.equal(receipt.status, 'cancelled');
  assert.deepEqual(await submit(), receipt);
  const { decision } = await call('decision', '--job', pending.id);
  assert.equal(decision.choice, dark ? 'reject' : 'return');
  assert.equal(decision.reason, reason);
  assert.equal(await p.evaluate(async () => (await api('state')).shared.tasks.length), count);
});
