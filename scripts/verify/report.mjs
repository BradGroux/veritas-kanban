import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { directory, isOutcome, schema } from './history.mjs';
import { digest, git } from './plan.mjs';

const planFields = ['schema', 'start', 'key', 'head', 'tree', 'workers', 'proposal', 'order'];

function validPlan(row) {
  return (
    row?.schema === schema &&
    Number.isSafeInteger(row.start) &&
    Number.isSafeInteger(row.workers) &&
    row.workers > 0 &&
    [row.key, row.head, row.tree].every((field) => typeof field === 'string' && field.length > 0) &&
    Array.isArray(row.proposal?.selected) &&
    Array.isArray(row.order) &&
    row.order.length > 0 &&
    row.order.every((item) => typeof item?.file === 'string')
  );
}

function readAttempts(dir) {
  const receipts = new Map();
  for (const filename of readdirSync(dir)) {
    const match = /^(\d+-\d+)\.(plan|run)\.json$/.exec(filename);
    if (!match) continue;
    const [, id, kind] = match;
    const attempt = receipts.get(id) ?? { id };
    try {
      attempt[kind] = JSON.parse(readFileSync(join(dir, filename), 'utf8'));
    } catch {
      attempt[kind] = null;
    }
    receipts.set(id, attempt);
  }

  return Array.from(receipts.values(), ({ id, plan, run }) => {
    if (!validPlan(plan)) return { id, status: 'invalid', reason: 'Plan receipt missing or invalid' };
    if (run === undefined) {
      return { id, status: 'outcome missing', head: plan.head, start: plan.start };
    }
    if (
      !isOutcome(run) ||
      !planFields.every((key) => isDeepStrictEqual(run[key], plan[key])) ||
      ![run.complete, run.success, run.clean].every((value) => typeof value === 'boolean') ||
      !run.cases.every((row) => typeof row?.file === 'string' && typeof row.name === 'string')
    ) {
      return { id, status: 'invalid', reason: 'Outcome invalid or inconsistent with plan' };
    }
    return { id, status: run.complete ? 'complete' : 'incomplete', run };
  }).sort((a, b) => (a.run?.start ?? a.start ?? 0) - (b.run?.start ?? b.start ?? 0));
}

const stats = (xs) => {
  const sorted = xs.toSorted((a, b) => a - b);
  const q = (p) => sorted[Math.ceil(p * sorted.length) - 1] ?? null;
  return { n: sorted.length, median: q(0.5), p95: q(0.95) };
};

function cohort(runs, headTree, inventoryId) {
  const passing = runs.filter((r) => r.success);
  const shadow = runs.filter((r) => r.proposal.mode === 'shadow');
  const failedShadow = shadow.filter((r) => !r.success);
  const { key, tree, workers, results } = runs.at(-1);
  const files = Object.keys(results)
    .map((file) => {
      const times = passing.map((r) => r.results[file].ms);
      const prior = stats(times.slice(0, -1)).median;
      return {
        file,
        ...stats(times),
        lastMs: times.at(-1) ?? null,
        deltaMs: prior == null ? null : times.at(-1) - prior,
        failures: runs.filter((r) => r.results[file].failed).length,
      };
    })
    .sort((a, b) => b.median - a.median);

  return {
    key,
    tree,
    workers,
    inventoryId,
    attempts: runs.length,
    successful: passing.length,
    passingWallMs: stats(passing.map((r) => r.wall)),
    passingCPUSeconds: stats(passing.map((r) => r.cpuSeconds).filter(Number.isFinite)),
    firstFailureMs: stats(runs.map((r) => r.firstFailureMs).filter(Number.isFinite)),
    recordedCleanHeadTreeRun: tree === headTree ? (passing.at(-1)?.start ?? null) : null,
    shadowRuns: shadow.length,
    failedShadowRuns: failedShadow.length,
    proposedFiles: shadow.reduce((n, r) => n + r.proposal.selected.length, 0),
    executedFiles: shadow.reduce((n, r) => n + r.order.length, 0),
    missedRuns: failedShadow
      .filter((r) => r.missed.length)
      .map((r) => ({ head: r.head, missed: r.missed })),
    files,
  };
}

export function buildReport(dir, headTree) {
  const attempts = readAttempts(dir);
  const comparable = [];
  const excluded = [];
  for (const attempt of attempts) {
    const { id, status, run, ...details } = attempt;
    if (status === 'complete' && run.clean === true) {
      const files = run.order.map((r) => r.file).sort();
      if (isDeepStrictEqual(files, Object.keys(run.results).sort())) {
        const cases = run.cases.map((r) => JSON.stringify([r.file, r.name])).sort();
        const inventoryId = digest(JSON.stringify([files, cases]));
        comparable.push({ run, inventoryId });
        continue;
      }
      excluded.push({ id, status: 'invalid', reason: 'Executed files differ from plan' });
      continue;
    }
    excluded.push(
      run
        ? {
            id,
            status: status === 'complete' ? 'dirty' : status,
            head: run.head,
            start: run.start,
            success: run.success,
            wallMs: run.wall,
            cpuSeconds: run.cpuSeconds,
            missed: run.missed,
          }
        : { id, status, ...details }
    );
  }
  const groups = Map.groupBy(comparable, ({ run, inventoryId }) =>
    JSON.stringify([run.key, run.tree, run.workers, inventoryId])
  );
  return {
    attempts: attempts.length,
    complete: comparable.length + excluded.filter((r) => r.status === 'dirty').length,
    incomplete: excluded.filter((r) => ['incomplete', 'outcome missing'].includes(r.status)).length,
    invalid: excluded.filter((r) => r.status === 'invalid').length,
    comparable: Array.from(groups.values(), (rows) =>
      cohort(rows.map(({ run }) => run), headTree, rows[0].inventoryId)
    ),
    excluded,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(buildReport(directory(), git('rev-parse', 'HEAD^{tree}')), null, 2));
}
