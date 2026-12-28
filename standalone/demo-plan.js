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
  input: label.optional(),
  recovery: z.boolean().default(false),
});
const spec = z.strictObject({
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
  return page.evaluate((expected) => {
    if (location.origin !== expected) throw Error('Page changed.');
    const controls = [];
    for (const el of document.querySelectorAll(
      'button,input,select,textarea,a[href],[role=button]'
    )) {
      if (
        !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
        !el.getClientRects().length ||
        el.closest('[inert],[aria-hidden=true]')
      )
        continue;
      if (
        el.matches('input[type=password],input[type=hidden],input[type=file]') ||
        /password|secret|token|one-time-code|api.?key/i.test(
          [el.name, el.autocomplete, el.id].join(' ')
        )
      )
        continue;
      const labelled = el
        .getAttribute('aria-labelledby')
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText)
        .join(' ');
      const caption = el.labels?.[0]?.cloneNode(true);
      caption?.querySelectorAll('input,textarea,select,button').forEach((c) => c.remove());
      const name = (
        labelled ||
        el.getAttribute('aria-label') ||
        caption?.textContent ||
        (el.matches('button,a,[role=button]') ? el.innerText : '') ||
        el.title ||
        ''
      )
        .trim()
        .replace(/\s+/g, ' ');
      if (!name || /password|passcode|token|api.?key|secret/i.test(name)) continue;
      const action = el.matches('a')
        ? 'navigate'
        : el.matches('select')
          ? 'select'
          : el.matches('input[type=checkbox],input[type=radio]')
            ? 'check'
            : el.matches('input:not([type=submit],[type=button]),textarea')
              ? 'fill'
              : 'click';
      controls.push({
        name,
        action,
        required: !!el.required || el.getAttribute('aria-required') === 'true',
        disabled: el.matches(':disabled,[aria-disabled=true]'),
        choices: el.matches('select')
          ? [...el.options].filter((o) => !o.disabled && !o.hidden).map((o) => o.label)
          : [],
      });
    }
    return { width: innerWidth, height: innerHeight, controls };
  }, origin);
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
        (action === 'fill' ? 'Fill in ' : action === 'navigate' ? 'Open ' : 'Choose ') +
        step.control,
      check: step.expected,
    };
  });
  const { steps, ...metadata } = plan;
  return { version: 1, ...metadata, scenes, readyForRehearsal: scenes.every((s) => !s.problem) };
}
