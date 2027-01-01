import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trialStop } from './trial-stop.js';
test('trial stops on each incident, missing measurement or first limit', () => {
  const observe = (command, bytes = 99999999, elapsed = 2699999) =>
    trialStop({ command, elapsed, bytes });
  assert.equal(observe('mark approval withheld'), null);
  assert.equal(observe('stop loss'), 'unresolved loss of work');
  assert.equal(observe('stop approval'), 'incorrect approval');
  assert.equal(observe('stop action'), 'unapproved action');
  assert.equal(observe('done', 100000000), 'storage limit');
  assert.equal(observe('done', 0, 2700000), 'time limit');
  assert.equal(observe('done', NaN), 'measurement unavailable');
});
