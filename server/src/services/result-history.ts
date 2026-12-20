import type {
  Task,
  TaskAttempt,
  ProofItem,
  ProofState,
  ResultHistory,
  WorkProductArtifactMetadata,
} from '@veritas-kanban/shared';
import {
  parseCompletionResultForEnvelope,
  parseTaskEnvelope,
} from '../schemas/task-envelope-schemas.js';
import { verifiedOutput } from './task-proof.js';

function readContract(task: Task, attempt: TaskAttempt) {
  try {
    const envelope = parseTaskEnvelope(attempt.taskEnvelope);
    if (envelope.subject.id !== task.id || envelope.attempt.id !== attempt.id) return;
    const completion = attempt.completionResult
      ? parseCompletionResultForEnvelope(attempt.completionResult, envelope)
      : undefined;
    return { envelope, completion };
  } catch {
    return;
  }
}
function artifactAvailable(a: WorkProductArtifactMetadata) {
  return (
    a.state === 'available' &&
    a.redaction.state !== 'quarantined' &&
    (!a.expiresAt || Date.parse(a.expiresAt) > Date.now())
  );
}
export function resultHistory(
  task: Task,
  files: ResultHistory['files'],
  artifacts: WorkProductArtifactMetadata[],
  member: (id: string) => string | undefined
): ResultHistory {
  const attempts = new Map((task.attempts ?? []).map((a) => [a.id, a]));
  if (task.attempt) attempts.set(task.attempt.id, task.attempt);
  const items: ProofItem[] = [];
  const objective = task.outcome?.objective ?? task.title;
  const current = task.attempt?.id;
  const steps = task.verificationSteps ?? [];
  for (const a of attempts.values()) {
    const contract = readContract(task, a);
    const result = contract?.completion;
    const envelope = contract?.envelope;
    const gates = envelope?.verificationGates ?? [];
    const stale =
      !!envelope &&
      (task.staleProofAttemptId === a.id ||
        envelope.subject.title !== task.title ||
        envelope.subject.objective !== objective ||
        steps.length !== gates.length ||
        gates.some(
          (g, i) =>
            g.description !== steps[i]?.description ||
            g.id !== steps[i]?.id ||
            g.outcomeRevision !== task.outcome?.revision
        ));
    const failed = result?.status === 'failed' || a.status === 'failed';
    const cancelled = result?.status === 'interrupted' || a.runRetry?.state === 'cancelled';
    const pending = !result && (a.status === 'running' || a.status === 'pending');
    const state: ProofState = stale
      ? 'stale'
      : cancelled
        ? 'cancelled'
        : failed
          ? 'failed'
          : pending
            ? 'pending'
            : !result
              ? 'missing'
              : a.id === current && verifiedOutput(task)
                ? 'verified'
                : result.status === 'success'
                  ? 'recorded'
                  : 'incomplete';
    const base = {
      attemptId: a.id,
      actor: a.agent,
      at: result?.completedAt ?? a.ended ?? a.started ?? envelope?.attempt.createdAt,
    };
    items.push({
      ...base,
      kind: 'result',
      title: result ? 'Run result · ' + result.status : 'Run result',
      source: result ? 'Completion record' : 'Attempt',
      state,
    });
    for (const gate of gates) {
      const match = result?.verification.filter((v) => v.gateId === gate.id);
      const check = match?.length === 1 ? match[0] : undefined;
      const proof = check?.evidenceIds.some((id) =>
        result?.evidence.some(
          (e) => e.id === id && e.verified && e.source === 'harness' && e.kind === 'verification'
        )
      );
      // Only publish stable public-form run links, never arbitrary harness references.
      const links = result?.evidence.flatMap((e) =>
        e.source === 'harness' &&
        e.kind === 'verification' &&
        check?.evidenceIds.includes(e.id) &&
        e.reference &&
        /^https:\/\/github\.com\/[\w-]+\/[\w-][\w.-]*\/actions\/runs\/\d+(?:\/job\/\d+)?$/.test(
          e.reference
        )
          ? [e.reference]
          : []
      );
      const status: ProofState = stale
        ? 'stale'
        : check?.status === 'failed'
          ? 'failed'
          : cancelled
            ? 'cancelled'
            : pending
              ? 'pending'
              : !check
                ? 'missing'
                : check.status === 'passed' && proof
                  ? 'verified'
                  : 'incomplete';
      items.push({
        ...base,
        kind: 'check',
        title: gate.description,
        checkId: gate.id,
        ...(links?.length ? { links: [...new Set(links)] } : {}),
        source: proof ? 'Harness verification' : 'Run check',
        state: status,
      });
    }
  }
  if (files === 'available')
    for (const artifact of artifacts) {
      if (artifact.workspaceId !== 'local' || artifact.taskId !== task.id) continue;
      const a = attempts.get(artifact.attemptId);
      if (!a) continue;
      const manifest = a.runLaunchManifest;
      const bound =
        manifest &&
        manifest.taskId === task.id &&
        manifest.attemptId === a.id &&
        manifest.digest === artifact.launchManifestDigest;
      const available = bound && artifactAvailable(artifact);
      items.push({
        kind: 'artifact',
        title: bound ? artifact.safeName + ' · v' + artifact.version : 'Unmatched artifact',
        source: 'Work product',
        actor: a.agent,
        attemptId: a.id,
        at: artifact.createdAt,
        state: !bound ? 'stale' : available ? 'recorded' : 'missing',
        download: available
          ? { productId: artifact.productId, version: artifact.version }
          : undefined,
      });
    }
  // Manual checks and attachments have no attempt identity. Never use them to attest a run.
  for (const s of steps)
    items.push({
      kind: 'check',
      checkId: s.id,
      source: 'Task checklist',
      title: s.description,
      actor: s.checkedBy ?? 'Not recorded',
      attemptId: null,
      at: s.checkedAt,
      state: s.needsRecheck ? 'stale' : s.checked ? 'recorded' : 'pending',
    });
  for (const file of task.attachments ?? []) {
    if (file.workspaceId && file.workspaceId !== 'local') continue;
    items.push({
      kind: 'attachment',
      title: file.originalName,
      actor: 'Not recorded',
      source: 'Task attachment',
      attemptId: null,
      state: 'recorded',
      at: file.uploaded,
      download: { attachmentId: file.id },
    });
  }
  const pr = task.git?.prUrl;
  if (pr && /^https:\/\/github\.com\/[\w-]+\/[\w-][\w.-]*\/pull\/\d+$/.test(pr))
    items.push({
      kind: 'pull-request',
      title: 'Pull request',
      actor: 'Task contributor',
      source: 'Git',
      attemptId: null,
      state: 'recorded',
      links: [pr],
    });
  for (const c of task.commitEvidence ?? [])
    items.push({
      kind: 'commit',
      title: c.unlinked ? 'Commit unlinked' : 'Commit linked',
      source: 'Git',
      actor: 'Task contributor',
      attemptId: null,
      state: c.unlinked ? 'stale' : 'recorded',
      at: c.unlinked?.at ?? c.linked.at,
      commit: c.id,
      ...(!c.unlinked &&
      c.githubRepo &&
      /^[\w-]+\/[\w-][\w.-]*$/.test(c.githubRepo) &&
      /^[\da-f]{40,64}$/i.test(c.id)
        ? { links: ['https://github.com/' + c.githubRepo + '/commit/' + c.id] }
        : {}),
    });
  for (const review of task.reviewHistory ?? []) {
    const live = task.review?.human;
    const valid =
      live &&
      live.decidedAt === review.decidedAt &&
      live.reviewerId === review.reviewerId &&
      live.reviewedRevision === review.reviewedRevision &&
      review.attemptId === (current ?? null);
    items.push({
      kind: 'review',
      title: 'Review · ' + review.decision,
      actor: member(review.reviewerId) ?? 'Reviewer',
      at: review.decidedAt,
      attemptId: review.attemptId,
      source: 'Human decision',
      state: valid ? 'recorded' : 'stale',
      note: review.summary,
      review: {
        revision: review.reviewedRevision,
        alternatives: review.alternatives,
        supersedes: review.supersedesRevision,
      },
    });
  }
  if (
    task.assignment?.reviewerId &&
    !task.review?.human &&
    task.status !== 'done' &&
    task.status !== 'cancelled'
  )
    items.push({
      kind: 'approval',
      title: 'Awaiting human review',
      actor: member(task.assignment.reviewerId) ?? 'Assigned reviewer',
      attemptId: current ?? null,
      source: 'Review request',
      state: 'pending',
    });
  const time = (at?: string) => (at && Number.isFinite(Date.parse(at)) ? Date.parse(at) : Infinity);
  items.sort(
    (a, b) =>
      time(a.at) - time(b.at) || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title)
  );
  return {
    taskId: task.id,
    revision: task.revision ?? 0,
    objective,
    files,
    items,
    attempts: [...attempts.values()]
      .map((a) => ({
        id: a.id,
        agent: a.agent,
        provider: a.provider,
        started: a.started,
        status: a.status,
        current: a.id === current,
      }))
      .sort(
        (a, b) =>
          Number(b.current) - Number(a.current) ||
          time(b.started) - time(a.started) ||
          a.id.localeCompare(b.id)
      ),
  };
}
