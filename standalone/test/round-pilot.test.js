// Scripted local outcomes. No claim about what someone could discover without help.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { start, credentials, launch, synced } from './support.js';
import { client } from './round-client.js';
import { backupWorkspace, restoreWorkspace } from '../store.js';
import { reviewRounds } from '../review-rounds.js';
import { recipientCopy, snapshot } from '../public/deliveries.js';
import cases from '../../docs/v7/planning/cases.json' with { type: 'json' };
const targets = {
  T1: [
    'Rate card 4',
    'New US customers pay $30 monthly or $300 annually per workspace. Save $' +
      (12 * 30 - 300) +
      ' per year.',
  ],
  T2: ['Consider the rota, Bay and Cove.'],
  T3: [
    'Order 417 has not arrived.',
    'We received your report about order 417. A replacement request is pending. We have no shipment confirmation yet.',
  ],
  T4: ['Jo Park will confirm the date on Friday. A second invitation is undecided.'],
  T5: ['Change 17', 'Change 18 · Chrome and WebKit pass.'],
};
for (const c of cases.slice(0, 5))
  test(c.id + ' ' + c.title + ' keeps the decision after restart and recovery', async (t) => {
    const s = await start();
    t.after(() => s.close());
    const owner = client(s),
      reviewer = client(s),
      peer = client(s),
      staff = [peer];
    const choice = c.id === 'T2';
    await owner('setup', credentials);
    if (choice) staff.push(client(s), client(s));
    for (const [i, user] of [reviewer, ...staff].entries()) {
      const username = 'person' + i;
      const { code } = await owner('invite', { label: username });
      await user('join', { ...credentials, code, username, name: username });
    }
    const state = await owner('state');
    const [output, changed] = targets[c.id];
    const task = {
      id: 1,
      p: 0,
      s: 1,
      owner: 0,
      reviewer: 1,
      type: 0,
      date: '',
      minutes: 0,
      bin: '',
      title: c.title,
      desc: c.records.join('\n'),
      output,
      events: [],
      checks: [[c.goal, true]],
    };
    await owner('save', {
      ...state,
      data: {
        ...state.prefs,
        projects: ['Trial'],
        types: ['Content'],
        messages: [],
        templates: [],
        tasks: [task],
      },
      name: credentials.name,
    });
    const call = (u, command, body = {}, code = 200) =>
      u('reviews', { workspace: state.workspace, apiVersion: 1, task: 1, command, ...body }, code);
    const starting = {
      recommendation: 'Try Bay for five shifts',
      alternative: 'Keep rota',
      evidence: 'Cove has one source and no verified export.',
      reconsider: 'A failed export or restore',
    };
    const open = async (previous) => {
      const { revision, accounts } = await reviewer('state');
      return call(reviewer, 'open', {
        mode: choice ? 'choice' : 'result',
        previous,
        revision,
        deadline: Date.now() + 60000,
        question: c.goal,
        seats: accounts.slice(choice ? 2 : 1).map((a) => a.id),
        starting,
      });
    };
    let { id } = await open(null);
    const initial = id;
    if (changed) {
      await call(peer, 'draft', {
        id,
        version: 0,
        text: 'Keep the last sentence after reconnect.',
      });
      const current = await owner('state');
      const data = { ...current.shared, ...current.prefs };
      const prior = data.tasks[0];
      prior.versions = [prior.output];
      prior.output = changed;
      prior.desc += '\n' + c.trigger;
      await owner('save', { ...current, data, name: credentials.name });
      await call(reviewer, 'approve', { id, reason: 'Old edition' }, 409);
      await s.restart();
      assert.match((await call(peer, 'read')).draft.text, /last sentence/);
      assert.equal((await call(reviewer, 'read')).draft, undefined);
      id = (await open(id)).id;
    }
    if (choice) {
      for (const [i, u] of staff.entries()) {
        const body =
          i === 2
            ? { ...starting, recommendation: 'Stay on the rota', evidence: c.trigger }
            : starting;
        await call(u, 'submit', { id, body });
        if (i === 0) assert.deepEqual((await call(reviewer, 'read')).replies, {});
      }
      assert.ok(
        JSON.stringify((await call(reviewer, 'read')).replies).includes('Stay on the rota')
      );
      await call(reviewer, 'choose', {
        id,
        reason: 'Keep the rota. Bay offers weekend cover but dropped time zones. Lee must verify all five shifts after export and restore. Cove still needs a complete export test.',
      });
    } else {
      const body = [
        {
          check: 'task-0',
          finding: 'supported',
          observation: changed || output,
          location: c.title,
          evidence: c.trigger,
        },
      ];
      for (const user of [peer, reviewer]) await call(user, 'submit', { id, body });
      await call(reviewer, 'approve', {
        id,
        reason:
          c.id === 'T3'
            ? 'R9 queued. Reconcile 12 versus 10 separately.'
            : 'Reviewed current result',
      });
    }
    await s.restart();
    const round = await call(reviewer, 'read');
    assert.equal(round.decision.action, choice ? 'choose' : 'approve');
    const board = await owner('state');
    assert.equal(board.shared.tasks.length, 1);
    assert.equal(board.shared.deliveries?.length ?? 0, 0);
    const copy = recipientCopy({
      target: 'Customer',
      channel: 'Manual',
      items: [snapshot(board.shared.tasks[0])],
    });
    assert.doesNotMatch(JSON.stringify(copy), /18,400|discount|last sentence|\$90|per seat/);
    if (c.id === 'T1') {
      assert.equal(copy.editions[0].text,
        'New US customers pay $30 monthly or $300 annually per workspace. Save $60 per year.');
      assert.equal(copy.editions.length, 1);
    }
    if (c.id === 'T2') {
      assert.match(round.decision.reason, /Lee must verify all five shifts/);
      assert.match(round.decision.reason, /dropped time zones/);
    }
    if (c.id === 'T3') {
      assert.match(copy.editions[0].text, /replacement request is pending/);
      assert.doesNotMatch(JSON.stringify(copy), /P82|R9|17:05|dispatch|ledger|12 replacements/);
      const timeline = board.shared.tasks[0].desc;
      for (const record of [...c.records, c.trigger]) assert.ok(timeline.includes(record));
    }
    if (changed) assert.equal((await call(reviewer, 'read', { id: initial })).closed, 'changed');
    const backup = join(s.dir, 'backup.json'),
      dest = join(s.dir, 'recovery');
    backupWorkspace(s.dir, backup);
    restoreWorkspace(backup, dest);
    const restored = reviewRounds(dest, state.workspace);
    try {
      const after = restored.handle(board, board.accounts[1].id, { command: 'read', task: 1 });
      assert.deepEqual(after.decision, round.decision);
      assert.deepEqual(after.replies, round.replies);
    } finally {
      restored.close();
    }
  });
test('T6 correct one title offline without starting a review or opening a brief', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const b = await launch();
  t.after(() => b.close());
  const page = await b.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(s.url + '/?personal');
  await page.waitForSelector('header');
  await synced(page);
  await page.keyboard.press('n');
  await page.fill('.screen [name=title]', cases[5].title);
  await page.click('.screen .primary');
  await synced(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await page.waitForSelector('button[title="Edit title"]');
  await page.context().setOffline(true);
  const startAt = performance.now();
  const title = cases[5].title.replace('shiping', 'shipping');
  await page.locator('button[title="Edit title"]').press('Enter');
  const input = page.getByRole('textbox',{name:'Task title',exact:true});
  await input.fill(title);
  await input.press('Enter');
  await synced(page);
  t.diagnostic(
    'Three scripted actions, ' + Math.round(performance.now() - startAt) + ' ms before reload.'
  );
  await page.reload();
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  assert.equal(await page.locator('vk-rounds:visible,.screen:visible').count(), 0);
  assert.equal(await page.evaluate(() => task().briefs?.length ?? 0), 0);
});
