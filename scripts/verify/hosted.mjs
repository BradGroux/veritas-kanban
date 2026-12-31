// Read-only Security Gates report. Never save logs, response bodies or tokens.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const repo = 'repos/{owner}/{repo}';
const gh = (...args) =>
  execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
function pages(endpoint, key) {
  const data = JSON.parse(gh('api', '--paginate', '--slurp', repo + endpoint));
  const rows = data.flatMap((p) => p[key]);
  if (
    !data.length ||
    !data.every((p) => p.total_count === rows.length) ||
    new Set(rows.map((r) => r.id)).size !== rows.length
  )
    throw Error('Incomplete or changing GitHub inventory. Use a smaller closed window.');
  return rows;
}
const seconds = (a, b) => {
  const n = (Date.parse(b) - Date.parse(a)) / 1000;
  if (!Number.isFinite(n) || n < 0) throw Error('Missing or inconsistent timing');
  return n;
};
export function summarize(runs) {
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const jobs = runs.flatMap((r) => r.jobs);
  const sorted = runs.map((r) => r.feedback).sort((a, b) => a - b);
  const q = (p) => sorted[Math.ceil(p * runs.length) - 1];
  const compute = sum(jobs.map((j) => j.seconds));
  const cost = jobs.every((j) => j.value != null) ? sum(jobs.map((j) => j.value)) : null;
  return {
    runs: runs.length,
    jobs: jobs.length,
    seconds: compute,
    secondsPer100: (100 * compute) / runs.length,
    listValuePer100: cost === null ? null : (100 * cost) / runs.length,
    medianSeconds: (q(0.5) + sorted[Math.floor(runs.length / 2)]) / 2,
    p95Seconds: q(0.95),
    failures: runs.filter((r) => r.result === 'failure').length,
    retries: sum(runs.map((r) => r.attempts - 1)),
    cancelledSeconds: sum(jobs.filter((j) => j.result === 'cancelled').map((j) => j.seconds)),
    firstRunnerWaitSeconds: sum(runs.map((r) => r.wait)),
    cacheHits: jobs.filter((j) => j.cache === 'hit').length,
    cacheMisses: jobs.filter((j) => j.cache === 'miss').length,
    cacheUnknown: jobs.filter((j) => j.cache === 'unknown').length,
  };
}

function cache(id, job) {
  try {
    const log = gh('run', 'view', String(id), '--job', String(job), '--log');
    if (
      /Cache hit for (?:restore-)?key: codeql-trap-[^\n]+[\s\S]*Cache restored successfully/i.test(
        log
      )
    )
      return 'hit';
    if (/Restored .*TRAP cache|Successfully restored .*TRAP|TRAP cache .*restored/i.test(log))
      return 'hit';
    if (/No .*TRAP cache (?:found|available)|TRAP cache miss/i.test(log)) return 'miss';
  } catch {
    /* expired or unavailable log */
  }
  return 'unknown';
}

function collect(from, until) {
  const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
  if (
    !iso.test(from) ||
    !iso.test(until) ||
    !seconds(from, until) ||
    Date.parse(until) > Date.now()
  )
    throw Error('Supply a closed UTC interval, YYYY-MM-DDTHH:MM:SSZ for both bounds');
  const list = pages(
    '/actions/workflows/security.yml/runs?per_page=100&created=' + from + '..' + until,
    'workflow_runs'
  );
  return list.map((r) => {
    if (r.status !== 'completed') throw Error('Unfinished run ' + r.id);
    const jobs = [];
    for (let attempt = 1; attempt <= r.run_attempt; attempt++) {
      for (const j of pages(
        '/actions/runs/' + r.id + '/attempts/' + attempt + '/jobs?per_page=100',
        'jobs'
      )) {
        const active = j.runner_id && j.conclusion !== 'skipped';
        const elapsed = active ? seconds(j.started_at, j.completed_at) : 0;
        // Benchmark equivalents for four-core Linux. No assumption about invoices.
        const rate = j.labels.includes('ubuntu-24.04-arm')
          ? 0.008
          : j.labels.includes('ubuntu-24.04')
            ? 0.012
            : null;
        jobs.push({
          attempt,
          id: j.id,
          name: j.name,
          result: j.conclusion,
          labels: j.labels,
          start: active ? j.started_at : null,
          end: j.completed_at,
          seconds: elapsed,
          value: elapsed === 0 ? 0 : rate === null ? null : rate * Math.ceil(elapsed / 60),
          cache: j.name === 'CodeQL' && active ? cache(r.id, j.id) : null,
          steps: j.steps.map((s) => [s.name, s.conclusion, s.started_at, s.completed_at]),
        });
      }
    }
    const first = jobs
      .map((j) => j.start)
      .filter(Boolean)
      .sort()[0];
    return {
      id: r.id,
      head: r.head_sha,
      event: r.event,
      created: r.created_at,
      attempts: r.run_attempt,
      result: r.conclusion,
      feedback: seconds(r.created_at, r.updated_at),
      wait: first ? seconds(r.created_at, first) : 0,
      jobs,
    };
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [from, until] = process.argv.slice(2);
  const runs = collect(from, until);
  // Use confirmed merge commits, not every push to the default branch.
  const merges = [];
  for (const run of runs.filter((r) => r.event === 'push')) {
    const pulls = JSON.parse(
      gh('api', '--paginate', '--slurp', repo + '/commits/' + run.head + '/pulls?per_page=100')
    ).flat();
    for (const pr of pulls.filter((p) => p.merged_at && p.merge_commit_sha === run.head)) {
      const checks = runs.filter((r) => r.event === 'pull_request' && r.head === pr.head.sha);
      merges.push({
        number: pr.number,
        head: pr.head.sha,
        merge: run.head,
        mainRun: run.id,
        prRuns: checks.map((c) => c.id),
        openToMergeSeconds: seconds(pr.created_at, pr.merged_at),
        matchedChecksSeconds: checks.length ? summarize([...checks, run]).seconds : null,
      });
    }
  }
  const byEvent = Object.fromEntries(
    [...Map.groupBy(runs, (r) => r.event)].map(([event, rows]) => [event, summarize(rows)])
  );
  const byRevision = Object.fromEntries(
    [...Map.groupBy(runs, (r) => r.event + '/' + r.head)].map(([event, rows]) => [
      event,
      summarize(rows),
    ])
  );
  console.log(JSON.stringify({ from, until, byEvent, byRevision, merges, runs }, null, 2));
}
