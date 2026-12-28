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
import { compareDraft } from '../public/guide-draft.js';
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
