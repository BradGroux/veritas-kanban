// Local orchestration. Only the trusted host supplies the destination and current edition.
import { createHash } from 'node:crypto';
import { z } from 'zod';
const text = z.string().trim().min(1).max(12000);
const packet = z.strictObject({
  round: z.uuid(),
  revision: text,
  question: text,
  checks: z
    .array(z.strictObject({ key: text, title: text }))
    .min(1)
    .max(200),
  output: text,
  context: text.optional(),
  deadline: z.int().positive(),
});
const fingerprint = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function previewAttempt(grant, profile, material, includeContext = false) {
  if (
    !profile?.qualified ||
    profile.role !== 'reviewer' ||
    profile.identity !== grant.caller ||
    grant.action !== 'review.read' ||
    grant.maxConcurrent !== 1 ||
    grant.approval ||
    grant.state !== 'active' ||
    grant.pausedAll
  )
    return {
      manual: 'Continue with a manual review. This connection cannot provide read-only advice.',
    };
  const { round, revision, question, checks, output, context, deadline } = material;
  const body = packet.parse({
    round,
    revision,
    question,
    checks: checks.map(({ key, title }) => ({ key, title })),
    output,
    ...(includeContext ? { context } : {}),
    deadline,
  });
  const payload = JSON.stringify(body);
  if (payload.length > 12000)
    return { manual: 'The evidence exceeds the request limit. Continue with a manual review.' };
  const identity = {
    grantId: grant.grantId,
    generation: grant.generation,
    caller: grant.caller,
    project: grant.project,
  };
  const request = {
    key: fingerprint([round, profile.identity]),
    project: grant.project,
    edition: grant.edition,
    action: grant.action,
    fields: { payload },
  };
  const preview = {
    identity,
    profile,
    request,
    deadline: Math.min(grant.expires, deadline),
    maxMillis: grant.maxMillis,
    estimate: profile.estimateCents ?? null,
    limit: grant.maxCents,
  };
  const consent = fingerprint(preview);
  request.fields.binding = consent;
  return { ...preview, consent };
}
export function startAttempt(queue, current, consent, now = Date.now()) {
  const p = current();
  if (!consent || p.consent !== consent || now >= p.deadline)
    throw Error('Review the current destination, evidence and deadline.');
  if (p.estimate === null) throw Error('Cost unknown. Continue with a manual review.');
  const job = queue.submit(p.identity, p.request, p.estimate);
  if (job.status !== 'queued') return { job };
  const started = queue.advance(p.identity.grantId, job.id, 'start', null, null, null, {
    identity: p.identity,
    deadline: p.deadline,
  });
  return { job: started, packet: JSON.parse(p.request.fields.payload) };
}
