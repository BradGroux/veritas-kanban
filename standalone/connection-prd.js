import { z } from 'zod';
import { fields } from './public/brief-model.js';

// Only explicitly supported planning fields can travel over a version 1 grant.
// The owner can add more outcomes and link tasks in Plan after creation.
const value = z.string().trim().min(1).max(2000);
const required = ['audience', 'problem', 'promise', 'exclusions', 'failure'];
const optional = [
  'evidence', 'baseline', 'limits', 'deadline', 'question', 'answerer', 'cost', 'impact',
  'alternatives', 'recovery', 'data', 'load', 'dependencies', 'compatibility', 'rollback',
];
export const requirements = z.strictObject({
  title: value.max(500),
  revision: z.string().regex(/^(0|[1-9]\d*)$/),
  ...Object.fromEntries(required.map(key => [key, value])),
  ...Object.fromEntries(optional.map(key => [key, value.optional()])),
  outcome: value,
  proof: value,
  verifier: value,
});

export function requirementsDraft(input) {
  const { outcome, proof, verifier } = input;
  const values = Object.fromEntries(Object.keys(fields).map(key => [key, input[key] ?? '']));
  const sections = Object.entries(fields)
    .filter(([key]) => values[key])
    .map(([key, title]) => ({ title, text: values[key] }));
  sections.push(
    { title: 'Outcome', text: outcome },
    { title: 'How to check it', text: proof },
    { title: 'Who will verify it?', text: verifier }
  );
  return {
    sections,
    values,
    outcomes: [{ label: outcome, proof, verifier, targets: [], proposal: '', change: '' }],
  };
}
