import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifySwitches } from './verify-continuity.mjs';

const revision = 'a'.repeat(40);
const fixture = () => Object.fromEntries(['previous', 'direct', 'store', 'brew'].map(binary =>
  [binary, { binary, build: binary === 'previous' ? 7 : 8, commit: revision }]));

test('each transition must distinguish a saved task from stale destination data', () => {
  const last = new Map();
  const edges = [];
  let source;
  verifySwitches(fixture(), revision, 8, ({ binary }, dark, resume) => {
    if (resume) {
      assert.equal(last.get(binary), !dark, binary);
      assert.equal(last.get(source), dark);
      edges.push(source + ':' + binary);
    } else source = binary;
    last.set(binary, dark);
  });
  assert.deepEqual(edges.sort(), [
    'brew:direct', 'brew:store', 'direct:brew', 'direct:store', 'previous:direct',
    'previous:store', 'store:brew', 'store:direct', 'store:previous',
  ]);
});

test('reject stale matched apps, wrong build, repeated path and invalid upgrade before launch', () => {
  for (const edit of [
    a => { for (const app of Object.values(a)) app.commit = 'b'.repeat(40); },
    a => { a.brew.build++; },
    a => { a.store.commit = 'b'.repeat(40); },
    a => { a.brew.binary = a.direct.binary; },
    a => { a.previous.build = 8; },
  ]) {
    const apps = fixture();
    edit(apps);
    let launches = 0;
    assert.throws(() => verifySwitches(apps, revision, 8, () => launches++));
    assert.equal(launches, 0);
  }
});
