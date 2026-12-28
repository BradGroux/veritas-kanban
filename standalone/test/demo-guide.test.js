import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guide } from '../demo-guide.js';
test('guide order, omission, image selection, escaping and replay use original timestamps', () => {
  const take = {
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
  assert.deepEqual(output.images, [['step-3.jpg', 'third']]);
  assert.match(output.html, /demo.mp4#t=7.250.*demo.mp4#t=0.000/);
  assert.doesNotMatch(output.html, /<script>|<private>|step-2/);
  assert.deepEqual(
    output.plan.steps.map((s) => s.control),
    ['Third', 'First']
  );
  assert.throws(() => guide(take, [sections[0], sections[0]]));
});
