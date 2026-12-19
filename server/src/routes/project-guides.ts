import { Router, type Router as RouterType } from 'express';
import { z } from 'zod';
import { guideKinds, guidePolicies, type ProjectConfig } from '@veritas-kanban/shared';
import { asyncHandler } from '../middleware/async-handler.js';
import { authorizePermission, type AuthenticatedRequest } from '../middleware/auth.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  ForbiddenError,
} from '../middleware/error-handler.js';
import { getTaskService } from '../services/task-service.js';
import { projectService } from './projects.js';

const router: RouterType = Router();
const id = z.string().min(1).max(240);
const link = z
  .string()
  .max(600)
  .url()
  .refine((raw) => {
    try {
      const u = new URL(raw);
      return (
        u.protocol === 'https:' &&
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash &&
        u.href === raw.replace(/^(https:\/\/[^/]+)$/, '$1/')
      );
    } catch {
      return false;
    }
  });
const guide = z.strictObject({
  purpose: z.string().trim().min(1).max(1000),
  owner: z.string().trim().max(120).optional(),
  kind: z.enum(guideKinds),
  policy: z.enum(guidePolicies),
  links: z.array(link).max(8).optional(),
  repository: link.optional(),
  components: z.string().trim().max(500).optional(),
  environments: z.string().trim().max(500).optional(),
  runbook: link.optional(),
  dependencies: z.array(id).max(20),
});
const save = z.strictObject({
  project: id,
  expected: z.string().nullable(),
  guide: guide.nullable(),
});

function visible(projects: ProjectConfig[], key: unknown) {
  const p = projects.find((p) => p.id === key);
  if (!p) throw new NotFoundError('Project unavailable');
  return p;
}
function read(p: ProjectConfig, projects: ProjectConfig[]) {
  const entry = guide.nullish().safeParse(p.guide);
  if (!entry.success) throw new ConflictError('Guide unavailable');
  const g = entry.data;
  const dependencies =
    g?.dependencies.filter((key) => projects.some((other) => other.id === key)) ?? [];
  return {
    guide: g ? { ...g, dependencies } : null,
    missing: (g?.dependencies.length ?? 0) - dependencies.length,
  };
}
router.use((req: AuthenticatedRequest, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (
    req.path !== '/preview' &&
    (req.auth?.role === 'agent' ||
      req.auth?.actorType === 'agent' ||
      req.auth?.workspaceRole === 'agent')
  )
    return next(new ForbiddenError('Only the helper preview is available'));
  if (req.auth?.workspaceId && req.auth.workspaceId !== 'local')
    return next(new ForbiddenError('Local project required'));
  next();
});
router.get(
  '/preview',
  asyncHandler(async (req, res) => {
    const taskId = id.safeParse(req.query.task);
    if (!taskId.success) throw new ValidationError('Choose a task');
    const task = await getTaskService().getTask(taskId.data);
    if (!task || task.deletedAt || !task.project || task.project !== req.query.project)
      throw new NotFoundError('Task unavailable');
    const projects = await projectService.visibleDirectory();
    const { guide: g, missing } = read(visible(projects, task.project), projects);
    // Only controlled vocabulary crosses the helper boundary. Never interpolate stored prose.
    res.json({
      text: g
        ? 'Work type: ' +
          g.kind +
          '\nData handling: ' +
          g.policy +
          '\nRelated projects: ' +
          g.dependencies.length
        : null,
      missing,
    });
  })
);
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const projects = await projectService.visibleDirectory();
    const project = visible(projects, req.query.project);
    const saved = await projectService.get(project.id);
    if (saved?.isHidden) throw new NotFoundError('Project unavailable');
    res.json({ ...read(saved ?? project, projects), expected: saved?.updated ?? null });
  })
);

const writing = new Set<string>();
router.put(
  '/',
  authorizePermission('settings:write'),
  asyncHandler(async (req, res) => {
    const parsed = save.safeParse(req.body);
    if (!parsed.success)
      throw new ValidationError(
        'Check the guide fields and use HTTPS links without credentials, queries or fragments.'
      );
    const { project: key, guide: g, expected } = parsed.data;
    if (writing.has(key)) throw new ConflictError('Project is being edited');
    writing.add(key);
    try {
      const projects = await projectService.visibleDirectory();
      const p = visible(projects, key);
      for (const dep of g?.dependencies ?? []) {
        if (dep === key) throw new ValidationError('Choose another project');
        visible(projects, dep);
      }
      const saved = await projectService.get(key);
      if (saved?.isHidden || (saved?.updated ?? null) !== expected)
        throw new ConflictError('Project changed. Reopen the guide.');
      if (saved) await projectService.update(key, { guide: g ?? undefined });
      else if (g)
        await projectService.seedItem({ ...p, guide: g, updated: new Date().toISOString() });
      res.json({ saved: true });
    } finally {
      writing.delete(key);
    }
  })
);
export default router;
