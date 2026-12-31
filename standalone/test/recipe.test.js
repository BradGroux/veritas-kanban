import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced } from './support.js';
import { recipeFrom, recipeFields, fillRecipe } from '../public/playbooks.js';
test('extract operations only and validate repeated inputs without evaluating text', () => {
  const source = {
    s: 3,
    checks: [
      ['Review private order', true],
      ['token=private', true],
    ],
  };
  assert.deepEqual(recipeFrom(source), ['Review {{text:Item 1}}', 'Check {{text:Item 2}}']);
  assert.equal(recipeFrom({ ...source, s: 1 }), undefined);
  assert.equal(recipeFrom({ ...source, checks: [['Review', false]] }), undefined);
  assert.throws(() => recipeFields(['{{text:Due}}', '{{date:Due}}']));
  assert.throws(() => recipeFields(['{{unknown:A}}']));
  for (const [type, value] of [
    ['date', '2027-02-29'],
    ['number', 'Infinity'],
    ['text', '{{text:X}}'],
    ['text', 'a\nb'],
  ])
    assert.throws(() => fillRecipe(['{{' + type + ':Input}}'], new Map([['Input', value]])));
});
for (const team of [true, false])
  test('reuse plan, review and report steps in another project ' + team, async (t) => {
    const host = await start();
    t.after(() => host.close());
    const browser = await launch();
    t.after(() => browser.close());
    const p = await browser.newPage({
      colorScheme: team ? 'light' : 'dark',
      viewport: { width: team ? 1280 : 390, height: 850 },
    });
    p.setDefaultTimeout(3500);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    t.after(() => assert.deepEqual(errors, []));
    if (team) await signup(p, host.url);
    else await p.goto(host.url + '/?personal');
    await p.waitForSelector('header [data-a=new]');
    await synced(p);
    await p.evaluate(() => {
      db.projects.push('Partner launch');
      db.tasks.push({
        id: 1,
        p: 0,
        s: 3,
        title: 'Original campaign',
        type: 0,
        desc: 'Private instructions',
        date: '',
        minutes: 0,
        bin: '',
        owner: -1,
        reviewer: -1,
        events: [],
        output: 'Internal',
        checks: [
          ['Plan private', true],
          ['Review private', true],
          ['Report private', true],
        ],
      });
      save();
      go('library', 1);
    });
    await synced(p);
    const press = async (a) => {
      await p
        .locator('[data-a="' + a + '"]:visible')
        .first()
        .press('Enter');
      await synced(p);
    };
    const submit = async () => {
      await p.locator('.screen button.primary:visible').first().press('Enter');
      await synced(p);
    };
    await press('newSop');
    await press('fromCompleted');
    assert.doesNotMatch(await p.locator('.screen ol').innerText(), /private/);
    await submit();
    const fill = (name, v) => p.locator('.screen [name=' + name + ']:visible').fill(v);
    await fill('title', 'Launch checklist');
    await fill(
      'text',
      'Plan {{text:Product}}\nReview {{number:Units}} units\nReport {{text:Product}} by {{date:Deadline}}'
    );
    await p.locator('.screen [value=draft]').press('Enter');
    await synced(p);
    await p.evaluate(() => go('library', 1));
    await press('resumeSop:0');
    await submit();
    await p.evaluate(() => go('library', 1));
    await press('startSop:3');
    await p.locator('.screen [name=projectId]').selectOption('1');
    await p.getByLabel('Product', { exact: true }).fill('{{text:Injected}}');
    await p.getByLabel('Units', { exact: true }).fill('24');
    await p.getByLabel('Deadline', { exact: true }).fill('2027-01-04');
    await submit();
    await p.getByText('Check the recipe inputs and preview the checklist.', { exact: true }).waitFor();
    assert.equal(await p.evaluate(() => db.tasks.length), 1);
    for (const [name, value] of [
      ['Product', 'Desk'],
      ['Units', '24'],
      ['Deadline', '2027-01-04'],
    ])
      await p.getByLabel(name, { exact: true }).fill(value);
    const compare = p.locator('.screen vk-agent-comparison');
    await compare.locator('summary').press('Enter');
    await compare.locator('input').setInputFiles('../docs/v7/examples/agent-comparison.json');
    await compare.getByText('Writing · Failed').waitFor();
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await submit();
    await p.reload();
    await p.waitForSelector('header');
    await synced(p);
    const row = await p.evaluate(() => db.tasks.find((t) => t.p === 1));
    assert.deepEqual(
      row?.checks.map((c) => c[0]),
      ['Plan Desk', 'Review 24 units', 'Report Desk by 2027-01-04']
    );
    assert.doesNotMatch(JSON.stringify(row), /Fixture A|agent-comparison.json/);
    assert.equal(row.procedure.version, 1);
    assert.deepEqual(row.procedure.allowed, []);
    assert.doesNotMatch(JSON.stringify(row.procedure), /Desk|private|Original campaign/);
  });

import { procedureProblem } from '../public/playbooks.js';
test('a changed action or an unresolved import blocks new work', () => {
  const local = [{name:'Read', usage:'Read the current task'}];
  const s = {tools:[0], allowed:structuredClone(local)};
  assert.equal(procedureProblem(s,local),undefined);
  assert.match(procedureProblem(s,local,[0]), /removed/);
  assert.match(procedureProblem({...s,missingActions:['Send']},local), /missing/);
  assert.match(procedureProblem({...s,limits:'Unavailable actions omitted · Send'},local), /missing/);
  local[0].usage = 'Read every task';
  assert.match(procedureProblem(s,local), /changed/);
});
