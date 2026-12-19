import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { executableChoice, type CreateTaskInput } from '@veritas-kanban/shared';
import { hasPermission, type AuthContext } from '../middleware/auth.js';
import { authAllowsLocalAgentControls } from '../middleware/local-agent-capability.js';
import { ForbiddenError, ValidationError } from '../middleware/error-handler.js';
import { assertWorkflowPermission } from '../middleware/workflow-auth.js';
import { stripHtml } from '../utils/sanitize.js';
import { getWorkflowService } from './workflow-service.js';
import { ConfigService } from './config-service.js';
import { isPlaybookId } from './playbook.js';

const selection = z.strictObject({
  id: z.string().refine(isPlaybookId),
  version: z.number().int().positive(),
  assignment: z
    .strictObject({ index: z.number().int().nonnegative(), agent: z.string().min(1).max(50) })
    .optional(),
});

// Materialize only published instructions. This creates ordinary unchecked work, never a dispatch.
export async function checklistInput(
  auth: AuthContext | undefined,
  title: string,
  raw: unknown
): Promise<CreateTaskInput> {
  const request = selection.safeParse(raw);
  if (!request.success) throw new ValidationError('Choose a published version.');
  const { id, version, assignment } = request.data;
  const actor = auth?.userId || auth?.keyName;
  if (
    !actor ||
    !hasPermission(auth, 'workflow:read') ||
    !hasPermission(auth, 'workflow:execute') ||
    !hasPermission(auth, 'task:write')
  )
    throw new ForbiddenError('Playbook access required.');
  const service = getWorkflowService();
  if (!(await service.loadACL(id))) throw new ForbiddenError('Missing playbook permissions.');
  await assertWorkflowPermission(id, actor, 'view');
  await assertWorkflowPermission(id, actor, 'execute');
  const record = (await service.loadWorkflow(id))?.playbook;
  const draft = record?.versions.find((v) => v.version === version)?.instructions;
  if (!draft || record?.retiredAt) throw new ValidationError('Version unavailable.');
  if (assignment) {
    if (
      !authAllowsLocalAgentControls(auth) ||
      !hasPermission(auth, 'agent:write') ||
      !draft.steps[assignment.index]
    )
      throw new ForbiddenError('Helper assignment unavailable.');
    if (!(await checklistHelpers(auth)).some((a) => a.type === assignment.agent))
      throw new ForbiddenError('Helper unavailable.');
  }
  const steps = assignment ? [draft.steps[assignment.index]] : draft.steps;
  const subtasks = steps.map((step) => ({
    id: randomUUID(),
    title: stripHtml(step.name),
    completed: false,
    created: new Date().toISOString(),
    acceptanceCriteria: step.proof ? [stripHtml(step.proof)] : [],
  }));
  if (!stripHtml(title).trim() || subtasks.some((s) => !s.title.trim()))
    throw new ValidationError('Plain text titles required.');
  return {
    title,
    type: assignment ? 'code' : 'task',
    description: [
      draft.name + ' · v' + version,
      ...steps.map((s) => [s.name, s.responsibility].filter(Boolean).join(' · ')),
      draft.review && 'Review · ' + draft.review,
    ]
      .filter(Boolean)
      .join('\n'),
    subtasks,
    agent: assignment?.agent,
  };
}

export async function checklistHelpers(auth?: AuthContext) {
  if (
    !authAllowsLocalAgentControls(auth) ||
    !hasPermission(auth, 'agent:write') ||
    !hasPermission(auth, 'agent:read') ||
    !hasPermission(auth, 'task:write')
  )
    return [];
  const { getAgentRegistryService, registeredAgentIsLive } =
    await import('./agent-registry-service.js');
  const registry = getAgentRegistryService();
  const config = await new ConfigService().getConfig();
  return config.agents
    .filter((agent) => {
      const registration = registry.get(agent.type);
      if (
        !registration ||
        !registeredAgentIsLive(registration) ||
        registration.status === 'busy' ||
        !executableChoice(agent) ||
        agent.supportProfile?.supportTier === 'degraded'
      )
        return false;
      const members = config.teamRoster?.enabled
        ? config.teamRoster.members.filter((m) => m.agent === agent.type)
        : [];
      const profiles = config.agentProfiles?.filter((p) => p.runtime.agent === agent.type) ?? [];
      const available = profiles.filter(
        (p) => p.enabled && (!p.runtime.provider || p.runtime.provider === agent.provider)
      );
      return (
        (!members.length ||
          members.some(
            (m) =>
              m.status === 'enabled' &&
              !m.projects?.length &&
              (!m.profileId || available.some((p) => p.id === m.profileId))
          )) &&
        (!profiles.length || available.length > 0)
      );
    })
    .map(({ type, name }) => ({ type, name }));
}
