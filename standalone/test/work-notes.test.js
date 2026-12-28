import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, start, signup, synced } from './support.js';
import { locate, noteError, imageKey, threads } from '../public/work-notes.js';
import { digest } from '../store.js';
const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X2NDWQAAAABJRU5ErkJggg==';
const task = {
  id: 1,
  title: 'Offer',
  desc: '',
  type: 0,
  owner: -1,
  reviewer: -1,
  date: '',
  bin: '',
  p: 0,
  s: 1,
  checks: [],
  minutes: 0,
  events: [],
  output: 'Monthly\n\nAnnual',
  sources: [{ name: 'offer.png', bytes: image }],
};
test('feedback follows unique text, binds image bytes and preserves reviewer authority', async () => {
  const people = ['owner', 'reviewer', 'viewer'].map((role) => ({ role, id: crypto.randomUUID() }));
  const t = { ...task, reviewer: 1 };
  const board = { tasks: [t], workNotes: [] };
  const item = (i, kind, extra = {}) => ({
    task: 1,
    id: crypto.randomUUID(),
    at: 1,
    actor: people[i].id,
    kind,
    edition: 1,
    body: 'Reason',
    previous: board.workNotes.at(-1)?.id ?? null,
    ...extra,
  });
  const check = (n) =>
    noteError(board, { ...board, workNotes: [...board.workNotes, n] }, people, n.actor, digest);
  const add = (n) => {
    assert.equal(check(n), undefined);
    board.workNotes.push(n);
  };
  const c = item(1, 'comment', { index: 1, original: 'Annual' });
  assert.equal(locate({ ...t, output: 'Annual\n\nMonthly', versions: [t.output] }, c), 0);
  for (const output of ['Monthly', 'Annual\n\nAnnual'])
    assert.equal(locate({ ...t, output, versions: [t.output] }, c), undefined);
  assert.ok(check({ ...c, actor: people[2].id }));
  add(c);
  assert.ok(check(item(1, 'resolve')));
  const reply = item(0, 'reply', { replacement: 'Monthly' });
  add(reply);
  assert.match(check({ ...reply, id: crypto.randomUUID() }), /newer/);
  assert.ok(check(item(0, 'resolve')));
  add(item(1, 'resolve'));
  add(item(1, 'reopen'));
  assert.equal(threads(board.workNotes, 1)[0].length, 4);
  const n = item(1, 'mark', {
    previous: null,
    index: 0,
    original: 'offer.png',
    hash: await imageKey(image),
    x: 10,
    y: 90,
  });
  assert.equal(check(n), undefined);
  t.sources = [{ name: 'offer.png', bytes: 'AAAA' }];
  assert.match(check(n), /image/);
});
for (const team of [true, false])
  test(
    'keyboard feedback, image, reopened issue and linked choices ' + (team ? 'team' : 'offline'),
    async (t) => {
      const s = await start();
      t.after(() => s.close());
      const b = await launch();
      t.after(() => b.close());
      const p = await b.newPage({ viewport: { width: 390, height: 820 } });
      p.setDefaultTimeout(3600);
      p.on('pageerror', (e) => console.error(e.message));
      if (team) await signup(p, s.url);
      else await p.goto(s.url + '/?personal');
      await p.waitForSelector('header');
      await synced(p);
      await p.evaluate((task) => {
        db.tasks.push(task);
        save();
      }, task);
      await synced(p);
      const panel = p.locator('vk-notes');
      const press = (name) =>
        panel.getByRole('button', { name, exact: true }).first().press('Enter');
      const enter = async (n, body, extra = {}) => {
        await press(n);
        await panel.locator('textarea[name=body]').fill(body);
        for (const [name, value] of Object.entries(extra))
          await panel.locator('[name=' + name + ']').fill(value);
        const count = await p.evaluate(() => db.workNotes?.length ?? 0);
        await press('Save');
        await p
          .waitForFunction((n) => db.workNotes?.length === n + 1, count)
          .catch(async (e) => {
            throw Error(await panel.innerText(), { cause: e });
          });
        await synced(p);
      };
      await p.evaluate(() => {
        openTask(1);
        switchSection('Results');
      });
      await enter('Leave feedback', 'Which unit?');
      await enter('Respond', 'Monthly cost per workspace');
      await enter('Resolve', 'Allowed in the rate card');
      await enter('Reopen', 'Missing the currency');
      await enter('Mark an image', 'Price below the heading', { x: '10', y: '30' });
      const extra = {
        alternatives: 'One plan',
        tradeoff: 'Longer page',
        evidence: 'Research',
        reconsider: 'Fewer customers',
      };
      await enter('Record decision', 'Two plans', extra);
      await enter('Replace decision', 'Three plans', extra);
      await p.evaluate(() => {
        archiveTask(db.tasks.find((t) => t.id === 1));
        save();
      });
      await synced(p);
      await p.evaluate(() => returnToBoard(db.tasks.find((t) => t.id === 1)));
      await p.locator('dialog .primary').click();
      await p.waitForSelector('dialog[open]', { state: 'detached' });
      await synced(p);
      await p.reload();
      await p.waitForSelector('header');
      await p.evaluate(() => {
        if (!isDark(db)) action('theme');
        openTask(1);
        switchSection('History');
      });
      await synced(p);
      for (const summary of await panel.locator('summary').all()) await summary.press('Enter');
      const copy = await panel.innerText();
      for (const s of [
        'Monthly',
        'Which unit?',
        'Missing the currency',
        '10% from left',
        'Two plans',
        'Three plans',
        'Fewer customers',
      ])
        assert.ok(copy.includes(s), copy);
      assert.equal(await panel.locator('img').count(), 1);
      await p.evaluate(() => switchSection('Handoff'));
      const brief = p.locator('.handoff-text');
      assert.match(await brief.innerText(), /Open feedback · 2/);
      assert.doesNotMatch(await brief.innerText(), /Three plans|Research|Fewer customers/);
      await brief.getByText(/Last decision/).click();
      await p.waitForSelector('vk-notes [data-note-id]:focus');
      assert.match(await p.locator('vk-notes [data-note-id]:focus').innerText(), /Three plans/);
      await panel
        .getByText(/Open feedback/)
        .first()
        .press('Enter');
      await press('Respond');
      const draft = panel.locator('textarea[name=body]');
      await draft.fill('Mine');
      await p.evaluate(async () => {
        const data = structuredClone(db);
        const last = data.workNotes.find((n) => n.kind === 'reopen');
        data.workNotes.push({
          ...last,
          id: crypto.randomUUID(),
          previous: last.id,
          kind: 'reply',
          replacement: 'Monthly',
          body: 'Other editor',
          at: Date.now(),
        });
        await api('save', {
          mutation: crypto.randomUUID(),
          revision: session.revision,
          version: session.version,
          name: data.people[me],
          data,
        });
      });
      await press('Save');
      await panel.getByText(/Newer response: Other editor/).waitFor();
      assert.equal(await draft.inputValue(), 'Mine');
      assert.equal(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true
      );
    }
  );
