import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

import { expect, workspaceFixture } from './identity-support.mjs';
import { fields as briefFields, nextDraft } from '../../standalone/public/brief-model.js';

const candidate = process.argv[2];
assert.ok(candidate && isAbsolute(candidate), 'Supply the built vk executable by absolute path.');
const temp=await mkdtemp(join(tmpdir(),'vk-rs13-fixture-'));
const binary=join(temp,'vk');
const local={remote:false};
async function exercise(label, executable) {
  const fixture=await workspaceFixture(temp,label,executable);
  let started=false;
  try {
    await fixture.start({teamMode:false});
    started=true;
    const member=fixture.client();
    const anonymous=fixture.client();
    const call=async (path,body,status=200)=>{ const response=await member.call(path,body,local); return expect(response,status,[path,body?.command,response.body.error].filter(Boolean).join(' ')); };
    await call('setup',fixture.login);
    const ready=await call('state');
    const workspace=ready.workspace;
    await call('workspace',{workspace,action:'initialize',project:'Fixture work',mutation:randomUUID(),revision:ready.revision,version:ready.version});
    const owner=(command,extra={},status=200)=>call('connections/owner',{workspace,version:1,command,...extra},status);
    const server=(code,command,extra={},status=200)=>anonymous.call('connections/caller',{workspace,version:1,command,...extra},{...local,headers:{'x-veritas-caller':code}}).then(reply=>expect(reply,status,command));
    const named=(code,command,extra={},status=200)=>anonymous.call('connections/caller/v1/'+command,{workspace,...extra},{...local,headers:{'x-veritas-caller':code}}).then(reply=>expect(reply,status,command));
    const worker=(code,command,extra={},status=200)=>anonymous.call('connections/worker',{workspace,version:1,command,...extra},{...local,headers:{'x-veritas-worker':code}}).then(reply=>expect(reply,status,command));
    const policy={caller:'Fixture',project:'0',edition:'1',expires:Date.now()+120000,maxRequests:10,maxConcurrent:1,maxMillis:15000,maxCents:0,approval:true};
    const grant=async (action,fields,extra={},overrides={})=>{
      const result=await owner('create',{policy:{...policy,action,fields,...overrides},...extra});
      return result;
    };
    const activate=({grantId})=>owner('resume',{grantId});

    const counts=await grant('project.summary',['revision'],{},{approval:false});
    assert.equal((await named(counts.code,'testReceipt')).status,'paused');
    await activate(counts);
    await named(counts.code,'testReceipt',{},403);
    const first=await named(counts.code,'discover');
    const countInput={project:'0',key:'empty board',fields:{revision:String(first.revision)}};
    const empty=await named(counts.code,'project.summary',countInput);
    assert.equal(empty.result,'Open 0 · Done 0');
    assert.deepEqual(await named(counts.code,'project.summary',countInput),empty);
    const larger=await anonymous.call('connections/caller',{workspace,version:1,command:'event',padding:'x'.repeat(131072)},
      {...local,headers:{'x-veritas-caller':counts.code}});
    assert.equal(larger.status,413);

    const subscriber=await grant('events.read',['task','revision'],{events:['task.created']});
    await activate(subscriber);
    const discovery=await named(subscriber.code,'discover');
    await named(subscriber.code,'next',{},403);
    await owner('confirmSubscriber',{grantId:subscriber.grantId,pairing:discovery.pairing});

    const source={type:'fixture.changed',map:{title:'subject',revision:'boardRevision'}};
    const provider=await grant('task.create',['title','revision'],{},{source});
    await activate(provider);
    const revision=String((await named(provider.code,'discover')).revision);
    const original={id:'relay-1',originalId:'event-1',type:source.type,at:Date.now(),fields:{subject:'Created from reviewed event',boardRevision:revision}};
    await server(provider.code,'event',{event:{...original,at:Date.now()-301000}},409);
    await server(provider.code,'event',{event:{...original,fields:{...original.fields,password:'unrelated'}}},400);
    const waiting=await server(provider.code,'event',{event:original});
    assert.equal(waiting.status,'pending approval');
    assert.deepEqual(await server(provider.code,'event',{event:{...original,id:'relay-2'}}),waiting);
    await owner('workflowInput',{grantId:provider.grantId,job:waiting.id},403);
    const preview=await owner('preview',{grantId:provider.grantId,job:waiting.id});
    const decision={grantId:provider.grantId,job:waiting.id,revision:preview.revision,reason:'Verified fixture input'};
    const complete=await owner('accept',decision);
    assert.equal(complete.status,'succeeded');
    assert.deepEqual(await owner('accept',decision),complete);
    assert.deepEqual(await server(provider.code,'event',{event:original}),complete);
    assert.deepEqual(await owner('workflowInput',{grantId:provider.grantId,job:waiting.id}),
      {title:'Created from reviewed event',units:0,ready:false});
    const eventReply=await named(subscriber.code,'next',{cursor:discovery.cursor});
    const event=JSON.parse(eventReply.body);
    assert.deepEqual(event.types,['task.created']);
    assert.equal(event.fields.task,1);
    assert.equal(eventReply.signature,createHmac('sha256',subscriber.code).update(eventReply.body).digest('hex'));
    await server(provider.code,'event',{event:{...original,originalId:event.id}},409);
    const retry={event:event.id,attempt:1,retryAfterMs:0};
    await named(subscriber.code,'ack',retry);
    await named(subscriber.code,'ack',retry);
    await pause(1080);
    const retried=JSON.parse((await named(subscriber.code,'next')).body);
    assert.equal(retried.receipt,event.receipt);
    assert.equal(retried.attempt,2);
    const ack={event:event.id,attempt:2};
    const delivered=await named(subscriber.code,'ack',ack);
    assert.equal(delivered.status,'delivered');
    assert.deepEqual(await named(subscriber.code,'ack',ack),delivered);

    const beforeFile=await call('state');
    const sourceBytes=Buffer.from('Fixture approved bytes').toString('base64');
    const withSource={...beforeFile.shared.tasks[0],sources:[{name:'fixture.txt',bytes:sourceBytes}]};
    await call('save',{workspace,revision:beforeFile.revision,version:beforeFile.version,mutation:randomUUID(),
      name:fixture.login.name,data:{...beforeFile.shared,...beforeFile.prefs,tasks:[withSource]}});
    const ref={grantId:provider.grantId,job:waiting.id};
    const listing=await owner('files',ref);
    assert.equal(listing.files[0].name,'fixture.txt');
    await named(provider.code,'attachment',{job:waiting.id},403);
    await owner('shareFile',{...ref,fingerprint:listing.files[0].fingerprint,previous:null});
    const firstLink=await named(provider.code,'attachment.link',{job:waiting.id});
    assert.deepEqual(await named(provider.code,'attachment.link',{job:waiting.id}),firstLink);
    const download=firstLink.url.split('/v1/')[1];
    assert.deepEqual(await named(provider.code,download,{job:waiting.id}),{attachment:{name:'fixture.txt',bytes:sourceBytes}});
    await owner('withdrawFile',ref);
    await named(provider.code,download,{job:waiting.id},403);

    const current=await call('state');
    const values={...Object.fromEntries(Object.keys(briefFields).map(key=>[key,''])),
      audience:'Fixture audience',problem:'Missing an expected number',promise:'Show the number',exclusions:'Keep old links',evidence:'Private supporting note'};
    const outcomes=[{label:'Show the number',proof:'Check the result',verifier:'Fixture Reviewer',targets:[],proposal:'',change:''}];
    const task=current.shared.tasks[0];
    const draft=nextDraft([],values,outcomes,current.slot,workspace);
    await call('save',{workspace,revision:current.revision,version:current.version,mutation:randomUUID(),name:fixture.login.name,
      data:{...current.shared,...current.prefs,tasks:[{...task,briefs:[draft]}]}});
    const briefGrant=await grant('brief.review',['task','revision','edition']);
    await activate(briefGrant);
    const briefState=await call('state');
    const briefProposal=await named(briefGrant.code,'brief.review',{key:'brief-1',project:'0',
      fields:{task:String(task.id),revision:String(briefState.revision),edition:String(draft.edition)}});
    const briefDecision={grantId:briefGrant.grantId,job:briefProposal.id,revision:briefState.revision,reason:'Check approved fields'};
    await worker(briefGrant.code,'pull',{},403);
    const running=await owner('accept',briefDecision);
    const packet=await worker(running.workerCode,'pull');
    assert.deepEqual(Object.keys(packet.brief).sort(),['audience','edition','exclusions','outcomes','problem','promise']);
    assert.doesNotMatch(JSON.stringify(packet),/Private supporting note/);
    await worker(running.workerCode,'pull',{},409);
    const response={job:briefProposal.id,attempt:packet.attempt,missing:['proof']};
    const answer=await worker(running.workerCode,'complete',response);
    assert.deepEqual(await worker(running.workerCode,'complete',response),answer);
    await worker(running.workerCode,'complete',{...response,missing:[]},409);
    assert.equal((await named(briefGrant.code,'status',{job:briefProposal.id})).result,'Missing: proof');

    assert.ok((await owner('workers')).names.includes('Open items'));
    const openItems=await owner('addWorker',{worker:'Open items',project:0,label:'Fixture work'});
    await activate(openItems);
    const input={action:'checklist.open',text:'- [x] Completed\n- [ ] Keep this\nNot a checklist'};
    const consent=await owner('previewWorker',{grantId:openItems.grantId,input});
    const run=await owner('runWorker',{grantId:openItems.grantId,id:consent.id,input});
    assert.equal(run.output,'- [ ] Keep this');
    assert.equal(run.job.status,'succeeded');
    await owner('runWorker',{grantId:openItems.grantId,id:consent.id,input},409);
    assert.doesNotMatch(JSON.stringify(await owner('requests',{grantId:openItems.grantId})),/Keep this/);
    const currentProcedureBoard = await call('state');
    const sop = {
      name: 'Review the launch', author: member.session.actor, change: 'First edition',
      steps: ['Check the description', 'Confirm the result'], owner: 0, kind: 0, version: 1,
      history: [], tools: [], allowed: [],
    };
    const change = await call('workspace', {
      workspace, action: 'replace', resource: 'procedures', patch: { sops: [sop] },
      revision: currentProcedureBoard.revision, version: currentProcedureBoard.version,
      mutation: randomUUID(),
    });
    const workflow = await grant('workflow.start', ['title', 'revision'], {
      workflow: 0, workflowVersion: sop.version, workflowName: sop.name, revision: change.revision,
    });
    assert.equal((await named(workflow.code, 'testReceipt')).status, 'paused');
    await activate(workflow);
    const workflowRequest = {
      key: 'pinned procedure fixture', project: '0',
      fields: {title: 'Check the launch', revision: String(change.revision)},
    };
    const requested = await named(workflow.code, 'workflow.start', workflowRequest);
    const procedureRef = { grantId: workflow.grantId, job: requested.id };
    const procedurePreview = await owner('preview', procedureRef);
    assert.deepEqual(procedurePreview.workflow.steps, sop.steps);
    const approval = { ...procedureRef, revision: procedurePreview.revision, reason: 'Approved pinned edition' };
    const accepted = await owner('accept', approval);
    assert.equal(accepted.status, 'succeeded');
    assert.deepEqual(await owner('accept', approval), accepted);
    assert.deepEqual(await named(workflow.code, 'workflow.start', workflowRequest), accepted);
    const procedureTask = (await call('state')).shared.tasks[0];
    assert.equal(procedureTask.procedure.version, 1);
    assert.deepEqual(procedureTask.checks, sop.steps.map(step => [step, false]));

    await fixture.stop();
    started=false;
    await fixture.start({teamMode:false});
    started=true;
    await named(counts.code,'discover',{},401);
    assert.equal((await owner('requests',{grantId:provider.grantId})).entries[0].id,complete.id);
    assert.equal((await call('state')).shared.tasks.length,2);
    console.log(label+' passed summary, caller size cap, webhook approval, signed retry, attachment revocation, brief worker, checklist consent, pinned SOP and restart');
  } finally {
    if(started) await fixture.stop();
  }
}
try {
  await cp(candidate, binary);
  await exercise('node', undefined);
  await exercise('native', binary);
} finally {
  await rm(temp, { recursive: true, force: true });
}
