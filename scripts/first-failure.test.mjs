import assert from 'node:assert/strict';
import test from 'node:test';
import firstFailure from '../standalone/test/first-failure.js';

test('reports the first unexpected completion and drains the remaining events', async () => {
  const failure = { name: 'broken', file: 'case.js', line: 9, details: { passed: false } };
  let drained = false;
  async function* events() {
    yield { type: 'test:complete', data: { ...failure, todo: true, name: 'todo' } };
    yield { type: 'test:complete', data: { ...failure, skip: true, name: 'skip' } };
    yield { type: 'test:complete', data: { details: { passed: true } } };
    yield { type: 'test:complete', data: failure };
    yield { type: 'test:complete', data: { ...failure, name: 'later' } };
    drained = true;
  }
  const reporter = firstFailure(events());
  assert.equal((await reporter.next()).value, 'First failure: broken (case.js:9). Tests continue.\n');
  assert.equal(drained, false);
  assert.equal((await reporter.next()).done, true);
  assert.equal(drained, true);
});
