import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewImpact, advancePreview, simulate, compile } from '../public/automation.js';
const flow = {
  name: 'Review stock',
  edition: 1,
  trigger: 'task',
  steps: [
    { kind: 'condition', field: 'units', equals: 0, yes: 1, no: 5 },
    { kind: 'agent', label: 'Stock checker', field: 'title', next: 2, retries: 1 },
    { kind: 'wait', seconds: 10, next: 3 },
    { kind: 'approval', label: 'Sales lead', next: 4 },
    { kind: 'result', field: 'reply2', label: 'Plan' },
    { kind: 'result', field: 'units', label: 'Available' },
  ],
};
const sample = { title: 'Desk', units: 0, ready: true };
test('forecast includes only the reached fields, reviewers and delays', () => {
  assert.deepEqual(previewImpact(flow, sample), {
    steps:[0,1,2,3,4], agents:[{step:1,label:'Stock checker',field:'title'}],
    reviewers:[{step:3,label:'Sales lead'}], seconds:10, expired:false,
  });
  assert.deepEqual(previewImpact(flow, {...sample,units:1}), {
    steps:[0,5], agents:[], reviewers:[], seconds:0, expired:false,
  });
});
test('separate branches, typed data, retry delays, restart at approval and single completion', () => {
  const original = JSON.stringify([flow, sample]);
  const start = advancePreview(null, flow, sample, 'owner');
  let state = start;
  const run = (action) => (state = advancePreview(state, flow, sample, 'owner', action));
  run('fail');
  run('answer');
  run('advance');
  run('pause');
  assert.equal(state.state.status, 'paused');
  const { key, commands } = JSON.parse(JSON.stringify(state));
  state = { key, commands };
  run('resume');
  assert.equal(state.state.status, 'approval');
  assert.equal(state.state.seconds, 12);
  run('approve');
  assert.equal(state.state.result, 'Example reply from Stock checker');
  assert.equal(state.state.trace.filter((t) => t.summary.startsWith('Received')).length, 1);
  assert.throws(() => run('approve'));
  assert.equal(simulate(flow, { ...sample, units: 3 }, 'owner').result, 3);
  assert.equal(simulate(flow, sample, 'owner', ['fail', 'fail']).status, 'failed');
  assert.equal(simulate(flow, sample, 'owner', ['answer', 'advance', 'reject']).status, 'rejected');
  assert.equal(simulate(flow, sample, 'owner', ['cancel']).status, 'cancelled');
  assert.equal(JSON.stringify([flow, sample]), original);
  for (const args of [
    [flow, sample, 'reader'],
    [{ ...flow, edition: 2 }, sample, 'owner'],
    [flow, { ...sample, title: 'Chair' }, 'owner'],
  ])
    assert.throws(() => advancePreview(start, ...args, 'answer'), /changed/);
});
test('reject loops, hidden steps, mismatched types, excessive retries and missing branch values', () => {
  for (const [index, patch] of [
    [2, { next: 1 }],
    [0, { yes: 2 }],
    [0, { equals: '0' }],
    [1, { retries: 10 }],
    [0, { no: 4 }],
    [5, { field: 'reply2' }],
  ]) {
    const changed = structuredClone(flow);
    Object.assign(changed.steps[index], patch);
    assert.throws(() => compile(changed));
  }
  const slow = structuredClone(flow);
  slow.steps[2].seconds = 3600;
  assert.equal(simulate(slow, sample, 'owner', ['fail', 'answer', 'advance']).status, 'expired');
});

import { start as startHost, launch, signup, synced } from './support.js';
import { readFile } from 'node:fs/promises';
test('workflow preview retains a paused decision in a new page without writing project data or contacting a provider', async (t) => {
  const host = await startHost();
  t.after(() => host.close());
  const b = await launch();
  t.after(() => b.close());
  for (const personal of [true, false]) {
    const context = await b.newContext({
      colorScheme: personal ? 'dark' : 'light',
      viewport: { width: personal ? 320 : 1280, height: 850 },
    });
    const p = await context.newPage();
    p.setDefaultTimeout(3200);
    const errors = [],
      requests = [];
    p.on('pageerror', (e) => errors.push(e.message));
    if (personal) {
      await p.goto(host.url + '/?personal');
      await p.waitForSelector('header');
    } else await signup(p, host.url);
    await synced(p);
    const open = async () => {
      await p.evaluate(() => go('settings', 3));
      await p.locator('[data-a=automationEditor]').press('Enter');
      await p.locator('[data-steps]').waitFor();
    };
    const press = (name) => p.getByRole('button', { name, exact: true }).first().press('Enter');
    const before = await p.evaluate(() => JSON.stringify(db.tasks));
    p.on('request', (req) => {
      if (!req.url().startsWith(host.url) || req.url().includes('/connections/'))
        requests.push(req.url());
    });
    await open();
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.ok(
      await p
        .locator('[data-ready]')
        .evaluate((input) => input.getBoundingClientRect().width === 18)
    );
    await press('List');
    await p.locator('[data-steps] summary').first().press('Enter');
    await p.locator('[data-k=no]').first().selectOption('2');
    await press('Preview workflow');
    await p.getByText(/needs a value from every/).waitFor();
    await p.reload();
    await p.waitForSelector('header');
    await synced(p);
    await open();
    await p.locator('[data-steps] summary').first().press('Enter');
    assert.equal(await p.locator('[data-k=no]').first().inputValue(), '2');
    await p.locator('[data-k=no]').first().selectOption('4');
    await press('Map');
    await press('Preview workflow');
    const impact = p.locator('[data-report] details');
    await impact.locator('summary').press('Enter');
    assert.match(await impact.innerText(), /1 agent request · 1 approval[\s\S]*Task title[\s\S]*Project owner must approve[\s\S]*unknown/);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await press('Use example reply');
    await press('Pause');
    await p.reload();
    await p.waitForSelector('header');
    await synced(p);
    await open();
    await press('Resume');
    await press('Simulate approval');
    await p.getByText(/Simulation · complete/).waitFor();
    assert.equal(
      await p.locator('[data-report]').getByText('2. Received an example reply').count(),
      1
    );
    await press('Run once locally');
    await p.getByRole('button',{name:'Check open items'}).waitFor();
    const other=await p.context().newPage();
    other.setDefaultTimeout(4500);
    await other.goto(p.url());
    await other.waitForSelector('header');
    await synced(other);
    await other.evaluate(()=>go('settings',3));
    await other.locator('[data-a=automationEditor]').press('Enter');
    await other.getByRole('button',{name:'Check open items'}).waitFor();
    await press('Check open items');
    await p.getByRole('button',{name:'Approve local step'}).waitFor();
    await other.getByRole('button',{name:'Check open items'}).press('Enter');
    await other.getByText(/The run changed/).waitFor();
    await other.getByRole('button',{name:'Reload local run'}).press('Enter');
    await other.getByRole('button',{name:'Approve local step'}).waitFor();
    await other.close();
    await press('Pause local run');
    await p.getByText(/Edition 1 · paused/).waitFor();
    await p.reload();
    await p.waitForSelector('header');
    await synced(p);
    await open();
    await press('Resume local run');
    await press('Approve local step');
    await p.getByText('Steps matched. The result differs from the preview.').waitFor();
    await p.getByText('Preview result · Example reply from Review assistant').waitFor();
    await p.getByText('Local result · No open checklist items').waitFor();
    assert.equal(await p.locator('[data-exercise]').getByText(/Open items returned/).count(),1);
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await press('Clear local run');
    await p.locator('[data-exercise] button:has-text("Clear local run")').waitFor({state:'detached'});
    await p.locator('[data-ready]').uncheck();
    await press('Preview workflow');
    await p.getByText('5. Incomplete request · Review launch pricing').waitFor();
    await press('Run once locally');
    await p.getByText('Source · Manual').waitFor();
    await p.getByText('Steps and result matched the preview.').waitFor();
    if (!personal) {
      await p.evaluate(() => { db.accounts[me].role = 'viewer'; });
      await press('List');
      await p.getByText(/Access changed. Clear the saved run/).waitFor();
      assert.doesNotMatch(await p.locator('[data-exercise]').innerText(), /Review launch pricing/);
    }
    await press('Clear local run');
    await p.locator('[data-exercise] button:has-text("Clear local run")').waitFor({state:'detached'});
    const download = p.waitForEvent('download');
    await press('Download workflow');
    const file = await readFile(await (await download).path(), 'utf8');
    assert.doesNotMatch(file, /Review launch pricing/);
    compile(JSON.parse(file));
    assert.equal(await p.evaluate(() => JSON.stringify(db.tasks)), before);
    if (!personal) {
      await p.evaluate(() => { db.accounts[me].role = 'viewer'; });
      await press('List');
      assert.equal(await p.locator('[data-report]').innerText(), '');
      assert.equal(await p.evaluate(() => {
        const saved = JSON.parse(sessionStorage.getItem(homeKey('workflow-preview')));
        return Object.hasOwn(saved, 'commands');
      }), false);
      await p.getByText('Access changed. Preview the workflow again.').waitFor();
    }
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

import {beginExercise,actOnExercise,compareSteps} from '../public/workflow-exercise.js';
test('local run measures waits, pins inputs, respects changes in access and records a changed path',()=>{
  const def=structuredClone(flow);
  const event={...sample,title:'- [ ] Verify stock'};
  const start=advancePreview(null,def,event,'owner');
  const preview={...start,commands:['answer','advance','approve']};
  const run=beginExercise(def,event,'owner',preview,100,'example');
  def.steps.length=0;
  assert.throws(()=>actOnExercise(run,'reader','run',101),/Access/);
  const wait=actOnExercise(run,'owner','run',101);
  assert.throws(()=>actOnExercise(wait,'owner','continue',110),/not ended/);
  const check=actOnExercise(wait,'owner','continue',10101);
  const end=actOnExercise(check,'owner','approve',10102);
  assert.equal(end.result,event.title);
  assert.match(compareSteps(end),/result differs/);
  const earlier = structuredClone(end);
  delete earlier.expectedResult;
  assert.match(compareSteps(earlier),/no saved result/);
  const longWait=structuredClone(flow);
  longWait.steps[2].seconds=3600;
  assert.equal(simulate(longWait,sample,'owner',['answer','advance']).status,'expired');
  assert.throws(()=>actOnExercise(end,'owner','approve',10103));
  assert.equal(actOnExercise(check,'owner','reject',10102).status,'rejected');
  assert.equal(actOnExercise(check,'reader','cancel',10102).status,'cancelled');
  assert.equal(actOnExercise(check,'owner','approve',3600100).status,'expired');
  assert.equal(actOnExercise(check,'owner','approve',10000).status,'expired');
  const changed=structuredClone(flow);
  changed.steps[3]={kind:'condition',field:'reply2',equals:event.title,yes:4,no:5};
  const altered=beginExercise(changed,event,'owner',{...advancePreview(null,changed,event,'owner'),commands:['answer','advance']},1,'two');
  const result=actOnExercise(actOnExercise(altered,'owner','run',2),'owner','continue',10002);
  assert.match(compareSteps(result),/Path changed/);
});

import {workflowInput} from '../public/workflow-input.js';
test('workflow input maps only the current project and shared agent status',()=>{
  const task={id:1,p:0,s:2,title:'Review plans',checks:[['A',true],['B',false]],desc:'private'};
  const board={tasks:[task]};
  const expected={title:task.title,units:1,ready:true};
  assert.deepEqual(workflowInput(board,'task',task,0),expected);
  assert.equal(workflowInput(board,'agent',task,0),undefined);
  for (const status of ['completed','failed']) {
    task.agentNotices=[{status,ref:'private',project:0}];
    assert.deepEqual(workflowInput(board,'agent',task,0),{...expected,ready:status==='completed'});
  }
  task.p=1;
  assert.equal(workflowInput(board,'agent',task,1),undefined);
  assert.equal(workflowInput(board,'webhook',task,0),undefined);
  board.archived=[1];
  assert.equal(workflowInput(board,'task',task,1),undefined);
});

test('task events recheck the saved input and run the local worker only on confirmation',async t=>{
  const host=await startHost(), browser=await launch();
  t.after(async()=>{await browser.close();await host.close()});
  for(const personal of [true,false]){
    const p=await browser.newPage({viewport:{width:personal?390:1200,height:820},colorScheme:personal?'dark':'light'});
    p.setDefaultTimeout(3500);
    if(personal){
      await p.goto(host.url+'/?personal');
      await p.waitForSelector('header');
      await p.waitForFunction(() => navigator.serviceWorker.controller);
      await p.context().setOffline(true);
    }else await signup(p,host.url);
    await p.evaluate(()=>{
      db.tasks.push({id:1,p:0,title:'- [ ] Review pricing',s:2,owner:0,reviewer:-1,
        type:0,bin:'',checks:[],events:[],date:'',minutes:0,desc:'',output:'Draft'});
      commit();
    });
    await synced(p);
    await p.evaluate(()=>go('settings',3));
    await p.locator('[data-a=automationEditor]').press('Enter');
    await p.locator('[data-trigger]').selectOption('task');
    const press=name=>p.getByRole('button',{name,exact:true}).first().press('Enter');
    const preview=async()=>{
      const selector=p.locator('[data-source] select');
      assert.equal(await selector.count(),1,await p.locator('[data-source]').innerText());
      await selector.selectOption('1');
      await press('Use task inputs');
      await press('Preview workflow');
      await press('Use example reply');
      await press('Simulate approval');
    };
    await preview();
    await press('Run from VK-1');
    await press('Check open items');
    await press('Approve local step');
    await p.getByText('Local result · - [ ] Review pricing').waitFor();
    await press('Clear local run');
    await p.getByRole('button',{name:'Run from VK-1'}).waitFor();
    await p.evaluate(()=>{db.tasks[0].title='New edition';commit()});
    await synced(p);
    await press('Run from VK-1');
    await p.getByText(/The event or your access changed/).waitFor();
    await p.close();
  }
});
