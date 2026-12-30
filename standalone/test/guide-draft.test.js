import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup } from './support.js';
test('prepare, edit, preview, download and discard a private guide without board writes', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const b = await launch();
  t.after(() => b.close());
  for (const colorScheme of ['light', 'dark']) {
    const p = await b.newPage({ colorScheme, viewport: { width: 390, height: 800 } });
    p.setDefaultTimeout(4000);
    await p.goto(server.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate(() => projectInventory.open());
    const before = await p.evaluate(() => JSON.stringify(db));
    await p.fill('[name=audience]', 'Launch team');
    await p
      .locator('input[type=file]')
      .first()
      .setInputFiles([
        {
          name: 'setup.md',
          mimeType: 'text/plain',
          buffer: Buffer.from(
            'Setup: Install Node\nConfiguration: PORT=private-value\nCheck: The app opens\nRollback: Restore the backup'
          ),
        },
        {
          name: 'package.json',
          mimeType: 'application/json',
          buffer: Buffer.from('{"scripts":{"test":"do not include this"}}'),
        },
      ]);
    const click = (name) => p.getByRole('button', { name, exact: true }).click();
    await click('Review sources');
    await p.locator('[data-inventory] select').selectOption({ label: 'Contributor guide' });
    await click('Prepare draft');
    await p.locator('[data-draft] textarea').first().fill('Install Node locally.');
    await click('Preview');
    const preview = p.locator('[data-guide-preview]');
    const links = preview.locator('nav a');
    const headings = preview.locator('section h2');
    assert.equal(await preview.locator('nav li').first().evaluate(el => getComputedStyle(el).listStyleType), 'none');
    assert.match(await links.first().innerText(), /^1\. /);
    assert.ok(await links.count()>1 && await links.count()===await headings.count() && await preview.locator('strong').count());
    for(let i=0;i<await links.count();i++){
      await links.nth(i).press('Enter');
      assert.ok(await headings.nth(i).evaluate(el=>el===document.activeElement));
    }
    const text = await preview.innerText();
    for (const label of [
      'Install Node locally.',
      'npm run test',
      'PORT',
      'No supporting source selected.',
      'setup.md · L1',
      'Expected result — The app opens',
    ])
      assert.ok(text.includes(label), label);
    assert.doesNotMatch(text, /private-value|do not include this/);
    if (colorScheme === 'light') {
      const field = p.locator('[data-draft] textarea').first();
      await field.evaluate(el => { el.value = '界'.repeat(1_700_000); });
      await click('Download private draft');
      await p.getByText(/Shorten the draft to 5 MB/).waitFor();
      assert.equal(await field.evaluate(el => el.value.length), 1_700_000);
      await field.fill('Install Node locally.');
    }
    const literal = p.locator('[data-draft] textarea').first();
    await literal.fill('Choose <strong>Save</strong> & continue.');
    await click('Preview');
    assert.ok((await preview.innerText()).includes('Choose <strong>Save</strong> & continue.'));
    await literal.fill('Install Node locally.');
    const saved = p.waitForEvent('download');
    await click('Download private draft');
    assert.equal((await saved).suggestedFilename(), 'guide-draft.json');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await click('Discard draft');
    assert.equal(await p.locator('[data-draft] textarea').count(), 0);
    assert.equal(await p.evaluate(() => JSON.stringify(db)), before);
    await p.close();
  }
});
import { compareDraft, generate } from '../public/guide-draft.js';
test('matching sources retain original text and flag changed, missing, added and uncertain facts', () => {
  const fact = (title, text) => ({
    title,
    text,
    gap: false,
    hash: 'edition1',
    body: text + ' + my example',
    source: 'guide.md · ' + title,
  });
  const prior = {
    version: 1,
    format: 'Procedure',
    sections: [
      fact('Rate', '20'),
      fact('Command', 'npm test'),
      fact('Step', 'Check invoice'),
      fact('Owner', 'Staff'),
    ],
  };
  const saved = structuredClone(prior);
  const changes = compareDraft(prior, [
    fact('Rate', '30'),
    fact('Command', 'npm run test'),
    fact('Step', 'Check invoice'),
    fact('Role', 'Manager'),
    { ...fact('Rule', 'Unknown'), gap: true },
  ]);
  assert.deepEqual(
    changes.map((s) => s.state),
    ['Changed', 'Changed', 'Unchanged', 'Missing', 'Added', 'Uncertain']
  );
  assert.ok(changes.every(change => change.reason?.length));
  assert.deepEqual(prior, saved);
  assert.equal(changes[0].original.body, '20 + my example');
});
import { coverage } from '../public/guide-coverage.js';
import { advice, renderGuide } from '../public/guide-review.js';
test('selected rows and broken heading links stay accounted for', () => {
  const good = { location: 'docs/guide.md', facts: [{ label: 'Heading · First step' }], hash: 'a' };
  const rows = [
    good,
    {
      location: 'docs/index.md',
      hash: 'b',
      facts: [
        { label: 'Heading · Contents' },
        { anchor: 'L3', label: 'Link', target: good.location, fragment: 'wrong' },
      ],
    },
    { gap: 'Unreadable' },
    { ...good, retired: true },
    { ...good, location: 'other.md', conflict: true },
    { ...good, location: 'proof.md', facts: [...good.facts, { label: 'Link', external: true }] },
  ];
  const result = coverage(rows);
  assert.deepEqual(
    result.items.map((i) => i.state),
    ['checked', 'failed', 'inaccessible', 'retired', 'failed', 'unverified']
  );
  assert.equal(
    result.checked + result.unverified + result.inaccessible + result.retired,
    result.total
  );
  rows[1].facts[1].fragment = 'first-step';
  assert.equal(coverage(rows).failed, 1);
  assert.equal(result.failed, 2);
});
test('suggestions preserve human wording and export excludes private fields', () => {
  const body = 'If this fails, check the ETA tomorrow. <script>alert(1)</script>';
  assert.equal(advice(body).length, 3);
  const draft = {
    format: 'Procedure',
    audience: 'Owners',
    sections: [{ title: 'Totals', source: 'rate card', body, note: 'private', text: 'old text' }],
  };
  for (const type of ['md', 'html']) {
    const copy = renderGuide(draft, type);
    assert.doesNotMatch(copy, /private|old text/);
    assert.doesNotMatch(copy, /<script[\s/>]/i);
    assert.ok(copy.includes(type === 'html' ? '&lt;script&gt;' : '\\<script\\>'));
    assert.match(copy, /check the ETA tomorrow/);
  }
});

import { readFile } from 'node:fs/promises';
test('editing a new section during comparison preserves it on disk and on a second comparison', async (t) => {
  const host = await start();
  t.after(() => host.close());
  const b = await launch();
  t.after(() => b.close());
  for (const colorScheme of ['light', 'dark']) {
    const p = await b.newPage({ colorScheme, viewport: { width: 390, height: 800 } });
    p.setDefaultTimeout(5500);
    await p.goto(host.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate(() => projectInventory.open());
    await p.fill('[name=audience]', 'Operations');
    const click = (name) => p.getByRole('button', { name, exact: true }).click();
    const prepare = async (body) => {
      await p
        .locator('input[type=file]')
        .first()
        .setInputFiles({ name: 'billing.md', mimeType: 'text/plain', buffer: Buffer.from(body) });
      await click('Review sources');
      await p.locator('[data-inventory] select').selectOption({ label: 'Procedure' });
    };
    const download = async () => {
      const wait = p.waitForEvent('download');
      await click('Download private draft');
      return JSON.parse(await readFile(await (await wait).path(), 'utf8'));
    };
    const compare = async (saved) => {
      await p.locator('[data-compare]').setInputFiles({
        name: 'draft.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(saved)),
      });
      await p.locator('[data-draft] textarea').first().waitFor();
    };
    await prepare('Approved term: Annual = $300\n1. Check the invoice');
    await click('Prepare draft');
    const fields = p.locator('[data-draft] textarea');
    await fields.first().fill('Annual = $300 per workspace. Example for two workspaces below.');
    const saved = await download();
    await click('Discard draft');
    await prepare(
      'Approved term: Annual = $330\n1. Check the invoice\n2. Confirm the renewal date'
    );
    await compare(saved);
    await click('Download HTML');
    await p.getByText(/Resolve the source change/).waitFor();
    await click('Keep my text');
    await click('Download Markdown');
    await p.getByText(/Restore the original terms/).waitFor();
    await click('Discard draft');
    await compare(saved);
    await p.getByRole('button', { name: 'Use source update' }).first().click();
    const extra = p
      .locator('[data-draft] section')
      .filter({ hasText: 'Confirm the renewal date' });
    await extra.locator('textarea').fill('Read the date on the renewal notice.');
    const edited = await download();
    assert.deepEqual(
      edited.sections.filter((s) => !s.gap).map((s) => s.body),
      [
        'Annual = $330 per workspace. Example for two workspaces below.',
        'Check the invoice',
        'Read the date on the renewal notice.',
      ]
    );
    await click('Discard draft');
    await compare(edited);
    assert.equal(await p.getByRole('button', { name: 'Use source update' }).count(), 0);
    assert.equal((await download()).sections.at(-1).body, 'Read the date on the renewal notice.');
    await click('Discard draft');
    await prepare('Approved term: Annual = $330\n1. Check the invoice');
    await compare(edited);
    await click('Download Markdown');
    await p.getByText(/Restore the original terms/).waitFor();
    await fields.first().fill('Annual = $330');
    await click('Download Markdown');
    await p.getByText(/Resolve the source change/).waitFor();
    await click('Omit section');
    assert.ok(!(await download()).sections.some((s) => s.body.includes('renewal notice')));
    await click('Undo omission');
    assert.equal((await download()).sections.at(-1).body, 'Read the date on the renewal notice.');
    await click('Omit section');
    const [copy] = await Promise.all([p.waitForEvent('download'), click('Download HTML')]);
    const html = await readFile(await copy.path(), 'utf8');
    assert.doesNotMatch(html, /renewal notice/);
    const omitted=await download();
    assert.doesNotMatch(JSON.stringify(omitted), /renewal notice/);
    await click('Discard draft');
    await prepare('Approved term: Annual = $330\n1. Check the invoice\n\n2. Confirm the renewal date');
    await compare(omitted);
    await p.getByText('Previously omitted · Confirm the renewal date').waitFor();
    assert.ok(!(await download()).sections.some(s=>s.body.includes('renewal date')));
    await click('Restore section');
    const restored=await download();
    assert.deepEqual(restored.excluded,[]);
    assert.equal(restored.sections.at(-1).body,'Confirm the renewal date');
    await click('Discard draft');
    await prepare('Approved term: Annual = $330\n1. Check the invoice\n2. Confirm the renewal month');
    await compare(omitted);
    await p.locator('[data-draft] [role=status]').filter({hasText:'Added · This section was absent'}).getByText('Confirm the renewal month',{exact:true}).waitFor();
    await click('Omit');
    await click('Restore section');
    assert.equal((await download()).sections.at(-1).body,'Confirm the renewal month');
    assert.match(html, /Annual = \$330/);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.close();
  }
});

test('the owner appears once with the original line in every applicable guide', () => {
  const file = {
    location: 'terms.md',
    owner: 'Ana',
    hash: 'a'.repeat(64),
    facts: [{ label: 'Owner · Ana', anchor: 'L4' }],
  };
  for (const format of ['Procedure', 'Project overview', 'Decision record', 'Recovery guide']) {
    const owners = (row) =>
      generate([row], format)
        .filter((s) => s.title === 'Owner' && !s.gap)
        .map((s) => s.source);
    assert.deepEqual(owners(file), ['terms.md · L4']);
    assert.deepEqual(owners({ ...file, location: 'VK-1', facts: [] }), ['VK-1 · owner']);
  }
});

test('an insertion moves citations without replacing hand edits or pairing duplicate anchors', () => {
  const step = (line, text) => ({
    source: 'launch.md · L' + line,
    title: 'Step',
    text,
    body: text + ' (example)',
    hash: 'old',
    gap: false,
  });
  const original = {
    version: 1,
    format: 'Procedure',
    sections: [step(1, 'Open'), step(2, 'Review')],
  };
  const next = [step(1, 'Start'), step(2, 'Open'), step(3, 'Review')].map((s) => ({
    ...s,
    hash: 'new',
  }));
  const changes = compareDraft(original, next);
  assert.deepEqual(
    changes.map((c) => c.state),
    ['Unchanged', 'Unchanged', 'Added']
  );
  assert.equal(changes[1].original.body, 'Review (example)');
  assert.equal(changes[1].candidate.source, 'launch.md · L3');
  assert.equal(changes[2].candidate.text, 'Start');
  const ambiguous = compareDraft({ ...original, sections: [step(1, 'A'), step(1, 'B')] }, [
    step(1, 'C'),
  ]);
  assert.deepEqual(
    ambiguous.map((c) => c.state),
    ['Uncertain', 'Uncertain']
  );
  assert.ok(ambiguous.every((c) => !c.candidate));
});
for (const team of [false,true]) test('guide author previews exact shared text, rejects changed drafts and retains task history '+(team?'team':'personal'), async (t) => {
  const server = await start();
  t.after(() => server.close());
  const b = await launch();
  t.after(() => b.close());
  const p = await b.newPage({colorScheme:team?'dark':'light'});
  p.setDefaultTimeout(4000);
  if(team) await signup(p,server.url);
  else await p.goto(server.url + '/?personal');
  await p.waitForSelector('header');
  await p.click('header [data-a=new]');
  await p.fill('.screen [name=title]', 'Review rates');
  await p.click('.screen .primary');
  await p.waitForFunction(() => !saving && !queued);
  await p.evaluate(() => {
    task().output = 'Original';
    save();
  });
  await p.waitForFunction(() => !saving && !queued);
  await p.evaluate(() => projectInventory.open());
  const click = (name) => p.getByRole('button', { name, exact: true }).click();
  await p.fill('[name=audience]', 'Billing');
  await p
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'private.md',
      mimeType: 'text/plain',
      buffer: Buffer.from('1. Compare the prices'),
    });
  await click('Review sources');
  await click('Prepare draft');
  await p.getByText('Use this guide on a task').click();
  await p.locator('[data-draft] select').selectOption({ index: 1 });
  await click('Preview task update');
  await p.locator('[data-draft] textarea').first().fill('Review both rates');
  await click('Save to task');
  await p.getByText(/The task or draft changed/).waitFor();
  assert.equal(await p.evaluate(() => task().output), 'Original');
  await click('Preview task update');
  const download = p.waitForEvent('download');
  await click('Download private draft');
  const prior = await (await download).path();
  // Lose the reply after a real commit. Retry must return the same saved edition.
  const mutations=[];
  if(team) await p.route('**/api/save',async route=>{
    mutations.push(route.request().postDataJSON().mutation);
    if(mutations.length>1) return route.continue();
    const saved=await route.fetch();
    assert.equal(saved.status(),200);
    await route.fulfill({status:503,json:{error:'Reply lost'}});
  });
  await click('Save to task');
  if(team){
    await click('Retry');
    await p.getByText(/Saved on VK-/).waitFor();
    assert.ok(mutations[0]);
    assert.deepEqual(mutations,[mutations[0],mutations[0]]);
    await p.unroute('**/api/save');
  }
  await p.getByText(/Saved on VK-/).waitFor();
  const saved = await p.evaluate(() => task());
  assert.deepEqual(saved.versions, ['Original']);
  assert.match(saved.output, /Review both rates/);
  assert.doesNotMatch(saved.output, /private.md|No supporting source/);
  await click('Preview task update');
  await p.getByText('The task already has this edition.').waitFor();
  await p.locator('[data-draft] select').selectOption('new');
  await p.getByLabel('New task title').fill('Check both rates');
  await click('Preview task update');
  await click('Create task with guide');
  await p.getByText(/Saved on VK-/).waitFor();
  await p.reload();
  await p.waitForSelector('header');
  const copies=await p.evaluate(()=>db.tasks.filter(t=>t.title==='Check both rates'));
  const restored=await p.evaluate(id=>db.tasks.find(t=>t.id===id),saved.id);
  assert.deepEqual(restored.versions,['Original']);
  assert.equal(restored.output,saved.output);
  assert.equal(copies.length,1);
  assert.equal(copies[0].output,saved.output);
  // The only account can self-review. Exercise the actual decision and restore controls.
  await p.evaluate(id => { openTask(id); switchSection('Results'); }, saved.id);
  const idle = () => p.waitForFunction(() => !saving && !queued && !failed);
  const control = async key => {
    await p.locator('[data-a="'+key+'"]').first().click();
    await idle();
  };
  await control('review');
  await control('approve');
  await click('Approve');
  await idle();
  await p.reload();
  await p.waitForSelector('header');
  const approved=await p.evaluate(id=>db.tasks.find(t=>t.id===id), saved.id);
  assert.equal(approved.decision,'Approved');
  assert.equal(approved.output,saved.output);
  const decision=approved.events.find(e=>e[3]==='decision');
  assert.equal(decision[5].product,2);
  await p.evaluate(() => projectInventory.open());
  await p.fill('[name=audience]', 'Billing');
  await p.locator('input[type=file]').first().setInputFiles({
    name: 'private.md', mimeType: 'text/plain', buffer: Buffer.from('1. Compare both plans')
  });
  await click('Review sources');
  await p.locator('[data-compare]').setInputFiles(prior);
  const reminder = p.getByText(/Check this guide again/);
  assert.deepEqual((await reminder.innerText()).match(/VK-\d+/g), ['VK-'+saved.id]);
  assert.equal(await p.locator('[data-draft] textarea').first().inputValue(), 'Review both rates');
  await click('Discard draft');
  assert.equal(await reminder.count(), 0);
  assert.deepEqual(await p.evaluate(id => db.tasks.find(t=>t.id===id), saved.id), approved);
  await p.reload();
  await p.waitForSelector('header');
  await p.evaluate(id => { openTask(id); switchSection('Results'); }, saved.id);
  await control('reopen');
  await control('oldOutput:0');
  assert.equal(await p.locator('.screen textarea').first().inputValue(),'Original');
  await p.click('.screen .primary');
  await idle();
  await p.reload();
  await p.waitForSelector('header');
  const draft=await p.evaluate(id=>db.tasks.find(t=>t.id===id),saved.id);
  assert.equal(draft.output,'Original');
  assert.deepEqual(draft.versions,['Original',saved.output]);
  assert.deepEqual(draft.events.find(e=>e[3]==='decision'),decision);
  assert.notEqual(draft.decision,'Approved');

});

import { taskText } from '../public/guide-task.js';
test('shared copies stop on changed terms and missing recovery, then allow the correction', () => {
  const text = 'You must file before 12 April 2027. Allow 2 days per request.';
  const copy = (body) =>
    taskText({
      format: 'Procedure',
      audience: 'Sales',
      sections: [{ text, body, title: 'Step', source: 'Policy' }],
    });
  for (const [from, to] of [
    ['12', '15'],
    ['April', 'May'],
    ['days', 'hours'],
    ['must', 'should'],
    ['before', 'after'],
    ['request', 'customer'],
  ])
    assert.throws(() => copy(text.replace(from, to)), /Policy/);
  assert.throws(() => copy(text + ' If filing fails.'), /recovery/);
  assert.match(copy(text + ' If filing fails, contact Operations.'), /Operations/);
});

test('all eight guide formats retain exact sources and edits through private save and reopen', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const expected = {
    Tutorial: ['Setup', 'Step', 'Check', 'Failure', 'Recovery'],
    Procedure: ['Approved term', 'Owner', 'Step', 'Handoff', 'Exception', 'Check', 'Proof'],
    'Project overview': ['Owner', 'Rule', 'Decision', 'Progress', 'Handoff'],
    'Technical reference': [
      'Entry point',
      'Module',
      'Interface',
      'Route',
      'Related table',
      'Configuration',
      'Dependency',
    ],
    'Contributor guide': [
      'Setup',
      'Command',
      'Configuration',
      'Interface',
      'Check',
      'Failure',
      'Rollback',
    ],
    'Decision record': ['Decision', 'Owner', 'Exception', 'Proof'],
    'Release notes': ['Progress', 'Decision', 'Check', 'Proof', 'Rollback'],
    'Recovery guide': ['Failure', 'Recovery', 'Rollback', 'Check', 'Owner'],
  };
  for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({ colorScheme, viewport: { width: 390, height: 800 } });
    page.setDefaultTimeout(4000);
    await page.goto(server.url + '/?personal');
    await page.waitForSelector('header');
    await page.context().setOffline(true);
    const before = await page.evaluate(() => {
      projectInventory.open();
      return JSON.stringify(db);
    });
    await page.fill('[name=audience]', 'Launch manager');
    const inputs = {
      'terms.md': [
        'Owner: Dana',
        'Approved term: Annual = 12 months',
        'Setup: Sign in',
        'Step: Open pricing',
        'Handoff: Finance',
        'Exception: Renewal',
        'Check: The rate matches',
        'Proof: Invoice',
        'Failure: Incorrect tax',
        'Recovery: Stop and contact Finance',
        'Rollback: Restore previous rates',
        'Decision: Hold',
        'Rule: Use the approved rate',
        'Progress: Draft',
        'Configuration: PORT=hidden',
      ].join('\n'),
      'package.json': '{"main":"main.ts","dependencies":{"rates":"1"},"scripts":{"test":"hidden"}}',
      'main.ts': "import 'rates'\nexport const total = 1\nrouter.get('/price', show)",
      'table.sql': 'REFERENCES orders(id)',
    };
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles(
        Object.entries(inputs).map(([name, text]) => ({
          name,
          mimeType: 'text/plain',
          buffer: Buffer.from(text),
        }))
      );
    const click = (name) => page.getByRole('button', { name, exact: true }).click();
    await click('Review sources');
    const select = page.locator('[data-inventory] select').first();
    await select.waitFor();
    assert.deepEqual(await select.locator('option').allTextContents(), Object.keys(expected));
    for (const [format, kinds] of Object.entries(expected)) {
      await select.selectOption({ label: format });
      await click('Prepare draft');
      const first = page.locator('[data-draft] textarea').first();
      await first.fill('Keep my example.');
      await click('Preview');
      assert.match(await page.locator('[data-draft]').innerText(), /Keep my example/);
      const saved = page.waitForEvent('download');
      await click('Download private draft');
      const path = await (await saved).path();
      const raw = await (await import('node:fs/promises')).readFile(path, 'utf8');
      assert.doesNotMatch(raw, /hidden|Recorded evidence/);
      const { sections } = JSON.parse(raw);
      assert.deepEqual(sections.map((s) => s.title).sort(), [...kinds].sort());
      for (const section of sections) {
        assert.equal(section.gap, false, format + ' ' + section.title);
        const [name, anchor] = section.source.split(' · ');
        assert.ok(anchor);
        assert.equal(
          section.hash,
          (await import('node:crypto')).createHash('sha256').update(inputs[name]).digest('hex')
        );
      }
      await click('Discard draft');
      await page.locator('[data-compare]').setInputFiles(path);
      await first.waitFor();
      assert.equal(await first.inputValue(), 'Keep my example.');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await click('Discard draft');
    }
    assert.equal(await page.evaluate(() => JSON.stringify(db)), before);
    await page.close();
  }
});
test('offline readers can reach every exported section including repeated headings', async t => {
  const browser = await launch();
  t.after(() => browser.close());
  const draft = {
    format:'Procedure', audience:'Sales & support',
    sections:['中文 & prix','Step','Step','Proof'].map((title,i)=>({
      title, source:'terms.md · L'+i, body:'Check <total> & price '+i+'\n'+'a'.repeat(90),
      note:'private observation',gap:i===3
    }))
  };
  const md=renderGuide(draft,'md');
  const targets=[1,2,3,4].map(n=>'guide-section-'+n);
  assert.deepEqual([...md.matchAll(/<a id="([^"]+)"><\/a>/g)].map(m=>m[1]),targets);
  assert.deepEqual([...md.matchAll(/\]\(#([^)]+)\)/g)].map(m=>m[1]),targets);
  assert.doesNotMatch(md,/private observation/);
  for(const colorScheme of ['light','dark']){
    const p=await browser.newPage({viewport:{width:320,height:640},colorScheme});
    await p.context().setOffline(true);
    await p.setContent(renderGuide(draft,'html'));
    assert.doesNotMatch(await p.innerText('main'),/private observation/);
    for (const [i,id] of targets.entries()){
      await p.locator('nav a').nth(i).press('Enter');
      assert.equal(await p.evaluate(()=>document.activeElement.id),id);
      assert.match(await p.locator('[id="'+id+'"] ~ p').last().innerText(),new RegExp('price '+i));
    }
    assert.equal(await p.locator('strong').innerText(),'Needs review');
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await p.close();
  }
});

test('removing a sourced recovery step cannot be masked by an unrelated contact', () => {
  const share = (body, title = 'Recovery') => taskText({
    format: 'Recovery guide',
    audience: 'Support',
    sections: [
      { title: 'Owner', text: 'Contact Sam.', body: 'Contact Sam.' },
      { title: 'Failure', text: 'Export failed.', body: 'Export failed.' },
      { title, text: 'Select the previous edition.', source: 'Operations', body },
    ],
  });
  for (const kind of ['Recovery', 'Rollback']) {
    assert.throws(() => share('  ', kind), /recovery/);
    assert.match(share('Select the previous edition.', kind), /previous edition/);
  }
  const step = body => taskText({
    sections: [{title: 'Step', source: 'Runbook', text: 'If it fails, retry.', body}],
  });
  assert.throws(() => step('Continue.'), /recovery/);
  assert.match(step('If it fails, reopen the file.'), /reopen/);
});

test('guide images stay local through export, private reopen and removal', async t => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const colorScheme of ['light','dark']) {
    const p = await browser.newPage({colorScheme,viewport:{width:390,height:810}});
    p.setDefaultTimeout(3000);
    await p.goto(server.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate(() => projectInventory.open());
    const click = name => p.getByRole('button', { name, exact: true }).click();
    const download = async name => {
      const wait = p.waitForEvent('download');
      await click(name);
      return (await wait).path();
    };
    await p.fill('[name=audience]', 'Billing');
    await p.locator('input[type=file]').first().setInputFiles({
      name:'rates.md', mimeType:'text/plain', buffer:Buffer.from('1. Review rates')
    });
    await click('Review sources');
    await click('Prepare draft');
    await p.getByText('Guide images',{exact:true}).click();
    const picker = p.getByLabel('Add image',{exact:true});
    await picker.setInputFiles({name:'broken.png',mimeType:'image/png',buffer:Buffer.from('broken')});
    await p.getByText(/Choose a PNG, JPEG/).waitFor();
    const buffer = await p.locator('[data-draft] textarea').first().screenshot();
    await picker.setInputFiles({name:'private-name.png',mimeType:'image/png',buffer});
    const field = p.getByLabel('Image 1 description');
    await field.waitFor();
    await click('Download HTML');
    await p.getByText('Describe what each image shows before sharing.').waitFor();
    const alt = 'Select "Review rates" on the draft.';
    await field.fill(alt);
    await click('Preview');
    const img = p.locator('[data-guide-preview] img');
    await img.evaluate(el=>el.decode());
    assert.equal(await img.getAttribute('alt'),alt);
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const html = await readFile(await download('Download HTML'),'utf8');
    const md = await readFile(await download('Download Markdown'),'utf8');
    assert.doesNotMatch(html+md,/private-name/);
    assert.ok(md.includes('!['+alt+'](data:image/jpeg;base64,'));
    const offline = await browser.newPage({offline:true});
    await offline.setContent(html);
    await offline.getByAltText(alt).evaluate(el=>el.decode());
    await offline.close();
    const path = await download('Download private draft');
    const copy = JSON.parse(await readFile(path,'utf8'));
    assert.doesNotMatch(taskText(copy),/data:image|Select "Review rates"/);
    assert.throws(()=>renderGuide({...copy,images:[{src:'https://example.invalid',alt}]},'html'));
    await click('Discard draft');
    await p.locator('[data-compare]').setInputFiles(path);
    await field.waitFor();
    assert.equal(await field.inputValue(),alt);
    await click('Remove image');
    assert.doesNotMatch(await readFile(await download('Download HTML'),'utf8'),/<img/);
    await p.close();
  }
});

test('optional guide help prepares a private unsent message and protects existing drafts', async t => {
  const server=await start(), browser=await launch();
  t.after(async()=>{await browser.close(); await server.close()});
  for(const colorScheme of ['light','dark']){
    const page=await browser.newPage({colorScheme,viewport:{width:colorScheme==='light'?1100:390,height:800}});
    page.setDefaultTimeout(3000);
    if (colorScheme==='light') await page.addInitScript(()=>{
      window.calls=[];
      window.webkit={messageHandlers:{personalAgent:{async postMessage(message){
        window.calls.push(message);
        return message.action==='send'?{status:'cancelled'}:true;
      }}}};
    });
    await page.goto(server.url+'/?personal');
    await page.waitForSelector('header');
    await page.evaluate(()=>{
      session.engines=['Fixture'];
      projectInventory.open();
    });
    const posts=[];
    page.on('request',r=>{if(r.method()==='POST')posts.push(r.url())});
    const press=name=>page.getByRole('button',{name,exact:true}).press('Enter');
    await page.fill('[name=audience]', 'Product team');
    await page.locator('.screen input[type=file]').first().setInputFiles({
      name:'private-source.md', mimeType:'text/plain',buffer:Buffer.from('1. Check the annual price')
    });
    await press('Review sources');
    await press('Prepare draft');
    const note=page.locator('[data-draft] textarea').first();
    await note.fill('Check both rates.');
    await page.getByText('Ask an agent for edits').press('Enter');
    await press('Draft message');
    const input=page.locator('[data-form=chat] [name=text]');
    assert.ok(await input.isVisible());
    assert.match(await input.inputValue(),/Product team[\s\S]*Check both rates/);
    assert.doesNotMatch(await input.inputValue(),/private-source|annual price/);
    assert.equal(await page.evaluate(()=>engine),'');
    assert.ok(await input.evaluate(el=>el===document.activeElement));
    if (colorScheme==='light') {
      await page.locator('.agent-choice').selectOption('OpenAI');
      await page.locator('.cloud-preview summary').click();
      await page.locator(".cloud-preview pre").filter({hasText:"Check both rates"}).waitFor();
      const preview=await page.locator('.cloud-preview pre').innerText();
      assert.match(preview,/Check both rates/);
      assert.doesNotMatch(preview,/private-source|annual price/);
      assert.equal(await page.evaluate(()=>calls.some(c=>c.action==='send')),false);
      await input.press('Enter');
      await page.waitForFunction(()=>calls.some(c=>c.action==='send'));
      const sent=await page.evaluate(()=>calls.filter(c=>c.action==='send'));
      assert.deepEqual(sent.map(c=>c.prompt),[preview]);
      // Sending creates a thread. Only the unsent new-chat slot can collide.
      await press('New chat');
    }
    await input.fill('Keep this private question');
    await page.evaluate(()=>closeChat());
    await press('Draft message');
    assert.equal(await input.inputValue(),'Keep this private question');
    await page.evaluate(()=>{closeChat();session.engines=[];delete window.webkit});
    await press('Draft message');
    await page.getByText(/Agent help is unavailable/).waitFor();
    assert.equal(await note.inputValue(),'Check both rates.');
    assert.equal(await page.evaluate(()=>chatOpen),false);
    assert.deepEqual(posts,[]);
    await page.close();
  }
});
