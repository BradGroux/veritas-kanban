import { createHash } from 'node:crypto';
import { z } from 'zod';
import { check, digest } from './store.js';
import { teamRecordings } from './team-recordings.js';

export const demoFields = z.strictObject({
  task: z.string().regex(/^[1-9]\d*$/).refine(value => Number.isSafeInteger(Number(value))),
  revision: z.string().regex(/^(0|[1-9]\d*)$/),
  scene: z.enum(['review', 'skills']),
  theme: z.enum(['light', 'dark']),
});

// The caller chooses a rehearsable example, never a URL, script or screen.
const scenes = {
  review: {
    start: 'task', control: 'Send to review', expected: 'In review',
    caption: 'Send the example task to review.',
  },
  skills: {
    start: 'library', control: 'Skills', expected: 'New skill',
    caption: 'Open Skills in the Library.',
  },
};

async function capture({ scene, theme }, signal) {
  const { chromium } = await import('playwright');
  const { createRunner } = await import('./demo-runner.js');
  const { workspace } = await import('./demo-workspace.js');
  const { start, control, expected, caption } = scenes[scene];
  const plan = {
    version: 1, goal: caption, audience: 'Project members',
    environment: 'local', fixture: 'example', start, width: 1180, height: 820,
    steps: [{ control, caption, expected }],
  };
  signal.throwIfAborted();
  const browser = await chromium.launch({ channel: 'chrome', timeout: 10000 });
  try {
    const runner = createRunner(browser, () => workspace({}, theme, start));
    await runner.rehearse(plan, { signal });
    const { video, chapters } = await runner.record(plan, { signal });
    return {
      data: video.toString('base64'),
      type: 'video/mp4',
      guide: {
        version: 1, video: createHash('sha256').update(video).digest('hex'),
        title: caption, audience: plan.audience,
        steps: [{ time: chapters[0].time, title: control, action: caption, outcome: expected, note: '' }],
      },
    };
  } finally {
    await browser.close();
  }
}

export function demoJobs(dir, store, runs) {
  let busy;
  const enabled = process.env.VERITAS_DEMO_RUNNER === '1';
  function preview(owner, grant, job) {
    const { request, receipt } = runs.inspect(owner, grant, job);
    check(request.action === 'demo.record' && request.approver === owner.id,
      'Only the original owner can review this recording.', 403);
    const { task, revision, scene, theme } = demoFields.parse(request.fields);
    const board = store.read(owner);
    const row = board.shared.tasks.find(t => t.id === Number(task) && !t.bin && String(t.p) === request.project);
    check(row && !board.shared.archived?.includes(row.p), 'Choose an active task in this project.', 409);
    const { caption, expected } = scenes[scene];
    const policy = runs.manage(owner, 'inspect', grant);
    return {
      receipt, task: row.id, title: row.title, revision: Number(revision),
      stale: String(board.revision) !== revision, destination: board.shared.projects[row.p],
      caller: policy.caller, expires: policy.expires, demo: { scene, theme, caption, expected },
    };
  }
  function result(item) {
    return 'VK-' + item.task + '@' + item.revision;
  }
  function reconcile(owner, grant, job) {
    const { receipt, request } = runs.inspect(owner, grant, job);
    check(receipt.status === 'uncertain' && busy?.job !== job,
      'Wait for the recording to finish before checking its receipt.', 409);
    const media = teamRecordings(dir, store.workspace);
    try {
      const saved = media.recorded(job);
      return runs.advance(grant, job, saved ? 'succeeded' : 'failed', owner,
        saved ? result(request.fields) : 'No recording saved');
    } finally {
      media.close();
    }
  }
  function accept(owner, key, grant, job, revision, reason) {
    const item = preview(owner, grant, job);
    if (item.receipt.status !== 'pending approval') return item.receipt;
    check(enabled, 'The local demo runner is unavailable.', 409);
    check(!busy, 'Wait for the current recording to finish.', 409);
    check(!item.stale && item.revision === revision, 'Review the current task first.', 409);
    const generation = runs.manage(owner, 'inspect', grant).generation;
    const session = digest(key);
    const receipt = runs.approveAndStart(grant, job, owner, reason);
    const controller = new AbortController();
    busy = { job, grant, controller };
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.max(0, receipt.deadline - Date.now()))]);
    async function finish() {
      let saved = false;
      try {
        const clip = await capture(item.demo, signal);
        signal.throwIfAborted();
        const actor = store.sessionByHash(session);
        check(actor?.id === owner.id && actor.role === 'owner', 'Sign in again.', 403);
        const current = runs.manage(actor, 'inspect', grant);
        check(current.generation === generation && !current.pausedAll && current.state === 'active' &&
          Date.now() < receipt.deadline, 'Recording stopped.', 409);
        const media = teamRecordings(dir, store.workspace);
        try {
          media.handle(actor, { ...clip, workspace: store.workspace, action: 'save', task: item.task },
            () => check(!preview(actor, grant, job).stale, 'The task changed.', 409), job);
          saved = true;
        } finally {
          media.close();
        }
      } finally {
        busy = undefined;
        runs.advance(grant, job, saved ? 'succeeded' : 'failed', owner,
          saved ? result(item) : 'Recording stopped. Check the task and local runner.');
      }
    }
    // Uncertain writes are reconciled from the media transaction. Never replay automatically.
    finish().catch(() => console.warn('Demo recording stopped. Check the local receipt.'));
    return receipt;
  }
  function stop(grant) {
    if (busy && (!grant || busy.grant === grant)) busy.controller.abort();
  }
  return { enabled, preview, accept, reconcile, stop };
}
