import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { save, schema } from './verify/history.mjs';
import { buildReport } from './verify/report.mjs';

test('local report reconciles each receipt and measures only comparable batches', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-report-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function attempt(start, options = {}) {
    const id = `${start}-1`;
    const file = options.file ?? 'first.test.js';
    const plan = {
      schema,
      start,
      key: 'env',
      head: 'fixture',
      tree: options.tree ?? 'tree',
      workers: 1,
      proposal: { mode: 'shadow', selected: [file] },
      order: [{ file }],
    };
    if (!options.noPlan) save(dir, id + '.plan', plan);
    if (options.noOutcome) return;
    if (options.corrupt) {
      writeFileSync(join(dir, id + '.run.json'), '{');
      return;
    }
    const failed = options.fail ?? false;
    save(dir, id + '.run', {
      ...plan,
      tree: options.outcomeTree ?? plan.tree,
      results: { [options.resultFile ?? file]: { ms: start, failed } },
      cases: [{ file, name: options.caseName ?? 'first case', failed }],
      missed: failed ? [{ file, name: 'first case' }] : [],
      firstFailureMs: failed ? start : null,
      complete: options.complete ?? true,
      wall: start * 10,
      cpuSeconds: start,
      clean: options.clean ?? true,
      success: !failed,
    });
  }
  attempt(1);
  attempt(2);
  attempt(3, { fail: true });
  attempt(4, { tree: 'other tree' });
  attempt(5, { file: 'other.test.js' });
  attempt(6, { caseName: 'other case' });
  attempt(7, { noOutcome: true });
  attempt(8, { clean: false });
  attempt(9, { corrupt: true });
  attempt(10, { noPlan: true });
  attempt(11, { outcomeTree: 'mismatch' });
  attempt(12, { resultFile: 'mismatch.test.js' });
  attempt(13, { complete: false, fail: true });
  writeFileSync(join(dir, 'unrelated.tmp'), 'incomplete atomic write');

  const result = buildReport(dir, 'tree');
  assert.equal(result.attempts, 13);
  assert.equal(result.complete, 7);
  assert.equal(result.incomplete, 2);
  assert.equal(result.invalid, 4);
  assert.equal(result.comparable.length, 4);
  assert.deepEqual(
    result.excluded.filter((r) => r.status !== 'invalid').map(({ id, status }) => [id, status]),
    [['7-1', 'outcome missing'], ['8-1', 'dirty'], ['13-1', 'incomplete']]
  );
  assert.deepEqual(result.excluded.find((r) => r.status === 'dirty').wallMs, 80);
  const original = result.comparable.find((r) => r.attempts === 3);
  assert.equal(original.successful, 2);
  assert.deepEqual(original.passingWallMs, { n: 2, median: 10, p95: 20 });
  assert.deepEqual(original.passingCPUSeconds, { n: 2, median: 1, p95: 2 });
  assert.equal(original.recordedCleanHeadTreeRun, 2);
  assert.deepEqual(original.firstFailureMs, { n: 1, median: 3, p95: 3 });
  assert.equal(original.missedRuns.length, 1);
  assert.equal(original.files[0].deltaMs, 1);
  assert.equal(original.files[0].failures, 1);

  const other = result.comparable.find((r) => r.tree === 'other tree');
  assert.equal(other.recordedCleanHeadTreeRun, null);
});
