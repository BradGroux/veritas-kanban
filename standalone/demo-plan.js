import { visibleControls } from './public/demo-controls.js';
// Author supplies the test page and fictional fixture. Never persist page HTML or field values.
import { z } from 'zod';
const text = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine(
    (s) =>
      !/(?:password|passcode|token|authorization|session|secret|api.?key|https?:\/\/|[?&]\w+=)/i.test(
        s
      )
  );
const label = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,60}$/);
const step = z.strictObject({
  control: text,
  expected: text,
  sourceEdition: text.optional(),
  caption: text.optional(),
  pause: z.int().min(1).max(20).optional(),
  input: label.optional(),
  recovery: z.boolean().default(false),
});
export const spec = z.strictObject({
  version: z.literal(1).default(1),
  goal: text,
  audience: text,
  environment: label,
  start: label,
  fixture: label,
  width: z.int().min(320).max(3840),
  height: z.int().min(320).max(2160),
  steps: z.array(step).min(1).max(100),
});
export async function inspectPage(page, origin) {
  if (new URL(page.url()).origin !== origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error('Choose the permitted local test page.');
  return page.evaluate(visibleControls, origin);
}
export function propose(input, states) {
  const plan = spec.parse(input);
  const scenes = plan.steps.map((step, i) => {
    const state = states[i];
    const matches = state?.controls.filter((c) => c.name === step.control) ?? [];
    const control = matches[0];
    const problem = !state
      ? 'Inspect this step.'
      : state.width !== plan.width || state.height !== plan.height
        ? 'Check the screen size.'
        : !matches.length
          ? 'Control missing.'
          : matches.length !== 1
            ? 'More than one matching control.'
            : control.disabled
              ? 'Control unavailable.'
              : ['fill', 'select'].includes(control.action) && !step.input
                ? 'Choose a fictional input.'
                : null;
    if (problem) return { ...step, problem };
    const action = z.enum(['fill', 'select', 'click', 'navigate', 'check']).parse(control.action);
    return {
      ...step,
      action,
      caption:
        step.caption ||
        (action === 'fill' ? 'Fill in ' : action === 'navigate' ? 'Open ' : 'Choose ') +
          step.control,
      check: step.expected,
    };
  });
  const { steps, ...metadata } = plan;
  return { version: 1, ...metadata, scenes, readyForRehearsal: scenes.every((s) => !s.problem) };
}
