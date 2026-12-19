import { Router, type Router as RouterType } from 'express';
import { z } from 'zod';
import { getTaskService } from '../services/task-service.js';
import { getAutomationService } from '../services/automation-service.js';
import { asyncHandler } from '../middleware/async-handler.js';
import { ConflictError, NotFoundError, ValidationError } from '../middleware/error-handler.js';
import { assertLegacyAttemptEditable } from '../utils/task-attempt-edit.js';

const router: RouterType = Router();
const taskService = getTaskService();
const automationService = getAutomationService();

// Validation schemas
const startAutomationSchema = z.object({
  sessionKey: z.string().optional(),
});

const completeAutomationSchema = z.object({
  attemptId: z.string().trim().min(1).max(240).optional(),
  result: z.string().optional(),
  status: z.enum(['complete', 'failed']).default('complete'),
});

// POST /api/automation/:taskId/start - Start automation task via Veritas sub-agent
router.post(
  '/:taskId/start',
  asyncHandler(async (req, res) => {
    const task = await taskService.getTask(req.params.taskId as string);
    if (!task) {
      throw new NotFoundError('Task not found');
    }

    // Validate task can start automation
    const validation = automationService.validateCanStart(task);
    if (!validation.valid) {
      throw new ValidationError(validation.error ?? 'Task cannot start automation');
    }

    // Parse input
    let input;
    try {
      input = startAutomationSchema.parse(req.body);
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }

    // Get update payload and update task
    const payload = automationService.getStartPayload(input.sessionKey, task);
    const updated = await taskService.updateTask(
      task.id,
      { ...payload, expectedRevision: task.revision ?? 1 },
      { protectManagedAttempt: true }
    );
    if (!updated) {
      throw new NotFoundError('Task not found');
    }
    const attemptId = payload.attempt?.id;
    if (!attemptId) {
      throw new ValidationError('Automation start did not create an attempt');
    }

    // Build and return result
    const result = automationService.buildStartResult(updated, attemptId);
    res.json(result);
  })
);

// POST /api/automation/:taskId/complete - Mark automation task as complete
router.post(
  '/:taskId/complete',
  asyncHandler(async (req, res) => {
    const task = await taskService.getTask(req.params.taskId as string);
    if (!task) {
      throw new NotFoundError('Task not found');
    }

    // Parse input
    let input;
    try {
      input = completeAutomationSchema.parse(req.body);
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }

    const attempt = task.attempt;
    assertLegacyAttemptEditable(attempt);
    if (input.attemptId && input.attemptId !== attempt?.id) {
      throw new ConflictError(
        'This automation attempt is no longer current. Do not submit its result to another attempt.'
      );
    }
    if (
      input.attemptId &&
      attempt?.ended &&
      attempt.agent === 'veritas' &&
      task.type === 'automation' &&
      task.automation?.completedAt === attempt.ended
    ) {
      if (attempt.status !== input.status || task.automation.result !== input.result)
        throw new ConflictError('This attempt already has a different result.');
      res.json(automationService.buildCompleteResult(task, input.status));
      return;
    }
    const validation = automationService.validateCanComplete(task);
    if (!validation.valid)
      throw new ValidationError(validation.error ?? 'Task cannot complete automation');
    if (!input.attemptId) {
      if (
        process.env.VERITAS_REQUIRE_AUTOMATION_ATTEMPT_ID === 'true' ||
        !attempt?.id ||
        task.automation?.firstAttemptId !== attempt.id
      ) {
        throw new ConflictError(
          'Provide the attemptId returned by automation start. In the CLI use --attempt <attemptId>.'
        );
      }
      res.set(
        'Warning',
        '299 Veritas "Pass the attemptId returned by automation start for future completions"'
      );
    }

    // Get update payload and update task
    const payload = automationService.getCompletePayload(
      task.attempt,
      task.automation,
      input.result,
      input.status
    );
    const updated = await taskService.updateTask(
      task.id,
      { ...payload, expectedRevision: task.revision ?? 1 },
      { protectManagedAttempt: true }
    );
    if (!updated) {
      throw new NotFoundError('Task not found');
    }

    // Build and return result
    const result = automationService.buildCompleteResult(updated, input.status);
    res.json(result);
  })
);

// GET /api/automation/pending - List automation tasks pending execution
router.get(
  '/pending',
  asyncHandler(async (_req, res) => {
    const tasks = await taskService.listTasks();
    const pending = automationService.getPendingTasks(tasks);
    res.json(pending);
  })
);

// GET /api/automation/running - List currently running automation tasks
router.get(
  '/running',
  asyncHandler(async (_req, res) => {
    const tasks = await taskService.listTasks();
    const running = automationService.getRunningTasks(tasks);
    res.json(running);
  })
);

export { router as automationRoutes };
