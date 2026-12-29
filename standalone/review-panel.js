import { z } from 'zod';
import { isDeepStrictEqual as same } from 'node:util';

const label = z.string().trim().min(1).max(160);
const key = z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,119}$/);
export const reviewerProfile = z.strictObject({
  id: key,
  identity: key,
  provider: label,
  model: label.nullable(),
  operator: key.nullable(),
  path: label,
  version: label,
  role: z.literal('reviewer'),
  qualified: z.literal(true),
  estimateCents: z.int().nonnegative().optional(),
});
const rules = z.strictObject({
  omitResult: z.literal(true).optional(),
  minimum: z.int().min(1).max(12),
  required: z.array(key).max(12),
  diversity: z.enum(['identity', 'operator', 'model', 'both']),
});
function check(ok, message) {
  if (!ok) throw Object.assign(Error(message), { status: 409 });
}
export function candidates(registry, excluded) {
  const parsed = registry
    .map((p) => reviewerProfile.safeParse(p))
    .filter((p) => p.success)
    .map((p) => p.data);
  return parsed.filter(
    (p) =>
      !excluded.has(p.identity) &&
      !excluded.has(p.operator) &&
      parsed.filter((x) => x.id === p.id).length === 1
  );
}
export function createPanel(input, available) {
  const { ids, ...policy } = z
    .strictObject({ ...rules.shape, ids: z.array(key).min(1).max(12) })
    .parse(input);
  const profiles = ids.map((id) => available.find((p) => p.id === id));
  check(profiles.every(Boolean), 'Select current qualified reviewers.');
  check(
    policy.minimum <= ids.length &&
      new Set(policy.required).size === policy.required.length &&
      policy.required.every((id) => ids.includes(id)),
    'Check the required reviewers and minimum count.'
  );
  for (const k of ['identity', 'operator', 'model']) {
    if (k !== 'identity' && policy.diversity !== k && policy.diversity !== 'both') continue;
    const labels = profiles.map((p) => p[k]?.toLowerCase());
    check(
      labels.every(Boolean) && new Set(labels).size === ids.length,
      'Choose reviewers with a distinct, known ' + k + '.'
    );
  }
  return { ...policy, profiles };
}
export function currentPanel(panel, available) {
  return !panel || panel.profiles.every((p) => available.some((q) => same(p, q)));
}
export function validPanel(panel, excluded) {
  try {
    const { profiles, ...rules } = panel;
    return same(
      panel,
      createPanel({ ...rules, ids: profiles.map((p) => p.id) }, candidates(profiles, excluded))
    );
  } catch {
    return false;
  }
}
export function progress(r) {
  if (!r.panel) return;
  const replied = r.panel.profiles.filter((p) => r.agentReplies?.[p.id]?.body?.length);
  const received = replied
    .filter((p) => !r.agentReplies[p.id].body.some((f) => f.finding === 'abstain'))
    .map((p) => p.id);
  const missing = r.panel.required.filter((id) => !received.includes(id));
  return {
    received: received.length,
    abstentions: replied.length - received.length,
    missing,
    met: !missing.length && received.length >= r.panel.minimum,
  };
}
