// Run each published scenario against a disposable service. This exercises
// planning mechanics with synthetic decisions. It cannot establish user outcomes.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fields, nextDraft } from '../../standalone/public/brief-model.js';
import cases from '../../docs/v7/planning/cases.json' with { type: 'json' };
import { expect, workspaceFixture } from './identity-support.mjs';

const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const { chromium } = require('playwright');
const setupTask = c => ({
  id: 1, title: c.title, desc: [c.goal, ...c.records].join('\n\n'), p: 0, type: 0, owner: 0,
  reviewer: 1, s: 0, date: '', minutes: 0, bin: '', checks: [], events: [],
});
const decisions = [
  ['Rate card 5', 'Use $60 annual savings per workspace for new US customers only.', 'Verify the three drafts'],
  ['Weekend rota', 'Retain the rota until a restore preserves time zones.', 'Repeat the CSV restore'],
  ['Replacement', 'Check existing request R9 without dispatching again.', 'Confirm the first shipment scan'],
  ['Supplier recap', 'Jo Park will confirm the date. Omit the internal budget.', 'Keep the second invitation pending'],
  ['Change 18', 'Keep the last sentence after reconnect.', 'Record both Chrome and WebKit results'],
];
async function shared(fixture, c, draft, requestId) {
  const owner = fixture.client(), peer = fixture.client();
  const call = async (client, route, body, status = 200) =>
    expect(await client.call(route, body, { remote: false }), status, [c.id, route, body?.action ?? ''].join(' '));
  await call(owner, 'setup', fixture.login);
  const { code } = await call(owner, 'invite', { label: 'Reviewer' });
  await call(peer, 'join', { code, name: 'Reviewer', username: 'reviewer', password: 'Fictional review phrase 152' });
  const read = (client = owner) => call(client, 'state');
  const { workspace } = await read();
  const save = async (client, state, shared, status) => call(client, 'save', {
    workspace, mutation: randomUUID(), revision: state.revision, version: state.version,
    name: state.accounts[state.slot].name, data: { ...shared, ...state.prefs },
  }, status);
  await save(owner, await read(), { projects: ['Trial'], types: ['Work'], messages: [], templates: [], tasks: [setupTask(c)] });
  const append = async (client, event, status = 200) => {
    const state = await read(client);
    (state.shared.tasks.find(t => t.id === 1).briefs ??= []).push({ ...event, workspace });
    await save(client, state, state.shared, status);
  };
  const preview = { workspace, task: 1, action: 'preview-plan' };
  const plan = (client = owner) => call(client, 'workspace', preview);
  const history = [];
  const record = data => history.push(JSON.parse(JSON.stringify(data, (key, value) => {
    if (value === workspace) return 'workspace';
    if (value === owner.session.actor) return 'owner';
    if (value === peer.session.actor) return 'reviewer';
    if (key === 'archivedAt' && Number.isSafeInteger(value)) return 'clock';
    return value;
  })));
  await append(owner, draft);
  await append(owner, { kind: 'submit', edition: 1, actor: 0 });
  const decision = { kind: 'accept', actor: 1, edition: 1, reason: 'Reviewed the current source.' };
  await append(owner, { ...decision, actor: 0 }, 409);
  const stale = await read(peer);
  const changed = nextDraft([draft], { ...draft.values, evidence: c.trigger }, draft.outcomes, 0, workspace);
  await append(owner, changed);
  stale.shared.tasks[0].briefs.push({ ...decision, workspace });
  await save(peer, stale, stale.shared, 409);
  await append(peer, decision, 409);
  await append(owner, { kind: 'submit', edition: 2, actor: 0 });
  await append(peer, { ...decision, edition: 2, reason: draft.outcomes[0].proof });
  const ready = await plan();
  assert.equal(ready.canApply, true);
  assert.equal((await plan(peer)).canApply, false);
  record(ready);
  const apply = { ...preview, action: 'apply-plan', edition: 2, selected: ready.choices.map(row => row.key),
    revision: ready.revision, version: ready.version, mutation: requestId };
  assert.ok(apply.selected.length);
  await call(owner, 'workspace', { ...apply, edition: 1 }, 409);
  const receipt = await call(owner, 'workspace', apply);
  await fixture.stop('SIGKILL');
  await fixture.start({ teamMode: false });
  assert.deepEqual(await call(owner, 'workspace', apply), receipt);
  const applied = await plan();
  assert.equal(applied.applied[0].canUndo, true);
  record(applied);
  const undo = { ...preview, action: 'undo-plan', receipt: requestId, mutation: randomUUID(),
    revision: applied.revision, version: applied.version };
  if (c.id === 'T5') {
    const task = (await read()).shared.tasks.find(t => t.id !== 1);
    await call(peer, 'room', { workspace, project: task.p, task: task.id, request: randomUUID(), action: 'send',
      body: 'Keep the last sentence after reconnect.' });
    assert.equal((await plan()).applied[0].canUndo, false);
    await call(owner, 'workspace', undo, 409);
  } else {
    await call(owner, 'workspace', undo);
    assert.equal((await plan()).applied[0].undone, true);
  }
  record((await read()).shared);
  return history;
}
async function personal(fixture, c) {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(fixture.origin + '/?personal');
    await page.waitForSelector('header');
    await page.waitForFunction(() => navigator.serviceWorker.controller && !saving && !queued);
    await context.setOffline(true);
    await page.evaluate(task => { db.tasks.push(task); commit(); }, { ...setupTask(c), reviewer: -1 });
    await page.waitForFunction(() => !saving && !queued && !failed);
    await page.evaluate(() => { db.tasks[0].title = db.tasks[0].title.replace('shiping', 'shipping'); commit(); });
    await page.waitForFunction(() => !saving && !queued && !failed);
    await page.reload();
    await page.waitForSelector('header');
    const title = await page.evaluate(() => db.tasks.find(t => t.id === 1).title);
    assert.equal(title, 'Correct the shipping address');
    return title;
  } finally { await browser.close(); }
}
const [binary] = process.argv.slice(2);
assert.deepEqual(cases.map(c => c.id), ['T1', 'T2', 'T3', 'T4', 'T5', 'T6']);
if (binary) assert.ok(isAbsolute(binary));
const root = await mkdtemp(join(tmpdir(), 'veritas-planning-'));
try {
  for (const [index, c] of cases.entries()) {
    const [label, proof, proposal] = decisions[index] ?? [];
    const draft = nextDraft([], { ...Object.fromEntries(Object.keys(fields).map(k => [k, ''])), promise: c.goal },
      [{ label, proof, proposal, verifier: 'Reviewer', change: '', targets: [] }], 0, 'workspace');
    const request = randomUUID();
    let reference;
    for (const service of binary ? [null, binary] : [null]) {
      const fixture = await workspaceFixture(root, c.id.toLowerCase() + (service ? '-native' : '-reference'), service);
      try {
        await fixture.start({ teamMode: false });
        const result = c.id === 'T6' ? await personal(fixture, c) : await shared(fixture, c, draft, request);
        if (service) assert.deepEqual(result, reference);
        else reference = result;
      } finally { await fixture.stop(); }
    }
    console.log(c.id, binary ? 'matched' : 'reference captured');
  }
} finally { await rm(root, { recursive: true, force: true }); }
