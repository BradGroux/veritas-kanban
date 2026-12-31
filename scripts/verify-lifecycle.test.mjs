import assert from 'node:assert/strict';
import test from 'node:test';
import { lifecycle } from './verify/lifecycle.mjs';

const at = (second) => '2026-11-01T10:12:' + String(second).padStart(2, '0') + 'Z';
const repo = 'owner/repo';
const pull = (number, branch = 'topic') => ({
  number,
  headRefName: branch,
  headRefOid: 'final',
  headRepository: { nameWithOwner: repo },
  baseRefName: 'main',
  baseRepository: { databaseId: 123 },
  createdAt: at(5),
  closedAt: at(45),
  mergedAt: at(45),
  mergeCommit: { oid: 'merge' + number },
  state: 'MERGED',
  commits: { nodes: [{ commit: { oid: 'earlier' } }, { commit: { oid: 'final' } }] },
  timelineItems: { nodes: [
    { id: 'request', __typename: 'ReviewRequestedEvent', createdAt: at(8), requestedReviewer: { login: 'reviewer' } },
    { id: 'review', __typename: 'PullRequestReview', createdAt: at(20), submittedAt: at(21), commit: { oid: 'earlier' } },
    { __typename: 'HeadRefForcePushedEvent', createdAt: at(22), beforeCommit: { oid: 'discarded' }, afterCommit: { oid: 'final' } },
  ] },
});
const workflow = (id, options) => ({
  id,
  name: 'Security Gates',
  event: 'pull_request',
  created_at: at(12),
  updated_at: at(40),
  head_repository: { full_name: repo },
  repository: { id: 123 },
  head_branch: 'topic',
  head_sha: 'earlier',
  status: 'completed',
  conclusion: 'success',
  run_attempt: 1,
  ...options,
});

test('includes earlier and cancelled runs, review requests and starts, and merge work', () => {
  const pr = pull(17);
  const runs = [
    workflow(1, { conclusion: 'cancelled', head_sha: 'discarded', run_attempt: 2 }),
    workflow(2, { head_sha: 'final', created_at: at(23) }),
    workflow(3, { event: 'dynamic', name: 'Copilot code review', created_at: at(20) }),
    workflow(4, { event: 'push', head_branch: 'main', head_sha: 'merge17', created_at: at(46), updated_at: at(55) }),
    workflow(5, { event: 'workflow_dispatch', head_branch: 'bench' }),
    workflow(6, { event: 'push', created_at: at(2), updated_at: at(18) }),
  ];
  const { pullRequests: [row], unattributed } = lifecycle({
    pulls: [pr], runs,
    pushes: [{ repository: repo, ref: 'refs/heads/topic', head: 'earlier', at: at(1), source: 'GitHub PushEvent' }],
    checksByPr: new Map([[17, [{ head: 'final', completedAt: at(43) }]]]),
    readPriorAttempts: (run) => run.id === 1
      ? new Map([[1, { status: 'completed', conclusion: 'failure' }]]) : new Map(),
    readAttempts(run) {
      if (run.id !== 1) return null;
      return { completed: true, run_attempt: 2, jobs: [
        { runner_id: 5, started_at: at(13), completed_at: at(22), conclusion: 'cancelled' },
        { runner_id: 6, started_at: at(26), completed_at: at(33), conclusion: 'cancelled' },
        { runner_id: 0, conclusion: 'skipped' },
      ] };
    },
  });
  assert.equal(row.firstObservedPush.at, at(1));
  assert.equal(row.observedPushToMergeSeconds, 44);
  assert.equal(row.openToMergeSeconds, 40);
  assert.deepEqual(row.activities.map((r) => [r.id, r.kind]), [
    [6, 'head-push'], [1, 'pull-request'], [3, 'review'], [2, 'pull-request'], [4, 'post-merge'],
  ]);
  assert.deepEqual(row.activities[1].attemptOutcomes.map(({ result }) => result),
    ['failure', 'cancelled']);
  assert.equal(row.activities[1].runnerSeconds, 16);
  assert.equal(row.activities[1].cancelledRunnerSeconds, 16);
  assert.equal(row.activities[1].firstJobStarted, at(13));
  assert.equal(row.byStage['pull-request'].runsWithCompleteJobEvidence, 1);
  assert.equal(row.byStage['pull-request'].runnerSeconds, null);
  assert.equal(row.byStage['pull-request'].observedRunnerSeconds, 16);
  assert.equal(row.reviewRequests[0].reviewer, 'reviewer');
  assert.equal(row.reviews[0].head, 'earlier');
  assert.equal(row.forcedUpdates[0].before, 'discarded');
  assert.equal(row.requiredCheckObservations[0].completedAt, at(43));
  assert.deepEqual(unattributed.map((r) => r.id), [5]);
});

test('handles reused branches and SHAs without charging two PRs for the same run', () => {
  const runs = [
    workflow(1, {}),
    workflow(2, { pull_requests: [{ number: 2, base: { repo: { id: 123 } } }] }),
    workflow(3, { pull_requests: [{ number: 2, base: { repo: { id: 999 } } }] }),
    workflow(4, { head_branch: 'unrelated', head_sha: 'final' }),
  ];
  const result = lifecycle({ pulls: [pull(1), pull(2)], runs });
  assert.deepEqual(result.unattributed.map((row) => [row.id, row.reason]), [
    [1, 'ambiguous'], [3, 'no unique PR evidence'], [4, 'no unique PR evidence'],
  ]);
  assert.equal(result.pullRequests[0].activities.length, 0);
  assert.equal(result.pullRequests[1].activities[0].id, 2);
  assert.equal(result.pullRequests[1].firstObservedPush, null);
  assert.throws(() => lifecycle({ pulls: [], runs: [runs[0], runs[0]] }), /Repeated run/);
});

test('joins the check suite push to the known branch lifetime and keeps incomplete jobs visible', () => {
  const first = pull(1);
  const second = pull(2);
  const publication = { node_id: 'PSH_ABC', kind: 'branch_creation', at: at(2), head: 'earlier' };
  const result = lifecycle({
    pulls: [first, second],
    runs: [workflow(7, { status: 'in_progress', run_attempt: 2 })],
    pushesByNumber: new Map([[1, {
      confirmedFirstPush: publication,
      candidateActivity: [publication],
    }]]),
    readSuite: () => ({ push: { id: 'PSH_ABC' }, checkRuns: { totalCount: 1, nodes: [{ databaseId: 8 }] } }),
    readAttempts: () => ({ completed: false, run_attempt: 2, jobs: [
      { runner_id: 2, started_at: at(15), completed_at: null },
    ] }),
  });
  const [row, other] = result.pullRequests;
  assert.equal(row.confirmedPushToMergeSeconds, 43);
  assert.equal(row.activities[0].association, 'check suite push ID and PR branch activity');
  assert.equal(row.activities[0].jobEvidence, 'partial');
  assert.equal(row.activities[0].runnerSeconds, null);
  assert.equal(row.activities[0].lastJobCompleted, null);
  assert.equal(row.activities[0].firstJobStarted, at(15));
  assert.equal(row.activities[0].associatedChecks[0].id, 8);
  assert.equal(other.activities.length, 0);
});

test('attaches exact GitHub PR refs, merge reviews and delivery delayed beyond close', () => {
  const pr = pull(17);
  const activity = { node_id: 'PSH_late', kind: 'push', at: at(13), head: 'earlier' };
  const { pullRequests: [row], unattributed } = lifecycle({
    pulls: [pr],
    runs: [
      workflow(1, { event: 'dynamic', name: 'Copilot code review', head_branch: 'refs/pull/17/head' }),
      workflow(2, { event: 'dynamic', name: 'Copilot code review', head_branch: 'main', head_sha: 'merge17', created_at: at(46), updated_at: at(58) }),
      workflow(3, { created_at: at(47), updated_at: at(58), head_sha: 'earlier' }),
    ],
    pushesByNumber: new Map([[17, { candidateActivity: [activity] }]]),
    readSuite: (run) => run.id === 3 ? { push: { id: activity.node_id } } : null,
  });
  assert.deepEqual(row.activities.map(({ association }) => association), [
    'GitHub pull request ref', 'review of exact merge commit', 'check suite push ID and PR branch activity',
  ]);
  assert.equal(unattributed.length, 0);
});
