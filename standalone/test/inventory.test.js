import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup } from './support.js';
for (const personal of [true, false])
  test('selected sources stay local, ' + (personal ? 'offline' : 'shared'), async (t) => {
    const server = await start();
    t.after(() => server.close());
    const browser = await launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (personal) {
      await page.goto(server.url + '/?personal');
      await page.waitForSelector('header');
    } else await signup(page, server.url);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('My project').first().click();
    await button('Project options').click();
    await button('Document this project').click();
    await page.waitForTimeout(100);
    assert.deepEqual(errors, []);
    const before = await page.evaluate(() => JSON.stringify(db));
    const requests = [];
    page.on('request', (r) => requests.push(r.url()));
    if (personal) await page.context().setOffline(true);
    await page.fill('[name=audience]', 'Launch team');
    await button('Review sources').click();
    const output = page.locator('[data-inventory]');
    assert.match(await output.innerText(), /Choose at least/);
    await page.getByLabel(/Review launch pricing/).check();
    await button('Review sources').click();
    await output.locator('summary').first().click();
    assert.match(await output.innerText(), /Test both totals/);
    assert.doesNotMatch(await output.innerText(), /Release a patch/);
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles(
        [
          [
            'README.md',
            '# Installation\nOwner: Ops\n[Tools](missing.md)\nApproved term: Team plan\nHandoff: Finance\nDecision: Hold',
          ],
          ['README.md', '# Maintenance'],
          ['entry.ts', "import main from 'lib'\nexport function main() {}\napp.get('/items', fn)"],
          ['schema.sql', 'REFERENCES projects(id)'],
          ['package.json', '{"main":"entry.ts","dependencies":{"lib":"1"}}'],
          ['retired.md', '# Old policy'],
          ['private.bin', 'private data'],
        ].map(([name, s]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(s) }))
      );
    await button('Review sources').click();
    await output.locator(':scope > details > summary').nth(6).waitFor();
    await output.locator('details').evaluateAll((rows) => rows.forEach((r) => (r.open = true)));
    const text = await output.innerText();
    for (const token of [
      'Installation',
      'Owner · Ops',
      'Approved term · Team plan',
      'Handoff · Finance',
      'Decision · Hold',
      'missing from this selection',
      'Maintenance',
      'Module · lib',
      'Declaration · main',
      'Route · /items',
      'Related table · projects',
      'Dependency · lib',
      'Entry point · entry.ts',
      'Retired',
      'could not be read',
    ])
      assert.ok(text.includes(token), token);
    const facts = await output.locator('[data-source-fact]').allInnerTexts();
    assert.ok(facts.length > 10);
    for (const fact of facts) assert.match(fact, /SHA-256 · [a-f0-9]{64}/);
    assert.match(
      facts.find((f) => f.includes('Route · /items')),
      /entry.ts · Line 3/
    );
    assert.equal(text.match(/Compare editions/g).length, 2);
    assert.doesNotMatch(text, /private/);
    assert.equal(await page.evaluate(() => JSON.stringify(db)), before);
    const competing = await page.evaluate(async () => {
      const files = ['A', 'A', 'B', 'C', 'D'].map(
        (value, i) =>
          new File(
            ['Approved term: Plan = ' + value],
            i === 3 ? 'retired.md' : 'policy' + i + '.md'
          )
      );
      files.push(new File(['Approved term: Tier = Base'], 'terms.md'));
      return (await projectInventory.inspect([], files)).map((row) => !!row.conflict);
    });
    assert.deepEqual(competing, [true, true, true, false, true, false]);
    assert.deepEqual(requests, []);
    for (const width of [390, 1180]) {
      await page.setViewportSize({ width, height: 800 });
      await assertCheckboxSpacing(page);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await button('Create reusable skill').click();
    assert.equal(
      await page.locator('.screen [name=title]').inputValue(),
      'mapping-project-documentation'
    );
    assert.doesNotMatch(
      await page.locator('.screen [name=body]').inputValue(),
      /Launch team|missing.md/
    );
    assert.deepEqual(errors, []);
  });

async function assertCheckboxSpacing(page) {
  const rows = await page.locator('.screen label.check').evaluateAll((labels) =>
    labels.map((label) => {
      const box = label.querySelector('input').getBoundingClientRect();
      const text = label.querySelector('span').getBoundingClientRect();
      return (
        box.width === 18 &&
        text.left - box.right === 10 &&
        Math.abs(text.top + text.height / 2 - box.top - box.height / 2) < 1
      );
    })
  );
  assert.ok(rows.length && rows.every(Boolean));
}
