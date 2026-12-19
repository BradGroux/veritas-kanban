import { z } from 'zod';
import type { PlaybookRecord, PlaybookDraft } from '@veritas-kanban/shared';
import type { WorkflowDefinition } from '../types/workflow.js';
import { ConflictError, ValidationError } from '../middleware/error-handler.js';

export const isPlaybookId = (id: string) =>
  /^pb-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
const text = z.string().trim().min(1).max(2000);
const name = z.string().trim().min(1).max(200);
export const instructions = z
  .object({
    name,
    steps: z
      .array(z.object({ name, responsibility: text.optional(), proof: text.optional() }).strict())
      .min(1)
      .max(50),
    owner: text.optional(),
    applicability: text.optional(),
    startConditions: text.optional(),
    review: text.optional(),
    escalation: text.optional(),
    exceptions: text.optional(),
    reviewDate: z.string().date().optional(),
  })
  .strict() satisfies z.ZodType<PlaybookDraft>;
const expectedRevision = z.number().int().positive();
export const playbookChange = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save'), expectedRevision, draft: instructions }).strict(),
  z.object({ action: z.literal('publish'), expectedRevision, summary: text }).strict(),
  z
    .object({
      action: z.literal('rollback'),
      expectedRevision,
      version: expectedRevision,
      summary: text,
    })
    .strict(),
  z.object({ action: z.literal('retire'), expectedRevision }).strict(),
]);
export type PlaybookChange = z.infer<typeof playbookChange>;

export function revisePlaybook(
  current: PlaybookRecord,
  change: PlaybookChange,
  actor: string,
  now: string
): PlaybookRecord {
  if (current.retiredAt || current.revision !== change.expectedRevision)
    throw new ConflictError('Playbook changed or retired. Reload before editing.');
  const next = { ...current, revision: current.revision + 1 };
  if (change.action === 'save') return { ...next, draft: change.draft };
  if (change.action === 'retire') return { ...next, retiredAt: now };
  const source =
    change.action === 'rollback'
      ? current.versions.find((v) => v.version === change.version)?.instructions
      : current.draft;
  if (!source) throw new ValidationError('Choose a published version.');
  const version = {
    version: current.versions.length + 1,
    instructions: structuredClone(source),
    author: actor,
    publishedAt: now,
    summary: change.summary,
    ...(change.action === 'rollback' ? { restoredFrom: change.version } : {}),
  };
  return { ...next, draft: structuredClone(source), versions: [...current.versions, version] };
}

// Materialize instructions as non-programmable human review gates. A caller-supplied
// run variable can never satisfy the gate. No agent, shell or schedule is created.
export function playbookWorkflow(
  id: string,
  record: PlaybookRecord,
  version?: number
): WorkflowDefinition {
  const published =
    version === undefined
      ? record.versions.at(-1)
      : record.versions.find((v) => v.version === version);
  if (version !== undefined && !published)
    throw new ConflictError('Pinned playbook version is unavailable.');
  const draft = published?.instructions ?? record.draft;
  return {
    id,
    name: draft.name,
    description: draft.applicability ?? '',
    version: published?.version ?? 0,
    agents: [],
    steps: draft.steps.map((step, i) => ({
      id: 'review-' + (i + 1),
      name: step.name,
      type: 'gate',
      condition: 'playbook:manual',
      on_false: {
        escalate_to: 'human',
        escalate_message: [step.name, step.responsibility, step.proof].filter(Boolean).join('\n'),
      },
      ...(step.proof ? { acceptance_criteria: [step.proof] } : {}),
    })),
    playbook: record,
  };
}
