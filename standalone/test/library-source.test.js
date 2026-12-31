import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserFor } from './browser-fixture.js';
import { start } from './support.js';
import { starters as skillStarters } from '../public/pilot-skills.js';

test('Reference excerpts reject duplicates and replace only the reviewed source text', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('header');
  await page.evaluate(() => go('library', 4));
  await page.getByRole('button', { name: 'New reference', exact: true }).click();
  await page.getByText('Add source excerpts', { exact: true }).click();
  const body = page.getByLabel('Reference material', { exact: true });
  await body.fill('Keep this hand-written instruction.');
  const original = { name: 'rollout.txt', mimeType: 'text/plain', buffer: Buffer.from('Original rollout note.') };
  const replacement = { name: 'rollout-v2.txt', mimeType: 'text/plain', buffer: Buffer.from('Revised rollout note.') };
  const source = page.getByLabel('Source preview', { exact: true });
  const status = page.locator('.resource-editor details [role=status]');
  await source.setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await status.getByText(/Choose a UTF-8 text file/).waitFor();
  assert.equal(await body.inputValue(), 'Keep this hand-written instruction.');
  await source.setInputFiles({ name: 'large.txt', mimeType: 'text/plain', buffer: Buffer.alloc(2 * 1024 * 1024 + 1) });
  await status.getByText(/Choose a UTF-8 text file/).waitFor();
  await page.evaluate(() => {
    window.FileReader = class extends FileReader {
      readAsArrayBuffer(file) {
        if (file.name !== 'slow.txt') super.readAsArrayBuffer(file);
      }
      abort() {
        if (this.readyState === FileReader.LOADING) super.abort();
        else this.dispatchEvent(new ProgressEvent('abort'));
      }
    };
  });
  await source.setInputFiles({ ...original, name: 'slow.txt' });
  await status.getByText('Reading source…').waitFor();
  await page.getByRole('button', { name: 'Cancel reading' }).click();
  await page.getByRole('button', { name: 'Clear preview' }).waitFor();
  assert.equal(await source.inputValue(), '');
  assert.equal(await body.inputValue(), 'Keep this hand-written instruction.');
  await source.setInputFiles(original);
  const add = page.getByRole('button', { name: 'Add selected excerpts' });
  await add.click();
  await status.getByText('Choose an excerpt.', { exact: true }).waitFor();
  await page.getByRole('checkbox', { name: /Original rollout note/ }).check();
  await add.click();
  assert.match(await body.inputValue(), /Original rollout note\./);
  await add.click();
  await status.getByText('These excerpts are already in the draft.', { exact: true }).waitFor();
  await source.setInputFiles(original);
  await page.getByRole('button', { name: 'Choose replacement' }).click();
  await page.getByLabel('Replacement preview').setInputFiles(replacement);
  await page.getByRole('button', { name: 'Replace in draft' }).click();
  assert.match(await body.inputValue(), /^Keep this hand-written instruction\./);
  assert.doesNotMatch(await body.inputValue(), /Original rollout note/);
  assert.match(await body.inputValue(), /Revised rollout note/);
  await source.setInputFiles(replacement);
  await page.getByRole('button', { name: 'Remove from draft' }).waitFor();
  const previous = await body.inputValue();
  await body.fill(previous + '\n\nA concurrent draft edit.');
  await page.getByRole('button', { name: 'Remove from draft' }).click();
  await status.getByText(/The draft changed/).waitFor();
  assert.match(await body.inputValue(), /A concurrent draft edit/);
  await page.getByRole('button', { name: 'Clear preview' }).click();
  assert.equal(await add.count(), 0);
});

test('Library imports an SOP as a reviewable draft and rejects an invalid file', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('header');
  await page.evaluate(() => go('library', 1));
  await page.getByRole('button', { name: 'New SOP', exact: true }).click();
  await page.getByRole('button', { name: 'Browse catalog or import', exact: true }).click();
  const file = page.locator('#import-sop');
  await file.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"bad"}') });
  await page.getByText(/Choose a valid Veritas playbook JSON/).waitFor();
  const count = await page.evaluate(() => procedures().length);
  const valid = { format: 'veritas-playbook', version: 1, type: 'Content',
    procedure: { name: 'Check rollout handoff', steps: ['Confirm the handoff date.'], agent: false },
  };
  await file.setInputFiles({ name: 'rollout.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(valid)) });
  await page.getByRole('heading', { name: 'Review imported SOP' }).waitFor();
  assert.equal(await page.evaluate(() => procedures().length), count);
  assert.equal(await page.locator('.screen [name=title]').inputValue(), valid.procedure.name);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await page.evaluate(() => procedures().length), count);
});

test('Skill restore opens an editable draft and preserves the current edition until save', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('header');
  await page.evaluate(() => {
    const shared = { name: 'check-release', summary: 'Check the release', examples: '', tests: '', references: [] };
    db.resources = [{
      ...shared, id: crypto.randomUUID(), kind: 'Skill', sops: [], body: 'Current instructions.',
      versions: [{ ...shared, body: 'Prior instructions.', at: Date.now() }],
    }];
    go('library', 3);
  });
  await page.getByRole('button', { name: 'Read skill' }).click();
  await page.getByText('Compare version 1', { exact: true }).click();
  await page.getByRole('button', { name: 'Restore as draft', exact: true }).click();
  assert.equal(await page.locator('.screen [name=body]').inputValue(), 'Prior instructions.');
  assert.equal(await page.evaluate(() => db.resources[0].body), 'Current instructions.');
  const name = page.getByRole('textbox', { name: 'Skill name', exact: true });
  const save = page.getByRole('button', { name: 'Save skill', exact: true });
  await name.fill('Invalid Name');
  await save.click();
  await page.getByText(/Use lowercase words separated/).waitFor();
  assert.equal(await page.locator('.screen [name=body]').inputValue(), 'Prior instructions.');
  await page.evaluate(() => db.resources.push({
    ...db.resources[0], id: crypto.randomUUID(), name: 'check-dates',
  }));
  await name.fill('check-dates');
  await save.click();
  await page.getByText('Choose a different name.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => db.resources[0].body), 'Current instructions.');
  await name.fill('check-release');
  await page.getByRole('button', { name: 'Save skill', exact: true }).click();
  await page.waitForFunction(() => db.resources[0].versions.length === 2);
  assert.equal(await page.evaluate(() => db.resources[0].versions[1].body), 'Current instructions.');
});

test('Every Skill example fills the editable draft without saving it', async t => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 820 }, colorScheme: 'dark' });
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('header');
  await page.evaluate(() => go('library', 3));
  const newSkill = page.getByRole('button', { name: 'New skill', exact: true });
  const menu = page.getByLabel('Skill example', { exact: true });
  const form = page.locator('.screen form');
  const data = async () => Object.fromEntries(await form.evaluate(form => [...new FormData(form)]));
  const examples = [
    { code: 'example', name: 'reviewing-release-notes' },
    ...skillStarters,
  ];
  for (const example of examples) {
    await newSkill.press('Enter');
    assert.deepEqual(await menu.locator('option').evaluateAll(options => options.map(option => option.value)),
      examples.map(item => item.code));
    await menu.selectOption(example.code);
    await page.getByRole('button', { name: 'Start with an example', exact: true }).press('Enter');
    const { title, summary, body, examples: sample, tests } = await data();
    assert.equal(title, example.name);
    if (example.code !== 'example') {
      assert.deepEqual([summary, body, sample, tests], [example.summary, example.body, example.examples, example.tests]);
    } else assert.ok(summary && body && sample && tests);
    assert.equal(await page.evaluate(() => (db.resources ?? []).length), 0);
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'hidden' });
  }
  assert.equal(await page.evaluate(() => (db.resources ?? []).length), 0);
});

test('Workflow import rejects invalid JSON, then requires confirmation to replace a draft', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('header');
  await page.evaluate(() => go('library', 5));
  await page.getByRole('button', { name: 'New workflow' }).click();
  const name = page.getByLabel('Workflow name');
  await name.fill('Current draft');
  const file = page.locator('[data-file]');
  await file.setInputFiles({ name: 'oversized.json', mimeType: 'application/json', buffer: Buffer.alloc(65537, 32) });
  await page.getByText('Choose a workflow file up to 64 KiB. The current draft is unchanged.').waitFor();
  assert.equal(await name.inputValue(), 'Current draft');
  await file.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{"steps":[]}') });
  await page.getByText('Choose a valid workflow file. The current draft is unchanged.').waitFor();
  assert.equal(await name.inputValue(), 'Current draft');
  const definition = { name: 'Imported workflow', trigger: 'manual', edition: 7, steps: [
    { kind: 'result', label: 'Result', field: 'title' },
  ] };
  await file.setInputFiles({ name: 'workflow.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(definition)) });
  await page.getByRole('button', { name: 'Replace draft with Imported workflow' }).waitFor();
  assert.equal(await name.inputValue(), 'Current draft');
  await page.getByRole('button', { name: 'Replace draft with Imported workflow' }).click();
  assert.equal(await name.inputValue(), 'Imported workflow');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download workflow' }).click();
  assert.equal((await download).suggestedFilename(), 'workflow.json');
  await page.getByRole('button', { name: 'Save workflow', exact: true }).click();
  await page.getByRole('heading', { name: 'Imported workflow', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => db.workflows[0].editions[0].edition), 1);
});

test('An agentic SOP draft preserves shared fields and requires fresh action approval', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(server.url + '/?personal');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.evaluate(() => go('library', 1));
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  await click('New SOP');
  await click('Start from scratch');
  const fields = page.locator('fieldset:not([hidden])');
  await fields.getByLabel('Procedure name').fill('Check the launch handoff');
  await fields.locator('[name=text]').fill('Check the handoff date.');
  await page.locator('select[name=format]').selectOption('agent');
  assert.equal(await fields.getByLabel('Procedure name').inputValue(), 'Check the launch handoff');
  assert.equal(await fields.locator('[name=text]').inputValue(), 'Check the handoff date.');
  await fields.locator('[name=schema]').fill('{"type":"object","properties":{}}');
  await fields.locator('[name=tools]').first().check();
  const consent = page.getByLabel('Allow these actions in this edition');
  await consent.check();
  await click('Save SOP');
  await click('Save private draft');
  await click('Resume draft');
  assert.equal(await fields.locator('[name=text]').inputValue(), 'Check the handoff date.');
  await click('Publish SOP');
  assert.equal(await consent.isChecked(), false);
  await page.getByText('Review the added actions before publishing.', { exact: true }).waitFor();
  await consent.check();
  await click('Publish SOP');
  await page.waitForFunction(() => procedures().some(sop =>
    sop.name === 'Check the launch handoff' && sop.agent && sop.tools.length === 1));
});
