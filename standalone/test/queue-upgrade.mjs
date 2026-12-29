// Run locally from standalone with the load-test baseline in git history.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectionRuns } from '../connection-runs.js';
import { readPrivate, restorePrivate, validatePrivate } from '../private-backup.js';

const baseline = '9616de4c041ea722f555302ff4b0421afbac9798';
const root = mkdtempSync(join(tmpdir(), 'queue-upgrade-'));
let active;
try {
  const archive = execFileSync('git', ['archive', baseline, 'package.json',
    'connection-runs.js', 'connection-events.js', 'public/*.js'], {maxBuffer: 16 * 1024 * 1024});
  execFileSync('tar', ['-xf', '-', '-C', root], {input: archive});
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  const original = await import(pathToFileURL(join(root, 'connection-runs.js')));
  const data = join(root, 'data');
  mkdirSync(data);
  const open = (impl, dir = data) => {
    active?.close();
    active = undefined;
    active = impl(dir, 'launch', user => user === 'owner');
    return active;
  };
  const old = open(original.connectionRuns);
  const policy = {
    caller: 'fixture', project: 'launch', action: 'fixture', edition: '1',
    fields: ['text'], expires: Date.now()+600000, maxRequests: 4, maxConcurrent: 1,
    maxMillis: 30000, maxCents: 0, approval: false
  };
  const { grantId, generation } = old.manage('owner', 'create', policy);
  const identity = { caller: policy.caller, project: policy.project, grantId, generation };
  old.manage('owner', 'resume', grantId);
  const inputs = ['complete','fail','cancel','wait'].map(key => ({
    key, edition:'1', action:policy.action, project:policy.project, fields:{text:key}
  }));
  const ids = inputs.map(input => old.submit(identity, input, 0).id);
  old.advance(grantId, ids[0], 'start');
  const effects = [ids[0]];
  old.advance(grantId, ids[0], 'succeeded', null, ids[0]);
  const next = open(connectionRuns);
  next.advance(grantId, ids[1], 'start');
  assert.throws(() => next.advance(grantId, ids[3], 'start'), /Concurrent run limit/);
  next.advance(grantId, ids[1], 'failed');
  next.advance(grantId, ids[2], 'cancel', 'owner');
  const expected = next.history(identity);
  assert.deepEqual(expected.map(x=>x.status), ['queued','cancelled','failed','succeeded']);
  const check = store => {
    assert.deepEqual(store.history(identity), expected);
    for (const [i,input] of inputs.entries()) {
      const receipt = store.submit(identity,input,0);
      assert.equal(receipt.id, ids[i]);
      assert.equal(receipt.result, effects.includes(receipt.id) ? receipt.id : null);
    }
    assert.deepEqual(store.history(identity), expected);
  };
  check(open(connectionRuns));
  const snapshot = readPrivate(data, 'launch');
  validatePrivate(snapshot, []);
  const copy = join(root,'restored');
  mkdirSync(copy);
  restorePrivate(copy, 'launch', snapshot);
  const restored = open(connectionRuns,copy);
  assert.throws(()=>restored.submit(identity,inputs[0],0), /paused/);
  restored.manage('owner','resume',grantId);
  check(restored);
  check(open(original.connectionRuns,copy));
  check(open(connectionRuns,copy));
  active.manage('owner','revoke',grantId);
  assert.throws(()=>open(original.connectionRuns,copy).history(identity), /unavailable/);
  console.log('Four receipt states preserved on upgrade, restart, restore, rollback and re-upgrade. Revocation survived rollback.');
} finally {
  active?.close();
  rmSync(root,{recursive:true,force:true});
}
