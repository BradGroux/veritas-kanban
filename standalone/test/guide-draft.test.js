import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch } from './support.js';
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
    const text = await p.locator('[data-draft]').innerText();
    for (const label of [
      'Install Node locally.',
      'npm run test',
      'PORT',
      'No supporting source selected.',
      'setup.md · L1',
      'Check that The app opens',
    ])
      assert.ok(text.includes(label), label);
    assert.doesNotMatch(text, /private-value|do not include this/);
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
    assert.doesNotMatch(copy, /<script>|private|old text/);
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
      .filter({ hasText: 'Added · Confirm the renewal date' });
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
test('guide author previews exact shared text, rejects changed drafts and retains task history', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const b = await launch();
  t.after(() => b.close());
  const p = await b.newPage();
  p.setDefaultTimeout(3000);
  await p.goto(server.url + '/?personal');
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
  await click('Save to task');
  await p.getByText(/Saved on VK-/).waitFor();
  const saved = await p.evaluate(() => task());
  assert.deepEqual(saved.versions, ['Original']);
  assert.match(saved.output, /Review both rates/);
  assert.doesNotMatch(saved.output, /private.md|No supporting source/);
  await click('Preview task update');
  await p.getByText('The task already has this edition.').waitFor();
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
