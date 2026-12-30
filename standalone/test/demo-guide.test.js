import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guide } from '../demo-guide.js';
test('guide order, omission, image selection, escaping and replay use original timestamps', () => {
  const take = {
    captions: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nCheck the price — $60.\n',
    chapters: [{ time: 0 }, { time: 2 }, { time: 7.25 }],
    plan: { goal: '<script>', steps: ['First', 'Second', 'Third'].map((control) => ({ control })) },
    stills: ['first', 'second', 'third'],
  };
  const sections = [2, 0].map((index) => ({
    index,
    title: 'Do this',
    action: 'Choose a step',
    outcome: 'Ready',
    note: '<private>',
    alt: index ? 'Ready status' : '',
  }));
  const output = guide(take, sections);
  const embedded = output.html.match(/src="data:text\/vtt;charset=utf-8;base64,([^"]+)"/);
  assert.equal(Buffer.from(embedded[1], 'base64').toString(), take.captions);
  assert.deepEqual(output.images, [['step-3.jpg', 'third']]);
  assert.match(output.html, /demo.mp4#t=7.250.*demo.mp4#t=0.000/);
  assert.doesNotMatch(output.html, /<script[\s/>]/i);
  assert.doesNotMatch(output.html, /<private>|step-2/);
  assert.deepEqual(
    output.plan.steps.map((s) => s.control),
    ['Third', 'First']
  );
  assert.throws(() => guide(take, [sections[0], sections[0]]));
});

import { takeChanges } from '../public/demo-session.js';
test('compare the previous take with a narrow rerun, step edits and a new browser build', () => {
  const previous = {
    revision: 'aaaaaaaaaaaa',
    viewport: '1280 × 800 × light',
    plan: { steps: [{ control: 'Save', caption: 'Save it' }, { control: 'Close' }] },
  };
  assert.deepEqual(takeChanges(previous, structuredClone(previous)), []);
  const current = {
    revision: 'bbbbbbbbbbbb',
    viewport: '390 × 840 × dark',
    plan: { steps: [{ control: 'Save', caption: 'Save your work', pause: 3 }] },
  };
  const changes = takeChanges(previous, current);
  assert.equal(changes.length, 4);
  assert.match(changes[0], /App fingerprint changed from aaaaaaaaaaaa to bbbbbbbbbbbb/);
  assert.match(changes[1], /390 × 840 × dark/);
  assert.match(changes[2], /Step 1 .*caption, pause/);
  assert.match(changes[3], /Removed Close/);
});

test('a receipt can restore selected wording once per chapter and cannot supply a different action', async () => {
  const { savedEdition } = await import('../public/demo-editor.js');
  const hash = 'c'.repeat(64);
  const plan = {
    version: 1,
    goal: 'New request',
    audience: 'Support',
    environment: 'local',
    fixture: 'example',
    start: 'task',
    width: 390,
    height: 800,
    steps: [{ control: 'New task', expected: 'Create task' }],
  };
  const step = {
    index: 0,
    title: 'Start',
    action: 'Choose New task',
    outcome: 'Create task',
    note: 'Check dates',
    alt: '',
  };
  const receipt = {
    plan,
    revision: hash,
    data: hash,
    details: hash,
    viewport: '390 × 800 × light',
    chapters: [{ ...plan.steps[0], caption: 'Start a task', time: 0 }],
    guideSelection: [step],
  };
  assert.equal(savedEdition(receipt).rows[0].fields.note, 'Check dates');
  for (const override of [
    { chapters: [{ ...receipt.chapters[0], sourceEdition: 'Policy 2' }] },
    { chapters: [{ ...receipt.chapters[0], expected: 'Changed' }] },
    { guideSelection: [step, step] },
    { guideSelection: [{ ...step, index: 1 }] },
    { chapters: [{ ...receipt.chapters[0], control: 'Save' }] },
    { guideSelection: [{ ...step, note: 'X'.repeat(2001) }] },
  ])
    assert.throws(() => savedEdition({ ...receipt, ...override }));
});
test('an insertion or removal identifies its own step and a changed outcome only', () => {
  const before = {
    plan: {
      steps: ['Open', 'Price', 'Save', 'Done'].map((control) => ({ control, expected: 'Visible' })),
    },
  };
  const after = structuredClone(before);
  after.plan.steps.splice(1, 0, { control: 'Select annual' });
  after.plan.steps[3].expected = 'Confirmed';
  assert.deepEqual(takeChanges(before, after), [
    'Step 2 · Added Select annual',
    'Step 4 · Save · Changed result',
  ]);
  assert.deepEqual(takeChanges(after, before), [
    'Step 2 · Removed Select annual',
    'Step 3 · Save · Changed result',
  ]);
});

import { start, launch } from './support.js';
test('retakes preserve unmatched edits separately and link every step to the new take', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const colorScheme of ['light', 'dark']) {
    const p = await browser.newPage({ colorScheme, viewport: { width: 390, height: 815 } });
    await p.goto(server.url + '/?personal');
    await p.waitForSelector('header');
    const data = await p.evaluate(async (dark) => {
      if (isDark(db) !== dark) action('theme');
      const { editGuide } = await import('/demo-guide-editor.js');
      show('Review browser recording', '<div class="library-form stack" data-edits></div>');
      const box = document.querySelector('[data-edits]');
      const video = { currentTime: 0, focus() {} };
      const take = {
        chapters: ['Review', 'Change amount', 'Review', 'Finish'].map((control, i) => ({
          control,
          caption: 'Choose ' + control,
          expected: 'Done',
          time: i + 2,
        })),
      };
      const prev = ['Review', 'Remove', 'Change amount', 'Finish'].map((control, i) => ({
        control,
        time: i,
        caption: 'Choose ' + control,
        expected: 'Done',
        include: true,
        fields: {
          title: control,
          action: 'Choose ' + control,
          outcome: 'Done',
          alt: '',
          note: 'Note ' + i,
        },
      }));
      take.chapters[1].expected = 'Amount saved';
      const read = editGuide(box, take, video, prev);
      const result = read();
      const times = [...box.querySelectorAll('[data-seek]')].map((button) => {
        button.click();
        return video.currentTime;
      });
      box.replaceChildren();
      take.chapters[3].sourceEdition = 'Pricing policy 2';
      const next = editGuide(box, take, video, result, read.unmatched);
      return {
        times,
        result,
        revised: next().map((s) => [s.include, s.fields.note]),
        unmatched: next.unmatched.map((s) => s.fields.note),
        width: document.documentElement.scrollWidth,
      };
    }, colorScheme === 'dark');
    assert.deepEqual(data.revised, data.result.map((s, i) => [i === 3 ? false : s.include, s.fields.note]));
    assert.deepEqual(data.times, [2, 3, 4, 5]);
    assert.deepEqual(data.unmatched, ['Note 0', 'Note 1']);
    assert.equal(data.result[1].fields.note, 'Note 2');
    assert.equal(data.result[1].fields.outcome, 'Amount saved');
    assert.deepEqual(
      data.result.map((r) => r.include),
      [false, false, false, true]
    );
    assert.ok(data.width <= 390);
    await p.locator('[data-edits] summary').press('Enter');
    await p.getByText('Reader note · Note 1', { exact: true }).waitFor({ timeout: 2500 });
    await p.close();
  }
});
