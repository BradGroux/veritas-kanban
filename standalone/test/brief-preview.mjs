// Local, disposable V17 reader exercise. Do not collect input or record the reader.
import { chromium } from 'playwright';
import { start, launch, synced } from './support.js';
import assert from 'node:assert/strict';
const server = await start();
const check = process.argv.includes('--check');
let browser;
try {
  browser = await launch();
  const seed = await browser.newPage();
  seed.setDefaultTimeout(4000);
  await seed.goto(server.url + '/?personal');
  const ids = [];
  for (const title of [
    'Update the price comparison table',
    'Check the first invoice',
    'Review the annual plan launch',
  ]) {
    if (ids.length) await seed.evaluate(() => go('mine'));
    await seed.click('header [data-a=new]');
    await seed.fill('.screen [name=title]', title);
    await seed.click('.screen .primary');
    await synced(seed);
    ids.push(await seed.evaluate(() => task().id));
  }
  await seed.evaluate(async (ids) => {
    const { fields, nextDraft } = await import('./brief-model.js');
    const values = Object.fromEntries(Object.keys(fields).map((k) => [k, '']));
    Object.assign(values, {
      audience: 'Customers choosing an annual plan',
      problem: 'Customers cannot tell how much they will pay today.',
      promise: 'Customers can compare the two plans and verify the first charge.',
      exclusions: 'Do not change the rates.',
      evidence: 'Annual plan rate card, edition 4',
      recovery: 'Keep the existing page until both amounts agree.',
    });
    const item = (label, proof, targets) => ({
      label,
      proof,
      targets,
      verifier: 'Sam Lee',
      proposal: '',
      change: '',
    });
    task().briefs = [
      nextDraft(
        [],
        values,
        [
          item(
            'Customers can compare monthly and annual prices',
            'The table matches both rates on the rate card.',
            [ids[1]]
          ),
          item(
            'The first invoice shows the annual charge',
            'The first charge matches the published annual total.',
            []
          ),
        ],
        me,
        session.workspace
      ),
    ];
    save();
  }, ids);
  await synced(seed);
  const storageState = await seed.context().storageState({ indexedDB: true });
  await browser.close();
  browser = await chromium.launch({ headless: check, channel: 'chrome' });
  const page = await browser.newPage({
    storageState,
    viewport: check ? { width: 1180, height: 860 } : null,
  });
  page.setDefaultTimeout(6000);
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('header');
  await page.evaluate((id) => openTask(id), ids[2]);
  await page.getByRole('button', { name: 'Preview work', exact: true }).waitFor();
  await page.context().setOffline(true);
  if (check) {
    assert.equal(await page.evaluate(() => task().briefs.length), 1);
    await page.getByRole('button', { name: 'Preview work', exact: true }).click();
    for (const title of ['Reuse', 'Needs a decision'])
      await page.getByRole('heading', { name: title, exact: true }).waitFor();
    await page.getByRole('button', { name: 'Edit brief', exact: true }).click();
    const rows = page.locator('[data-outcome]');
    for (let i = 0; i < 2; i++) {
      const row = rows.nth(i);
      await row.locator('summary').click();
      if (i === 0) await row.locator('input[value="' + ids[1] + '"]').uncheck();
      await row.locator('input[value="' + ids[i] + '"]').check();
    }
    await page.getByRole('button', { name: 'Save edition', exact: true }).click();
    await synced(page);
    assert.deepEqual(
      await page.evaluate(() =>
        task()
          .briefs.at(-1)
          .outcomes.map((o) => o.targets)
      ),
      [[ids[0]], [ids[1]]]
    );
    console.log('Disposable fixture and offline correction verified.');
  } else {
    console.log('V17 is ready. Closing this test window ends the attempt.');
    await page.waitForEvent('close', { timeout: 0 });
  }
} finally {
  await browser?.close();
  await server.close();
}
