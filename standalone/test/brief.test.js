import { previewPlan } from '../workspace-api.js';
import {
  applySelection,
  options,
  linkedDraft,
  undoSelection,
  undoPreview,
  editionChanges,
} from '../public/plan-apply.js';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced, credentials } from './support.js';
import { nextDraft, transition, preview, planSummary, fields } from '../public/brief-model.js';
const outcome = {
  label: 'Show total',
  proof: 'Read total',
  verifier: 'Ops',
  targets: [1, 2, 3],
  proposal: '',
  change: '',
};
test('identity, version history, authorized review and private dependencies', () => {
  const one = nextDraft([], {}, [outcome, { ...outcome, targets: [1] }], 0, 'w');
  const two = nextDraft(
    [one],
    {},
    [
      { ...one.outcomes[1], label: 'Another name' },
      { ...one.outcomes[0], proof: 'Different' },
      outcome,
    ],
    0,
    'w'
  );
  assert.equal(two.outcomes[0].id, one.outcomes[1].id);
  assert.equal(two.outcomes[0].checkId, one.outcomes[1].checkId);
  assert.notEqual(two.outcomes[1].checkId, one.outcomes[0].checkId);
  assert.notEqual(two.outcomes[2].id, one.outcomes[0].id);
  const tasks = [1, 2, 3].map((id) => ({ id, title: 'Task ' + id, reviewer: 1, owner: 0 }));
  const board = { tasks },
    t = tasks[0],
    before = { ...t, briefs: [one] };
  const valid = (a, b, actor = 0) =>
    transition(a, { ...a, briefs: b }, actor, 'w', false, true, board);
  assert.ok(valid(before, [one, two]));
  assert.ok(!valid(before, [{ ...one, actor: 1 }, two]));
  assert.ok(!valid(before, [one, { ...two, workspace: 'other' }]));
  const sub = { kind: 'submit', edition: 1, actor: 0, workspace: 'w' },
    accepted = { ...sub, kind: 'accept', actor: 1, reason: 'Checked' };
  assert.ok(valid(before, [one, sub]));
  const submitted = { ...t, briefs: [one, sub] };
  assert.ok(valid(submitted, [one, sub, accepted], 1));
  assert.ok(!valid(submitted, [one, sub, { ...accepted, kind: 'self' }], 1));
  assert.ok(!valid(submitted, [one, sub, { ...accepted, actor: 0 }]));
  assert.ok(!valid({ ...t, briefs: [one, sub, two] }, [one, sub, two, accepted], 1));
  assert.equal(preview(board, one).Reuse.length, 4);
  tasks[0].links = [{ kind: 'dependsOn', target: 2 }];
  tasks[1].links = [{ kind: 'dependsOn', target: 1 }];
  assert.match(preview(board, one)['Needs a decision'][0].reason, /Task 1 → Task 2 → Task 1/);
  tasks[1].bin = 'archive';
  tasks[1].desc='Private discussion';
  const summary=planSummary(board,one);
  assert.equal(summary.rows.length,4);
  assert.doesNotMatch(JSON.stringify(summary),/Task 2|Private discussion|target|links/);
  assert.equal(preview(board, one)['Needs a decision'][0].reason, 'A prerequisite is unavailable.');
  assert.ok(!valid(before, [one, two]));
});
for (const personal of [false, true])
  test('Plan and preview ' + (personal ? 'offline' : 'shared'), async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage();
    p.setDefaultTimeout(3500);
    p.on('pageerror', (e) => console.error(e.message));
    if (personal) {
      await p.goto(s.url + '/?personal');
      await p.waitForSelector('header');
    } else await signup(p, s.url);
    const button = (name) => p.getByRole('button', { name, exact: true }).first();
    const click = (name) => button(name).click();
    const fill = (key, value) => p.fill('.screen [name=' + key + ']', value);
    await p.click('header [data-a=new]');
    await fill('title', 'Launch');
    await p.click('.screen .primary');
    await synced(p);
    const data = () => p.evaluate(() => JSON.parse(JSON.stringify(task())));
    const before = await data();
    const taskIds = () => p.evaluate(() => db.tasks.map(t => t.id));
    const originalIds = await taskIds();
    if (personal) {
      await p.waitForFunction(() => !!navigator.serviceWorker.controller);
      await p.context().setOffline(true);
      await click('Planning guide');
      await click('Back to Plan');
    }
    await click('Prepare a brief');
    await fill('audience', 'New users');
    assert.equal(await button('Move up').count(), 0);
    assert.equal(await button('Remove').count(), 0);
    {
      await fill('label', 'First');
      await click('Add outcome');
      await p.locator('[name=label]').last().fill('Second');
      await click('Move up');
      await p.reload();
      await p.waitForSelector('[data-form=briefDraft]');
      assert.deepEqual(
        await p.locator('[name=label]').evaluateAll((els) => els.map((el) => el.value)),
        ['Second', 'First']
      );
      assert.equal(await p.inputValue('[name=audience]'), 'New users');
    }
    await button('Cancel').focus();
    await p.keyboard.press('Enter');
    assert.deepEqual(await data(), before);
    assert.equal(
      await p.evaluate(() => document.activeElement.innerText.trim()),
      'Prepare a brief'
    );
    await click('Prepare a brief');
    for (const [key, value] of Object.entries({
      audience: 'Buyers',
      promise: 'Show total',
      exclusions: 'No currency conversion',
      label: 'Launch',
      proof: 'See total',
      verifier: 'Sam',
    }))
      await fill(key, value);
    await click('Save edition');
    await synced(p);
    assert.deepEqual(await taskIds(), originalIds);
    const first = (await data()).briefs;
    assert.equal(first.length, 1);
    assert.equal(first[0].values.exclusions, 'No currency conversion');
    assert.equal(first[0].values.baseline, '');
    assert.equal(first[0].values.data, '');
    await click('Preview work');
    await p.getByText('Needs a decision', { exact: true }).waitFor();
    const saved = await data();
    await click('Close preview');
    assert.deepEqual(await data(), saved);
    await click('Edit brief');
    await p.locator('summary').filter({ hasText: 'Link or propose work' }).click();
    await p.locator('[data-outcome] input[type=checkbox]').last().check();
    await fill('label', 'Check total');
    await p.locator('summary').filter({hasText:'Open decisions'}).click();
    await fill('question','Who confirms the launch date?');
    await fill('answerer','Operations');
    const technical = {
      data: 'Finance owns invoices',
      load: '500 orders a day',
      dependencies: 'Billing service',
      compatibility: 'Read saved invoices',
      rollback: 'Restore the previous calculator',
    };
    await p.getByText('Technical details', { exact: true }).click();
    for (const [key, value] of Object.entries(technical)) await fill(key, value);
    await click('Save edition');
    await synced(p);
    const second = await data();
    assert.deepEqual(second.briefs[0], first[0]);
    const values = second.briefs[1].values;
    for (const [key, value] of Object.entries(technical)) assert.equal(values[key], value);
    assert.equal(values.answerer, 'Operations');
    assert.equal(values.baseline, '');
    assert.equal(second.briefs[0].outcomes[0].label, 'Launch');
    assert.equal(second.briefs[1].outcomes[0].id, second.briefs[0].outcomes[0].id);
    await click('Preview work');
    await p.getByText('Reuse', { exact: true }).waitFor();
    const row = p.locator('details').filter({ has: p.locator('summary').filter({hasText: 'Check total ·'}) }).last();
    await row.locator('summary').press('Enter');
    for (const label of ['Owner', 'Result', 'Dependency', 'Proof', 'Recovery'])
      assert.ok(await row.getByText(label, {exact:true}).isVisible(), label);
    await row.getByText(technical.rollback, {exact:false}).last().waitFor();
    await p.getByRole('heading',{name:'Open decision',exact:true}).waitFor();
    await p.getByText('Who confirms the launch date?',{exact:true}).waitFor();
    await p.setViewportSize({ width: 390, height: 810 });
    for (const colorScheme of ['light', 'dark']) {
      await p.emulateMedia({ colorScheme });
      const order = p
        .locator('details')
        .filter({ has: p.getByText('Work order', { exact: true }) });
      await order.getByText('Launch', { exact: true }).waitFor();
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await order.locator('summary').focus();
      await p.keyboard.press('Enter');
      assert.equal(await order.evaluate((el) => el.open), false);
      await p.keyboard.press('Enter');
    }
    await click('Submit brief');
    await synced(p);
    if (personal) {
      await fill('reason', 'Verified locally');
      await click('Record personal self-check');
      await synced(p);
      assert.equal((await data()).briefs.at(-1).kind, 'self');
    } else assert.equal(await button('Accept edition').count(), 0);
    if (personal) {
      await click('Apply selected work');
      await p.getByText('Select each change once.').waitFor();
      await p.locator('[data-plan-row]').check();
      await click('Apply selected work');
      await synced(p);
      const snapshot = await data();
      assert.equal(snapshot.planReceipts[0].rows.length, 1);
      await p.reload();
      await p.waitForSelector('header');
      assert.deepEqual((await data()).planReceipts, snapshot.planReceipts);
      assert.deepEqual((await data()).briefs, snapshot.briefs);
      await click('Preview work');
      assert.equal(await p.locator('[data-plan-row]').count(), 0);
      await p.getByText('Applied work · Edition 2', { exact: true }).click();
      await p.getByText('Preview undo', { exact: true }).click();
      await click('Undo selected work');
      await synced(p);
      assert.equal((await data()).planUndos.length, 1);
      await click('Preview work');
      assert.equal(await p.locator('[data-plan-row]').count(), 1);
      await click('Close preview');
      await click('Edit brief');
      await fill('audience', 'Customers <Europe>');
      await click('Save edition');
      await synced(p);
      await click('Preview work');
      await p.getByText('Changes since the last decision', { exact: true }).press('Enter');
      await p.getByText('Earlier Buyers', { exact: true }).waitFor();
      await p.getByText('Now Customers <Europe>', { exact: true }).waitFor();
    }
    await click('Close preview');
    await p.setViewportSize({ width: 390, height: 810 });
    if (personal) await p.context().setOffline(true);
    await button('Planning guide').focus();
    await p.keyboard.press('Enter');
    await p.getByText('Fix a gap', { exact: true }).waitFor();
    if (personal) {
      const audit = await p.evaluate(async () => {
        const before = await api('state');
        const write = async (state, explicit = false) => {
          const data = structuredClone(state.shared);
          for (const t of data.tasks) {
            delete t.briefs;
            delete t.planReceipts;
            delete t.planUndos;
            if (explicit) t.briefs = [];
          }
          data.tasks[0].desc = 'Edited in an older client';
          return api('save', {
            data,
            name: state.accounts[0].name,
            revision: state.revision,
            mutation: crypto.randomUUID(),
          });
        };
        const history = (state) =>
          JSON.stringify(state.shared.tasks.map((t) => [t.briefs, t.planReceipts, t.planUndos]));
        const expected = history(before);
        let rejected = false;
        try {
          await write(before, true);
        } catch {
          rejected = true;
        }
        const after = await api('state');
        await write(after);
        const first = await api('state');
        await write(first);
        const second = await api('state');
        return [
          rejected,
          before.revision === after.revision,
          ...[first, second].map((x) => history(x) === expected),
          second.shared.tasks[0].desc,
        ];
      });
      assert.deepEqual(audit, [true, true, true, true, 'Edited in an older client']);
    }
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
function client(server) {
  let cookie = '',
    actor = '';
  return async (action, data, status = 200, origin = server.url) => {
    const response = await fetch(server.url + '/api/' + action, {
      method: data ? 'POST' : 'GET',
      headers: {
        origin,
        cookie,
        'x-veritas-user': actor,
        'content-type': 'application/json',
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    const result = await response.json();
    if (result.actor) actor = result.actor;
    if (Array.isArray(status)) {
      assert.ok(status.includes(response.status), action + ' ' + response.status);
      return response.status;
    }
    assert.equal(response.status, status, action + ' ' + (result.error ?? ''));
    if (response.headers.get('set-cookie'))
      cookie = response.headers.get('set-cookie').split(';')[0];
    return result;
  };
}
test('shared server preserves winning revision, rejects stale edits and binds reviewer to edition', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const owner = client(s),
    peer = client(s);
  await owner('setup', credentials);
  const { code } = await owner('invite', { label: 'Eli' });
  await peer('join', { ...credentials, code, username: 'eli', name: 'Eli Park' });
  const reader = client(s);
  const invite = await owner('invite', { label: 'Viewer' });
  const { actor } = await reader('join', {
    ...credentials,
    code: invite.code,
    username: 'observer',
    name: 'Viewer',
  });
  await owner('role', { id: actor, role: 'viewer' });
  const state = await owner('state');
  const data = {
    ...state.prefs,
    projects: ['Launch'],
    types: ['Content'],
    messages: [],
    templates: [],
    tasks: [
      {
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
        checks: [],
        events: [],
      },
    ],
  };
  await owner('save', { ...state, data, name: credentials.name });
  const first = await owner('state'),
    second = await peer('state');
  const values = Object.fromEntries(Object.keys(fields).map((k) => [k, '']));
  values.question='Who confirms the date?';
  values.answerer='Operations';
  const draft = nextDraft(
    [],
    values,
    [
      { ...outcome, targets: [1], change: 'Verify totals' },
      { ...outcome, targets: [], proposal: 'Review pricing' },
      { ...outcome, targets: [], proposal: 'Check discount' },
    ],
    0,
    first.workspace
  );
  async function append(api, base, row, status = 200) {
    const body = structuredClone({ ...base.shared, ...base.prefs });
    (body.tasks[0].briefs ??= []).push(row);
    return api(
      'save',
      { ...base, data: body, name: api === owner ? credentials.name : 'Eli Park' },
      status
    );
  }
  const unavailable = structuredClone(draft);
  unavailable.outcomes[0].targets = [987654];
  const rejected = await append(owner, first, unavailable, 409);
  assert.doesNotMatch(JSON.stringify(rejected), /987654/);
  assert.equal((await owner('state')).revision, first.revision);
  await append(owner, first, draft);
  await append(peer, second, { ...draft, actor: 1 }, 409);
  const sub = { kind: 'submit', actor: 0, workspace: first.workspace, edition: 1 };
  await append(owner, await owner('state'), sub);
  await append(owner, await owner('state'), { ...sub, kind: 'accept', reason: 'Self' }, 409);
  await append(peer, await peer('state'), {
    ...sub,
    actor: 1,
    kind: 'accept',
    reason: 'Verified total',
    correction: 'Use the customer draft, not the pricing notes.',
  });
  const after = (await owner('state')).shared.tasks[0];
  assert.equal(after.s, 0);
  assert.equal(after.briefs.at(-1).reason, 'Verified total');
  assert.match(after.briefs.at(-1).correction, /customer draft/);
  assert.equal(after.briefs[0].actor, 0);
  const latest = await owner('state');
  const choices = options(latest.shared, after);
  const selection = {
    source: 1,
    edition: 1,
    id: crypto.randomUUID(),
    selected: [choices[0].key, choices[2].key],
  };
  const apply = (req, actor = 0) =>
    applySelection(latest.shared, req, actor, latest.workspace, false);
  assert.throws(() => apply(selection, 1), /owner/);
  assert.throws(() => apply({ ...selection, edition: 2 }), /current edition/);
  assert.throws(
    () => apply({ ...selection, selected: [choices[0].key, 'missing'] }),
    /fresh preview/
  );
  const previewBody = { workspace: latest.workspace, action: 'preview-plan', task: 1 };
  const plan = await owner('workspace', previewBody);
  assert.equal(plan.edition, 1);
  assert.equal(plan.summary.baseline,null);
  assert.deepEqual(plan.summary.openDecision,{question:values.question,answerer:values.answerer});
  assert.equal(plan.summary.rows.length,3);
  assert.equal(plan.summary.stages[0].length,3);
  assert.equal(plan.canApply,true);
  for (const role of ['viewer', 'removed']) {
    const changed = structuredClone(latest);
    changed.accounts[1].role = role;
    const stale = previewPlan(previewBody, changed, assert.ok, new Set());
    assert.equal(stale.canApply, false);
    assert.match(stale.reason, /review access/);
    assert.throws(() => applySelection({...changed.shared, accounts: changed.accounts},
      selection, 0, changed.workspace, false), /review access/);
  }
  assert.equal((await peer('workspace',previewBody)).canApply,false);
  assert.deepEqual(plan.choices, JSON.parse(JSON.stringify(choices)));
  const applyBody = {
    workspace: plan.workspace,
    action: 'apply-plan',
    task: 1,
    mutation: selection.id,
    edition: 1,
    revision: plan.revision,
    version: plan.version,
    selected: selection.selected,
  };
  const readerPlan = await reader('workspace', previewBody);
  assert.deepEqual(readerPlan.progress, plan.progress);
  assert.equal(readerPlan.canApply,false);
  assert.match(readerPlan.reason,/Editing access/);
  await reader(
    'workspace',
    { ...applyBody, version: readerPlan.version, mutation: crypto.randomUUID() },
    403
  );
  await owner('workspace', { ...applyBody, edition: 2 }, 409);
  const applied = apply(selection);
  assert.equal(latest.shared.tasks.length, 1);
  const save = {
    ...latest,
    mutation: crypto.randomUUID(),
    name: credentials.name,
    data: { ...latest.shared, ...latest.prefs, tasks: applied.tasks },
  };
  const forged = structuredClone(save);
  forged.data.tasks[0].title = 'Changed after review';
  await owner('save', forged, 409);
  const otherEditor = client(s);
  await otherEditor('login', credentials);
  const other = { ...save, mutation: crypto.randomUUID() };
  const statuses = await Promise.all([
    owner('save', save, [200, 409]),
    otherEditor('save', other, [200, 409]),
  ]);
  assert.deepEqual(statuses.slice().sort(), [200, 409]);
  const winning = statuses[0] === 200 ? save : other;
  const result = await owner('save', winning);
  await s.restart();
  assert.deepEqual(await owner('save', winning), result);
  const board = (await owner('state')).shared;
  assert.equal(board.tasks.length, 2);
  assert.deepEqual(board.tasks[1].briefs, after.briefs);
  assert.deepEqual(board.tasks[1].planReceipts, [applied.receipt]);
  const linked = linkedDraft(board.tasks[1]).outcomes;
  assert.deepEqual(linked[1].targets, [2]);
  assert.equal(linked[1].proposal, '');
  assert.equal(linked[2].proposal, 'Check discount');
  assert.equal(options(board, board.tasks[1]).length, 1);
  assert.deepEqual(board.tasks[1].checks, [['Verify totals', false]]);
  assert.deepEqual(
    applySelection(board, selection, 0, latest.workspace, false).receipt,
    applied.receipt
  );
  const undo = undoSelection(board, 1, selection.id, 0, latest.workspace);
  const currentState = await owner('state');
  const rollback = {
    ...previewBody,
    action: 'undo-plan',
    mutation: crypto.randomUUID(),
    receipt: selection.id,
    revision: currentState.revision,
    version: currentState.version,
  };
  const cli = (args, input='')=>{
    const native=process.env.VERITAS_TEST_CLI;
    const result=spawnSync(native || process.execPath,native ? args : ['vk.js',...args],{encoding:'utf8',timeout:5000,
      env:{PATH:process.env.PATH,PORT:new URL(s.url).port,VERITAS_LINK_SESSION:join(s.dir,'planning-cli')},
      input:typeof input==='string'?input:JSON.stringify(input)});
    assert.equal(result.status,0,result.stderr);
    return result.stdout?JSON.parse(result.stdout):null;
  };
  cli(['login',credentials.username],credentials.password);
  const cliPlan=cli(['preview-plan','1']);
  assert.deepEqual(cliPlan,await owner('workspace',previewBody));
  assert.equal(cliPlan.applied[0].canUndo,true);
  assert.equal((await reader('workspace',previewBody)).applied[0].canUndo,false);
  const rolledBack = cli(['undo-plan'],rollback);
  assert.deepEqual(await owner('workspace', rollback), rolledBack);
  const archivedAt = (await owner('state')).shared.tasks[0].archivedAt;
  assert.ok(Number.isSafeInteger(archivedAt));
  assert.deepEqual((await owner('state')).shared.tasks, [{ ...undo.tasks[0], archivedAt }, ...undo.tasks.slice(1)]);
  const restored = (await owner('state')).shared;
  assert.equal(restored.tasks[0].bin, 'archive');
  assert.deepEqual(restored.tasks[1].checks, [['Verify totals', false]]);
  assert.deepEqual(
    undoSelection(restored, 1, selection.id, 0, latest.workspace).tasks,
    restored.tasks
  );
  const remaining = options(restored, restored.tasks[1]);
  const newRequest = { ...selection, id: crypto.randomUUID(), selected: [remaining[0].key] };
  const next = applySelection(restored, newRequest, 0, latest.workspace, false);
  const submit = async (tasks, status) => {
    const state = await owner('state');
    return owner(
      'save',
      {
        ...state,
        name: credentials.name,
        mutation: crypto.randomUUID(),
        data: { ...state.shared, ...state.prefs, tasks },
      },
      status
    );
  };
  const currentPlan = await owner('workspace', previewBody);
  const secondApply = {
    ...applyBody,
    mutation: newRequest.id,
    selected: newRequest.selected,
    version: currentPlan.version,
    revision: currentPlan.revision,
  };
  const response = cli(['apply-plan'],secondApply);
  assert.deepEqual(await owner('workspace', secondApply), response);
  assert.deepEqual((await owner('state')).shared.tasks, next.tasks);
  await owner('workspace', { ...secondApply, mutation: crypto.randomUUID() }, 409);
  const legacy = next.tasks.map(({ briefs, planReceipts, planUndos, ...task }) => task);
  legacy[0].desc = 'Older writer';
  for (let pass = 0; pass < 2; pass++) {
    await submit(legacy, 200);
    const check = (await owner('state')).shared.tasks;
    assert.equal(check[0].desc, legacy[0].desc);
    for (const k of ['briefs', 'planReceipts', 'planUndos'])
      assert.deepEqual(check[1][k], next.tasks[1][k]);
  }
  legacy[0].desc = next.tasks[0].desc;
  await submit(legacy, 200);
  const beforeUndo = (await owner('state')).shared;
  const pendingUndo = undoSelection(beforeUndo, 1, newRequest.id, 0, latest.workspace);
  await peer('room', {
    workspace: latest.workspace,
    project: 0,
    task: next.receipt.rows[0].task,
    body: 'Please keep this task',
    action: 'send',
    request: crypto.randomUUID(),
  });
  const currentUndo = await owner('workspace', previewBody);
  assert.equal(currentUndo.applied.at(-1).id, newRequest.id);
  assert.equal(currentUndo.applied.at(-1).canUndo,false);
  assert.match(currentUndo.applied.at(-1).reason,/discussion/);
  const browser=await launch();
  t.after(()=>browser.close());
  for(const dark of [false,true]){
    const page=await browser.newPage({viewport:{width:dark?390:1180,height:820}});
    page.setDefaultTimeout(4000);
    await page.goto(s.url);
    await page.fill('[name=username]',credentials.username);
    await page.fill('[name=password]',credentials.password);
    await page.click('.gate .primary');
    await page.waitForSelector('header');
    await page.evaluate(d=>{
      if(isDark(db)!==d)action('theme');
      openTask(1);
    },dark);
    await page.getByRole('button',{name:'Preview work',exact:true}).click();
    await page.getByText('Applied work · Edition 1',{exact:true}).press('Enter');
    await page.getByText('Preview undo',{exact:true}).press('Enter');
    await page.getByText(/A task has a shared discussion/).waitFor();
    assert.ok(await page.getByRole('button',{name:'Undo selected work'}).isDisabled());
    await page.close();
  }
  await owner(
    'workspace',
    {
      ...previewBody,
      action: 'undo-plan',
      mutation: crypto.randomUUID(),
      receipt: newRequest.id,
      version: currentUndo.version,
      revision: currentUndo.revision,
    },
    409
  );
  await submit(pendingUndo.tasks, 409);
  assert.deepEqual((await owner('state')).shared.tasks, beforeUndo.tasks);
});

test('work order includes shared prerequisites once and omits blocked paths', () => {
  const tasks = [1, 2, 3, 4, 5].map((id) => ({ id, title: 'Task ' + id }));
  const needs = (...ids) => ids.map((target) => ({ kind: 'dependsOn', target }));
  tasks[0].links = needs(2, 3);
  tasks[1].links = needs(4);
  tasks[2].links = needs(4, 5);
  const order = () => {
    const stages = [];
    preview({ tasks }, { outcomes: [{ ...outcome, targets: [1, 1] }] }, stages);
    return stages.map((group) => group.map((t) => t.id).sort());
  };
  assert.deepEqual(order(), [[4, 5], [2, 3], [1]]);
  tasks[3].s = 3;
  assert.deepEqual(order(), [[2, 5], [3], [1]]);
  tasks[4].bin = 'archive';
  assert.deepEqual(order(), []);
  tasks[4].bin = '';
  tasks[4].links = needs(1);
  assert.deepEqual(order(), []);
});

test('undo keeps edited and shared tasks, and a new market leaves prior evidence intact', () => {
  const first = nextDraft(
    [],
    {},
    ['US', 'Canada', 'UK'].map((label) => ({
      ...outcome,
      label,
      targets: [],
      proposal: 'Check ' + label,
    })),
    0,
    'w'
  );
  const source = {
    id: 1,
    title: 'Launch',
    owner: 0,
    p: 0,
    type: 0,
    bin: '',
    briefs: [first, { kind: 'self', actor: 0, edition: 1, workspace: 'w' }],
  };
  const board = { tasks: [source] };
  const selected = options(board, source).map((o) => o.key);
  const { tasks, receipt } = applySelection(
    board,
    { source: 1, edition: 1, id: crypto.randomUUID(), selected },
    0,
    'w',
    true
  );
  const updated = tasks.at(-1);
  // New work on a personal board belongs to its owner. Undo also knows earlier unassigned work.
  assert.deepEqual(tasks.map((t) => t.owner), [0, 0, 0, 0]);
  const earlier = tasks.map((t) => (t.id === 1 ? t : { ...t, owner: -1 }));
  assert.deepEqual(
    undoPreview({ tasks: earlier }, updated, receipt).map((r) => r.action),
    ['Archive', 'Archive', 'Archive']
  );
  tasks[0].desc = 'Edited';
  tasks[0].links = [{ kind: 'related', target: tasks[1].id, v: 1 }];
  assert.deepEqual(
    undoPreview({ tasks }, updated, receipt).map((r) => r.action),
    ['Archive', 'Keep', 'Keep']
  );
  const after = undoSelection({ tasks }, 1, receipt.id, 0, 'w');
  assert.equal(after.tasks[0].desc, 'Edited');
  assert.equal(after.tasks[1].bin, '');
  assert.equal(after.tasks[2].bin, 'archive');
  const previous = structuredClone(updated.briefs);
  updated.briefs.push(
    nextDraft(
      updated.briefs,
      {},
      [...linkedDraft(updated).outcomes, { ...outcome, label: 'France', targets: [] }],
      0,
      'w'
    )
  );
  assert.deepEqual(editionChanges(updated), [{ label: 'France', state: 'Added' }]);
  assert.deepEqual(updated.briefs.slice(0, 2), previous);
});
test('private meeting intake leaves existing proposals intact and never assigns work',async t=>{
 const s=await start(),b=await launch();
 t.after(async()=>{await b.close();await s.close()});
 for(const dark of [false,true]){
 const p=await b.newPage({viewport:{width:dark?390:1180,height:820}});
 p.setDefaultTimeout(3500);
 await p.goto(s.url+'/?personal');
 await p.waitForSelector('header');
 await p.evaluate(d=>{if(isDark(db)!==d)action('theme')},dark);
 await p.click('header [data-a=new]');
 await p.fill('.screen [name=title]','Launch');
 await p.click('.screen .primary');await synced(p);
 const press=name=>p.getByRole('button',{name,exact:true}).first().click();
 await press('Prepare a brief');
 const expand=()=>p.getByText('Review meeting notes',{exact:true}).click();
 await expand();
 const permit=p.getByLabel(/I can use these notes/);
 await permit.click();assert.equal(await permit.isChecked(),false);
 await p.fill('.screen [name=audience]','Project team');
 await p.getByLabel('Meeting name and date').fill('Launch 2026-05-01');
 const load=async title=>{
 await permit.check();
 await p.getByLabel('Private notes').fill('Sam: Decision: Private pricing\n[10:15] Pat: Task: '+title+'\nUnknown line');
 await press('Review statements');
 };
 await load('Check dates');
 await p.getByText('Confirm the speaker and type.').waitFor();
 await p.getByLabel('Speaker').nth(1).fill('Lee');
 await p.getByRole('textbox',{name:'Proposed owner'}).fill('Kim');
 await p.locator('[data-work]:visible input[type=date]').fill('2026-05-04');
 await p.getByRole('checkbox',{name:'Include in brief'}).check();
 const preview=p.locator('[data-rows] section').filter({hasText:'What the board will see'});
 assert.match(await preview.innerText(),/Check dates/);
 assert.doesNotMatch(await preview.innerText(),/Private pricing/);
 await p.getByText('Preview customer recap').click();
 const copy=p.getByLabel('Customer text');
 assert.equal(await copy.inputValue(),'');
 await p.locator('[data-choices] input').check();
 assert.equal(await copy.inputValue(),'Check dates — Kim · 2026-05-04');
 await press('Add selected proposals');
 assert.equal(await p.locator('[name=proposal]').inputValue(),'Check dates');
 assert.match(await p.locator('[name=label]').inputValue(),/10:15.*Lee.*Kim.*2026-05-04/);
 await expand();
 await load('Check launch dates');
 await p.getByText(/This statement changed/).waitFor();
 assert.equal(await p.getByRole('checkbox',{name:'Include in brief'}).isDisabled(),true);
 await p.getByLabel('Private notes').fill('Lee: Task: Check   dates');
 await press('Review statements');
 await p.getByText(/Already included at another position/).waitFor();
 const include=p.getByRole('checkbox',{name:'Include in brief'});
 assert.ok(await include.isDisabled());
 await p.getByLabel('Private notes').fill('Lee: Task: Check launch dates');
 await press('Review statements');
 await p.getByText('Check earlier outcomes').waitFor();
 assert.ok(await include.isDisabled());
 await p.getByLabel(/I checked the earlier outcomes/).check();
 await include.check();
 await p.getByLabel('Statement',{exact:true}).fill('Change launch dates');
 assert.ok(await include.isDisabled());
 assert.ok(await preview.isHidden());
 await press('Clear private notes');
 assert.equal(await p.locator('[data-notes] textarea').inputValue(),'');
 assert.equal(await p.locator('[data-outcome]').count(),1);
 assert.equal(await p.evaluate(()=>task().briefs?.length||0),0);
 assert.ok(await p.evaluate(()=>!JSON.stringify(localStorage).includes('Private pricing')&&document.documentElement.scrollWidth<=innerWidth));
 await p.close();
 }
});

test('work order respects paused procedures, manual blockers and backlog prerequisites', () => {
  const draft=nextDraft([],{},[{...outcome,targets:[1]}],0,'w');
  const source={id:3,briefs:[draft]};
  const dependency={id:2,title:'Set price',s:1};
  const board={tasks:[source,{id:1,title:'Ship',links:[{kind:'dependsOn',target:2}]},dependency]};
  for(const [change,reason] of [
    [{block:'Sensitive details'}, /Resolve the blocker/],
    [{bin:'backlog'},/out of the backlog/],
    [{procedure:{},events:[[0,'','','step-failed']]}, /Retry the failed step/],
    [{procedure:{},events:[[0,'','','work-cancelled']]}, /Resume work/],
  ]) {
    board.tasks[2]={...dependency,...change};
    const plan=planSummary(board,draft);
    assert.deepEqual(plan.stages,[]);
    assert.match(plan.rows[0].reason,reason);
    assert.doesNotMatch(JSON.stringify(plan), /Sensitive details/);
    assert.deepEqual(options(board,source),[]);
  }
  board.tasks[2]={...dependency,s:3,links:[{kind:'dependsOn',target:99}]};
  assert.equal(planSummary(board,draft).rows[0].reason,'Can start now');
  assert.equal(options(board,source).length,1);
});

test('all brief fields compare against the last accepted edition across intervening drafts', () => {
  const values = text => Object.fromEntries(Object.keys(fields).map(key => [key,text]));
  const briefs = [nextDraft([], values('Original'), [], 0, 'w')];
  assert.deepEqual(editionChanges({briefs}), []);
  briefs.push({kind:'accept',edition:1});
  briefs.push(nextDraft(briefs, values('Intermediate'), [], 0, 'w'));
  briefs.push(nextDraft(briefs, values('Current'), [], 0, 'w'));
  assert.deepEqual(editionChanges({briefs}), Object.values(fields).map(label =>
    ({label,state:'Changed',from:'Original',to:'Current'})));
  briefs.push(nextDraft(briefs, {}, [], 0, 'w'));
  assert.ok(editionChanges({briefs}).every(row=>row.state==='Removed'));
  briefs.push({kind:'self',edition:4});
  briefs.push(nextDraft(briefs, {cost:'Free'}, [], 0, 'w'));
  assert.deepEqual(editionChanges({briefs}),[{label:'Cost',state:'Added',from:'',to:'Free'}]);
});

test('meeting commitments need a named speaker and an exact calendar date',async()=>{
 const {statements}=await import('../public/transcript.js');
 const [task,question,...unclear]=statements([
  '[10:20] Lee: I will send the quote by 12 May 2027.',
  'Jo: Suggestion: I will offer a workshop by 2027-05-15',
  'Lee: I will send the quote by Friday',
  'Lee or Pat: I will publish by 2027-05-12',
  'Jo: Promise: I will publish by 2027-02-29'
 ].join('\n'));
 assert.deepEqual(task,{speaker:'Lee',position:'10:20',kind:'Task',text:'send the quote',owner:'Lee',date:'2027-05-12'});
 assert.equal(question.kind,'Question');
 assert.deepEqual(unclear.map(x=>x.kind),['Unclear','Unclear','Unclear']);
});
