import {
  executableChoice,
  type AgentConfig,
  type AppConfig,
  type HelperContext,
  type RoutingResult,
  type Task,
} from '@veritas-kanban/shared';

export function helperChoice(
  task: Task,
  agent: AgentConfig,
  config: AppConfig,
  context?: HelperContext,
  route?: RoutingResult
) {
  const roster = config.teamRoster;
  const all = roster?.enabled ? roster.members.filter((m) => m.agent === agent.type) : [];
  const scoped = all.filter((m) => !m.projects?.length || m.projects.includes(task.project ?? ''));
  const member = scoped.find((m) => m.status === 'enabled');
  const profiles = (config.agentProfiles ?? []).filter(
    (p) => p.runtime.agent === agent.type && (!member?.profileId || member.profileId === p.id)
  );
  const profile = profiles.find(
    (p) =>
      p.enabled &&
      (!p.runtime.provider || p.runtime.provider === agent.provider) &&
      (!p.runtime.model || p.runtime.model === agent.model)
  );
  const skills = new Set([...(member?.capabilities ?? []), ...(profile?.capabilities ?? [])]);
  const types = member?.defaultTaskTypes?.length
    ? member.defaultTaskTypes
    : profile?.defaultTaskTypes;
  const signal = context?.signals.find((s) => s.agent === agent.type);
  const policy = profile?.policy?.budget ?? agent.budget;
  const limits = policy?.enabled === false ? [] : Object.entries(policy?.limits ?? {});
  const runtime = route?.runtimeCandidates?.find(
    (c) => c.agent === agent.type && (!c.model || c.model === agent.model)
  );
  const reviewer = roster?.routingRules.some(
    (rule) =>
      rule.enabled &&
      rule.memberId === member?.id &&
      rule.reviewerMemberIds?.some((id) =>
        roster.members.some((m) => m.id === id && m.agent === agent.type)
      )
  );
  const budget = task.attempt?.agent === agent.type ? task.attempt.budget : undefined;
  function constraint() {
    if (!executableChoice(agent)) return 'Disabled or configuration only';
    if (agent.supportProfile?.supportTier === 'degraded' || runtime?.available === false)
      return 'Provider needs attention';
    if (all.length && !member)
      return scoped.length ? 'Project profile disabled' : 'Outside project scope';
    if (!profile && (member?.profileId || profiles.length))
      return 'Profile disabled or incompatible';
    if (
      reviewer ||
      member?.reviewerMemberIds?.some((id) =>
        roster?.members.some((m) => m.id === id && m.agent === agent.type)
      )
    )
      return 'Choose an independent reviewer';
    if (signal?.registry === 'offline') return 'Offline';
    if (
      limits.some(([, value]) => value === 0) ||
      (budget?.enabled && ['pause', 'cancel', 'require-approval'].includes(budget.decision))
    )
      return 'Review the budget before continuing';
  }
  const blocked = constraint();
  const busy = signal?.registry === 'busy' || !!signal?.working;
  const declared = types?.includes(task.type) || skills.has(task.type);
  const match = !!(declared || signal?.demonstrated);
  const reason =
    blocked ||
    (busy
      ? 'Already working on another task'
      : signal?.demonstrated
        ? 'Verified work of this type in this project'
        : declared
          ? 'Profile lists this kind of work'
          : types?.length
            ? 'This task is outside the listed skills'
            : 'No matching skill or verified history yet');
  return {
    blocked,
    reason,
    suggest: !!context && !blocked && !busy && match && route?.agent === agent.type,
    signal,
    skills: [...skills],
    tools: profile?.tools?.allowed,
    limits,
  };
}
