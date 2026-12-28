import { z } from 'zod';
import { isDeepStrictEqual as same } from 'node:util';

const label = z.string().trim().min(1).max(160);
const profile = z.strictObject({
  provider: label,
  version: label,
  model: label,
  identity: label,
  path: label,
  settings: label,
});
const metric = z.int().nonnegative();
const observation = z.strictObject({
  profile,
  attempt: z.uuid(),
  input: label,
  output: z.string().max(4096),
  timeMs: metric,
  actualCents: metric.nullable(),
  estimateCents: metric.nullable(),
  interventions: metric,
  uncertainty: label,
});
const record = z.strictObject({
  kind: z.enum(['fixture', 'observed']),
  edition: z.literal(1),
  profile,
  results: z.array(observation).length(3),
});
const cases = [
  ['business', 'Budget 80 USD. Spent 23 USD. Return only the remaining amount in USD.', '57 USD'],
  [
    'writing',
    'Rewrite "Approval was granted by Jo." in active voice. Keep the verb and noun.',
    'Jo granted approval.',
  ],
  [
    'coding',
    'Return only the JavaScript expression for the product of price and count in that order.',
    'price * count',
  ],
];
export function compareAgents(input) {
  const runs = z.array(record).min(2).max(12).parse(input);
  const seen = new Set();
  return runs.map(({ profile, kind, edition, results }, index) => {
    if (kind !== runs[0].kind || runs.slice(0, index).some((r) => same(r.profile, profile)))
      throw Error('Compare distinct configurations with the same type of evidence.');
    const checks = cases.map(([area, prompt, expected], i) => {
      const { profile: source, input, attempt, output, ...metrics } = results[i];
      if (!same(profile, source) || input !== prompt || seen.has(attempt))
        throw Error('Check the input, configuration and attempt for ' + area + '.');
      seen.add(attempt);
      const normalized = (s) => (area === 'coding' ? s.replace(/\s*\*\s*/g, '*').trim() : s.trim());
      return {
        area,
        input,
        expected,
        output,
        passed: normalized(output) === normalized(expected),
        attempt,
        ...metrics,
      };
    });
    return {
      profile,
      kind,
      edition,
      checks,
      complete: checks.every((c) => c.passed && c.actualCents !== null),
    };
  });
}
// Only the host supplies access. Reports alone never qualify a provider.
export function chooseAgent(input, selection, currentProfiles) {
  const selected = compareAgents(input).find((r) => same(r.profile, selection));
  if (
    !selected?.complete ||
    selected.kind !== 'observed' ||
    !currentProfiles().some((p) => same(p, selection))
  )
    throw Error('Choose a current eligible configuration with complete observations.');
  return selected.profile;
}
