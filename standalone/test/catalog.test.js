import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { credentials, launch, start, signup, synced } from './support.js';
import {
  guidance,
  starters,
  choices,
  starterDraft,
  referenceStatus,
  starterWarning,
  checkedOn,
  sourceRevision,
} from '../public/catalog.js';
import { playbookError } from '../public/playbooks.js';

test('Every published SOP has a catalog entry and each starter has its own version', async () => {
  const files = (await readdir('../docs')).filter((file) => /^SOP-.*\.md$/.test(file)).sort();
  assert.deepEqual(guidance.map((r) => r.file).sort(), files);
  const then = new Date(checkedOn);
  for (const topic of [
    'intake', 'design', 'implementation', 'testing', 'security',
    'publishing', 'incidents', 'exceptions', 'agent use', 'learning',
  ]) assert.ok(guidance.some((r) => r.topics.includes(topic)), topic);
  for (const r of guidance) {
    const source = await readFile('../docs/' + r.file, 'utf8');
    assert.ok(source.includes('**Suggested owner** · ' + r.owner + ' · Review every ' + r.days + ' days'), r.file);
    assert.ok(r.owner && r.days > 0 && (!r.starter || starters.some((s) => s.id === r.starter)));
    const blob = createHash('sha1').update('blob ' + Buffer.byteLength(source) + '\0').update(source).digest('hex');
    assert.equal(referenceStatus(r, then, blob), '', r.file);
    assert.equal(referenceStatus(r, then, null), 'Missing reference');
    assert.equal(referenceStatus(r, then, 'different'), 'Reference changed');
    assert.equal(referenceStatus(r, new Date(+then + r.days * 86400000)), 'Review due');
  }
  for (const s of starters) {
    assert.ok(guidance.some((r) => r.starter === s.id), s.id);
    const copy = starterDraft(s, [s.type]);
    assert.ok(copy.roles && copy.success && copy.inputs && copy.proof && copy.references);
    assert.equal(starterWarning(copy, then), '');
    assert.match(starterWarning({ ...copy, references: '' }, then), /Review/);
    assert.match(starterWarning({ ...copy, starterVersion: 0 }, then), /version changed/);
    const customized = { ...copy, starterVersion: 1, steps: ['Local check'] };
    assert.match(starterWarning(customized, then), /version changed/);
    assert.deepEqual(customized.steps, ['Local check']);
    const published = {
      ...copy,
      version: 1,
      author: 'owner',
      history: [],
      allowed: [],
    };
    const old = {
      sops: [published],
      tasks: [{ id: 1, procedure: { ...copy, version: 1 } }],
    };
    const updated = structuredClone(old);
    updated.sops[0] = {
      ...published,
      version: 2,
      history: [{ ...published }],
      steps: ['Changed'],
    };
    delete updated.sops[0].history[0].history;
    assert.equal(playbookError(null, { sops: [published], tasks: [] }, 'owner'), undefined);
    assert.equal(playbookError(old, updated, 'owner'), undefined);
    updated.tasks[0].procedure.steps = ['Changed'];
    assert.match(playbookError(old, updated, 'owner'), /fixed/);
    copy.steps.length = 0;
    assert.ok(s.steps.length);
  }
});

for (const personal of [true, false])
  test(
    'Search sources, inspect a starter and save without launch on ' +
      (personal ? 'phone' : 'desktop'),
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: personal ? 320 : 1280, height: 900 },
        colorScheme: personal ? 'dark' : 'light',
      });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (req) => {
        if (/\/api\/agent|github.com/.test(req.url())) errors.push(req.url());
      });
      t.after(() => assert.deepEqual(errors, []));
      if (personal) {
        await page.goto(server.url + '/?personal');
        await page.waitForSelector('header');
        await synced(page);
      } else await signup(page, server.url);
      const press = (a) =>
        page
          .locator('[data-a="' + a + '"]:visible')
          .first()
          .press('Enter');
      await page.evaluate(() => go('library', 1));
      await press('newSop');
      await press('catalog');
      const search = page.getByRole('searchbox');
      assert.deepEqual(
        await page
          .locator('.sop-catalog a')
          .evaluateAll((links) => links.map((a) => a.href).sort()),
        guidance
          .map(
            (row) =>
              'https://github.com/BradGroux/veritas-kanban/blob/' +
              sourceRevision +
              '/docs/' +
              row.file
          )
          .sort()
      );
      assert.ok(await search.evaluate((el) => el === document.activeElement));
      await search.fill('security');
      await page.getByText('Agent policy checks').waitFor();
      await search.fill('no-such-entry');
      await page.getByText(/No matches. Try/).waitFor();
      await search.fill('');
      await page.locator('.sop-catalog summary').first().press('Enter');
      await page.getByText('Developer view').first().press('Enter');
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false
      );
      await page.getByText('Developer view').first().press('Enter');
      await page.evaluate(await readFile('node_modules/axe-core/axe.min.js', 'utf8'));
      assert.deepEqual(
        await page.evaluate(async () =>
          (
            await axe.run(document, {
              runOnly: {
                type: 'tag',
                values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
              },
            })
          ).violations.map((v) => v.id)
        ),
        []
      );
      if (process.env.CATALOG_DIR) {
        await mkdir(process.env.CATALOG_DIR, { recursive: true });
        await page.screenshot({
          path: process.env.CATALOG_DIR + '/' + (personal ? 'phone' : 'desktop') + '.png',
        });
      }
      await press('starter:0');
      await page.click('.screen [value=draft]');
      await synced(page);
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
      await press('resumeSop:0');
      await page.click('.screen button.primary');
      await synced(page);
      for (const i of [1, 2]) {
        await press('newSop');
        await press('catalog');
        await press('starter:' + i);
        await page.click('.screen button.primary');
        await synced(page);
      }
      assert.deepEqual(
        await page.evaluate(() => db.sops.slice(-3).map((s) => s.starterId)),
        starters.map((s) => s.id)
      );
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
      await press('startSop:3');
      await page.click('.screen button.primary');
      await synced(page);
      await page.evaluate(() => go('library', 1));
      await press('sop:3');
      await page.fill('.screen [name=text]:visible', 'Replacement step');
      await page.click('.screen button.primary');
      await page.click('dialog.sop-save [value=publish]');
      await synced(page);
      await page.reload();
      await page.waitForSelector('header');
      assert.deepEqual(await page.evaluate(() => db.tasks[0].procedure.steps), starters[0].steps);
      assert.equal(await page.evaluate(() => db.sops[3].version), 2);
    }
  );

// The analyst supplies the reconciliation. VERITAS keeps it with the reviewed work.
function registrationReport() {
  const registrations = Array.from({length: 106}, (_, i) => i + 1);
  const attended = new Set(registrations.slice(0, 98));
  const unmatched = registrations.filter(id => !attended.has(id));
  const duplicates = new Set([99, 100, 101, 102, 99]);
  const cancellations = new Set([102, 103, 104, 105, 105]);
  const distinct = unmatched.filter(id => duplicates.has(id));
  const separate = unmatched.filter(id => !duplicates.has(id) && cancellations.has(id));
  const unknown = unmatched.filter(id => !duplicates.has(id) && !cancellations.has(id));
  assert.deepEqual(distinct, [99, 100, 101, 102]);
  assert.deepEqual(separate, [103, 104, 105]);
  assert.deepEqual(unknown, [106]);
  return '106 registrations, 98 attendees. Duplicates ' + distinct.join(', ') +
    '. Other cancellations ' + separate.join(', ') + '. Unexplained ID ' + unknown.join(', ') + '.';
}

test('Service reconciliation survives personal completion and team review', t =>
  reviewStarters(t, s => s.id === 'pilot-service'));
test('Software evidence blocks a clip alone and allows a documented check', t =>
  reviewStarters(t, s => s.id === 'pilot-software'));
test('Other catalog starters complete offline and through a separate team reviewer', t =>
  reviewStarters(t, s => !['pilot-service', 'pilot-software'].includes(s.id)));

async function reviewStarters(t, include) {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const outcomes = {
    'pilot-offer': 'US terms, 3 May. Per workspace, 12 × $30 = $360. Annual price $300. Email advertised $90 off. Replace with $60. Help article said $60 but lacked a unit. Add per workspace. Offer page lacked a market. Add US. Keep the offer on hold until all three revisions are checked.',
    'pilot-supplier': 'Keep the current service. It costs $120 a month and exports every record. A costs $80 and B costs $100. Three articles repeat A’s 1 June announcement, a single origin. A could save $40 monthly but lacks a full export test. B lacks weekend support. Lee will compare A’s export with the source before we reconsider. No order placed.',
    'pilot-service': registrationReport() + ' Order 414. Tuesday tracking shows delivery. Wednesday email and two chats report it missing. Retain one case. Hold a second replacement until Sam checks dispatch. Sam will update the customer by Thursday noon. Close only after confirmed receipt. Customer draft — We have your report and will update you by noon Thursday.',
    'pilot-meeting': 'Lee owns the quote due 12 May 2027. Workshop remains a question.',
    'pilot-software': 'Hold. A recording alone does not identify the tested build or assertions.',
    intake: 'Sam reproduced the blank page. The organizer will check for a registration number after submission.',
    delivery: 'Tab reached Save. Enter saved once and focus returned to the board.',
    release: 'Hold version 2.1. Staging passed, but Operations still needs to name a rollback owner.',
  };
  const calls = [];
  const profile = async (dark = false) => {
    const page = await browser.newPage({colorScheme: dark ? 'dark' : 'light'});
    page.setDefaultTimeout(7000);
    page.on('request', r => {
      if (/\/api\/(agent|run)/.test(r.url())) calls.push(r.url());
    });
    return page;
  };
  const click = async (page, action) => {
    await page.locator('[data-a="' + action + '"]:visible').first().press('Enter');
    await synced(page);
  };
  const submit = async page => {
    await page.click('.screen button.primary');
    await synced(page);
  };
  for (const personal of [true, false]) {
    const page = await profile(personal && include({id:'pilot-software'}));
    let reviewer;
    if (personal) {
      await page.goto(host.url + '/?personal');
      await page.waitForSelector('header');
      await synced(page);
      await page.context().setOffline(true);
    } else {
      await signup(page, host.url);
      await click(page, 'go:settings');
      await click(page, 'tab:2');
      await click(page, 'invite');
      await page.fill('.screen [name=title]', 'Eli Park');
      await submit(page);
      const code = await page.innerText('.screen code');
      reviewer = await profile();
      await reviewer.goto(host.url);
      await reviewer.click('[data-mode=join]');
      for (const [key, value] of Object.entries({
        code, name: 'Eli Park', username: 'eli', password: credentials.password, confirm: credentials.password,
      })) await reviewer.fill('[name=' + key + ']', value);
      await reviewer.click('.primary');
      await reviewer.click('text=I saved my key');
      await reviewer.waitForSelector('header');
      await page.reload();
      await page.waitForSelector('header');
    }
    for (const [i, starter] of choices.entries()) {
      if (!include(starter)) continue;
      await click(page, 'go:library');
      await click(page, 'tab:1');
      await click(page, 'newSop');
      await click(page, 'catalog');
      await click(page, 'starter:' + i);
      await submit(page);
      const index = await page.evaluate(id => db.sops.findIndex(s => s.starterId === id), starter.id);
      assert.ok(index >= 0);
      await click(page, 'startSop:' + index);
      await page.fill('.screen [name=title]', starter.example);
      if (reviewer) await page.selectOption('[name=reviewBy]', '1');
      await submit(page);
      const current = await page.evaluate(() => task());
      assert.deepEqual(current.procedure.steps, starter.steps);
      assert.ok(!current.executor);
      await click(page, 'output');
      await page.fill('.screen textarea', starter.id === 'pilot-software' ? 'Recording only' : outcomes[starter.id]);
      await submit(page);
      for (const j of starter.steps.keys()) {
        await page.locator('[data-change="check:' + j + '"]').press('Space');
        await synced(page);
      }
      if (starter.id === 'pilot-software') {
        const move = reviewer ? 'review' : 'complete';
        await click(page, move);
        assert.match(await page.innerText('#toast'), /build ID/);
        assert.ok(await page.evaluate(() => task().s < 2));
        await click(page, 'output');
        await page.getByLabel('Build ID').fill('test-17');
        await submit(page);
        await click(page, move);
        assert.match(await page.innerText('#toast'), /actual assertions/);
        await click(page, 'output');
        assert.equal(await page.getByLabel('Build ID').inputValue(), 'test-17');
        assert.equal(await page.getByLabel('Test notes').inputValue(), 'Recording only');
        await page.getByLabel('Actual assertions').fill('Expired approval rejected. Draft recovered.');
        await page.getByLabel('Test notes').fill('Two local sessions.');
        await submit(page);
        outcomes[starter.id] = 'Build ID · test-17\nActual assertions · Expired approval rejected. Draft recovered.\nTwo local sessions.';
      }
      await click(page, reviewer ? 'review' : 'complete');
      if (reviewer) {
        // Wait for both the saved handoff and the correct project. A restored
        // header can already exist before an async project switch finishes.
        await page.waitForFunction(id => task()?.id === id && task().s === 2, current.id);
        await synced(page);
        await reviewer.reload();
        await reviewer.waitForFunction(id => typeof db !== 'undefined' &&
          db?.tasks?.some(t => t.id === id && t.s === 2), current.id);
        const inProject = project => page === 'project' && p === project;
        if (!await reviewer.evaluate(inProject, current.p))
          await click(reviewer, 'pr:' + current.p);
        await reviewer.waitForFunction(inProject, current.p);
        await reviewer.waitForSelector('.project-title');
        await click(reviewer, 'tab:1');
        await reviewer.waitForFunction(() => page === 'project' && view === 1);
        await reviewer.locator('main [data-a="open:' + current.id + '"]:visible').first().click();
        await reviewer.waitForFunction(id => page === 'task' && task()?.id === id, current.id);
        await click(reviewer, 'section:Results');
        await reviewer.getByText(outcomes[starter.id], { exact: true }).first().waitFor();
        assert.equal(await reviewer.evaluate(() => task().output), outcomes[starter.id]);
        await click(reviewer, 'approve');
        await reviewer.fill('.screen textarea', 'Reviewed ' + starter.name);
        await submit(reviewer);
        await page.waitForFunction(() => task().decision === 'Approved');
      }
      assert.equal(await page.evaluate(() => task().s), 3);
      assert.equal(await page.evaluate(() => task().output), outcomes[starter.id]);
    }
  }
  assert.deepEqual(calls, []);
}
