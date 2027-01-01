import { z } from 'zod';
import { generate } from './public/guide-draft.js';
import { taskText } from './public/guide-task.js';

// One tutorial per request. The field limits keep the rendered task result
// below 4,000 characters, including headings and the expected-result label.
const fact = z.string().trim().min(1).max(600);
export const tutorial = z.strictObject({
  title: z.string().trim().min(1).max(500),
  revision: z.string().regex(/^(0|[1-9]\d*)$/),
  audience: z.string().trim().min(1).max(200),
  setup: fact,
  step: fact,
  check: fact,
  failure: fact,
  recovery: fact,
});

export function tutorialDraft(fields, caller, fingerprint) {
  const format = 'Tutorial';
  const facts = ['Setup', 'Step', 'Check', 'Failure', 'Recovery'].map((name) => ({
    label: name + ' · ' + fields[name.toLowerCase()],
    anchor: name,
  }));
  const sections = generate([{ location: caller, hash: fingerprint, facts }], format);
  const text = taskText({
    format,
    audience: fields.audience,
    sections: sections.map((section) => ({ ...section, body: section.text })),
  });
  return {
    text,
    audience: fields.audience,
    sections: sections.map(({ title, text }) => ({ title, text })),
  };
}
