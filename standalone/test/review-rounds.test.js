import { DatabaseSync } from 'node:sqlite';
import {client} from './round-client.js';
import {backupWorkspace,verifyWorkspaceBackup,restoreWorkspace} from '../store.js';
import {connectionRuns} from '../connection-runs.js';
import {teamRecordings} from '../team-recordings.js';
import {readPrivate,validatePrivate} from '../private-backup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reviewRounds } from '../review-rounds.js';
import { credentials, start, launch } from './support.js';
const opinion = {
  recommendation: 'Start in May',
  alternative: 'Wait until June',
  evidence: 'Inventory forecast',
  reconsider: 'Supplier delay',
};
const result = {
  check: 'task-0',
  finding: 'concern',
  location: 'Offer',
  observation: 'Missing currency',
  evidence: 'Screenshot 1',
};
const work = {
  id: 1,
  title: 'Pricing',
  p: 0,
  type: 0,
  owner: 0,
  reviewer: 1,
  s: 0,
  date: '',
  minutes: 0,
  bin: '',
  checks: [['Currency', true]],
  events: [],
  output: '10 monthly',
};
function setup(t,registry) {
  const dir = mkdtempSync(join(tmpdir(), 'vk-round-'));
  let now = 100;
  const db = reviewRounds(dir, 'local', () => now,registry);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const accounts = [
    'owner',
    'member',
    'reviewer',
    'member',
    'member',
    'viewer',
    'removed',
    'agent',
  ].map((role) => ({ role, id: crypto.randomUUID() }));
  const ids = accounts.map((a) => a.id);
  const board = { tasks: [structuredClone(work)] };
  const raw = (index, command, body = {}) =>
    db.handle({ workspace: 'local', shared: board, accounts, revision: 1 }, ids[index], {
      command,
      task: 1,
      ...body,
    });
  const send = (index, command, body = {}) => {
    if(command==='open' && body.panel) body={...body,consent:raw(index,'preview',body).consent};
    return raw(index,command,body);
  };
  const open = {
    mode: 'choice',
    previous: null,
    revision: 1,
    deadline: 500,
    question: 'When should we start?',
    seats: ids.slice(2, 5),
    starting: opinion,
  };
  return { db, accounts, board, send, ids, open, tick: (n) => (now = n) };
}
test('a choice needs separate human seats, an owner view and three private answers', (t) => {
  const { send, open, ids, accounts } = setup(t);
  for (const n of [0, 1, 3, 5, 6, 7])
    assert.throws(() => send(1, 'open', { ...open, seats: [ids[n], ids[3], ids[4]] }), /different/);
  assert.throws(() => send(0, 'open', open), /assigned/);
  const { id } = send(1, 'open', open);
  assert.deepEqual(send(2,'inbox'),{entries:[{task:1,deadline:500,action:'Respond'}]});
  assert.deepEqual(send(0,'inbox').entries,[]);
  for (const i of [5,6,7]) assert.throws(()=>send(i,'inbox'), /unavailable/);
  accounts[2].name = 'Changed';
  assert.equal(send(2, 'read').starting, undefined);
  send(2, 'draft', { id, text: 'Private', version: 0 });
  assert.throws(() => send(2, 'draft', { id, text: 'Conflict', version: 0 }), /draft changed/);
  assert.equal(send(2, 'read').draft.text, 'Private');
  assert.ok(!JSON.stringify(send(1, 'read')).includes('Private'));
  send(2, 'submit', { id, body: opinion });
  assert.deepEqual(send(2,'inbox').entries,[]);
  assert.deepEqual(send(1,'inbox').entries,[]);
  send(3, 'submit', { id, body: opinion });
  const end = send(4, 'submit', { id, body: { ...opinion, recommendation: 'Wait' } });
  assert.ok(end.receipt);
  const view = send(1, 'read');
  assert.deepEqual(send(1,'inbox').entries,[{task:1,deadline:500,action:'Review responses'}]);
  assert.equal(view.received, 3);
  assert.deepEqual(view.starting, opinion);
  assert.equal(view.replies[ids[4]].body.recommendation, 'Wait');
  assert.equal(
    send(1, 'choose', { id, reason: 'Accept delay to protect supply' }).closed,
    'choose'
  );
  assert.deepEqual(send(1,'inbox').entries,[]);
  assert.equal(send(0, 'history').length, 0);
});
test('deadline, lost access, cancellation and changes never supply missing votes', (t) => {
  const { send, open, accounts, tick, board } = setup(t);
  const { id } = send(1, 'open', open);
  send(2, 'submit', { id, body: opinion });
  send(3, 'withdraw', { id });
  accounts[2].role = 'removed';
  tick(501);
  const expired = send(1, 'read');
  assert.equal(expired.received, 0);
  assert.equal(expired.missing.length, 3);
  assert.equal(expired.closed, 'deadline');
  assert.deepEqual(send(1,'inbox').entries,[{task:1,deadline:500,action:'Check missed deadline'}]);
  assert.deepEqual(send(4,'inbox').entries,[]);
  assert.throws(()=>send(2,'inbox'),/unavailable/);
  assert.throws(() => send(4, 'submit', { id, body: opinion }), /closed/);
  assert.throws(() => send(1, 'choose', { id, reason: 'OK' }), /required/);
  accounts[2].role = 'member';
  const next = send(1, 'open', { ...open, previous: id, deadline: 700 });
  const last = send(1, 'open', { ...open, previous: next.id, deadline: 800 });
  assert.equal(send(1, 'read', { id: next.id }).closed, 'superseded');
  assert.throws(() => send(1, 'open', { ...open, previous: last.id, deadline: 900 }), /defer/);
  assert.match(send(1, 'cancel', { id: last.id, reason: 'Hold' }).escalation, /Three rounds/);
  assert.throws(() => send(1, 'return', { id: last.id, reason: 'Another' }), /cannot/);
  assert.equal(send(1, 'history').length, 3);
  board.tasks[0].output = '20 monthly';
  const replacement = send(1, 'open', { ...open, previous: last.id, deadline: 900 });
  board.tasks[0].output = '30 monthly';
  assert.equal(send(2, 'read').closed, 'changed');
  assert.equal(send(1, 'read', { id: replacement.id }).edition.work.output, '20 monthly');
});
test('different claims remain separate and a changed reference blocks approval', (t) => {
  const { board, send, ids, open } = setup(t);
  board.resources = [{ kind: 'Reference', sops: [1], body: 'Original' }];
  board.tasks[0].procedure = { name: 'Rates', version: 1, libraryIndex: 1 };
  board.tasks[0].checks.push(['Price', true]);
  const { id } = send(1, 'open', { ...open, mode: 'result', seats: ids.slice(1, 3) });
  assert.throws(() => send(2, 'submit', { id, body: [result, result] }), /every check/);
  for (const n of [1, 2]) send(n, 'submit', { id, body: [result, { ...result, check: 'task-1' }] });
  const { concerns } = send(1, 'read');
  assert.equal(concerns.length, 2);
  for (const concern of concerns) {
    assert.equal(concern.contributors.length, 2);
    for (const [version, outcome] of [
      'inconclusive',
      'resolved',
      'reopened',
      'resolved',
    ].entries()) {
      const view = send(1, 'resolve', {
        id,
        key: concern.key,
        version,
        outcome,
        reason: 'Compare the labels',
        evidence: 'Price list',
      });
      assert.equal(view.concerns.find((c) => c.key === concern.key).open, outcome !== 'resolved');
    }
  }
  board.resources[0].body = 'Updated';
  assert.throws(() => send(1, 'approve', { id, reason: 'OK' }), /cannot/);
  assert.equal(send(1, 'read').edition.references[0].body, 'Original');
});
test('independent HTTP sessions keep drafts private across restart and serialize final decisions', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const [owner, reviewer, peer] = [client(s), client(s), client(s)];
  await owner('setup', credentials);
  for (const [user, username] of [
    [reviewer, 'alex'],
    [peer, 'drew'],
  ]) {
    const { code } = await owner('invite', { label: username });
    await user('join', { ...credentials, code, username, name: username });
  }
  const state = await owner('state');
  const data = {
    ...state.prefs,
    projects: ['Launch'],
    types: ['Content'],
    messages: [],
    templates: [],
    tasks: [work],
  };
  await owner('save', { ...state, data, name: credentials.name });
  const { revision, workspace, accounts } = await reviewer('state');
  const call = (user, command, body = {}, status) =>
    user('reviews', { command, workspace, apiVersion: 1, task: 1, ...body }, status);
  const deadline = Date.now() + 60000;
  const { id } = await call(reviewer, 'open', {
    mode: 'result',
    question: 'Is the price right?',
    revision,
    previous: null,
    deadline,
    seats: accounts.slice(1).map((a) => a.id),
  });
  const before = await owner('state');
  const bypass = await owner(
    'save',
    {
      ...before,
      data: { ...before.shared, ...before.prefs, tasks: [{ ...before.shared.tasks[0], s: 3 }] },
      name: credentials.name,
    },
    409
  );
  assert.match(bypass.error, /independent review/);
  const competing = new DatabaseSync(join(s.dir, 'private-reviews.sqlite'));
  try {
    competing.exec('BEGIN IMMEDIATE');
    const blocked = await call(peer, 'draft', { id, text: 'Private sentence', version: 0 }, 503);
    assert.match(blocked.error, /busy.*try again/);
  } finally {
    competing.close();
  }
  assert.equal((await call(peer, 'read')).draft, undefined);
  await call(peer, 'draft', { id, text: 'Private sentence', version: 0 });
  assert.equal((await call(peer, 'read')).draft.text, 'Private sentence');
  await call(peer, 'draft', { id, text: 'Duplicate', version: 0 }, 409);
  assert.equal((await call(peer, 'read')).draft.text, 'Private sentence');
  assert.ok(!JSON.stringify(await call(reviewer, 'read')).includes('Private sentence'));
  const first = await call(peer, 'submit', { id, body: [result] });
  await call(reviewer,'draft',{id,text:'Only for me',version:0});
  const live=connectionRuns(s.dir,workspace,()=>true);
  const rules={caller:'Local app',project:'0',action:'task.create',fields:['title'],edition:'1',expires:deadline,maxRequests:2,maxConcurrent:1,maxMillis:60000,maxCents:0,approval:true};
  const grant=live.manage(1,'create',rules);
  live.manage(1,'resume',grant.grantId);
  const request={key:'trial',project:'0',action:'task.create',edition:'1',fields:{title:'Keep this receipt'}};
  const job=live.submit(grant,request,0);
  live.advance(grant.grantId,job.id,'approve',1);
  live.advance(grant.grantId,job.id,'start',1);
  live.close();
  const media=teamRecordings(s.dir,workspace);
  media.handle(accounts[0],{workspace,task:1,action:'save',data:Buffer.from('0000ftypdemo').toString('base64'),type:'video/mp4'},()=>{});
  media.close();
  const file=join(s.dir,'recovery.json'),dest=join(s.dir,'restored');
  const archive=backupWorkspace(s.dir,file);
  assert.ok(archive.recordings);
  const {inventory}=verifyWorkspaceBackup(file);
  assert.equal(inventory.privateReviews,1);
  assert.equal(inventory.connectionRequests,1);
  assert.equal(restoreWorkspace(file,dest).locked,3);
  const copy=reviewRounds(dest,workspace);
  const read=(n)=>copy.handle({...before,workspace,accounts},accounts[n].id,{task:1,command:'read'});
  assert.equal(read(1).draft.text,'Only for me');
  assert.equal(read(1).deadline,deadline);
  assert.equal(read(2).draft,undefined);
  assert.equal(read(2).replies[accounts[2].id].receipt,first.receipt);
  assert.equal(Object.keys(read(1).replies).length,0);
  assert.ok(!JSON.stringify(read(0)).includes('Only for me'));
  copy.close();
  const recovered=connectionRuns(dest,workspace,()=>true);
  assert.equal(recovered.manage(1,'inspect',grant.grantId).state,'paused');
  assert.equal(recovered.status(grant,job.id).status,'uncertain');
  assert.throws(()=>recovered.submit(grant,request,0),/paused/);
  recovered.close();
  const damaged=readPrivate(dest,workspace);
  damaged.connection_inputs[0].payload=JSON.stringify({...request,key:'other'});
  assert.throws(()=>validatePrivate(damaged,accounts));
  const incomplete=readPrivate(dest,workspace);
  incomplete.rounds[0].data='{}';
  assert.throws(()=>validatePrivate(incomplete,accounts));
  await s.restart();
  assert.deepEqual(await call(peer, 'submit', { id, body: [result] }), first);
  await call(peer, 'submit', { id, body: [{ ...result, observation: 'Different' }] }, 409);
  assert.equal((await call(reviewer, 'read')).deadline, deadline);
  for (const user of [owner, reviewer]) {
    for (const reply of [await call(user, 'read'), await user('state')])
      assert.doesNotMatch(JSON.stringify(reply), /Missing currency|Private sentence/);
  }
  await call(reviewer, 'submit', { id, body: [result] });
  const view = await call(reviewer, 'read');
  assert.equal(view.received, 2);
  assert.equal(view.concerns.length, 1);
  await call(reviewer, 'approve', { id, reason: 'Done' }, 409);
  await call(reviewer, 'resolve', {
    id,
    key: view.concerns[0].key,
    version: 0,
    outcome: 'resolved',
    reason: 'Currency shown alongside price',
    evidence: 'Pricing sheet',
  });
  const race = await Promise.all(
    ['approve', 'return'].map((action) =>
      call(reviewer, action, { id, reason: action }, [200, 409])
    )
  );
  assert.deepEqual(race.sort(), [200, 409]);
  assert.equal((await owner('state')).revision, revision);
});
test('the assigned reviewer starts, saves, reopens and submits from Results in light and dark', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const owner = client(s);
  await owner('setup', credentials);
  const drew = client(s), alex = client(s);
  for (const username of ['alex', 'drew']) {
    const { code } = await owner('invite', { label: username });
    await (username === 'drew' ? drew : alex)('join', { ...credentials, code, username, name: username });
  }
  const state = await owner('state');
  const data = {
    ...state.prefs,
    projects: ['Launch'],
    types: ['Content'],
    messages: [],
    templates: [],
    tasks: [work],
  };
  await owner('save', { ...state, data, name: credentials.name });
  const browser = await launch();
  t.after(() => browser.close());
  const p = await browser.newPage();
  p.setDefaultTimeout(3500);
  p.on('pageerror', (e) => console.error(e.message));
  await p.goto(s.url);
  await p.fill('[name=username]', 'alex');
  await p.fill('[name=password]', credentials.password);
  await p.click('.gate .primary');
  await p.waitForSelector('header');
  const panel = p.locator('vk-rounds');
  const press = (name) => panel.getByRole('button', { name, exact: true }).press('Enter');
  const open = async (dark) => {
    await p.evaluate((dark) => {
      if (isDark(db) !== dark) action('theme');
      openTask(1);
      switchSection('Results');
    }, dark);
    await press('Review rounds');
  };
  for (const [dark,change] of [[false,false],[true,false],[true,true]]) {
    await p.setViewportSize({ width: dark ? 390 : 1180, height: 820 });
    if (!change) {
      const calls = [];
      const missing = route => {
        calls.push(route.request().postDataJSON().command);
        return route.fulfill({status: 501, contentType: 'text/plain', body: 'Unavailable'});
      };
      await p.route('**/api/reviews', missing);
      await open(dark);
      await panel.getByRole('status').filter({hasText:/Read the task in Results/}).waitFor();
      await p.evaluate(()=>go('inbox',0));
      await p.locator('vk-review-inbox').getByRole('status').filter({hasText:/Read the task in Results/}).waitFor();
      assert.deepEqual(calls, ['read','inbox']);
      await p.unroute('**/api/reviews', missing);
    }
    await open(dark);
    await press('Compare three opinions');
    await panel.getByText(/Record your view first/).waitFor();
    await panel.getByText(/add 2 more eligible reviewers/).waitFor();
    assert.equal(await panel.getByRole('button', {name:'Start round'}).count(), 0);
    await press('Back to rounds');
    await press('Check a result');
    await panel.getByText(/Two people check every item/).waitFor();
    await panel.getByText(/No read-only agent is available/).waitFor();
    await panel.getByLabel('Question').fill(dark ? 'Check prices again' : 'Check prices');
    await panel.getByLabel('First reviewer').selectOption({ index: 1 });
    assert.ok(await panel.getByLabel('Second reviewer').locator('option').nth(1).isDisabled());
    await panel.getByLabel('Second reviewer').selectOption({ index: 2 });
    await panel.getByLabel('Reply by').fill('2099-01-01T15:00');
    await press('Start round');
    const observation = panel.getByLabel('What did you find?');
    await observation.waitFor().catch(async (e) => {
      throw Error(await panel.innerText(), { cause: e });
    });
    await observation.fill('Currency shown');
    await press('Save private draft');
    await panel.getByText('Private draft saved.').waitFor();
    await p.reload();
    await p.waitForSelector('header');
    await p.evaluate(()=>go('inbox',0));
    const assigned = p.locator('vk-review-inbox');
    await assigned.getByRole('button',{name:'Respond · VK-1'}).press('Enter');
    await observation.waitFor();
    assert.equal(await observation.inputValue(), 'Currency shown');
    await panel.getByLabel('Conclusion').selectOption('supported');
    await panel.getByLabel('Where did you check?').fill('Offer');
    await panel.getByLabel('Evidence', { exact: true }).fill('Rate sheet');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if(change){
      const live=await owner('state');
      const data={...live.shared,...live.prefs};
      data.tasks[0].versions=[data.tasks[0].output];
      data.tasks[0].output='New amount';
      await owner('save',{...live,data,name:credentials.name});
      await p.reload();
      await p.waitForSelector('header');
      await open(true);
      await panel.getByText('Your earlier private draft').click();
      await panel.getByText('Currency shown',{exact:true}).waitFor();
      assert.equal(await panel.getByText('Submit response').count(),0);
      break;
    }
    await press('Submit response');
    await panel.getByText('Response recorded.').waitFor();
    assert.match(await panel.innerText(), /1 of 2 responses/);
    assert.doesNotMatch(await panel.innerText(), /0 open concerns/);
    await panel.getByText('Get advice manually').click();
    await panel.getByText(/Only reviewers you invite can send their own reply/).waitFor();
    const packet=JSON.parse(await panel.getByLabel('Copy for review').inputValue());
    assert.ok(!JSON.stringify(packet).includes('Currency shown'));
    assert.ok(!Object.hasOwn(packet, 'result'));
    const include = panel.getByLabel('Include the work product');
    const sent = [];
    const record = req => { if (req.method() === 'POST') sent.push(req.url()); };
    p.on('request', record);
    await include.press('Space');
    const withResult = JSON.parse(await panel.getByLabel('Copy for review').inputValue());
    assert.equal(withResult.result, await p.evaluate(() => task().output));
    await include.press('Space');
    assert.deepEqual(JSON.parse(await panel.getByLabel('Copy for review').inputValue()), packet);
    p.off('request', record);
    assert.deepEqual(sent, []);
    await panel.getByLabel('Assistant and version').fill('Local exercise');
    await panel.getByLabel('Returned advice').fill('Check sales tax');
    await press('Preview advice');
    await panel.getByLabel('Returned advice').fill('Check sales tax again');
    assert.equal(await panel.getByText('Save advice').count(),0);
    await press('Preview advice');
    await press('Save advice');
    await panel.getByText('Advice saved. Review counts are unchanged.').waitFor();
    await press('Review rounds');
    await panel.getByText('Unverified advice · Local exercise').click();
    await panel.getByText('Check sales tax again',{exact:true}).waitFor();
    assert.match(await panel.innerText(), /1 of 2 responses/);
    const request = {workspace:state.workspace,apiVersion:1,task:1};
    const {id} = await drew('reviews', {...request, command:'read'});
    await drew('reviews', {...request, command:'submit',id,body:[result]});
    await press('Review rounds');
    await panel.getByText(/1 open concern · Responses collected/).waitFor();
    await panel.getByLabel('What changed?').fill('Currency now appears');
    await panel.getByLabel('Retest evidence').fill('Offer in USD');
    await press('Resolve');
    await panel.getByText('Reopen with evidence').press('Enter');
    await panel.getByLabel('What changed?').fill('Currency missing on mobile');
    await panel.getByLabel('Retest evidence').fill('Phone checkout');
    await press('Reopen concern');
    await panel.getByText('Reopened · alex', {exact:true}).waitFor();
    await panel.getByText('Resolved · alex', {exact:true}).waitFor();
    await panel.getByText('Evidence · Offer in USD', {exact:true}).waitFor();
    await panel.getByText('Evidence · Phone checkout', {exact:true}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'Approve result'}).count(),0);
    const note = panel.getByLabel('Reason for your decision');
    await note.fill('Keep the unit price visible on mobile.');
    const firstDecision = 'Show the currency next to the order total.';
    await alex('reviews', { ...request, command: 'return', id, reason: firstDecision });
    await press('Return for changes');
    await panel.getByText(/cannot accept a decision/).waitFor();
    assert.equal(await note.inputValue(), 'Keep the unit price visible on mobile.');
    assert.equal((await alex('reviews', { ...request, command: 'read' })).decision.reason, firstDecision);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
});
test('a completed round permits only the reviewed edition and requires continuing eligibility', (t) => {
  const { db, board, accounts, send, ids, open } = setup(t);
  const complete = () => db.checkCompletion(board, board.tasks[0], accounts);
  complete();
  const { id } = send(1, 'open', { ...open, mode: 'result', seats: ids.slice(1, 3) });
  for (const actor of [1, 2])
    send(actor, 'submit', { id, body: [{ ...result, finding: 'supported' }] });
  assert.throws(complete, /independent review/);
  send(1, 'approve', { id, reason: 'Checked against the rate sheet' });
  board.tasks[0].s = 3;
  complete();
  const record = send(1, 'read');
  accounts[2].role = 'viewer';
  assert.throws(complete, /independent review/);
  const historical = send(1, 'read');
  assert.equal(historical.received, 2);
  assert.deepEqual(historical.replies, record.replies);
  assert.deepEqual(historical.decision, record.decision);
  assert.throws(() => send(2, 'read'), /unavailable/i);
  db.withdrawAccount(ids[2]);
  accounts[2].role = 'member';
  assert.throws(complete, /independent review/);
  assert.equal(send(1, 'read').stale, true);
  assert.deepEqual(send(1, 'read').decision, record.decision);
  board.tasks[0].output = 'Prices updated';
  assert.throws(complete, /independent review/);
});
test('only the owner sees repeated disputes and a changed edition starts fresh', t => {
 const {send,open,board} = setup(t);
 let previous = null;
 for (let i=0; i<2;i++) {
   const {id} = send(1,'open',{...open,previous});
   previous=id;
   for(const n of [2,3,4]) send(n,'submit',{id,body:n===4?{...opinion,recommendation:i?' WAIT ':'Wait'}:opinion});
   assert.equal(send(2,'read').escalation,undefined);
   assert.equal('previousDisputes' in send(1,'read'),false);
   assert.equal(Boolean(send(1,'read').escalation),i===1);
   send(1,'return',{id,reason:'Check the delivery date'});
 }
 assert.throws(()=>send(1,'open',{...open,previous,question:open.question.toUpperCase()}), /defer/);
 board.tasks[0].output='Updated forecast';
 const fresh=send(1,'open',{...open,previous});
 assert.equal(fresh.attempts,1);
 assert.match(send(1,'budget',{id:fresh.id,reason:'Time limit'}).escalation,/budget/);
 assert.throws(()=>send(1,'open',{...open,previous:fresh.id}),/defer/);
});
test('a repeated open concern goes to the owner without reducing the review count',t=>{
 const {send,open,ids}=setup(t);
 let previous=null;
 for (let i=0;i<2;i++){
   const {id}=send(1,'open',{...open,previous,mode:'result',seats:ids.slice(1,3)});
   previous=id;
   for (const n of [1,2]) send(n,'submit',{id,body:[result]});
 }
 assert.match(send(1,'read').escalation,/twice/);
 assert.throws(()=>send(1,'approve',{id:previous,reason:'Enough'}),/concern/);
});
const reviewer=(id,extra={})=>({id,identity:id,version:'1',model:'local',operator:'op',provider:'Fixture',path:'offline',role:'reviewer',qualified:true,...extra});
const invite={ids:['one','two'],required:['one'],diversity:'identity',minimum:1};
test('only qualified independent identities can join, and an agent never takes a human seat',t=>{
 const registry=[reviewer('one'),reviewer('two'),reviewer('alias',{identity:'one'}),reviewer('caller',{role:'caller'}),reviewer('pending',{qualified:false}),reviewer('unknown',{operator:null})];
 const {send,ids,open}=setup(t,()=>registry);
 registry.push(reviewer('own',{operator:ids[0]}),reviewer('self',{identity:ids[1]}));
 assert.deepEqual(send(1,'read').profiles.map(p=>p.id),['one','two','alias','unknown']);
 const openRound=(changes)=>send(1,'open',{...open,mode:'result',seats:ids.slice(2,4),panel:invite,...changes});
 for(const changes of [{ids:['one','alias']},{minimum:3},{diversity:'model'},{diversity:'operator',ids:['one','unknown']},{required:['alias']},{ids:['one','caller']}]){
 assert.throws(()=>openRound({panel:{...invite,...changes}}));
 }
 assert.throws(()=>openRound({seats:[]}));
 const {id,panel}=openRound();
 assert.equal(panel.minimum,1);
 for(const person of [2,3])send(person,'submit',{id,body:[{...result,finding:'supported'}]});
 const read=send(1,'read');
 assert.equal(read.received,2);assert.equal(read.agentProgress.met,false);assert.equal(read.closed,null);
 assert.throws(()=>send(1,'approve',{id,reason:'Waiting'}));
 registry[0].version='2';
 assert.equal(send(1,'read').stale,true);
 const next=openRound({mode:'advice',seats:[],previous:id});
 assert.notEqual(id,next.id);
 assert.equal(next.closed,null);
 assert.throws(()=>send(1,'approve',{id:next.id,reason:'Advice'}));
});

test('sealed agents see only their assigned work, keep dissent and cannot decide',t=>{
 const profiles=[reviewer('one'),reviewer('two')];
 const {send,open,db,accounts,board,ids,tick}=setup(t,()=>profiles);
 const state={workspace:'local',shared:board,accounts,revision:1};
 const r=send(1,'open',{...open,mode:'result',seats:ids.slice(2,4),panel:{...invite,minimum:2}});
 const principal=id=>({role:'reviewer',workspace:'local',identity:id,id,task:1,round:r.id,expires:400,attempt:crypto.randomUUID()});
 const one=principal('one'),two=principal('two');
 const exchange=(person,body)=>db.exchange(state,person,1,r.id,body);
 for(const change of [{role:'caller'},{identity:'two'},{workspace:'other'},{task:2},{round:'another'}])
 assert.throws(()=>exchange({...one,...change}),/unavailable/);
 const packet=exchange(one);
 assert.deepEqual(Object.keys(packet).sort(),['checks','deadline','output','question','revision','round']);
 const reply={revision:packet.revision,attempt:one.attempt,body:[{...result,uncertainty:'Low',suggestion:'Specify currency'}],elapsedMs:5,usage:null,actualCents:null};
 for(const change of [{revision:'a'.repeat(64)},{body:[]},{attempt:two.attempt},{body:[...reply.body,...reply.body]}])
 assert.throws(()=>exchange(one,{...reply,...change}));
 const receipt=exchange(one,reply);
 assert.equal(send(1,'read').agentReplies,undefined);
 assert.deepEqual(send(1,'read').concerns,[]);
 assert.deepEqual(exchange(two),packet);
 assert.throws(()=>exchange(one,{...reply,actualCents:4}),/different/);
 assert.throws(()=>exchange(two,reply),/invitation/);
 for(const person of [2,3])send(person,'submit',{id:r.id,body:[{...result,finding:'supported'}]});
 exchange(two,{...reply,attempt:two.attempt});
 assert.deepEqual(exchange(one,reply),receipt);
 const final=send(1,'read');
 assert.equal(final.closed,'collected');
 assert.equal(final.agentProgress.received,2);
 assert.equal(final.concerns.length,1);
 assert.equal(final.concerns[0].contributors.length,2);
 assert.throws(()=>send(1,'approve',{id:r.id,reason:'Done'}),/concern/);
 const next=send(1,'open',{...open,mode:'advice',previous:r.id,seats:[],panel:invite,question:'Price?'});
 assert.throws(()=>exchange(one,reply),/unavailable/);
 one.round=next.id;
 const fresh=db.exchange(state,one,1,next.id);
 board.tasks[0].output='Updated';
 assert.throws(()=>db.exchange(state,one,1,next.id,{...reply,revision:fresh.revision}),/changed/);
 board.tasks[0].output='10 monthly';
 profiles[0].qualified=false;
 assert.throws(()=>db.exchange(state,one,1,next.id),/changed/);
 profiles[0].qualified=true;
 tick(401);
 const late = {...reply, revision:fresh.revision};
 assert.throws(()=>db.exchange(state,one,1,next.id,late),/closed/);
 // A still valid invitation cannot reopen a round after its deadline.
 one.expires=700;
 tick(501);
 const expired=send(1,'read');
 assert.equal(expired.closed,'deadline');
 assert.throws(()=>db.exchange(state,one,1,next.id,late),/closed/);
 assert.deepEqual(send(1,'read'),expired);
});
test('replacing a reviewer starts empty and preserves earlier dissent without granting decision rights', t => {
  const profiles = [reviewer('one'), reviewer('two'), reviewer('three')];
  const { send, open, db, accounts, board, ids } = setup(t, () => profiles);
  const state = { workspace: 'local', shared: board, accounts, revision: 1 };
  const proposal = { ...open, mode: 'result', seats: ids.slice(2, 4), panel: invite };
  const first = send(1, 'open', proposal);
  const actor = { role: 'reviewer', workspace: 'local', identity: 'one', id: 'one',
    task: 1, round: first.id, expires: 400, attempt: crypto.randomUUID() };
  const packet = db.exchange(state, actor, 1, first.id);
  const reply = { revision: packet.revision, attempt: actor.attempt,
    body: [{ ...result, uncertainty: 'Low', suggestion: 'Add USD' }],
    elapsedMs: 5, usage: null, actualCents: 0 };
  db.exchange(state, actor, 1, first.id, reply);
  for (const seat of [2, 3])
    send(seat, 'submit', { id: first.id, body: [{ ...result, finding: 'supported' }] });
  const collected = send(1, 'read');
  assert.equal(collected.closed, 'collected');
  assert.equal(collected.concerns[0].open, true);
  for (const command of ['approve', 'resolve', 'publish'])
    assert.throws(() => send(7, command, { id: first.id, reason: 'Move ahead',
      key: collected.concerns[0].key, version: 0 }));
  const next = send(1, 'open', { ...proposal, previous: first.id,
    panel: { ...invite, ids: ['three', 'two'], required: ['three'] } });
  assert.notEqual(first.id, next.id);
  assert.equal(send(1, 'read').agentProgress.received, 0);
  assert.throws(() => db.exchange(state, actor, 1, first.id, reply), /unavailable/);
  const prior = send(1, 'read', { id: first.id });
  assert.equal(prior.concerns[0].open, true);
  assert.deepEqual(prior.agentReplies.one.body, reply.body);
});
test('manual advice stays private, binds the edition and never adds a vote',t=>{
 const {send,ids,open,board}=setup(t);
 const {id,adviceEdition}=send(1,'open',{...open,mode:'result',seats:ids.slice(2,4)});
 const note={id,revision:adviceEdition,source:'External',body:'Check currency'};
 assert.throws(()=>send(2,'advice',note));
 send(1,'advice',note);
 assert.equal(send(1,'advice',note).advisories.length,1);
 assert.equal(send(2,'read').advisories,undefined);
 assert.equal(send(1,'read').received,0);
 board.tasks[0].output='Another price';
 assert.throws(()=>send(1,'advice',note));
});

test('an abstention never fills a required seat even after the minimum is reached',t=>{
 const profiles=[reviewer('one'),reviewer('two')];
 const {send,open,db,accounts,board,tick}=setup(t,()=>profiles);
 const state={workspace:'local',shared:board,accounts,revision:1};
 const r=send(1,'open',{...open,mode:'advice',seats:[],panel:invite});
 for(const profile of profiles){
 const principal={role:'reviewer',workspace:'local',identity:profile.identity,id:profile.id,task:1,round:r.id,expires:450,attempt:crypto.randomUUID()};
 const packet=db.exchange(state,principal,1,r.id);
 db.exchange(state,principal,1,r.id,{revision:packet.revision,attempt:principal.attempt,body:[{...result,finding:profile.id==='one'?'abstain':'concern',uncertainty:'Unknown',suggestion:'Specify currency'}],elapsedMs:5,usage:null,actualCents:null});
 }
 const current=send(1,'read');
 assert.deepEqual(current.agentProgress,{received:1,abstentions:1,missing:['one'],met:false});
 assert.equal(current.closed,null);
 assert.equal(current.agentReplies,undefined);
 tick(510);
 const closed=send(1,'read');
 assert.equal(closed.closed,'deadline');
 assert.equal(closed.concerns.length,1);
 assert.throws(()=>send(1,'approve',{id:r.id,reason:'Enough'}));
});

for(const selected of [['muse'],['grok-bot'],['muse','grok-bot']]){
 test('simulated invitation checks only · '+selected.join(' and '),t=>{
  const profiles=selected.map(id=>reviewer(id));
  const {send,ids,board,accounts,open,db,tick}=setup(t,()=>profiles);
  const state={workspace:'local',shared:board,accounts,revision:1};
  let previous=null;
  for(const scenario of ['objection','revoked','timeout','changed']){
    const round=send(1,'open',{...open,mode:'advice',question:'Check '+scenario,previous,seats:[],
       panel:{ids:selected,required:selected,minimum:selected.length,diversity:'identity'}});
    previous=round.id;
    const seats=selected.map(id=>({role:'reviewer',id,identity:id,workspace:'local',task:1,round:round.id,attempt:crypto.randomUUID(),expires:open.deadline}));
    const exchange=(seat,body)=>db.exchange(state,seat,1,round.id,body);
    const replies=seats.map(seat=>({revision:exchange(seat).revision,attempt:seat.attempt,
      body:[{...result,uncertainty:'Low',suggestion:'Specify currency'}],elapsedMs:2,usage:null,actualCents:null}));
    assert.throws(()=>exchange({...seats[0],role:'caller'},replies[0]));
    if(seats.length===2)assert.throws(()=>exchange(seats[1],replies[0]));
    if(scenario==='objection'){
      seats.forEach((seat,i)=>exchange(seat,replies[i]));
      const final=send(1,'read');
      assert.equal(final.agentProgress.received,selected.length);
      assert.ok(final.concerns.some(c=>c.open));
      assert.throws(()=>send(1,'approve',{id:round.id,reason:'Not permitted'}));
      continue;
    }
    const saved=profiles.slice();
    if(scenario==='revoked')profiles.length=0;
    if(scenario==='timeout')tick(500);
    if(scenario==='changed')board.tasks[0].output='New price';
    seats.forEach((seat,i)=>assert.throws(()=>exchange(seat,replies[i])));
    assert.equal(send(1,'read').agentProgress.received,0);
    if(scenario==='revoked')profiles.push(...saved);
    if(scenario==='timeout'){open.deadline=1000; tick(501);}
  }
 });
}

test('a human reviewer cannot count again as an agent identity or operator', t => {
  const profiles = [reviewer('one'), reviewer('two')];
  const {send, open, ids, accounts} = setup(t, () => profiles);
  const request = {...open, mode:'result', seats:ids.slice(2,4), panel:invite};
  for (const key of ['identity','operator']) {
    profiles[0]=reviewer('one',{[key]:ids[2]});
    accounts[2].name='Renamed reviewer';
    assert.throws(()=>send(1,'preview',request),/human seat/);
    assert.throws(()=>send(1,'open',request),/human seat/);
    assert.deepEqual(send(1,'history'),[]);
  }
  const alternate={...request,seats:ids.slice(3,5)};
  const active=send(1,'open',alternate);
  assert.equal(active.stale,false);
  profiles[0]=reviewer('one',{operator:ids[3]});
  assert.equal(send(1,'read').stale,true);
  assert.throws(()=>send(1,'approve',{id:active.id,reason:'Skip'}),/cannot/);
});

test('the assigned reviewer sees the same result requirements that opening enforces', t => {
  const { send, board, open, ids } = setup(t);
  const task = board.tasks[0];
  const result = { ...open, mode: 'result', seats: ids.slice(1, 3) };
  assert.equal(send(2, 'read').resultReady, undefined);
  assert.equal(send(1, 'read').resultReady, true);
  for (const [output, count] of [['  ', 1], ['Report', 0], ['Report', 201]]) {
    task.output = output;
    task.checks = Array.from({ length: count }, (_, i) => ['Check ' + i, false]);
    assert.equal(send(1, 'read').resultReady, false);
    assert.throws(() => send(1, 'open', result), /1 to 200 checks/);
  }
  task.checks.pop();
  assert.equal(send(1, 'read').resultReady, true);
  assert.ok(send(1, 'open', result).id);
});

test('temporary loss of a review seat survives promotion and restart until a corrected round', async t => {
  const server = await start();
  t.after(() => server.close());
  const [owner, reviewer, peer] = [client(server),client(server),client(server)];
  await owner('setup', credentials);
  for (const [user, username] of [[reviewer,'alex'],[peer,'drew']]) {
    const {code} = await owner('invite', {label: username});
    await user('join', {...credentials, code, username, name:username});
  }
  const state = await owner('state');
  const data = {...state.prefs, projects:['Launch'], types:['Content'], messages:[], templates:[], tasks:[work]};
  await owner('save', {...state, data, name:credentials.name});
  const {workspace,accounts,revision} = await reviewer('state');
  const call = (user,command,body={},status) =>
    user('reviews',{command,workspace,apiVersion:1,task:1,...body},status);
  const setup = {mode:'result',question:'Check the quote',revision,previous:null,
    deadline:Date.now()+60000,seats:accounts.slice(1).map(a=>a.id)};
  const {id} = await call(reviewer,'open',setup);
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const frames = [];
  page.on('websocket', socket => socket.on('framereceived', f => frames.push(f.payload)));
  await page.goto(server.url);
  await page.fill('[name=username]', 'alex');
  await page.fill('[name=password]', credentials.password);
  const signIn = page.waitForResponse(response => response.url().endsWith('/api/login') &&
    response.request().method() === 'POST', { timeout: 15000 });
  await page.click('.gate .primary');
  assert.equal((await signIn).status(), 200);
  await page.waitForSelector('header [data-a=new]');
  const privateObservation = 'PrivateObservation349';
  const body = [{...result,finding:'supported', observation:privateObservation}];
  await call(peer,'draft',{id,text:'UnsharedDraft921',version:0});
  await call(peer,'submit',{id,body});
  const privateText = /PrivateObservation349|UnsharedDraft921/;
  await page.keyboard.press('Control+k');
  const query = page.locator('[name=query]');
  await query.fill('Pricing');
  await page.locator('#hits [data-a="open:1"]').waitFor();
  await query.fill(privateObservation);
  assert.equal(await page.locator('#hits [data-a="open:1"]').count(),0);
  await query.press('Escape');
  const out = page.waitForEvent('download');
  await page.evaluate(() => exportCopy(db));
  const { readFileSync } = await import('node:fs');
  const file = readFileSync(await (await out).path(),'utf8');
  assert.match(file,/Pricing/);
  assert.doesNotMatch(file,privateText);
  const visible = await page.evaluate(async () => {
    const {portable} = await import('/portable.js');
    return [inboxContent(),await api('activity',{}),portable(db,session.workspace,[0],true)];
  });
  assert.doesNotMatch(JSON.stringify([visible,await owner('audit',{}),await call(reviewer,'read')]),privateText);
  assert.ok(frames.length);
  assert.doesNotMatch(JSON.stringify(frames),privateText);
  await page.close();
  const lost = accounts[2].id;
  for (const role of ['viewer','member']) await owner('role',{id:lost,role});
  await server.restart();
  const view = await call(reviewer,'read');
  assert.ok(view.withdrawn.includes(lost));
  assert.equal(view.received,0);
  await call(reviewer,'submit',{id,body});
  await call(reviewer,'approve',{id,reason:'Ready'},409);
  const next = await call(reviewer,'open',{...setup,previous:id,revision:(await reviewer('state')).revision});
  assert.notEqual(next.id,id);
  assert.equal(next.received,0);
  for (const user of [reviewer,peer]) await call(user,'submit',{id:next.id,body});
  await call(reviewer,'approve',{id:next.id,reason:'Checked again'});
});

test('personal Results gives no authority to start or approve a team review', async t => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const p = await browser.newPage();
  const calls = [];
  p.on('request', req => { if (req.url().endsWith('/api/reviews')) calls.push(req.url()); });
  await p.goto(host.url + '/?personal');
  await p.waitForSelector('header [data-a=new]');
  const denied = await p.evaluate(async task => {
    db.tasks.push(task);
    openTask(task.id);
    switchSection('Results');
    return Promise.all(['open','approve'].map(command =>
      api('reviews',{command,task:1}).then(()=>'allowed', error=>error.message)));
  },work);
  assert.deepEqual(denied, Array(2).fill('Open the signed-in workspace for this action.'));
  assert.equal(await p.locator('vk-rounds').count(), 0);
  assert.deepEqual(calls, []);
});

test('disabling reviewers preserves pending private drafts and final human decisions', t => {
  for(const decided of [false,true]){
    const profiles=[reviewer('one'),reviewer('two')];
    const {send,open,ids,db,board,accounts}=setup(t,()=>profiles);
    const state={workspace:'local',shared:board,accounts,revision:1};
    const {id}=send(1,'open',{...open,mode:'result',seats:ids.slice(2,4),panel:{...invite,minimum:2}});
    send(2,'draft',{id,text:'Check the rate first',version:0});
    if(decided){
      for(const actor of [2,3]) send(actor,'submit',{id,body:[{...result,finding:'supported'}]});
      for(const profile of profiles){
        const person={role:'reviewer',identity:profile.identity,id:profile.id,workspace:'local',
          task:1,round:id,expires:open.deadline,attempt:crypto.randomUUID()};
        const packet=db.exchange(state,person,1,id);
        db.exchange(state,person,1,id,{attempt:person.attempt,revision:packet.revision,
          body:[{...result,finding:'supported',observation:'Matches the price',uncertainty:'Low',suggestion:'Keep'}],
          elapsedMs:1,usage:null,actualCents:null});
      }
      send(1,'approve',{id,reason:'Checked against the rate sheet'});
    }
    const before=send(1,'read');
    profiles.length=0;
    const after=send(1,'read');
    assert.equal(after.reviewerChanged,!decided);
    assert.equal(after.profiles.length,0);
    if(decided){
      assert.equal(after.decision.action,'approve');
      assert.deepEqual(after.decision,before.decision);
      assert.deepEqual(after.agentReplies,before.agentReplies);
    } else {
      assert.equal(after.closed,'changed');
      assert.equal(after.draft,undefined);
      assert.equal(send(2,'read').draft.text,'Check the rate first');
      assert.throws(()=>send(1,'approve',{id,reason:'Skip'}));
      const next=send(1,'open',{...open,previous:id,mode:'result',seats:ids.slice(2,4)});
      assert.equal(next.closed,null);
      assert.equal(send(2,'read',{id}).draft.text,'Check the rate first');
    }
  }
});

test('review inbox pages never revive a superseded, hidden or changed round', t => {
  const {send, open, board} = setup(t);
  const old = send(1,'open',open);
  for (let task=2; task<=28; task++) {
    board.tasks.push({...structuredClone(work), id:task});
    send(1,'open',{...open,task});
  }
  send(1,'open',{...open, previous:old.id, deadline:700});
  const page = send(2,'inbox');
  assert.equal(page.entries.length,25);
  assert.deepEqual(page.entries[0],{task:1,deadline:700,action:'Respond'});
  board.tasks[1].bin = 'archive';
  board.tasks[2].output = 'Changed';
  const last = send(2,'inbox',{before:page.next});
  assert.deepEqual(last,{entries:[{task:4,deadline:500,action:'Respond'}]});
  assert.throws(()=>send(2,'inbox',{before:-1}));
});
