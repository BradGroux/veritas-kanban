import { browserFor } from "./browser-fixture.js";
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { backupWorkspace, restoreWorkspace } from '../store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { start, signup, synced } from './support.js';
import { deliveryError, snapshot, records, recipientCopy } from '../public/deliveries.js';
function item(title) {
  return {
    id: 1,
    title,
    desc: '',
    owner: -1,
    reviewer: -1,
    minutes: 0,
    type: 0,
    date: '',
    bin: '',
    p: 0,
    s: 3,
    events: [],
    checks: [],
    output: 'Pricing changes take effect on July 1.',
  };
}
test('approval follows the reviewed revision, destination, actor and attempt', () => {
  const accounts = [
    { id: 'author', role: 'owner' },
    { id: 'editor', role: 'member' },
  ];
  const board = { tasks: [item('Pricing update')], deliveries: [] };
  const delivery = randomUUID();
  const plan = {
    kind: 'preview',
    channel: 'Partner portal',
    id: delivery,
    delivery,
    actor: 'author',
    at: 1,
    name: 'Pricing',
    summary: 'Updated terms',
    target: 'Partners',
    second: true,
    items: board.tasks.map(snapshot),
  };
  const check = (e) =>
    deliveryError(board, { ...board, deliveries: [...board.deliveries, e] }, accounts, e.actor);
  const add = (e) => {
    assert.equal(check(e), undefined);
    board.deliveries.push(e);
  };
  for (const value of ['Bearer example-value', 'api_key=sample', 'https://user:pass@example.test']) {
    assert.match(check({ ...plan, summary: value }), /credentials/);
    assert.match(check({ ...plan, target: value }), /credentials/);
  }
  assert.equal(check({ ...plan, summary: 'Rotate the API key before the launch' }), undefined);
  const pasted = structuredClone(plan);
  pasted.items[0].evidence.output = 'password=example';
  assert.match(check(pasted), /credentials/);
  assert.match(check({...plan, channel:' '}), /channel/);
  assert.match(check({...plan, target:''}), /recipient/);
  assert.deepEqual(recipientCopy(plan), {
    recipient:plan.target, channel:plan.channel,
    editions:[{id:plan.items[0].id,version:plan.items[0].version,text:plan.items[0].evidence.output}]
  });
  add(plan);
  const event = (kind, extra = {}) => ({
    id: randomUUID(),
    delivery,
    actor: 'author',
    at: board.deliveries.length + 1,
    target: 'Partners',
    version: '',
    note: 'Reviewed',
    kind,
    ...extra,
  });
  assert.match(check(event('approve', { actor: 'editor', note: 'password=example' })), /credentials/);
  assert.match(check(event('approve')), /different/);
  board.tasks[0].output = 'Other';
  assert.match(check(event('approve', { actor: 'editor' })), /changed/);
  board.tasks[0].output = plan.items[0].evidence.output;
  add(event('approve', { actor: 'editor' }));
  assert.match(check(event('confirm', { target: 'Public' })), /destination/);
  accounts[1].role = 'viewer';
  assert.match(check(event('confirm')), /lost access/);
  accounts[1].role = 'member';
  const confirm = event('confirm');
  board.tasks[0].bin = 'archive';
  assert.match(check(confirm), /Restore the source/);
  board.tasks[0].bin = '';
  add(confirm);
  const attempt = confirm.id;
  assert.match(check(event('unknown', { attempt, task: 1 })), /Link follow-up/);
  assert.match(check(event('applied', { attempt })), /observed version/);
  add(event('unknown', { attempt }));
  assert.ok(check(event('confirm')));
  assert.ok(check(event('applied', { attempt: randomUUID(), version: '1' })));
  add(event('applied', { attempt, version: '1' }));
  assert.ok(check(event('verified', { attempt, version: '2' })));
  add(event('verified', { attempt, version: '1' }));
  add(event('problem', { attempt, owner: 'editor' }));
  add(event('respond', { attempt, owner: 'author', task: 1 }));
  add(event('recover', { attempt }));
  add(event('recovered', { attempt, version: '2' }));
  assert.equal(records(board).get(delivery).state, 'recovered');
  assert.ok(deliveryError(board, { ...board, deliveries: [] }, accounts, 'author'));
});
for (const dark of [false, true])
for (const personal of [true, false])
  test(
    'manual delivery survives reload on ' + (personal ? 'personal' : 'shared') + ' board, dark=' + dark,
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        viewport: { width: personal ? 390 : 1280, height: 880 },
        colorScheme: dark ? 'dark' : 'light',
      });
      page.on('pageerror', (e) => console.error(e.message));
      if (personal) {
        await page.goto(host.url + '/?personal');
        await page.waitForSelector('header');
        await synced(page);
      } else await signup(page, host.url);
      page.setDefaultTimeout(6000);
      await page.evaluate(d => { if (isDark(db) !== d) action("theme"); }, dark);
      await synced(page);
      await page.waitForSelector(dark ? "body.dark" : "body:not(.dark)");
      await page.evaluate((row) => {
        db.tasks.push(row);
        commit();
      }, item('Review new pricing'));
      await synced(page);
      await page.evaluate(() => {
        openTask(1);
        switchSection('Results');
      });
      const button = (name) =>
        page.getByRole('button', { name, exact: true }).first().press('Enter');
      const submit = async () => {
        await page.locator('dialog .primary').press('Enter');
        if (await page.locator('dialog[open] [role=alert]').count())
          assert.fail(await page.locator('dialog[open] [role=alert]').innerText());
        await synced(page);
      };
      const choices = await page.evaluate(() => {
        const other = {id:crypto.randomUUID(),name:'Taylor',role:'member'};
        db.accounts.push(other);
        try {
          deliveries.open(task());
          const dialog=document.querySelector('dialog[open]');
          const offered=!!dialog.querySelector('[name=second]');
          dialog.close();
          dialog.remove();
          return offered;
        } finally {db.accounts.pop()}
      });
      assert.equal(choices,true);
      await button('Prepare delivery');
      await page.fill('dialog [name=target]', 'Partners');
      await page.fill('dialog [name=channel]', 'Partner portal');
      await page.fill('dialog [name=summary]', 'api_key=example');
      await page.locator('dialog .primary').press('Enter');
      assert.equal(await page.locator('dialog [role=alert]').innerText(), 'Remove credentials before saving this delivery.');
      assert.equal(await page.inputValue('dialog [name=summary]'), 'api_key=example');
      assert.equal(await page.evaluate(() => db.deliveries?.length || 0), 0);
      await page.fill('dialog [name=summary]', 'Review new pricing');
      await page.fill('dialog [name=target]', 'Partners');
      await submit();
      for (const label of [
        'Approve delivery',
        'Confirm destination',
        'Outcome unknown',
        'Record delivery',
        'Verify delivery',
        'Report problem',
        'Record response',
        'Record correction or rollback',
        'Verify recovery',
      ]) {
        await page
          .locator('summary')
          .filter({ hasText: 'Review new pricing ·' })
          .first()
          .press('Enter');
        await button(label);
        const preview = page.locator('dialog .delivery-copy');
        assert.equal(await preview.textContent(), item('').output);
        const copy = await preview.evaluate(el=>el.closest('section').textContent);
        assert.match(copy,/Partners.*Partner portal/s);
        assert.doesNotMatch(copy,/Review new pricing|Keep v0|timed out/);
        const notes = {
          'Confirm destination': 'Keep v0 available. Restore it if the amounts differ.',
          'Outcome unknown': 'The partner portal timed out. Check the published file before retrying.',
          'Report problem': 'Two partners saw different rates. The cause is unknown.',
          'Record response': 'Paused further distribution until both partners see the same file.',
        };
        await page.fill('dialog [name=note]', notes[label] || label + ' checked');
        if (await page.locator('dialog [name=version]').count())
          await page.fill('dialog [name=version]', 'v1');
        if (label === 'Record response') {
          assert.equal(await page.inputValue('dialog [name=task]'), '2');
          assert.equal(await page.inputValue('dialog [name=owner]'), await page.evaluate(()=>db.deliveries.at(-1).owner));
        }
        if (label === 'Report problem') await page.selectOption('dialog [name=task]', 'create');
        if (label === 'Confirm destination') {
          assert.equal(await page.locator('dialog form').evaluate(form=>form.checkValidity()),false);
          await page.check('dialog input[type=checkbox]');
        }
        assert.equal(
          await page.locator('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          true
        );
        await submit();
      }
      await page.reload();
      await page.waitForSelector('header');
      await synced(page);
      assert.deepEqual(await page.evaluate(() => db.deliveries.map((e) => e.kind)), [
        'preview',
        'approve',
        'confirm',
        'unknown',
        'applied',
        'verified',
        'problem',
        'respond',
        'recover',
        'recovered',
      ]);
      assert.equal(
        await page.evaluate(() => db.tasks.find((t) => t.id === 2)?.links[0]?.target),
        1
      );
      await page.evaluate(() => {
        openTask(1);
        switchSection('Results');
      });
      await page
        .locator('summary')
        .filter({ hasText: 'Review new pricing ·' })
        .first()
        .press('Enter');
      const recoveryText = await page.locator('main').innerText();
      assert.match(recoveryText, /Recovery verified/);
      assert.match(recoveryText, /v1 · Applied/);
      const mismatch = await page.evaluate(() => {
        const previous = db.deliveries;
        try {
          db.deliveries = previous.slice(0,5);
          db.deliveries[4]={...db.deliveries[4],target:'Different audience'};
          return deliveries.panel(task());
        } finally {db.deliveries=previous}
      });
      assert.match(mismatch,/version or destination differs/);
      const proceduresBefore = await page.evaluate(()=>procedures());
      await button('Draft Library reference');
      await page.getByText(/Everyone on this board can read/).waitFor();
      assert.match(await page.inputValue('.screen [name=body]'), /VK-1.*Results/);
      assert.equal(await page.evaluate(() => db.resources?.length || 0), 0);
      assert.match(await page.inputValue('.screen [name=body]'), /Owner · .+\nReview by · \d{4}-\d{2}-\d{2}/);
      assert.equal(await page.locator('[name=sops]:checked').count(),0);
      await page.check('[name=sops][value="0"]');
      await page.click('.screen .primary');
      await synced(page);
      const saved = await page.evaluate(async () => (await api('state')).shared);
      assert.equal(saved.resources.length, 1);
      assert.doesNotMatch(saved.resources[0].body,/Two partners|paused further/i);
      assert.ok(saved.deliveries.every(e=>e.actor && e.at && e.target==='Partners'));
      assert.match(saved.deliveries[2].note,/Restore/);
      assert.match(saved.deliveries[3].note,/timed out/);
      assert.match(saved.deliveries[6].note,/cause is unknown/);
      assert.ok(saved.tasks.find(t=>t.id===2).checks.length===3);
      if (personal) {
        const original = await page.evaluate(() => browserBoard.backup(session));
        const fresh = await browser.newPage();
        await fresh.goto(host.url + '/?personal');
        await fresh.waitForSelector('header');
        await synced(fresh);
        await fresh.context().setOffline(true);
        const restored = await fresh.evaluate(async (raw) => {
          const plan = await browserBoard.preview(new Blob([raw]), session);
          return plan.restore();
        }, JSON.stringify(original));
        for (const field of ['shared', 'accounts', 'prefs', 'journal'])
          assert.deepEqual(restored[field], original.state[field]);
        assert.notEqual(original.state.workspace, restored.workspace);
      } else {
        const archive = join(host.dir, 'delivery.json'),
          dest = join(host.dir, 'restored');
        const native = process.env.VERITAS_TEST_NATIVE && (process.env.VERITAS_TEST_CLI || process.env.VERITAS_TEST_NATIVE);
        if (native) {
          const operator = (...args) => JSON.parse(execFileSync(native, ['operator', ...args], {
            env: { PATH: '', HOME: host.dir, VERITAS_DATA: host.dir }, encoding: 'utf8', timeout: 10000,
          }));
          const original = operator('backup', archive);
          assert.deepEqual(operator('verify', archive), original);
          operator('restore', archive, dest);
        } else {
          backupWorkspace(host.dir, archive);
          restoreWorkspace(archive, dest);
        }
        const read = (dir) => {
          const sql = new DatabaseSync(join(dir, native ? 'veritas-rust.sqlite' : 'veritas.sqlite'), { readOnly: true });
          try {
            if (native) {
              const fields = sql.prepare('SELECT name,value,item_count FROM preview_record_fields ORDER BY position').all();
              const items = sql.prepare('SELECT value FROM preview_record_items WHERE field=? ORDER BY position');
              const board = Object.fromEntries(fields.map(({ name, value, item_count }) => {
                if (value !== null) return [name, JSON.parse(value)];
                const rows = items.all(name);
                assert.equal(rows.length, item_count);
                return [name, rows.map(row => JSON.parse(row.value))];
              }));
              return {
                board,
                roles: sql.prepare('SELECT id,role FROM preview_accounts ORDER BY slot').all(),
                journal: sql.prepare('SELECT * FROM preview_journal ORDER BY seq').all(),
              };
            }
            return {
              board: JSON.parse(sql.prepare('SELECT data FROM board').get().data),
              roles: sql.prepare('SELECT id,role FROM users ORDER BY slot').all(),
              journal: sql.prepare('SELECT * FROM journal ORDER BY seq').all(),
            };
          } finally {
            sql.close();
          }
        };
        const restored = read(dest);
        assert.deepEqual(restored, read(host.dir));
        assert.deepEqual(restored.board.deliveries, saved.deliveries);
      }
      assert.deepEqual(await page.evaluate(()=>procedures()),proceduresBefore);
      assert.equal(saved.deliveries.find(e=>e.kind==='respond').task,2);
      await page.evaluate(()=>go('library',4));
      await button('Read reference');
      await button('Open VK-1 results');
      await page.waitForSelector('details[data-delivery][open]');
      assert.equal(await page.evaluate(()=>task().id),1);
      assert.equal(await page.locator('details[data-delivery][open]').getAttribute('data-delivery'),saved.deliveries[0].id);
      await page.evaluate(()=>go('library',4));
      await button('Read reference');
      await page.evaluate(()=>{db.archived=[0]});
      await button('Open VK-1 results');
      assert.equal(await page.evaluate(()=>page),'library');
      await page.evaluate(()=>{db.archived=[]; screens.length=0; render()});
      await page.locator('.library-row [data-a^="removeReference:"]').first().click();
      await page.click('.screen .primary');
      await synced(page);
      assert.equal(await page.evaluate(()=>db.resources.length),0);
      assert.deepEqual(await page.evaluate(()=>procedures()),proceduresBefore);
      await page.evaluate(()=>{openTask(1);switchSection('Results')});
      await button('Prepare delivery');
      await page.fill('dialog [name=target]', 'Partners');
      await page.fill('dialog [name=channel]', 'Partner portal');
      await page.fill('dialog [name=name]','Revised rates');
      await submit();
      const revised = page.locator('details[data-delivery]').filter({hasText:'Revised rates'}).first();
      await revised.locator('summary').first().press('Enter');
      assert.match(await revised.innerText(), /Pending/);
      await button('Withdraw');
      await page.fill('dialog [name=note]','The effective date moved to June.');
      await submit();
      await page.locator('[data-a=output]:visible').first().press('Enter');
      await page.fill('.screen textarea','New date');
      await page.click('.screen button.primary');
      await synced(page);
      await page.reload();
      await page.waitForSelector('header');
      await synced(page);
      await page.evaluate(()=>{openTask(1);switchSection('Results')});
      await revised.locator('summary').first().press('Enter');
      assert.match(await revised.innerText(), /Skipped · The effective date moved to June.*Original version preserved/);
      const originalRow=page.locator('details[data-delivery]').last();
      await originalRow.locator('summary').first().press('Enter');
      assert.match(await originalRow.innerText(), /Applied · Original version preserved/);
      assert.deepEqual(await page.evaluate(()=>db.deliveries.slice(0,10)),saved.deliveries);
    }
  );

test('staged software delivery separates interruption, rollback and correction', () => {
  const accounts = [
    { id: 'operator', role: 'owner' },
    { id: 'observer', role: 'viewer' },
  ];
  const task = item('Publish the Mac download');
  task.output = 'Release archive and checksums';
  const board = { tasks: [task], deliveries: [] };
  const delivery = randomUUID();
  const plan = {
    kind: 'preview',
    channel: 'Partner portal',
    id: delivery,
    delivery,
    actor: 'operator',
    at: 1,
    name: 'Desktop',
    summary: 'Test installer',
    target: 'Staging',
    intended: '7.0.1',
    second: false,
    items: [snapshot(task)],
  };
  const check = (e) =>
    deliveryError(board, { ...board, deliveries: [...board.deliveries, e] }, accounts, e.actor);
  function add(e) {
    assert.equal(check(e), undefined);
    board.deliveries.push(e);
  }
  const event = (kind, extra = {}) => ({
    kind,
    delivery,
    id: randomUUID(),
    actor: 'operator',
    at: board.deliveries.length + 1,
    note: 'Checked staging',
    target: 'Staging',
    version: '',
    ...extra,
  });
  add(plan);
  assert.ok(check(event('approve', { actor: 'observer' })));
  add(event('approve'));
  const confirmation = event('confirm', { note: 'Restore 7.0.0 if needed' });
  add(confirmation);
  assert.ok(check(confirmation));
  const attempt = confirmation.id;
  add(event('unknown', { attempt }));
  const ref = randomUUID();
  const correction = { ...plan, id: ref, delivery: ref, correction: delivery, at: 10 };
  assert.ok(check(correction));
  add(event('applied', { attempt, version: '7.0.2' }));
  assert.match(check(event('verified', { attempt, version: '7.0.2' })), /differs/);
  const report = event('problem', { attempt, owner: 'operator', note: 'Unexpected version' });
  add(report);
  board.archived=[0];
  assert.match(check(event('respond',{attempt,owner:'operator'})),/Restore the source project/);
  delete board.archived;
  assert.match(check(event('respond',{attempt,owner:'observer'})),/active editor/);
  accounts.push({id:'responder',role:'member'});
  add(event('respond', { attempt, owner: 'responder', note: 'Paused rollout' }));
  assert.equal(records(board).get(delivery).history.at(-1).owner,'responder');
  add(event('recover', { attempt, note: 'Rolled back' }));
  add(event('recovered', { attempt, version: '7.0.0' }));
  assert.ok(check({ ...report, id: randomUUID(), at: 10 }));
  add(event('problem', { attempt, owner: 'operator', note: 'Old copy still cached' }));
  add(correction);
  add(event('withdraw', { delivery: ref, at: 12 }));
  assert.ok(check(event('approve', { delivery: ref, at: 13 })));
  assert.equal(records(board).get(ref).plan.correction, delivery);
  assert.equal(task.output, 'Release archive and checksums');
});

import {received,validHistory} from '../public/deliveries.js';
import {client} from './round-client.js';
import {credentials} from './support.js';
test('an approved edition reaches one current recipient once, even after a retry or second preview', () => {
  const accounts = [{id:'a',role:'owner'}, {id:'b',username:'sam',role:'member'}];
  const board = {tasks:[item('Weekly update')], deliveries:[]};
  const add = (event, error) => {
    const next = {...board, deliveries:[...board.deliveries,event]};
    const issue = deliveryError(board, next, accounts, 'a');
    if (error) return assert.match(issue,error);
    assert.equal(issue,undefined);
    assert.ok(validHistory(next.deliveries));
    board.deliveries = next.deliveries;
  };
  for (let pass=0;pass<2;pass++) {
    const id = randomUUID();
    const base = {delivery:id,actor:'a',at:1,target:'@sam'};
    add({...base,id,kind:'preview',name:'Update',summary:'Private review note',second:false,
      inbox:'b',inboxRole:'member',channel:'Team Inbox',items:board.tasks.map(snapshot)});
    const send = {...base,id:randomUUID(),kind:'sent',note:'Reviewed',version:''};
    add(send,/changed/);
    add({...send,id:randomUUID(),kind:'approve'});
    accounts[1].role='removed';
    add(send,/active teammate/);
    assert.equal(received(board,'b',accounts).length,0);
    accounts[1].role='member';
    assert.equal(board.tasks[0].output,item('').output);
    add(send,pass ? /already/ : undefined);
    add({...send,id:randomUUID()},pass ? /already/ : /changed/);
  }
  assert.equal(received(board,'a',accounts).length,0);
  const copies=received(board,'b',accounts);
  assert.equal(copies.length,1);
  assert.equal(copies[0].editions[0].text,item('').output);
  assert.ok(!JSON.stringify(copies).includes('Private review note'));
});
test('an approved team report survives restart and opens in the recipient Inbox in both themes', async t=>{
  const host=await start();
  t.after(()=>host.close());
  const browser=await browserFor(t);
  const p=await browser.newPage();
  await signup(p,host.url);
  const {code}=await p.evaluate(()=>api('invite',{label:'Sam'}));
  const sam=client(host);
  await sam('join',{...credentials,code,username:'sam',name:'Sam'});
  await p.reload();
  await p.waitForSelector('header');
  await p.evaluate(task=>{db.tasks.push(task);commit()},item('Weekly update'));
  await synced(p);
  await p.evaluate(()=>{ openTask(1);switchSection('Results'); });
  const press=name=>p.getByRole('button',{name,exact:true}).first().press('Enter');
  await press('Prepare delivery');
  await p.selectOption('dialog [name=inbox]',{label:'Team Inbox · @sam'});
  await press('Save preview');
  await synced(p);
  for(const label of ['Approve delivery','Send to Inbox']){
    await p.locator('[data-delivery] > summary').first().press('Enter');
    await press(label);
    if (label === 'Send to Inbox') {
      let refused;
      const confirmed = new Promise(resolve => { refused = resolve; });
      await p.route('**/api/save', async route => {
        const payload = route.request().postDataJSON();
        const result = await route.fetch({ data: {...payload, revision:payload.revision - 1} });
        const prior = await sam('state');
        refused([result.status(),prior.shared.deliveries.at(-1).kind,prior.shared.tasks[0].output]);
        await route.continue();
      }, { times:1 });
      await p.fill('dialog [name=note]','Checked the weekly report');
      await p.locator('dialog .primary').press('Enter');
      assert.deepEqual(await confirmed,[409,'approve',item('').output]);
      await synced(p);
      continue;
    }
    await p.fill('dialog [name=note]','Checked the weekly report');
    await p.locator('dialog .primary').press('Enter');
    await synced(p);
  }
  await host.restart();
  const reader=await browser.newPage();
  reader.setDefaultTimeout(5000);
  await reader.goto(host.url);
  await reader.fill('[name=username]','sam');
  await reader.fill('[name=password]',credentials.password);
  await reader.click('.gate .primary');
  await reader.waitForSelector('header');
  for(const dark of [false,true]){
    await reader.setViewportSize({width:dark?390:1180,height:820});
    await reader.evaluate(d=>{if(isDark(db)!==d)action('theme');go('inbox',0)},dark);
    await reader.getByText('VK-1 · Edition 1',{exact:true}).press('Enter');
    await reader.getByText(item('').output,{exact:true}).waitFor();
    assert.equal(await reader.getByText('Checked the weekly report').count(),0);
    assert.ok(await reader.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
});
