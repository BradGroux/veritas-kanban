import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { inspectPage, spec } from './demo-plan.js';

const site = z
  .string()
  .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/)
  .refine((v) => URL.canParse(v) && new URL(v).origin === v);
const label = spec.shape.goal;
const schema = z.strictObject({
  id: z.uuid(),
  sites: z.array(site).min(1).max(10),
  steps: z
    .array(z.strictObject({ site, control: label, expected: label }))
    .min(1)
    .max(100),
});
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// A local rehearsal host supplies snapshots for exact origins. There is no network fallback.
export function browserWork(browser, file, snapshot) {
  const db = new DatabaseSync(file);
  db.exec(
    'PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS browser_receipts (id TEXT PRIMARY KEY, edition TEXT, next INTEGER, pending INTEGER)'
  );
  async function run(input, consent) {
    const plan = schema.parse(input);
    if (!plan.steps.every((s) => plan.sites.includes(s.site)))
      throw Error('Check the allowed sites before continuing.');
    const edition = hash(plan);
    const read = () => db.prepare('SELECT * FROM browser_receipts WHERE id=?').get(plan.id);
    const row = read() ?? { edition, next: 0, pending: 0 };
    if (row.edition !== edition)
      throw Error('The plan changed. Check the earlier receipt before starting a new plan.');
    if (row.next === plan.steps.length) return { status: 'complete', completed: row.next };
    const step = plan.steps[row.next];
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block', acceptDownloads: false });
    let blocked = false;
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(1500);
      const stop = () => {
        blocked = true;
      };
      context.on('page', (other) => {
        stop();
        void other.close().catch(() => {});
      });
      page.on('dialog', (dialog) => {
        stop();
        void dialog.dismiss().catch(() => {});
      });
      page.on('download', stop);
      await context.routeWebSocket('**/*', (ws) => {
        stop();
        ws.close();
      });
      const document = await snapshot(step.site);
      if (typeof document !== 'string' || document.length > 1000000)
        throw Error('Refresh the local test page.');
      let initial = true;
      await context.route('**/*', (route) => {
        const request = route.request();
        if (
          initial &&
          request.url() === step.site + '/' &&
          request.resourceType() === 'document' &&
          request.method() === 'GET'
        ) {
          initial = false;
          return route.fulfill({ contentType: 'text/html', body: document });
        }
        stop();
        return route.abort();
      });
      await page.goto(step.site);
      const valid = async () => {
        if (blocked || page.url() !== step.site + '/')
          throw Error('Unexpected destination. Check the site before continuing.');
        if (
          (await page
            .locator(
              'iframe:visible,[data-private]:visible,input[type=password]:visible,[autocomplete=one-time-code]:visible'
            )
            .count()) ||
          (await page.getByRole('button', { name: /^(sign in|log in)$/i }).count())
        )
          throw Error(
            'Complete sign-in separately or remove private fields. Nothing was recorded.'
          );
      };
      await valid();
      const expected = page.getByText(step.expected, { exact: true }).filter({ visible: true });
      const finish = () => {
        const updated = db
          .prepare(
            'UPDATE browser_receipts SET next=next+1,pending=0 WHERE id=? AND edition=? AND next=? AND pending=1'
          )
          .run(plan.id, edition, row.next);
        if (!updated.changes) throw Error('Check the latest receipt.');
        return {
          status: row.next + 1 === plan.steps.length ? 'complete' : 'verified',
          completed: row.next + 1,
        };
      };
      if (row.pending) {
        if ((await expected.count()) === 1) return finish();
        return {
          status: 'uncertain',
          completed: row.next,
          next: 'Check the destination receipt. Do not resubmit.',
        };
      }
      if (await expected.count())
        throw Error('The expected result already appears. Check the destination first.');
      const { controls } = await inspectPage(page, step.site);
      const matches = controls.filter((c) => c.name === step.control);
      if (matches.length !== 1 || matches[0].disabled || matches[0].action !== 'click')
        throw Error('Check the changed control and rehearse again.');
      const target = page.getByRole('button', { name: step.control, exact: true });
      if ((await target.count()) !== 1) throw Error('Choose one visible button.');
      const key = hash([edition, row.next, document]);
      if (consent !== key)
        return {
          status: 'confirm',
          completed: row.next,
          step,
          remaining: plan.steps.slice(row.next),
          key,
        };
      await valid();
      db.prepare('INSERT OR IGNORE INTO browser_receipts VALUES(?,?,0,0)').run(plan.id, edition);
      const updated = db
        .prepare(
          'UPDATE browser_receipts SET pending=1 WHERE id=? AND edition=? AND next=? AND pending=0'
        )
        .run(plan.id, edition, row.next);
      if (!updated.changes) throw Error('Check the latest receipt.');
      try {
        await target.click();
        await expected.waitFor({ state: 'visible' });
        await valid();
        return finish();
      } catch {
        return {
          status: 'uncertain',
          completed: row.next,
          next: 'Check the destination receipt. Do not resubmit.',
        };
      }
    } finally {
      await context.close();
    }
  }
  return { run, close: () => db.close() };
}
