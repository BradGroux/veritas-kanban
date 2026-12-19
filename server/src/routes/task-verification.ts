import { Router, type Router as RouterType } from 'express';
import { actorFromRequest } from '../utils/concurrency.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getTaskService } from '../services/task-service.js';
import { asyncHandler } from '../middleware/async-handler.js';
import { NotFoundError, ValidationError } from '../middleware/error-handler.js';
import { reviseOutcome, outcomeInput } from '../services/task-outcome.js';

const router: RouterType = Router();
const taskService = getTaskService();
const description = z.string().trim().min(1).max(500);
const revision = z.number().int().nonnegative().optional();

// Task outcomes are passive. Durable continuation has its own explicit API.
router.put(
  '/:id/outcome',
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const input = outcomeInput.parse(req.body);
    if (input.relatedTaskIds.length) {
      const visible = new Set((await taskService.listTasks()).map((task) => task.id));
      if (input.relatedTaskIds.some((target) => target === id || !visible.has(target)))
        throw new ValidationError('Choose other active tasks in this workspace.');
    }
    const saved = await taskService.mutateTaskChildren(id, (t) => reviseOutcome(t, input), {
      expectedRevision: input.expectedRevision,
    });
    if (!saved) throw new NotFoundError('Task not found');
    res.json(saved);
  })
);

router.post(
  '/:id/verification',
  asyncHandler(async (req, res) => {
    const input = z.object({ description, expectedRevision: revision }).parse(req.body);
    const saved = await taskService.mutateTaskChildren(
      String(req.params.id),
      (task) => {
        const steps = task.verificationSteps ?? [];
        if (steps.length >= 256) throw new ValidationError('A task supports up to 256 checks.');
        if (task.outcome)
          return reviseOutcome(task, {
            ...task.outcome,
            checks: [...steps, { description: input.description }],
          });
        const next = [
          ...steps,
          { id: 'vstep_' + randomUUID(), description: input.description, checked: false },
        ];
        return { verificationSteps: next };
      },
      { expectedRevision: input.expectedRevision }
    );
    if (!saved) throw new NotFoundError('Task not found');
    res.status(201).json(saved);
  })
);

router.patch(
  '/:id/verification/:stepId',
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        description: description.optional(),
        checked: z.boolean().optional(),
        expectedRevision: revision,
      })
      .parse(req.body);
    const saved = await taskService.mutateTaskChildren(
      String(req.params.id),
      (task) => {
        const steps = task.verificationSteps ?? [];
        if (task.outcome && input.checked !== undefined && input.expectedRevision === undefined)
          throw new ValidationError(
            'Reload the goal and supply expectedRevision before verifying it.'
          );
        const step = steps.find((s) => s.id === req.params.stepId);
        if (!step) throw new NotFoundError('Verification step not found');
        if (input.description && input.description !== step.description) {
          const next = steps.map((s) =>
            s.id === step.id
              ? {
                  id: s.id,
                  description: input.description ?? s.description,
                  checked: false,
                  needsRecheck: true,
                }
              : s
          );
          return task.outcome
            ? reviseOutcome(task, { ...task.outcome, checks: next })
            : { verificationSteps: next };
        }
        const checked = input.checked ?? step.checked;
        const actor = actorFromRequest(req);
        const checkedBy = actor.startsWith('localhost-bypass:')
          ? 'Local user'
          : (actor.startsWith('agent:')
              ? 'Agent '
              : actor.startsWith('user:')
                ? 'Member '
                : 'Service ') + createHash('sha256').update(actor).digest('hex').slice(0, 6);

        return {
          verificationSteps: steps.map((s) =>
            s.id !== step.id || checked === s.checked
              ? s
              : {
                  ...s,
                  checked,
                  checkedBy: checked ? checkedBy : undefined,
                  checkedAt: checked ? new Date().toISOString() : undefined,
                  needsRecheck: checked ? undefined : s.needsRecheck,
                }
          ),
        };
      },
      { expectedRevision: input.expectedRevision }
    );
    if (!saved) throw new NotFoundError('Task not found');
    res.json(saved);
  })
);

router.delete(
  '/:id/verification/:stepId',
  asyncHandler(async (req, res) => {
    const saved = await taskService.mutateTaskChildren(String(req.params.id), (task) => {
      const next = (task.verificationSteps ?? []).filter((s) => s.id !== req.params.stepId);
      return task.outcome
        ? reviseOutcome(task, { ...task.outcome, checks: next })
        : { verificationSteps: next };
    });
    if (!saved) throw new NotFoundError('Task not found');
    res.json(saved);
  })
);

export { router as taskVerificationRoutes };
