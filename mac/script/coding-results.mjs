// Never copy provider output or task content to a release report.
const reasons = new Set([
  'missing picker', 'unknown profile', 'missing results', 'task changed',
  'unverified evidence', 'GIT-01', 'SETUP-01', 'SPACE-01', 'SPACE-02', 'RUN-01',
]);

function outcome(profile, run) {
  if (run.error?.code === 'ETIMEDOUT') return 'timeout';
  if (run.error) return 'launch failed';
  if (run.signal) return 'interrupted';
  let result;
  try {
    result = JSON.parse(run.stdout.trim().split('\n').at(-1));
  } catch {
    return 'missing or invalid result';
  }
  if (result?.agent !== profile) return 'profile mismatch';
  if (result.passed !== true)
    return reasons.has(result.reason) ? result.reason : 'unverified evidence';
  return run.status === 0 ? null : 'app exited unsuccessfully';
}

export function verifyAssignments(assignments, launch, report) {
  let passed = true;
  for (const profile of assignments) {
    // A shared installation failure must stop the run before dispatch.
    const run = launch(profile);
    const reason = outcome(profile, run);
    if (reason) passed = false;
    report({ profile, passed: !reason, reason, status: run.status ?? null });
  }
  return passed;
}
