import { directory, records } from './history.mjs';
import { git } from './plan.mjs';

const runs = records(directory()).reverse();
const tree = git('rev-parse', 'HEAD^{tree}');
const cohorts = Map.groupBy(runs, (r) => r.key);
const report = [];
const q = (xs, p) => xs.toSorted((a, b) => a - b)[Math.ceil(p * xs.length) - 1] ?? null;
const stats = (xs) => ({ n: xs.length, median: q(xs, 0.5), p95: q(xs, 0.95) });
for (const [key, rows] of cohorts) {
  const ok = rows.filter((r) => r.success && r.complete);
  const shadow = rows.filter((r) => r.complete && r.proposal.mode === 'shadow');
  const failed = shadow.filter((r) => !r.success);
  const latest = rows.at(-1);
  const files = Object.keys(latest.results)
    .map((file) => {
      const times = ok.filter((r) => r.results[file]).map((r) => r.results[file].ms);
      const prior = q(times.slice(0, -1), 0.5);
      return {
        file,
        ...stats(times),
        lastMs: times.at(-1),
        deltaMs: prior == null ? null : times.at(-1) - prior,
        failures: rows.filter((r) => r.results[file]?.failed).length,
      };
    })
    .sort((a, b) => b.median - a.median);
  const previous = ok.findLast((r) => r.clean && r.tree === tree);
  report.push({
    key,
    workers: latest.workers,
    attempts: rows.length,
    successful: ok.length,
    incomplete: rows.filter((r) => !r.complete).length,
    passingWallMs: stats(ok.map((r) => r.wall)),
    passingCPUSeconds: stats(ok.map((r) => r.cpuSeconds).filter(Number.isFinite)),
    firstFailureMs: stats(rows.map((r) => r.firstFailureMs).filter(Number.isFinite)),
    recordedCleanHeadTreeRun: previous?.start ?? null,
    shadowRuns: shadow.length,
    failedShadowRuns: failed.length,
    proposedFiles: shadow.reduce((n, r) => n + r.proposal.selected.length, 0),
    executedFiles: shadow.reduce((n, r) => n + r.order.length, 0),
    missedRuns: failed
      .filter((r) => r.missed.length)
      .map((r) => ({ head: r.head, missed: r.missed })),
    files,
  });
}
console.log(JSON.stringify(report, null, 2));
