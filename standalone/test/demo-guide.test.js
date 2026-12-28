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
  assert.doesNotMatch(output.html, /<script>|<private>|step-2/);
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
  assert.match(changes[0], /aaaaaaaaaaaa to bbbbbbbbbbbb/);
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
    { guideSelection: [step, step] },
    { guideSelection: [{ ...step, index: 1 }] },
    { chapters: [{ ...receipt.chapters[0], control: 'Save' }] },
    { guideSelection: [{ ...step, note: 'X'.repeat(2001) }] },
  ])
    assert.throws(() => savedEdition({ ...receipt, ...override }));
});
test('an insertion or removal identifies its own step and a changed outcome only',()=>{
 const before={plan:{steps:['Open','Price','Save','Done'].map(control=>({control,expected:'Visible'}))}};
 const after=structuredClone(before);
 after.plan.steps.splice(1,0,{control:'Select annual'});
 after.plan.steps[3].expected='Confirmed';
 assert.deepEqual(takeChanges(before,after),['Step 2 · Added Select annual','Step 4 · Save · Changed result']);
 assert.deepEqual(takeChanges(after,before),['Step 2 · Removed Select annual','Step 3 · Save · Changed result']);
});
