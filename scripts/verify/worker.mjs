import { run } from 'node:test';
import { spec, tap } from 'node:test/reporters';
import { basename, join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';

const [dir, format] = process.argv.slice(2);
const { order, workers } = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'));
const files = order.map(({ file }) => 'test/' + file);
const results = {},
  cases = [];
let summary, firstFailureMs;
const begin = performance.now();
const stream = run({
  files,
  concurrency: workers,
  execArgv: ['--import', new URL('./observe.mjs', import.meta.url).href],
});
stream.on('test:complete', (d) => {
  const failed = d.details.passed === false && !d.skip && !d.todo;
  if (failed && firstFailureMs === undefined) {
    firstFailureMs = performance.now() - begin;
    console.error('First failure: %s (%s:%s). Tests continue.', d.name, d.file, d.line);
  }
  if (!d.file) return;
  const file = basename(d.entryFile || d.file);
  if (!d.entryFile && (d.name === d.file || d.name === 'test/' + file)) {
    results[file] = { ms: d.details.duration_ms, failed };
  } else {
    cases.push({ file, name: d.name, failed, skip: Boolean(d.skip || d.todo) });
  }
});
stream.on('test:summary', (d) => {
  if (!d.file) summary = d;
});
await pipeline(stream, format === 'tap' ? tap : new spec(), process.stdout);
if (!summary) throw Error('Missing test summary');
writeFileSync(
  join(dir, 'outcome.json'),
  JSON.stringify({ results, cases, firstFailureMs, counts: summary.counts })
);
if (!summary.success || summary.counts.tests === 0) process.exitCode = 1;
