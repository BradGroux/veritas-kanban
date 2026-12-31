// Join saved GitHub metadata and preserve unavailable or ambiguous evidence.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const time = (value) => Date.parse(value);
const elapsed = (a, b) => {
  const seconds = (time(b) - time(a)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
};
const index = (map, key, row) => {
  if (!key) return;
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(row);
};
const label = (repo, branch) => (repo && branch ? repo.toLowerCase() + ':' + branch : null);
const nodes = (value) => (Array.isArray(value) ? value : value?.nodes ?? []).filter(Boolean);
function during(pr, at) {
  if (time(pr.createdAt) > time(at) || (pr.closedAt && time(at) > time(pr.closedAt)))
    return false;
  const last = nodes(pr.timelineItems).filter((e) =>
    ['ClosedEvent', 'ReopenedEvent'].includes(e.__typename) && time(e.createdAt) < time(at))
    .sort((a, b) => time(a.createdAt) - time(b.createdAt)).at(-1);
  return last?.__typename !== 'ClosedEvent';
}
const pushRef = (event) => event.ref?.replace(/^refs\/heads\//, '');
const reviewWorkflow = (run) => /copilot-pull-request-reviewer/.test(run.path || '') ||
  /code review/i.test(run.name || '');

function pullSummary(pr) {
  const timeline = nodes(pr.timelineItems);
  const reviews = [...new Map(
    [...timeline.filter((e) => e.__typename === 'PullRequestReview'), ...nodes(pr.reviews)]
      .map((e) => [e.id, e])
  ).values()];
  return {
    number: pr.number,
    state: pr.state,
    opened: pr.createdAt,
    merged: pr.mergedAt,
    closed: pr.closedAt,
    baseRef: pr.baseRefName,
    firstObservedPush: null,
    confirmedFirstPush: null,
    confirmedPushToMergeSeconds: null,
    observedPushes: [],
    openToMergeSeconds: elapsed(pr.createdAt, pr.mergedAt),
    observedPushToMergeSeconds: null,
    reviewRequests: timeline.filter((e) => ['ReviewRequestedEvent', 'ReviewRequestRemovedEvent'].includes(e.__typename))
      .map((e) => ({
        event: e.__typename, id: e.id, at: e.createdAt,
        requester: e.actor?.login ?? null,
        reviewer: e.requestedReviewer?.login ?? e.requestedReviewer?.slug ?? null,
      })),
    reviews: reviews.map((e) => ({
      id: e.id, created: e.createdAt ?? null, submitted: e.submittedAt ?? null,
      result: e.state, reviewer: e.author?.login ?? null, head: e.commit?.oid ?? null,
    })),
    revisionEvidence: timeline.filter((e) => e.__typename === 'PullRequestCommit')
      .map((e) => e.commit?.oid).filter(Boolean),
    forcedUpdates: timeline.filter((e) => e.__typename === 'HeadRefForcePushedEvent').map((e) => ({
      at: e.createdAt, before: e.beforeCommit?.oid ?? null, after: e.afterCommit?.oid ?? null,
    })),
    activities: [],
  };
}

function runSummary(run, snapshot, suite, priorAttempts) {
  const result = {
    id: run.id, workflow: run.name, workflowId: run.workflow_id, workflowPath: run.path,
    isManagedReview: reviewWorkflow(run), event: run.event, head: run.head_sha,
    created: run.created_at, workflowStarted: run.run_started_at ?? null,
    workflowUpdated: run.updated_at ?? null,
    status: run.status, result: run.conclusion, attempts: run.run_attempt,
    attemptOutcomes: Array.from({ length: run.run_attempt }, (_, i) => {
      const attempt = i + 1;
      const receipt = attempt === run.run_attempt ? run : priorAttempts.get(attempt);
      return { attempt, status: receipt?.status ?? null, result: receipt?.conclusion ?? null };
    }),
    workflowFeedbackSeconds: run.status === 'completed' ? elapsed(run.created_at, run.updated_at) : null,
    jobCount: null, firstJobStarted: null, lastJobCompleted: null, jobFeedbackSeconds: null,
    runnerSeconds: null, cancelledRunnerSeconds: null, jobEvidence: 'missing',
    checkSuite: run.check_suite_id ?? null,
    associatedPushId: suite?.push?.id ?? null,
    associatedChecks: suite?.checkRuns?.nodes?.map(({ databaseId, name, status, conclusion, startedAt, completedAt }) =>
      ({ id: databaseId, name, status, conclusion, startedAt, completedAt })) ?? [],
    checkInventoryComplete: Array.isArray(suite?.checkRuns?.nodes) &&
      suite.checkRuns.totalCount === suite.checkRuns.nodes.length,
  };
  if (!snapshot) return result;
  const jobs = snapshot.jobs;
  const active = jobs.filter((job) => job.runner_id && job.conclusion !== 'skipped');
  const complete = snapshot.completed === true && snapshot.run_attempt === run.run_attempt &&
    active.every((job) => elapsed(job.started_at, job.completed_at) !== null);
  result.jobCount = jobs.length;
  result.firstJobStarted = active.map((job) => job.started_at).filter(Boolean).sort()[0] ?? null;
  result.jobEvidence = complete ? 'complete' : 'partial';
  if (complete) {
    result.lastJobCompleted = active.map((job) => job.completed_at).sort().at(-1) ?? null;
    result.jobFeedbackSeconds = elapsed(run.created_at, result.lastJobCompleted);
    const total = (rows) => rows.reduce((sum, job) => sum + elapsed(job.started_at, job.completed_at), 0);
    result.runnerSeconds = total(active);
    result.cancelledRunnerSeconds = total(active.filter((job) => job.conclusion === 'cancelled'));
  }
  return result;
}

function summarize(activities) {
  const outcomes = new Map();
  let observedRunnerSeconds = 0;
  let observedCancelledRunnerSeconds = 0;
  let runsWithCompleteJobEvidence = 0;
  for (const activity of activities) {
    const outcome = activity.result ?? activity.status;
    outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    if (activity.jobEvidence !== 'complete') continue;
    runsWithCompleteJobEvidence++;
    observedRunnerSeconds += activity.runnerSeconds;
    observedCancelledRunnerSeconds += activity.cancelledRunnerSeconds;
  }
  return {
    runs: activities.length,
    outcomes: Object.fromEntries(outcomes),
    runsWithCompleteJobEvidence,
    observedRunnerSeconds,
    observedCancelledRunnerSeconds,
    runnerSeconds: runsWithCompleteJobEvidence === activities.length && activities.length
      ? observedRunnerSeconds : null,
  };
}

export function lifecycle({ pulls, runs, pushes = [], readAttempts = () => null, readSuite = () => null, readPriorAttempts = () => new Map(), checksByPr = new Map(), pushesByNumber = new Map() }) {
  const byNumber = new Map();
  const mergeByHead = new Map();
  const byBranch = new Map();
  const prByPushId = new Map();
  for (const pr of pulls) {
    if (byNumber.has(pr.number)) throw new Error('Repeated PR ' + pr.number);
    const summary = pullSummary(pr);
    const activity = pushesByNumber.get(pr.number);
    summary.branchActivities = activity?.candidateActivity ?? [];
    const revisions = new Set([
      pr.headRefOid,
      ...nodes(pr.commits).map(({ commit }) => commit?.oid),
      ...summary.revisionEvidence,
      ...summary.branchActivities.map(({ head }) => head),
      ...summary.reviews.map(({ head }) => head),
      ...summary.forcedUpdates.flatMap(({ before, after }) => [before, after]),
    ].filter(Boolean));
    summary.revisionEvidence = [...revisions];
    const item = { pr, summary, revisions };
    byNumber.set(pr.number, item);
    index(mergeByHead, pr.mergedAt && pr.mergeCommit?.oid, item);
    index(byBranch, label(pr.headRepository?.nameWithOwner, pr.headRefName), item);
    for (const event of summary.branchActivities) {
      if (event.node_id && ['branch_creation', 'push', 'force_push'].includes(event.kind))
        index(prByPushId, event.node_id, { item, event });
    }
  }

  const branch = (repo, ref) => byBranch.get(label(repo, ref)) ?? [];
  for (const event of pushes) {
    if (['branch_deletion', 'pr_merge', 'merge_queue_merge'].includes(event.kind)) continue;
    const matches = branch(event.repository, pushRef(event))
      .filter(({ pr, revisions }) =>
        (!pr.closedAt || time(event.at) <= time(pr.closedAt)) &&
        (during(pr, event.at) || revisions.has(event.head)));
    if (matches.length !== 1 || !Number.isFinite(time(event.at))) continue;
    const [{ summary }] = matches;
    summary.observedPushes.push({
      at: event.at, head: event.head ?? null, source: event.source ?? null,
      id: event.node_id ?? event.id ?? null, activity: event.activity_type ?? event.kind ?? null,
    });
  }

  const seen = new Set();
  const unattributed = [];
  for (const run of runs) {
    if (seen.has(run.id)) throw new Error('Repeated run ' + run.id);
    seen.add(run.id);
    const suite = readSuite(run);
    const row = runSummary(run, readAttempts(run), suite, readPriorAttempts(run));
    const review = reviewWorkflow(run);
    let candidates = [];
    let evidence = null;
    let kind = review ? 'review' : 'pull-request';
    if (run.event === 'push') {
      candidates = (mergeByHead.get(run.head_sha) ?? []).filter(({ pr }) =>
        pr.baseRefName === run.head_branch && time(pr.mergedAt) <= time(run.created_at));
      evidence = 'merge commit';
      kind = 'post-merge';
      if (!candidates.length) {
        candidates = branch(run.head_repository?.full_name, run.head_branch)
          .filter(({ pr, summary }) =>
            during(pr, run.created_at) || summary.observedPushes.some(({ head, at }) =>
              head === run.head_sha && time(at) <= time(run.created_at) &&
              time(run.created_at) <= time(pr.createdAt)));
        evidence = 'head repository, branch and push evidence';
        kind = 'head-push';
      }
    }
    if (run.event === 'workflow_dispatch' && run.head_branch !== run.repository?.default_branch) {
      candidates = branch(run.head_repository?.full_name, run.head_branch)
        .filter(({ pr, revisions }) => during(pr, run.created_at) && revisions.has(run.head_sha));
      kind = 'manual-on-head';
      evidence = 'head repository, branch, revision and PR lifetime';
    }
    if (run.event.startsWith('pull_request') || review) {
      const direct = run.pull_requests ?? [];
      if (direct.length) {
        const repo = run.repository?.id;
        candidates = [...new Set(direct.filter((item) => repo && item.base?.repo?.id === repo)
          .map(({ number }) => byNumber.get(number)).filter(Boolean))];
        evidence = 'GitHub PR association';
      } else {
        candidates = branch(run.head_repository?.full_name, run.head_branch)
          .filter(({ pr }) => during(pr, run.created_at));
        evidence = 'head repository, branch and PR lifetime';
        const exactPush = (prByPushId.get(suite?.push?.id) ?? [])
          .filter(({ item, event }) => event.head === run.head_sha &&
            item.pr.headRefName === run.head_branch && time(event.at) <= time(run.created_at) &&
            (during(item.pr, event.at) ||
              (event.kind === 'branch_creation' && time(event.at) <= time(item.pr.createdAt) &&
                during(item.pr, run.created_at))))
          .map(({ item }) => item);
        if (exactPush.length) {
          candidates = exactPush;
          evidence = 'check suite push ID and PR branch activity';
        }
        const matching = suite?.matchingPullRequests;
        if (matching?.totalCount === matching?.nodes?.length && matching?.nodes.length) {
          const suiteCandidates = matching.nodes.map(({ number }) => byNumber.get(number))
            .filter((item) => item && item.pr.headRefName === run.head_branch &&
              during(item.pr, run.created_at));
          if (suiteCandidates.length && !exactPush.length) {
            const intersection = candidates.filter((item) => suiteCandidates.includes(item));
            candidates = candidates.length ? intersection : suiteCandidates;
            evidence = 'check suite association and PR lifetime';
          }
        }
        if (!exactPush.length && evidence === 'head repository, branch and PR lifetime') {
          candidates = candidates.filter(({ revisions }) => revisions.has(run.head_sha));
          evidence = 'head repository, branch, revision and PR lifetime';
        } else if (candidates.length > 1) {
          const revisionMatches = candidates.filter(({ revisions }) => revisions.has(run.head_sha));
          if (revisionMatches.length) candidates = revisionMatches;
        }
      }
    }
    if (!candidates.length && !run.pull_requests?.length && (review || run.event.startsWith('pull_request'))) {
      const refNumber = /^refs\/pull\/(\d+)\/(?:head|merge)$/.exec(run.head_branch)?.[1];
      const found = refNumber && byNumber.get(Number(refNumber));
      if (found && run.repository?.id === found.pr.baseRepository?.databaseId &&
          run.repository?.id && during(found.pr, run.created_at)) {
        candidates = [found];
        evidence = 'GitHub pull request ref';
      } else if (review) {
        candidates = (mergeByHead.get(run.head_sha) ?? []).filter(({ pr }) =>
          run.repository?.id && pr.baseRepository?.databaseId === run.repository.id &&
          pr.baseRefName === run.head_branch && time(pr.mergedAt) <= time(run.created_at));
        if (candidates.length) evidence = 'review of exact merge commit';
      }
    }
    if (candidates.length === 1) {
      const [{ summary }] = candidates;
      summary.activities.push({ ...row, association: evidence, kind });
    } else {
      unattributed.push({ ...row, reason: candidates.length ? 'ambiguous' :
        evidence ? 'no unique PR evidence' : 'outside PR workflow attribution' });
    }
  }

  for (const { summary } of byNumber.values()) {
    summary.activities.sort((a, b) => time(a.created) - time(b.created) || a.id - b.id);
    summary.observedPushes.sort((a, b) => time(a.at) - time(b.at));
    summary.firstObservedPush = summary.observedPushes[0] ?? null;
    // Use the collector's corroborated branch-lifetime evidence. An earliest
    // event, a commit date, or a reported branch creation alone is insufficient.
    const confirmed = pushesByNumber.get(summary.number)?.confirmedFirstPush ?? null;
    if (confirmed) {
      summary.confirmedFirstPush = confirmed;
      summary.confirmedPushToMergeSeconds = elapsed(confirmed.at, summary.merged);
    }
    summary.firstPushUnresolvedReason = pushesByNumber.get(summary.number)?.unresolvedReason ?? null;
    summary.requiredCheckObservations = checksByPr.get(summary.number) ?? [];
    summary.byStage = Object.fromEntries(['head-push', 'pull-request', 'manual-on-head', 'review', 'post-merge'].map((kind) =>
      [kind, summarize(summary.activities.filter((activity) => activity.kind === kind))]));
    summary.observedPushToMergeSeconds = elapsed(summary.firstObservedPush?.at, summary.merged);
  }
  const pullRequests = [...byNumber.values()].map(({ summary }) => summary);
  const attributed = pullRequests.flatMap(({ activities }) => activities);
  return {
    coverage: {
      pullRequests: pullRequests.length,
      merged: pullRequests.filter((pr) => pr.merged).length,
      withObservedPush: pullRequests.filter((pr) => pr.firstObservedPush).length,
      withConfirmedFirstPush: pullRequests.filter((pr) => pr.confirmedFirstPush).length,
      withRequiredCheckObservation: pullRequests.filter((pr) => pr.requiredCheckObservations.length).length,
      attributed: summarize(attributed),
      unattributed: summarize(unattributed),
    },
    pullRequests,
    unattributed,
  };
}

const jsonLines = (file) =>
  readFileSync(file, 'utf8').split('\n').filter((row) => row.trim()).map((row) => JSON.parse(row));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [prFile, runFile, attemptDir, pushFile, suiteDir, checksFile, pushEvidenceFile] = process.argv.slice(2);
  if (!prFile || !runFile || !attemptDir || process.argv.length > 9)
    throw new Error('Usage: node scripts/verify/lifecycle.mjs PRS.jsonl RUNS.jsonl JOBS_DIR [PUSHES.jsonl or -] [SUITES_DIR or -] [CHECKS.jsonl or -] [PR_PUSH_EVIDENCE.jsonl]');
  const report = lifecycle({
    pulls: jsonLines(prFile),
    runs: jsonLines(runFile),
    pushes: pushFile && pushFile !== '-' ? jsonLines(pushFile) : [],
    checksByPr: new Map(checksFile && checksFile !== '-' ? jsonLines(checksFile).map((row) => [row.number, row.checks]) : []),
    pushesByNumber: new Map(pushEvidenceFile ? jsonLines(pushEvidenceFile).map((row) => [row.number, row]) : []),
    readSuite(run) {
      if (!suiteDir || suiteDir === '-' || !run.check_suite_id) return null;
      const file = join(suiteDir, run.check_suite_id + '.json');
      if (!existsSync(file)) return null;
      const suite = JSON.parse(readFileSync(file, 'utf8'));
      if (suite.missing === true) {
        if (suite.id !== run.check_suite_node_id || suite.run_id !== run.id)
          throw new Error('Unavailable check suite snapshot does not match run ' + run.id);
        return null;
      }
      if (suite.databaseId !== run.check_suite_id ||
          (run.check_suite_node_id && suite.id !== run.check_suite_node_id))
        throw new Error('Check suite snapshot does not match run ' + run.id);
      return suite;
    },
    readPriorAttempts(run) {
      const attempts = new Map();
      for (let n = 1; n < run.run_attempt; n++) {
        const file = join(attemptDir, '..', 'run-attempts', run.id + '-' + n + '.json');
        if (!existsSync(file)) continue;
        const receipt = JSON.parse(readFileSync(file, 'utf8'));
        if (receipt.id !== run.id || receipt.run_attempt !== n)
          throw new Error('Previous attempt snapshot does not match run ' + run.id + '/' + n);
        attempts.set(n, receipt);
      }
      return attempts;
    },
    readAttempts(run) {
      const file = join(attemptDir, run.id + '.json');
      if (!existsSync(file)) return null;
      const snapshot = JSON.parse(readFileSync(file, 'utf8'));
      if (snapshot.run_id != null && snapshot.run_id !== run.id)
        throw new Error('Attempt snapshot does not match run ' + run.id);
      return snapshot;
    },
  });
  console.log(JSON.stringify(report, null, 2));
}
