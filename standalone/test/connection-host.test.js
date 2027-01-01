import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { connectionFiles } from '../connection-files.js';
import { independentCaller } from './local-caller.js';
import { z } from 'zod';
import spec from '../../docs/v7/task-caller.openapi.json' with { type: 'json' };
import actions from '../../docs/v7/examples/local-actions.swagger.json' with { type: 'json' };
import {definition} from '../caller-actions.js';
const contract = spec.components.schemas;
const monitorPath = '/api/connections/caller/v1/status';
const monitor = '<' + monitorPath + '>; rel="monitor"';
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, credentials } from './support.js';

test('an independent local caller can propose but only an owner creates the exact task once', async (t) => {
  const s = await start({
    ...(process.env.VERITAS_TEST_NATIVE ? { VERITAS_NATIVE_LOOPBACK_CHAT: '1' } : {}),
    VERITAS_DEMO_RUNNER: '1', VERITAS_HARNESS_URL: 'http://127.0.0.1:1',
  });
  t.after(() => s.close());
  const headers = { origin: s.url, 'content-type': 'application/json' };
  let cookie, actor;
  async function member(path, data, status = 200) {
    const res = await fetch(s.url + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...headers, ...(cookie ? { cookie, 'x-veritas-user': actor } : {}) },
      body: data ? JSON.stringify(data) : undefined,
    });
    const result = await res.json();
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    if (result.actor) actor = result.actor;
    assert.equal(res.status, status, `${path}: ${result.error ?? 'unexpected status'}`);
    return result;
  }
  await member('setup', credentials);
  const { workspace, revision, version } = await member('state');
  await member('workspace', {
    workspace,
    revision,
    version,
    action: 'initialize',
    mutation: crypto.randomUUID(),
    project: 'Launch',
  });
  const owner = (command, opts = {}, status) =>
    member('connections/owner', { workspace, version: 1, command, ...opts }, status);
  const policy = {
    caller: 'local example',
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
  await owner('create', { policy: { ...policy, approval: false } }, 400);
  const scoped = { ...policy, fields: [...policy.fields, 'executor'], executor: 'My harness' };
  await owner('create', { policy: { ...scoped, executor: 'Veritas' } }, 400);
  await owner('create', { policy: { ...scoped, action: 'task.update' } }, 400);
  const grant = await owner('create', { policy: scoped });
  const { grantId } = grant;
  let code = grant.code;
  async function caller(command, opts = {}, status = 200) {
    const res = await fetch(s.url + '/api/connections/caller', {
      method: 'POST',
      headers: { ...headers, 'x-veritas-caller': code },
      body: JSON.stringify({ workspace, version: 1, command, ...opts }),
    });
    const result = await res.json();
    assert.equal(res.status, status, `${command}: ${result.error ?? 'unexpected status'}`);
    assert.equal(res.headers.get('link'),
      status === 200 && ['submit', 'event'].includes(command) ? monitor : null);
    return result;
  }
  assert.deepEqual(definition(), actions);
  // Resolve the local Swagger references and nullable extension for the JSON Schema validator.
  function outputSchema(schema) {
    if (!schema || typeof schema !== 'object') return schema;
    if (Array.isArray(schema)) return schema.map(outputSchema);
    if (schema.$ref) {
      const target = actions.definitions[schema.$ref.split('/').at(-1)];
      assert.ok(target, schema.$ref);
      return outputSchema(target);
    }
    const { 'x-nullable': nullable, ...rest } = schema;
    const value = Object.fromEntries(Object.entries(rest).map(([k,v]) => [k,outputSchema(v)]));
    return nullable ? { anyOf: [value, { type: 'null' }] } : value;
  }
  const validators = new Map();
  for (const [path, { post }] of Object.entries(actions.paths)) {
    assert.match(post.operationId, /^[a-zA-Z][a-zA-Z0-9]*$/);
    const schema = outputSchema(post.responses[200].schema);
    assert.ok(Object.keys(schema.properties).length, path);
    validators.set(path, z.fromJSONSchema(schema));
  }
  assert.equal(new Set(Object.values(actions.paths).map(p => p.post.operationId)).size, validators.size);
  const used = new Set();
  async function named(id, input={}, expected=200) {
    const path = '/'+id;
    const body = {workspace,...input};
    const route = path.startsWith('/attachment.download/') ? '/attachment.download/{linkId}' : path;
    if (expected===200) {
      used.add(route);
      const parameter = actions.paths[route].post.parameters.find(p => p.in === 'body');
      z.fromJSONSchema(parameter.schema).parse(body);
    }
    const res=await fetch(s.url+actions.basePath+path, {
      method:'POST', headers:{...headers,'x-veritas-caller':code},body:JSON.stringify(body)
    });
    const result=await res.json();
    assert.equal(res.status, expected, `${route}: ${result.error ?? 'unexpected status'}`);
    const linked = Boolean(actions.paths[route]?.post.responses[200].headers?.Link);
    assert.equal(res.headers.get('link'), expected === 200 && linked ? monitor : null);
    if (expected === 200) assert.equal(linked, Object.hasOwn(input, 'fields'));
    if (expected===200) assert.deepEqual(validators.get(route).parse(result), result, route);
    return result;
  }
  const submitNamed=({action,key,project,fields})=>named(action,{key,project,fields});
  await caller('testReceipt', {}, 403);
  await named('testReceipt',{},403);
  await named('discover',{},403);
  await caller('discover', {}, 403);
  await owner('resume', { grantId });
  await caller('discover', { version: 2 }, 403);
  const caps = await caller('discover');
  assert.deepEqual(await named('discover'),caps);
  assert.deepEqual(caps.caller, ['task.create']);
  assert.equal(caps.executor, 'My harness');
  const request = {
    project: caps.project,
    action: caps.caller[0],
    edition: '1',
    key: 'check',
    fields: { revision: String(caps.revision), title: 'Check the upgrade offer', executor: caps.executor },
  };
  const independent = (...args) => independentCaller(s,workspace,code,...args);
  z.fromJSONSchema(contract.Capabilities).parse(caps);
  assert.deepEqual(await independent('discover'), caps);
  z.fromJSONSchema(contract.Create).parse(request);
  assert.equal((await caller('lookup', { request })).receipt, null);
  await caller('submit', { request: { ...request, fields: { ...request.fields, executor: 'Veritas' } } }, 409);
  const pending = await caller('submit', { request });
  assert.deepEqual(await submitNamed(request),pending);
  z.fromJSONSchema(contract.Receipt).parse(pending);
  assert.deepEqual(await independent('submit', '--request', JSON.stringify(request)), pending);
  assert.equal(pending.status, 'pending approval');
  assert.equal((await member('state')).shared.tasks.length, 0);
  const job = pending.id;
  assert.deepEqual(await named('decision',{job}), { decision: null });
  await named('decision',{job,command:'accept'},400);
  await named('accept',{job},403);
  assert.equal(actions.basePath + '/status', monitorPath);
  assert.equal(spec.paths[monitorPath].post.operationId, 'callerStatus');
  z.fromJSONSchema(contract.ReceiptRequest).parse({ workspace, job });
  assert.deepEqual(await named('status',{job}),pending);
  const listener = await owner('create', {
    policy: { ...policy, action: 'events.read', fields: ['task'] },
    events: ['task.created'],
  });
  await owner('resume', { grantId: listener.grantId });
  const subscriber = await owner('create', {
    policy: { ...policy, action: 'events.read', fields: ['revision'] },
    events: ['task.created'],
  });
  await owner('resume', { grantId: subscriber.grantId });
  const preview = await owner('preview', { grantId, job });
  assert.deepEqual(
    (await owner('approvals', { project: '0', urgent: true })).entries.map((x) => x.id),
    [job]
  );
  assert.equal((await owner('approvals', { project: '1' })).entries.length, 0);
  await owner('accept', { grantId, job, revision: preview.revision }, 400);
  assert.equal(preview.executor, caps.executor);
  assert.equal(preview.title, request.fields.title);
  await owner('pauseAll');
  await owner(
    'accept',
    { reason: 'Verified the request', grantId, job, revision: preview.revision },
    409
  );
  await owner('resumeAll');
  const approved = await owner('accept', {
    reason: 'Verified the request',
    grantId,
    job,
    revision: preview.revision,
  });
  assert.equal(approved.status, 'succeeded');
  assert.equal((await member('state')).shared.tasks[0].executor, caps.executor);
  const vote = await caller('decision', { job });
  assert.deepEqual(await named('decision',{job}),vote);
  assert.equal(vote.decision.reason, 'Verified the request');
  assert.equal(vote.decision.actor, undefined);
  await owner('return', { grantId, job, revision: preview.revision, reason: 'Too late' }, 409);
  const originalCode = code;
  code = subscriber.code;
  const waiting = await independent('receive');
  assert.match(waiting.pairing, /^[a-f0-9]{10}$/);
  await owner('confirmSubscriber', {grantId:subscriber.grantId,pairing:waiting.pairing});
  const received = await independent('receive');
  assert.equal(received.status, 'delivered');
  assert(received.inserted);
  assert.equal(received.receipt.split('.')[0], subscriber.grantId);
  assert.equal((await independent('receive')).more, false);
  await owner('revoke', { grantId: subscriber.grantId });
  code = listener.code;
  await caller('submit', { request }, 403);
  const subscription = await named('discover');
  z.fromJSONSchema(contract.Subscription).parse(subscription);
  const { cursor, pairing } = subscription;
  await caller('next',{cursor},403);
  await caller('ack',{event:'x',attempt:1},403);
  await owner('confirmSubscriber',{grantId:listener.grantId,pairing:'incorrect'},409);
  await owner('confirmSubscriber',{grantId:listener.grantId,pairing});
  assert.equal((await caller('discover')).pairing,undefined);
  for (const extra of [{fields:['revision']},{project:'1'},{events:['review.changed']},{limit:99}])
    await caller('next', { cursor, ...extra }, 403);
  const sent = await named('next', { cursor });
  z.fromJSONSchema(contract.Notification).parse(sent);
  assert.equal(sent.signature, createHmac('sha256', code).update(sent.body).digest('hex'));
  const event = JSON.parse(sent.body);
  assert.deepEqual(event.types, ['task.created']);
  assert.deepEqual(event.fields, { task: 1 });
  assert.ok((await caller('next', { cursor })).retryAfterMs > 0);
  const ack = { event: event.id, attempt: event.attempt };
  await caller('ack', { ...ack, attempt: 10 }, 409);
  await caller('ack', {...ack,fields:['title']},403);
  const confirmed = await caller('ack', ack);
  assert.deepEqual(await named('ack',ack),confirmed);
  z.fromJSONSchema(contract.Progress).parse(confirmed);
  assert.deepEqual(await caller('ack', ack), confirmed);
  await caller('next', { cursor }, 409);
  const changed = await owner('rotate', { grantId: listener.grantId });
  await caller('next', {}, 401);
  code = changed.code;
  await owner('resume', { grantId: listener.grantId });
  await caller('next',{cursor:confirmed.cursor},403);
  const renewed = await caller('discover');
  await owner('confirmSubscriber',{grantId:listener.grantId,pairing},409);
  await owner('confirmSubscriber',{grantId:listener.grantId,pairing:renewed.pairing});
  assert.equal((await caller('next', { cursor: confirmed.cursor })).more, false);
  await owner('revoke', { grantId: listener.grantId });
  await named('next',{},401);
  await caller('next', {}, 401);
  code = originalCode;
  const reflected = {...request, key:event.id, fields:{
    ...request.fields, revision:String((await caller('discover')).revision)
  }};
  await caller('submit', {request:reflected},409);
  assert.equal((await caller('lookup', {request:reflected})).receipt,null);
  await caller('submit',{request:{...reflected,key:event.receipt}},409);
  assert.deepEqual(await caller('submit', { request }), approved);
  assert.deepEqual(await caller('status', { job }), approved);
  assert.deepEqual((await caller('history')).receipts, [approved]);
  assert.deepEqual((await named('history')).receipts,[approved]);
  assert.deepEqual(
    (await member('state')).shared.tasks.map((t) => t.title),
    [preview.title]
  );
  assert.match(approved.result, /^VK-1@/);
  const loaded=await member('state');
  const approvedFile={name:'offer.txt',bytes:'VVNE'};
  loaded.shared.tasks[0].sources=[{name:'internal.txt',bytes:'Tk8='},approvedFile];
  await member('save',{...loaded,data:{...loaded.shared,...loaded.prefs},name:credentials.name});
  await caller('attachment',{job},403);
  await named('attachment.link', { job }, 403);
  const access=await owner('files',{grantId,job});
  assert.equal(access.files.length,2);
  assert.equal(access.files[0].bytes,undefined);
  const fingerprint=access.files[1].fingerprint;
  await owner('shareFile',{grantId,job,previous:null,fingerprint:'stale'},409);
  await owner('shareFile',{grantId,job,previous:null,fingerprint});
  await owner('shareFile',{grantId,job,previous:null,fingerprint:access.files[0].fingerprint},409);
  const response=await independent('attachment','--job',job);
  assert.deepEqual(await named('attachment',{job}),response);
  z.fromJSONSchema(contract.SharedFile).parse(response);
  assert.deepEqual(response,{attachment:approvedFile});
  const getLink = () => named('attachment.link', { job });
  const downloadLink = ({ url }, expected = 200) =>
    named(url.slice(actions.basePath.length + 1), { job }, expected);
  const original = await getLink();
  z.fromJSONSchema(contract.AttachmentLink).parse(original);
  assert.equal(original.url.includes(code), false);
  assert.deepEqual(await getLink(), original);
  assert.deepEqual(await downloadLink(original), response);
  assert.deepEqual(await independent('download', '--job', job), response);
  const native = process.env.VERITAS_TEST_CLI;
  const argv = ['api', original.url.slice(5), '--stdin'];
  const cli = spawnSync(native || process.execPath, native ? argv : ['vk.js', ...argv], {
    input: JSON.stringify({ code, request: { workspace, job } }), encoding: 'utf8',
    env: { PATH: process.env.PATH, PORT: new URL(s.url).port },
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), response);
  await owner('withdrawFile',{grantId,job});
  await caller('attachment',{job},403);
  await downloadLink(original, 403);
  await owner('shareFile',{grantId,job,previous:null,fingerprint});
  await downloadLink(original, 410);
  const replaced = await getLink();
  const other = access.files[0].fingerprint;
  await owner('shareFile', { grantId, job, previous: fingerprint, fingerprint: other });
  await downloadLink(replaced, 410);
  await owner('shareFile', { grantId, job, previous: other, fingerprint });
  await downloadLink(replaced, 410);
  for (const suffix of ['', 'All']) {
    const old = await getLink();
    await owner('pause' + suffix, { grantId });
    await downloadLink(old, 403);
    await owner('resume' + suffix, { grantId });
    await downloadLink(old, 410);
  }
  const beforeRestart = await getLink();
  assert.deepEqual((await caller('lookup', { request })).receipt, approved);
  await caller('submit', { request: { ...request, key: 'stale' } }, 409);
  request.fields.revision = String((await caller('discover')).revision);
  const second = await independent(
    'submit',
    '--request',
    JSON.stringify({ ...request, key: 'withdraw' })
  );
  const cancelled = await independent('cancel', '--job', second.id);
  assert.deepEqual(await named('cancel',{job:second.id}),cancelled);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(await caller('cancel', { job: second.id }), cancelled);
  await caller('cancel', { job }, 409);
  assert.deepEqual((await independent('history')).receipts, [cancelled, approved]);
  const queue = await owner('create', {policy});
  await owner('resume', {grantId: queue.grantId});
  code = queue.code;
  await downloadLink(beforeRestart, 409);
  code = grant.code;
  const offline = await independentCaller(s,workspace,queue.code,'offline',
    queue.grantId,request.fields.revision);
  assert.deepEqual((await owner('requests',{grantId:queue.grantId})).entries.map(r=>r.id),[offline.id]);
  assert.equal((await member('state')).shared.tasks.length,1);
  await owner('revoke',{grantId:queue.grantId});
  await s.restart();
  await downloadLink(beforeRestart, 401);
  await caller('status', { job }, 401);
  const rotated = await owner('rotate', { grantId });
  await owner('resume', { grantId });
  await caller('status', { job }, 401);
  code = rotated.code;
  await caller('attachment',{job},403);
  assert.deepEqual(await caller('status', { job }), approved);
  await owner('shareFile', { grantId, job, previous: null, fingerprint });
  await downloadLink(beforeRestart, 410);
  const revoked = await getLink();
  await owner('revoke', { grantId });
  await downloadLink(revoked, 401);
  await caller('status', { job }, 401);
  const update = await owner('create', {
    policy: { ...policy, action: 'task.update', fields: ['task', 'desc', 'revision'] },
  });
  const grant2 = { grantId: update.grantId };
  await owner('resume', grant2);
  code = update.code;
  const current = await caller('discover');
  const edit = {
    ...request,
    action: 'task.update',
    fields: { task: '1', desc: 'Compare both tiers', revision: String(current.revision) },
  };
  await caller('submit', { request }, 409);
  await caller('submit', { request: { ...edit, fields: { ...edit.fields, title: 'Other' } } }, 409);
  const editJob = await caller('submit', { request: edit });
  assert.deepEqual(await submitNamed(edit),editJob);
  const opts = { ...grant2, job: editJob.id };
  const preview2 = await owner('preview', opts);
  assert.equal(preview2.previous.title, preview.title);
  assert.equal(preview2.previous.desc, '');
  assert.deepEqual(preview2.patch, { desc: edit.fields.desc });
  await owner(
    'accept',
    { reason: 'Verified the request', ...opts, revision: preview2.revision - 1 },
    409
  );
  const competing = await caller('submit', {request:{...edit,key:'other', fields:{...edit.fields,desc:'Use annual rates'}}});
  const saved = await owner('accept', {
    reason: 'Verified the request',
    ...opts,
    revision: preview2.revision,
  });
  assert.equal(saved.status, 'succeeded');
  assert.deepEqual(await caller('submit', { request: edit }), saved);
  const competingItem = { ...grant2, job:competing.id };
  const stale=await owner('preview',competingItem);
  assert.equal(stale.stale,true);
  assert.deepEqual(stale.baseline,{desc:''});
  assert.equal(stale.previous.desc,edit.fields.desc);
  assert.equal(stale.patch.desc,'Use annual rates');
  await owner('accept',{...competingItem, revision:stale.revision, reason:'Test race'},409);
  await owner('return',{...competingItem,revision:stale.revision,reason:'Reconcile rates'});
  assert.deepEqual((await owner('preview',competingItem)).baseline,{desc:''});
  assert.equal((await caller('status',{job:competing.id})).baseline,undefined);
  const updated = (await member('state')).shared.tasks;
  assert.equal(updated.length, 1);
  assert.equal(updated[0].title, preview.title);
  assert.equal(updated[0].desc, edit.fields.desc);
  const latest = await member('state');
  const sop = {
    name: 'Review the launch brief',
    author: actor,
    change: 'First edition',
    steps: ['List the decisions that need an owner', 'Check the launch date'],
    owner: 0,
    kind: 0,
    version: 1,
    history: [],
    tools: [],
    allowed: [],
  };
  await member('workspace', {
    workspace,
    action: 'replace',
    resource: 'procedures',
    patch: { sops: [sop, { ...sop, name: 'Needs inputs', steps: ['Review {{text:Client}}'] }, { ...sop, name: 'Unresolved', missingActions: ['Send'] }] },
    revision: latest.revision,
    version: latest.version,
    mutation: crypto.randomUUID(),
  });
  const pin = {
    policy: { ...policy, action: 'workflow.start' },
    workflow: 0,
    workflowVersion: 1,
    workflowName: sop.name,
    revision: (await member('state')).revision,
  };
  await owner('create', { ...pin, workflowVersion: 2 }, 409);
  await owner('create', { ...pin, workflow: 1, workflowName: 'Needs inputs' }, 409);
  assert.ok((await owner('capabilities', {})).caller.includes('workflow.start'));
  await owner('create', { ...pin, workflow: 2, workflowName: 'Unresolved' }, 409);
  const flow = await owner('create', pin);
  code = flow.code;
  const setupReceipt = await independent('testReceipt');
  z.fromJSONSchema(contract.TestReceipt).parse(setupReceipt);
  assert.deepEqual(setupReceipt, { version: 1, status: 'paused', testReceipt: flow.testReceipt });
  assert.deepEqual(await caller('testReceipt'), setupReceipt);
  assert.deepEqual(await named('testReceipt'), setupReceipt);
  await named('testReceipt', { request }, 400);
  await caller('testReceipt', { request }, 400);
  await caller('submit', { request }, 403);
  await caller('discover', {}, 403);
  assert.equal((await owner('list')).entries.find(e => e.grantId === flow.grantId).used, 0);
  assert.deepEqual((await owner('requests', { grantId: flow.grantId })).entries, []);
  assert.equal((await member('state')).revision, pin.revision);
  await owner('pauseAll');
  await caller('testReceipt', {}, 403);
  await owner('resumeAll');
  const replacementCode = await owner('rotate', { grantId: flow.grantId });
  await caller('testReceipt', {}, 401);
  await named('testReceipt', {}, 401);
  code = replacementCode.code;
  assert.equal((await named('testReceipt')).testReceipt, replacementCode.testReceipt);
  assert.equal((await caller('testReceipt')).testReceipt, replacementCode.testReceipt);
  await owner('resume', { grantId: flow.grantId });
  await caller('testReceipt', {}, 403);
  await named('testReceipt', {}, 403);
  const info = await independent('discover');
  assert.deepEqual(info.workflow, { name: sop.name, version: 1 });
  const body = {
    ...request,
    key: 'brief-1',
    action: 'workflow.start',
    fields: { title: 'Review the launch brief', revision: String(info.revision) },
  };
  await caller('submit', { request }, 409);
  z.fromJSONSchema(contract.Workflow).parse(body);
  z.fromJSONSchema(contract.Capabilities).parse(info);
  const receipt = await independent('submit', '--request', JSON.stringify(body));
  assert.deepEqual(await submitNamed(body),receipt);

  const pick = { grantId: flow.grantId, job: receipt.id };
  const beforeApproval = (await member('state')).shared.tasks.length;
  await owner('pause', { grantId: flow.grantId });
  await caller('testReceipt', {}, 403);
  await named('testReceipt', {}, 403);
  const retry = { key: body.key, project: body.project, fields: body.fields };
  await named(body.action, retry, 403);
  await owner('resume', { grantId: flow.grantId });
  assert.deepEqual(await Promise.all([submitNamed(body), submitNamed(body)]), [receipt, receipt]);
  assert.equal((await named('status', { job: receipt.id })).status, 'pending approval');
  const plan = await owner('preview', pick);
  assert.deepEqual(plan.workflow.steps, sop.steps);
  assert.equal(plan.title, body.fields.title);
  assert.equal(plan.caller, policy.caller);
  assert.equal(plan.receipt.id, receipt.id);
  await owner('accept', { reason: 'Verified the request', ...pick, revision: plan.revision });
  const completed = await named('status', { job: receipt.id });
  assert.equal(completed.status, 'succeeded');
  assert.deepEqual(await submitNamed(body), completed);
  assert.deepEqual((await named('history')).receipts, [completed]);
  assert.equal((await member('state')).shared.tasks.length, beforeApproval + 1);
  const task = (await member('state')).shared.tasks[0];
  assert.equal(task.procedure.version, 1);
  assert.deepEqual(
    task.checks,
    sop.steps.map((s) => [s, false])
  );
  assert.equal(task.executor ?? null, null);
  const invite = await member('invite', {label:'Reviewer'});
  const authorSession = {cookie, actor};
  cookie = actor = '';
  await member('join', {...credentials, name:'Eli', username:'eli', code:invite.code});
  const reviewer = {cookie, actor};
  ({cookie, actor} = authorSession);
  async function updateWork(edit, id = task.id) {
    const state = await member('state');
    const data = {...state.shared, ...state.prefs};
    edit(data.tasks.find(t=>t.id===id), state.slot);
    await member('save', {...state, name:state.accounts[state.slot].name, data});
  }
  await updateWork(t=>{
    t.owner=0;
    t.reviewer=1;
    t.output='Confirm the launch date and approve the £360 budget.';
    for (const step of t.checks) step[1]=true;
    t.s=2;
  });
  assert.deepEqual((await owner('files',pick)).files,[]);
  ({cookie, actor} = reviewer);
  const {reviewEvidence}=await import('../public/review.js');
  await updateWork((t,slot)=>{
    t.events.push([slot,'Approved','today','decision',reviewEvidence(t)]);
    t.s=3;
    t.decision='Approved';
  });
  ({cookie, actor} = authorSession);
  await caller('attachment',{job:receipt.id},403);
  assert.deepEqual(await named('status', { job: receipt.id }), completed);
  assert.deepEqual(await named('history'), { receipts: [completed] });
  const [output]=(await owner('files',pick)).files;
  assert.ok(output?.output);
  await owner('shareFile',{...pick,previous:null,fingerprint:output.fingerprint});
  const download=await independent('attachment','--job',receipt.id);
  assert.equal(Buffer.from(download.attachment.bytes,'base64').toString(),'Confirm the launch date and approve the £360 budget.');
  assert.deepEqual(await independent('download','--job',receipt.id), download);
  const resultLink = await named('attachment.link', { job: receipt.id });
  const resultPath = resultLink.url.slice(actions.basePath.length + 1);
  assert.deepEqual(await named(resultPath, { job: receipt.id }), download);
  await owner('withdrawFile',pick);
  await named(resultPath, { job: receipt.id }, 403);
  await caller('attachment',{job:receipt.id},403);
  const followUp = await submitNamed({
    ...body, key: 'brief-2',
    fields: { ...body.fields, revision: String((await named('discover')).revision) },
  });
  assert.equal(followUp.status, 'pending approval');
  {
    const beforeUpgrade = await member('state');
    const [prior,...others] = beforeUpgrade.shared.sops;
    const {history,...edition} = prior;
    const upgraded = {...prior,version:2,author:actor,history:[edition],
      steps:[...prior.steps,'Confirm delivery date'],change:'Check timing'};
    await member('workspace', {
      workspace, action:'replace', resource:'procedures', patch:{sops:[upgraded,...others]},
      revision:beforeUpgrade.revision, version:beforeUpgrade.version, mutation:crypto.randomUUID(),
    });
    const current = await member('state');
    const outdated = (await owner('list')).entries.find(e=>e.grantId===flow.grantId);
    assert.equal(outdated.workflowBlocked,true);
    assert.equal(outdated.workflow.version,1);
    await caller('discover',{},409);
    await caller('submit',{request:{...body,key:'new',fields:{...body.fields,revision:String(current.revision)}}},409);
    assert.equal((await caller('submit',{request:body})).id,receipt.id);
    assert.equal((await caller('status',{job:receipt.id})).status,'succeeded');
    await owner('pause',{grantId:flow.grantId});
    for (const command of ['resume','rotate']) await owner(command,{grantId:flow.grantId},409);
    await owner('revoke',{grantId:flow.grantId});
    await named(body.action, retry, 401);
    await named('status', { job: receipt.id }, 401);
    const receiptsAfterRevoke = (await owner('requests', { grantId: flow.grantId })).entries;
    assert.deepEqual(receiptsAfterRevoke.map(row => [row.id, row.status]),
      [[followUp.id, 'cancelled'], [receipt.id, 'succeeded']]);
    assert.equal((await member('state')).shared.tasks.length, beforeApproval + 1);
    const replacement = await owner('create',{...pin,workflowVersion:2,revision:current.revision});
    assert.equal(replacement.state,'paused');
    assert.deepEqual((await member('state')).shared.sops,current.shared.sops);
  }
  const quorum = { ...policy, action: 'quorum.request', fields: ['revision', 'task', 'question'] };
  const round = await owner('create', { policy: quorum });
  code = round.code;
  await owner('resume', { grantId: round.grantId });
  const reviewRequest = { project: '0', key: 'pricing-round', fields: {
    revision: String((await member('state')).revision), task: '1', question: 'Is the price correct?',
  }};
  z.fromJSONSchema(contract.Quorum).parse({ ...reviewRequest, action: 'quorum.request', edition: '1' });
  const requestReceipt = await named('quorum.request', reviewRequest);
  assert.equal(requestReceipt.status, 'pending approval');
  await named('cancel', { job: requestReceipt.id });
  const draft = {
    title: 'Explain how to update a billing address',
    revision: String((await member('state')).revision),
    audience: 'Billing owners',
    setup: 'Open the account settings.',
    step: 'Edit the address and choose Save.',
    check: 'The invoice preview shows the new address.',
    failure: 'The preview still shows the previous address.',
    recovery: 'Reopen the account and check the billing profile.',
  };
  const tutorial = { ...policy, action: 'guide.generate', fields: Object.keys(draft) };
  await owner('create', { policy: { ...tutorial, fields: policy.fields } }, 400);
  const grant3 = await owner('create', { policy: tutorial });
  code = grant3.code;
  await owner('resume', { grantId: grant3.grantId });
  const discovery = await named('discover');
  assert.deepEqual(discovery.caller, ['guide.generate']);
  assert.deepEqual(discovery.fields, Object.keys(draft));
  const proposal = { project: discovery.project, key: 'address-1', fields: draft };
  const viaClient = { ...proposal, action: 'guide.generate', edition: '1' };
  z.fromJSONSchema(contract.Guide).parse(viaClient);
  await named('guide.generate', { ...proposal, fields: { ...draft, recovery: '' } }, 400);
  await named('guide.generate', { ...proposal, fields: { ...draft, executor: 'My harness' } }, 400);
  await named('task.create', { ...proposal, fields: { title: draft.title, revision: draft.revision } }, 409);
  const before = await member('state');
  const proposed = await named('guide.generate', proposal);

  assert.equal(proposed.status, 'pending approval');
  assert.deepEqual((await member('state')).shared.tasks, before.shared.tasks);
  assert.deepEqual(await independent('submit', '--request', JSON.stringify(viaClient)), proposed);
  await named('guide.generate', { ...proposal, fields: { ...draft, check: 'Different check' } }, 409);
  const item = { grantId: grant3.grantId, job: proposed.id };
  const previewGuide = await owner('preview', item);
  assert.equal(previewGuide.guide.text, [
    'Tutorial for ' + draft.audience, 'Setup\n' + draft.setup, 'Step\n' + draft.step,
    'Check\nExpected result — ' + draft.check, 'Failure\nIf this happens — ' + draft.failure,
    'Recovery\n' + draft.recovery,
  ].join('\n\n'));
  const acceptGuide = { ...item, reason: 'Ready for editing', revision: previewGuide.revision };
  await owner('accept', { ...acceptGuide, revision: previewGuide.revision + 1 }, 409);
  const created = await owner('accept', acceptGuide);
  assert.equal(created.status, 'succeeded');
  assert.deepEqual(await named('guide.generate', proposal), created);
  assert.deepEqual(await owner('accept', acceptGuide), created);
  assert.doesNotMatch(JSON.stringify(created), /Billing owners/);
  const after = await member('state');
  assert.equal(after.shared.tasks.length, before.shared.tasks.length + 1);
  assert.equal(after.shared.tasks[0].output, previewGuide.guide.text);
  assert.equal(after.shared.tasks[0].s, 0);
  assert.equal(after.shared.tasks[0].title, draft.title);
  await named('attachment', { job: item.job }, 403);
  assert.deepEqual((await owner('files', item)).files, []);
  const guideTask = after.shared.tasks[0].id;
  await updateWork(t => {
    t.owner = 0;
    t.reviewer = 1;
    t.s = 2;
  }, guideTask);
  ({ cookie, actor } = reviewer);
  await updateWork((t, slot) => {
    t.events.push([slot, 'Approved', 'today', 'decision', reviewEvidence(t)]);
    t.s = 3;
    t.decision = 'Approved';
  }, guideTask);
  ({ cookie, actor } = authorSession);
  await named('attachment', { job: item.job }, 403);
  const [file] = (await owner('files', item)).files;
  await owner('shareFile', { ...item, previous: null, fingerprint: file.fingerprint });
  const guideFile = await named('attachment', { job: item.job });
  assert.equal(Buffer.from(guideFile.attachment.bytes, 'base64').toString(), previewGuide.guide.text);
  await owner('withdrawFile', item);
  await named('attachment', { job: item.job }, 403);

  {
    const currentBoard = await member('state');
    const brief = {
      title: 'Show subscription renewal dates', revision: String(currentBoard.revision),
      audience: 'Account owners', problem: 'Buyers cannot see the next charge date.',
      promise: 'Show the next renewal date.', exclusions: 'No billing changes.',
      failure: 'The order page and receipt disagree.', outcome: 'The buyer can find the renewal date.',
      proof: 'Compare the order page with the receipt.', verifier: 'Billing lead',
      rollback: 'Restore the earlier order page.', load: '50 orders an hour',
    };
    const input = { project: '0', fields: brief, key: 'renewal-1' };
    const prd = { ...policy, action: 'prd.generate', fields: Object.keys(contract.PRD.properties.fields.properties) };
    await named('prd.generate', input, 409);
    await owner('create', { policy: { ...prd, approval: false } }, 400);
    await owner('create', { policy: { ...prd, fields: policy.fields } }, 400);
    const connection = await owner('create', { policy: prd });
    code = connection.code;
    await owner('resume', { grantId: connection.grantId });
    assert.deepEqual((await named('discover')).caller, ['prd.generate']);
    await named('prd.generate', { ...input, fields: { ...brief, proof: ' ' } }, 400);
    await named('prd.generate', { ...input, fields: { ...brief, decision: 'Approved' } }, 400);
    await named('task.create', { ...input, fields: { title: brief.title, revision: brief.revision } }, 409);
    const waiting = await named('prd.generate', input);
    const requestBody = { ...input, action: prd.action, edition: '1' };
    z.fromJSONSchema(contract.PRD).parse(requestBody);
    assert.deepEqual(await independent('submit', '--request', JSON.stringify(requestBody)), waiting);
    assert.equal(waiting.status, 'pending approval');
    assert.deepEqual((await member('state')).shared.tasks, currentBoard.shared.tasks);
    const pending = { grantId: connection.grantId, job: waiting.id };
    const shown = await owner('preview', pending);
    assert.equal(shown.prd.values.rollback, brief.rollback);
    assert.equal(shown.prd.values.baseline, '');
    assert.equal(shown.prd.outcomes[0].proof, brief.proof);
    const approved = { ...pending, revision: shown.revision, reason: 'Save a draft for the product team.' };
    await owner('accept', { ...approved, revision: shown.revision + 1 }, 409);
    const saved = await owner('accept', approved);
    assert.equal(saved.status, 'succeeded');
    assert.deepEqual(await named('prd.generate', input), saved);
    assert.deepEqual(await owner('accept', approved), saved);
    await named('prd.generate', { ...input, fields: { ...brief, load: 'Changed' } }, 409);
    assert.doesNotMatch(JSON.stringify(saved), /Billing lead|orders an hour/);
    const result = await member('state');
    assert.equal(result.shared.tasks.length, currentBoard.shared.tasks.length + 1);
    const first = result.shared.tasks[0];
    assert.deepEqual(first.checks, []);
    assert.equal(first.output, '');
    assert.equal(first.briefs.length, 1);
    assert.deepEqual(first.briefs[0].values, shown.prd.values);
    assert.equal(first.briefs[0].kind, 'draft');
    assert.equal(first.briefs[0].edition, 1);
    assert.equal(first.briefs[0].actor, result.slot);
    assert.equal(first.briefs[0].workspace, workspace);
    assert.equal(first.briefs[0].outcomes[0].label, brief.outcome);
    for (const name of ['Local Muse case', 'Local Grok Bot case']) {
      const fields = { task: String(first.id), revision: String(result.revision), edition: '1' };
      const grant = await owner('create', { policy: {
        ...policy, caller: name, action: 'brief.review', fields: Object.keys(fields),
      } });
      const grantId = grant.grantId;
      code = grant.code;
      await owner('resume', { grantId });
      assert.deepEqual((await named('discover')).caller, ['brief.review']);
      const request = { project: policy.project, fields, key: 'check-1' };
      await named('task.create', { project: policy.project, key: 'blocked',
        fields: { title: 'Outside this grant', revision: fields.revision } }, 409);
      const pending = await named('brief.review', request);
      const job = pending.id;
      assert.equal(pending.status, 'pending approval');
      assert.deepEqual(await named('brief.review', request), pending);
      const worker = async (ticket, payload, status) => {
        const reply = await fetch(s.url + '/api/connections/worker', {
          method: 'POST', headers: { ...headers, 'x-veritas-worker': ticket },
          body: JSON.stringify({ workspace, version: 1, ...payload }),
        });
        assert.equal(reply.status, status);
        return reply.json();
      };
      const pull = { command: 'pull' };
      await worker(code, pull, 403);
      const item = await owner('preview', { grantId, job });
      assert.equal(item.caller, name);
      assert.equal(item.worker, 'Brief checker');
      assert.deepEqual(Object.keys(item.brief).sort(), ['audience','edition','exclusions','outcomes','problem','promise']);
      assert.deepEqual(Object.keys(item.brief.outcomes[0]).sort(), ['label','proof','verifier']);
      const approval = { grantId, job, revision: result.revision, reason: 'Check these fields' };
      await owner('accept', { ...approval, revision: result.revision + 1 }, 409);
      assert.deepEqual(await named('status', {job}), pending);
      const { workerCode, ...running } = await owner('accept', approval);
      assert.equal(running.status, 'running');
      assert.deepEqual(await owner('accept', approval), running);
      assert.deepEqual(await named('status', {job}), running);
      await worker(code, pull, 403);
      const packet = await worker(workerCode, pull, 200);
      assert.deepEqual(packet.brief, item.brief);
      await worker(workerCode, pull, 409);
      const answer = { command: 'complete', job, attempt: packet.attempt, missing: ['proof'] };
      await worker(workerCode, { ...answer, attempt: crypto.randomUUID() }, 409);
      await worker(workerCode, { ...answer, missing: ['private text'] }, 400);
      await worker(workerCode, { ...answer, missing: ['proof','proof'] }, 400);
      const done = await worker(workerCode, answer, 200);
      assert.deepEqual(await worker(workerCode, answer, 200), done);
      await worker(workerCode, { ...answer, missing: [] }, 409);
      const receipt = await named('status', {job});
      assert.equal(receipt.result, 'Missing: proof');
      assert.deepEqual(await named('brief.review', request), receipt);
      assert.deepEqual((await named('history')).receipts, [receipt]);
      assert.ok(!JSON.stringify(receipt).includes(brief.outcome));
      const other = await named('brief.review', { ...request, key: 'check-2' });
      const last = await owner('accept', { ...approval, job: other.id });
      await owner('revoke', { grantId });
      await worker(last.workerCode, pull, 403);
      await named('status', {job}, 401);
    }
    {
      const fields = { task: String(first.id), revision: String(result.revision), edition: '1' };
      const grant = await owner('create', { policy: {
        ...policy, action: 'brief.review', fields: Object.keys(fields), maxMillis: 25,
      } });
      code = grant.code;
      const grantId = grant.grantId;
      await owner('resume', { grantId });
      const waiting = await named('brief.review', { project: policy.project, fields, key: 'lost' });
      const ref = { grantId, job: waiting.id };
      const running = await owner('accept', { ...ref, revision: result.revision, reason: 'Check one brief' });
      await new Promise(resolve => setTimeout(resolve, Math.max(0, running.deadline - Date.now()) + 5));
      assert.equal((await named('status', { job: waiting.id })).status, 'uncertain');
      await owner('reconcile', ref);
      assert.equal((await named('status', { job: waiting.id })).status, 'failed');
      await owner('revoke', { grantId });
    }
    const preview = await member('workspace', { workspace, task: first.id, action: 'preview-plan' });
    assert.equal(preview.canApply, false);
    assert.equal(preview.summary.rows[0].group, 'Needs a decision');
    await member('workspace', {
      workspace, action: 'create', revision: result.revision, version: result.version, project: 0,
      mutation: crypto.randomUUID(), title: 'Unexpected brief', prd: shown.prd,
    }, 400);
    await member('workspace', {
      workspace, action: 'replace', revision: result.revision, version: result.version,
      resource: 'tasks', mutation: crypto.randomUUID(),
      patch: { tasks: [{ ...first, id: first.id + 1 }, ...result.shared.tasks] },
    }, 409);
    assert.deepEqual((await member('state')).shared.tasks, result.shared.tasks);
  }
  const demoPolicy = {
    ...policy, action: 'demo.record', fields: ['task', 'revision', 'scene', 'theme'],
    maxMillis: 120000, expires: Date.now() + 150000,
  };
  const demo = await owner('create', { policy: demoPolicy });
  code = demo.code;
  await owner('resume', { grantId: demo.grantId });
  const details = await named('discover');
  const record = {
    key: 'record-1', project: details.project,
    fields: { task: String(task.id), revision: String(details.revision), scene: 'review', theme: 'light' },
  };
  const list = async () => (await member('recordings', { workspace, task: task.id, action: 'list' })).items;
  const pendingDemo = await named('demo.record', record);
  assert.equal(pendingDemo.status, 'pending approval');
  assert.deepEqual(await list(), []);
  const jobRef = { grantId: demo.grantId, job: pendingDemo.id };
  const planDemo = await owner('preview', jobRef);
  assert.equal(planDemo.demo.expected, 'In review');
  const approve = { ...jobRef, revision: planDemo.revision, reason: 'Record this fictional example.' };
  const running = await owner('accept', approve);
  assert.equal(running.status, 'running');
  assert.deepEqual(await named('demo.record', record), running);
  const waitForDemo = async job => {
    for (let i = 0; i < 150; i++) {
      const current = (await owner('requests', { grantId: demo.grantId })).entries.find(row => row.id === job);
      if (current.status !== 'running') return current;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.fail('Recording still running');
  };
  const finished = await waitForDemo(jobRef.job);
  assert.equal(finished.status, 'succeeded', finished.result);
  assert.equal((await owner('accept', approve)).id, pendingDemo.id);
  const clips = await list();
  assert.equal(clips.length, 1);
  assert.equal(clips[0].guide.steps[0].outcome, 'In review');
  const savedVideo = await member('recordings', { workspace, task: task.id, action: 'play', id: clips[0].id });
  assert.equal(Buffer.from(savedVideo.data, 'base64').toString('ascii', 4, 8), 'ftyp');
  await named('attachment', { job: pendingDemo.id }, 403);
  await named('attachment.link', { job: pendingDemo.id }, 403);
  const secondDemo = await named('demo.record', { ...record, key: 'record-2' });
  await owner('accept', { ...approve, job: secondDemo.id });
  await owner('revoke', { grantId: demo.grantId });
  assert.equal((await waitForDemo(secondDemo.id)).status, 'failed');
  assert.deepEqual(await list(), clips);
  await named('status', { job: secondDemo.id }, 401);
  {
    const counts = { ...policy, action: 'project.summary', fields: ['revision'], approval: false, maxRequests: 1 };
    await owner('create', { policy: { ...counts, fields: ['revision','title'] } }, 400);
    await owner('create', { policy: { ...policy, approval: false } }, 400);
    const reader = await owner('create', { policy: counts });
    code = reader.code;
    assert.equal((await caller('testReceipt')).testReceipt, reader.testReceipt);
    assert.equal((await named('testReceipt')).testReceipt, reader.testReceipt);
    await named('discover', {}, 403);
    await owner('resume', { grantId: reader.grantId });
    const access = await named('discover');
    z.fromJSONSchema(contract.Capabilities).parse(access);
    assert.equal(access.approval, false);
    assert.deepEqual(access.caller, ['project.summary']);
    const summary = {key: 'morning', project: access.project, fields: {revision: String(access.revision)}};
    z.fromJSONSchema(contract.Summary).parse({...summary, edition: '1', action: 'project.summary'});
    await named('project.summary', {...summary, fields: {...summary.fields, title:'private'}}, 400);
    await named('project.summary', {...summary, project:'999'}, 409);
    await named('task.create', {...summary, fields:{...summary.fields, title:'unrelated'}},409);
    const snapshot = await member('state');
    const readCounts = () => named('project.summary', summary);
    const [firstCount,replayedCount] = await Promise.all([readCounts(),readCounts()]);
    assert.deepEqual(firstCount,replayedCount);
    assert.equal(firstCount.status,'succeeded');
    const visible = snapshot.shared.tasks.filter(t => !t.bin && t.p === 0);
    const done = visible.filter(t => t.s === 3).length;
    assert.equal(firstCount.result,'Open '+(visible.length-done)+' · Done '+done);
    assert.deepEqual((await named('history')).receipts,[firstCount]);
    await named('project.summary',{...summary,key:'later'},409);
    await named('attachment',{job:firstCount.id},403);
    await named('attachment.link',{job:firstCount.id},403);
    assert.equal((await member('state')).revision,snapshot.revision);
    await owner('revoke',{grantId:reader.grantId});
    await named('status',{job:firstCount.id},401);
  }
  assert.deepEqual(used, new Set(Object.keys(actions.paths)));
});

test('a registered local webhook rejects stale or unexpected input and deduplicates retries', async (t) => {
  const s = await start({ VERITAS_HARNESS_URL:'http://127.0.0.1:1' });
  t.after(() => s.close());
  const headers = { origin: s.url, 'content-type': 'application/json' };
  let cookie, actor;
  async function member(path, data, status = 200) {
    const res = await fetch(s.url + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...headers, ...(cookie ? { cookie, 'x-veritas-user': actor } : {}) },
      body: data ? JSON.stringify(data) : undefined,
    });
    const result = await res.json();
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    if (result.actor) actor = result.actor;
    assert.equal(res.status, status, result.error ?? path);
    return result;
  }
  await member('setup', credentials);
  const { workspace, revision, version } = await member('state');
  await member('workspace', {
    workspace,
    revision,
    version,
    action: 'initialize',
    mutation: crypto.randomUUID(),
    project: 'Launch',
  });
  const owner = (command, opts = {}, status) =>
    member('connections/owner', { workspace, version: 1, command, ...opts }, status);
  const policy = {
    caller: 'local example',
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

  const receiver = await owner('create', {
    policy: {...policy, action:'events.read', fields:['task']}, events:['task.created']
  });
  await owner('resume', {grantId:receiver.grantId});
  const source = { type: 'order.changed', map: { title: 'subject', revision: 'rev', executor:'agent' } };
  const { grantId, code } = await owner('create', { policy: { ...policy, source, executor:'My harness', fields:[...policy.fields,'executor'] } });
  await owner('resume', { grantId });
  async function caller(command, opts = {}, status = 200, credential = code) {
    const res = await fetch(s.url + '/api/connections/caller', {
      method: 'POST',
      headers: { ...headers, 'x-veritas-caller': credential },
      body: JSON.stringify({ workspace, version: 1, command, ...opts }),
    });
    const result = await res.json();
    assert.equal(res.status, status, result.error ?? command);
    assert.equal(res.headers.get('link'),
      status === 200 && ['submit', 'event'].includes(command) ? monitor : null);
    return result;
  }

  const workflow = crypto.randomUUID();
  const saved = await member('state');
  await member('save', {
    ...saved,
    mutation: crypto.randomUUID(),
    name: credentials.name,
    data: { ...saved.shared, ...saved.prefs, workflows: [{
      id: workflow, archived: false, editions: [{
        name: 'Review approved order', trigger: 'webhook', edition: 1,
        steps: [{ kind: 'result', label: 'Approved title', field: 'title' }],
      }],
    }] },
  });
  const caps = await caller('discover');
  z.fromJSONSchema(contract.Capabilities).parse(caps);
  assert.deepEqual(caps.source, source);
  const event = {
    id: 'new-order-1',
    type: source.type,
    at: Date.now(),
    fields: { agent:'My harness', subject: '<script>as text</script>', rev: String(caps.revision) },
  };
  await caller('submit', { request: {} }, 403);
  for (const [patch, status] of [
    [{ type: 'other' }, 400],
    [{ originalId: '' }, 400],
    [{ originalId: ['bad'] }, 400],
    [{ fields: { ...event.fields, agent:'Veritas' } }, 400],
    [{ at: Date.now() - 301000 }, 409],
    [{ fields: { ...event.fields, extra: 'private' } }, 400],
    [{ fields: { subject: 'z'.repeat(66000) } }, 413],
    [{ fields: { subject: 25 } }, 400],
  ])
    await caller('event', { event: { ...event, ...patch } }, status);
  assert.equal((await caller('history')).receipts.length, 0);
  const [first, second] = await Promise.all([
    caller('event', { event }),
    caller('event', { event }),
  ]);
  assert.equal(first.id, second.id);
  assert.equal((await member('state')).shared.tasks.length, 0);
  const inputs = {grantId, job:first.id};
  const run = {
    workspace, action: 'webhook', id: crypto.randomUUID(), workflow,
    edition: 1, due: Date.now(), task: 1, project: 0, webhook: inputs,
    event: { title: 'Ignored input from browser', units: 0, ready: false },
  };
  await owner('workflowInput',inputs,403);
  await member('workflow/runs', run, 403);
  const preview = await owner('preview', { grantId, job: first.id });
  assert.equal(preview.executor, event.fields.agent);
  assert.equal(preview.title, event.fields.subject);
  await owner('accept', {
    reason: 'Verified the request',
    grantId,
    job: first.id,
    revision: preview.revision,
  });
  assert.equal((await caller('event', { event })).status, 'succeeded');
  assert.deepEqual(await owner('workflowInput',inputs),{title:event.fields.subject,units:0,ready:false});
  await member('workflow/runs', { ...run, task: 2 }, 403);
  await member('workflow/runs', run);
  await member('workflow/runs', run);
  await member('workflow/runs', { ...run, id: crypto.randomUUID() }, 409);
  const workflowRuns = await member('workflow/runs', { workspace, action: 'list', workflow });
  assert.equal(workflowRuns.length, 1);
  assert.equal(workflowRuns[0].status, 'complete');
  assert.equal(workflowRuns[0].run.result, event.fields.subject);
  const {cursor,pairing} = await caller('discover', {}, 200, receiver.code);
  await owner('confirmSubscriber',{grantId:receiver.grantId,pairing});
  const notice = await caller('next', {cursor}, 200, receiver.code);
  const {id,receipt} = JSON.parse(notice.body);
  const rev = String((await caller('discover')).revision);
  const callerSchema = spec.paths['/api/connections/caller'].post.requestBody.content['application/json'].schema;
  const eventSchema = callerSchema.oneOf.find(entry => entry.properties?.command?.const === 'event').properties.event;
  const envelope = z.fromJSONSchema(eventSchema);
  envelope.parse(event);
  envelope.parse({ ...event, originalId: event.id });
  assert.equal(envelope.safeParse({ ...event, originalId: '' }).success, false);
  const relay = (id, originalId, status) =>
    caller('event', {event: {...event, id, originalId}}, status);
  assert.equal((await relay('delivery-2', event.id, 200)).id, first.id);
  for (const reflected of [id, receipt]) {
    await relay('delivery-3', reflected, 409);
    await relay(reflected, event.id, 409);
  }
  const loop = await caller('event', {event:{...event,id,fields:{...event.fields,rev}}}, 409);
  assert.match(loop.error,/Acknowledge/);
  await caller('event', {event:{...event,id:receipt,fields:{...event.fields,rev}}},409);
  assert.equal((await owner('requests',{grantId})).entries.length,1);
  assert.equal((await member('state')).shared.tasks.length, 1);
  await caller(
    'event',
    { event: { ...event, fields: { ...event.fields, subject: 'changed' } } },
    409
  );
  const watch = { workspace, action: 'arm', id: crypto.randomUUID(), workflow,
    edition: 1, due: Date.now(), project: 0, watchGrant: grantId,
    event: { title: 'Preview example', units: 0, ready: false } };
  const listRuns = () => member('workflow/runs', { workspace, action: 'list', workflow });
  await member('workflow/runs', { ...watch, watchGrant: receiver.grantId }, 409);
  await member('workflow/runs', { ...watch, task: 1 }, 403);
  const browser = await launch();
  t.after(() => browser.close());
  const [cookieName, cookieValue] = cookie.split(/=(.*)/s);
  async function armFromRequests(width, dark) {
    const previous = new Set((await listRuns()).map(row => row.id));
    const context = await browser.newContext({ viewport: { width, height: 820 }, colorScheme: dark ? 'dark' : 'light' });
    try {
      await context.addCookies([{ name: cookieName, value: cookieValue, url: s.url }]);
      const page = await context.newPage();
      page.setDefaultTimeout(7500);
      await page.goto(s.url);
      await page.waitForSelector('header');
      await page.evaluate(dark => {
        if (isDark(db) !== dark) action('theme');
        go('settings');
      }, dark);
      await page.getByRole('button', { name: 'Access', exact: true }).click();
      const connections = page.locator('vk-callers:not([data-inbox])');
      await connections.getByRole('button', { name: 'View connections', exact: true }).press('Enter');
      await connections.getByRole('button', { name: 'View requests', exact: true }).last().press('Enter');
      await connections.getByRole('button', { name: 'Watch for approved webhook', exact: true }).press('Enter');
      const release = Promise.withResolvers();
      await page.route('**/api/workflow/runs', async route => {
        if (route.request().postDataJSON()?.action === 'list') {
          await release.promise;
        }
        await route.continue();
      });
      const panel = page.locator('[data-schedules]');
      const arm = panel.getByRole('button', { name: 'Watch for approved webhook', exact: true });
      try {
        await page.getByRole('button', { name: 'Review approved order', exact: true }).press('Enter');
        await page.getByRole('button', { name: 'Preview workflow', exact: true }).press('Enter');
        await panel.locator('[data-arm]:disabled').waitFor();
        assert.equal(await panel.getAttribute('aria-busy'), 'true');
      } finally {
        release.resolve();
      }
      await panel.locator('[data-arm]:enabled').waitFor();
      await arm.focus();
      assert.ok(await arm.evaluate(el => el === document.activeElement));
      await page.keyboard.press('Enter');
      await page.getByText('Review approved order · Edition 1 · armed', { exact: true }).first().waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      // The first watch may already be visible while the next write is pending.
      let created = [];
      for (let attempt = 0; attempt < 50; attempt++) {
        created = (await listRuns()).filter(row => !previous.has(row.id));
        if (created.length) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.equal(created.length, 1);
      assert.equal(created[0].status, 'armed');
      return created[0].id;
    } finally { await context.close(); }
  }
  const watchId = await armFromRequests(1280, false);
  const duplicateWatchId = await armFromRequests(390, true);
  const followUp = { ...event, id: 'new-order-2', at: Date.now(),
    fields: { ...event.fields, subject: 'Follow-up order', rev } };
  const proposed = await caller('event', { event: followUp });
  assert.equal((await listRuns()).find(row => row.id === watchId).status, 'armed');
  const followUpPreview = await owner('preview', { grantId, job: proposed.id });
  await owner('accept', { reason: 'Verified the follow-up', grantId, job: proposed.id, revision: followUpPreview.revision });
  await s.restart();
  let runRows;
  for (let attempt = 0; attempt < 18; attempt++) {
    runRows = await listRuns();
    if (runRows.some(row => row.id === watchId && row.status === 'complete')) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  const triggered = runRows.find(row => row.id === watchId);
  assert.equal(triggered.status, 'complete');
  assert.deepEqual(triggered.webhook, { grantId, job: proposed.id });
  assert.equal(triggered.run.result, 'Follow-up order');
  assert.equal(runRows.find(row => row.id === duplicateWatchId).status, 'armed');
  await member('workflow/runs', { ...run, id: crypto.randomUUID(), task: triggered.task,
    due: Date.now(), webhook: triggered.webhook }, 409);
  await owner('revoke', { grantId });
  await owner('workflowInput',inputs,403);
  await caller('event', { event }, 401);
});

test('polling guide covers every subscriber event and the flow has no approval action', async () => {
  const { readFile } = await import('node:fs/promises');
  const { types } = await import('../public/subscriptions.js');
  const { commandFor, callerAction } = await import('../caller-actions.js');
  const guide = await readFile('../docs/v7/CONNECTION-CALLER.md', 'utf8');
  const section = guide.split('### Poll for events from a flow')[1].split(/^#{1,3} /m)[0];
  const documented = [...section.matchAll(/^\| `([a-z.]+)` \|/gm)].map(m => m[1]);
  assert.deepEqual(documented.sort(), Object.keys(types).sort());
  for (const id of ['accept','approve','vote','reject']) {
    assert.equal(callerAction(actions.basePath + '/' + id), null);
    assert.ok(!actions.paths['/' + id]);
  }
  const input = {workspace:'fixture',event:'one',attempt:1};
  assert.equal(commandFor('ack', input).command, 'ack');
  assert.throws(() => commandFor('ack', {...input, approve:true}));
  assert.throws(() => commandFor('decision', {workspace:'fixture', job:crypto.randomUUID(),approve:true}));
});

test('attachment links expire at the earlier of 60 seconds or grant expiry', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const identity = { expires: 92000 };
  const file = { name: 'rate.txt', bytes: 'VVNE' };
  const task = { id: 1, p: 0, sources: [file] };
  const board = { shared: { tasks: [task] } };
  const receipt = { id: crypto.randomUUID(), status: 'succeeded', result: 'VK-1@5' };
  const read = (cmd, selection) =>
    connectionFiles(identity, board, { project: '0' }, receipt, cmd, selection, null);
  read('shareFile', read('files').files[0].fingerprint);
  const issue = () => read('attachment.link');
  const get = link => read('attachment.download', link.url.split('/').at(-1));
  const first = issue();
  assert.equal(first.expires, 61000);
  t.mock.timers.tick(59999);
  assert.deepEqual(get(first), { attachment: file });
  t.mock.timers.tick(1);
  assert.throws(() => get(first), { status: 410 });
  const second = issue();
  assert.notEqual(second.url, first.url);
  assert.equal(second.expires, identity.expires);
  t.mock.timers.tick(31000);
  assert.throws(() => get(second), { status: 410 });
});
