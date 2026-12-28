import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch } from './support.js';
import { nextDraft, transition } from '../public/brief-model.js';
import { outcomeEvidence } from '../public/plan-evidence.js';

function sample() {
  const actor = crypto.randomUUID(),
    goalEvents = [];
  const add = (kind, task, details) => {
    const id = crypto.randomUUID();
    goalEvents.push({ id, kind, actor, at: Date.now(), task, ...details });
    return id;
  };
  const goal = add('create', 1, { title: 'Pricing' });
  add('attach', 2, { goal });
  const outcomes = Array.from({ length: 8 }, (_, i) => ({
    goalCheck: add('add', 1, { goal, title: 'Check ' + i, method: 'Test' }),
    label: 'Market ' + i,
    proof: 'Verify rate',
    targets: i === 0 ? [1, 2] : [1],
    change: '',
    proposal: '',
    verifier: 'Finance',
  }));
  const draft = nextDraft([], {}, outcomes, 0, 'w', goalEvents.length);
  const source = {
    id: 1,
    p: 0,
    title: 'Launch',
    briefs: [draft],
    checks: [],
    events: [],
    s: 0,
    owner: 0,
    reviewer: -1,
    bin: '',
    type: 0,
    date: '',
    minutes: 0,
    desc: '',
  };
  const board = {
    tasks: [source, { ...source, briefs: [], id: 2, title: 'Billing' }],
    accounts: [{ name: 'Alex', role: 'owner', id: actor }],
    goalEvents,
  };
  const record = (i, task, outcome, extra = {}) =>
    add('record', task, {
      goal,
      check: outcomes[i].goalCheck,
      revision: 1,
      edition: 1,
      outcome,
      note: 'Observation ' + i,
      ...extra,
    });
  for (let i = 0; i < 7; i++) record(i, 1, i === 6 ? 'Failed' : 'Passed');
  record(0, 2, 'Passed');
  return { board, source, record, draft };
}

test('scope, proof changes, missing files and cancelled attempts never inflate totals', () => {
  const { board, source, record, draft } = sample();
  const rows = () => outcomeEvidence(board, source);
  assert.deepEqual(
    rows().map((r) => r.status),
    [...Array(6).fill('Verified'), 'Failed', 'Waiting']
  );
  record(0, 2, 'Cancelled');
  assert.equal(rows()[0].status, 'Waiting');
  record(0, 2, 'Failed');
  assert.equal(rows()[0].status, 'Failed');
  record(1, 1, 'Passed', { source: 0 });
  assert.match(rows()[1].evidence[0].reason, /missing attachment/);
  const revised = nextDraft(
    [draft],
    {},
    draft.outcomes.map((o, i) => (i === 2 ? { ...o, proof: 'Check new rate' } : o)),
    0,
    'w',
    board.goalEvents.length
  );
  assert.ok(
    transition(source, { ...source, briefs: [draft, revised] }, 0, 'w', true, false, board)
  );
  const invalid = structuredClone(revised);
  invalid.outcomes[2].since = 0;
  assert.ok(
    !transition(source, { ...source, briefs: [draft, invalid] }, 0, 'w', true, false, board)
  );
  source.briefs.push(revised);
  assert.equal(rows()[2].status, 'Stale');
  assert.equal(rows()[3].status, 'Verified');
  record(2, 1, 'Passed');
  assert.equal(rows()[2].status, 'Verified');
  board.tasks[1].bin = 'archive';
  assert.equal(rows()[0].status, 'Waiting');
  assert.ok(!JSON.stringify(rows()).includes('Billing'));
  assert.deepEqual(outcomeEvidence(board, { briefs: [] }), []);
});

test('Results keeps all eight in the total while filtering by failure in both themes', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const dark of [false, true]) {
    const p = await browser.newPage({ viewport: { width: 390, height: 820 } });
    p.setDefaultTimeout(3500);
    await p.goto(server.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate(
      ({ board, dark }) => {
        if (isDark(db) !== dark) action('theme');
        db.tasks = board.tasks;
        db.goalEvents = board.goalEvents;
        db.accounts[0].id = board.accounts[0].id;
        openTask(1);
        switchSection('Results');
      },
      { board: sample().board, dark }
    );
    const report = p.locator('[data-outcome-report]');
    await report.getByText(/6 of 8 verified/).waitFor();
    await report.getByLabel('Show failures only').press('Space');
    assert.equal(await report.locator('details:visible').count(), 1);
    await report.locator('summary:visible').press('Enter');
    await report.getByText(/Observation 6/).waitFor();
    assert.match(await report.innerText(), /6 of 8 verified/);
    for (const name of [/^Failed · Check 6/, /^Recheck the result/]) {
      await p.evaluate(() => switchSection('Handoff'));
      const link = p.locator('.handoff-text').getByRole('link', { name });
      await link.press('Enter');
      const attempt = p.locator('[data-result]:focus');
      await attempt.waitFor();
      assert.match(await attempt.innerText(), /Observation 6/);
    }
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
});

import { checkScope } from '../public/gates.js';
test('a human exception is separate from proof, stops at expiry and cannot survive a relink', () => {
  const { board, source, draft } = sample();
  const goal = board.goalEvents[0].id;
  const check = draft.outcomes[7].goalCheck;
  const actor = board.accounts[0].id;
  const at = Date.now();
  const event = (kind, fields) => ({
    kind,
    id: crypto.randomUUID(),
    goal,
    task: 1,
    actor,
    at,
    ...fields,
  });
  board.goalEvents.find((e) => e.id === check).method = 'Human review';
  source.gate = { approval: true, proof: 1 };
  source.output = 'Proposed prices';
  const allow = event('allow', {
    check,
    edition: 1,
    revision: 1,
    product: 1,
    scope: checkScope(source),
  });
  const waive = event('waive', {
    check,
    permission: allow.id,
    role: 'owner',
    note: 'Pending review',
    expires: at + 60000,
  });
  board.goalEvents.push(allow, waive);
  assert.equal(outcomeEvidence(board, source, at)[7].status, 'Excepted');
  assert.equal(outcomeEvidence(board, source, at + 60000)[7].status, 'Waiting');
  assert.equal(source.gate.approval, true);
  board.goalEvents.push(event('detach', {}), event('attach', {}));
  assert.equal(outcomeEvidence(board, source, at)[7].status, 'Waiting');
  assert.equal(outcomeEvidence(board, source, at)[0].status, 'Stale');
});

import { compareImpact } from '../public/plan-evidence.js';
test('project comparison includes only directly linked visible material', () => {
  const { board, source } = sample();
  source.title = 'Offer';
  source.output = 'Annual billing';
  source.sources = [{ name: 'Help page' }];
  board.tasks[1].title = 'Customer draft';
  board.tasks[1].decision = 'Changes requested';
  board.tasks[1].links = [{ kind: 'related', target: 3 }];
  board.tasks.push({ id: 3, title: 'Unrelated material' });
  const before = compareImpact(board, source);
  assert.deepEqual(
    before[0].actual.map((t) => t.title),
    ['Offer', 'Customer draft']
  );
  assert.deepEqual(before[0].actual[0].documents, ['Help page']);
  assert.equal(before[0].actual[1].decision, 'Changes requested');
  assert.ok(!JSON.stringify(before).includes('Unrelated material'));
  board.tasks[1].bin = 'archive';
  const visible = compareImpact(board, source);
  assert.equal(visible[0].actual.length, 1);
  assert.ok(!JSON.stringify(visible).includes('Customer draft'));
});
