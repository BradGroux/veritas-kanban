import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectPage, propose } from '../demo-plan.js';
import { start, launch, signup, synced } from './support.js';
test('inspect task review and conditional form without acting', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  await signup(page, server.url);
  await page.click('header [data-a=new]');
  await page.fill('.screen [name=title]', 'Check launch pricing');
  await page.click('.screen .primary');
  await synced(page);
  const base = {
    goal: 'Review launch pricing',
    audience: 'Project owners',
    environment: 'local',
    fixture: 'launch',
    start: 'review',
    width: 1100,
    height: 760,
  };
  const inspect = () => inspectPage(page, server.url);
  const before = await page.evaluate(() => JSON.stringify(db));
  const first = await inspect();
  const draft = propose(
    { ...base, steps: [{ control: 'Send to review', expected: 'In review' }] },
    [first]
  );
  assert.equal(draft.scenes[0].action, 'click');
  assert.equal(await page.evaluate(() => JSON.stringify(db)), before);
  await assert.rejects(inspectPage(page, 'http://127.0.0.1:1'));
  const form = (show) =>
    '<label>Delivery<select required><option>Collect</option><option>Ship</option></select></label><label ' +
    (show ? '' : 'hidden') +
    '>Address<input value="not saved"></label><label>Password<input type=password value="not saved"></label><button>Next</button><button>Next</button>';
  await page.setContent(form(false));
  const closed = await inspect();
  await page.setContent(form(true));
  const open = await inspect();
  assert.deepEqual(closed.controls[0].choices, ['Collect', 'Ship']);
  assert.equal(closed.controls[0].required, true);
  assert.equal(open.controls.length, closed.controls.length + 1);
  assert.doesNotMatch(JSON.stringify(open), /Password|not saved/);
  const request = {
    ...base,
    goal: 'Request delivery',
    steps: [
      { control: 'Delivery', input: 'ship', expected: 'Address is visible' },
      { control: 'Address', input: 'office', expected: 'Address entered', recovery: true },
    ],
  };
  const ready = propose(request, [closed, open]);
  assert.equal(ready.readyForRehearsal, true);
  assert.deepEqual(
    ready.scenes.map((s) => s.action),
    ['select', 'fill']
  );
  assert.deepEqual(JSON.parse(JSON.stringify(ready)), ready);
  assert.equal(propose(request, [closed, closed]).scenes[1].problem, 'Control missing.');
  request.steps.reverse();
  request.steps.push({ control: 'Next', expected: 'Open summary' });
  assert.match(propose(request, [open, closed, open]).scenes[2].problem, /More than one/);
  assert.throws(() => propose({ ...request, password: 'unsafe' }, []));
});
