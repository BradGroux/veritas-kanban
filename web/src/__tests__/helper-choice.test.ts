import { expect, it } from 'vitest';
import {
  executableChoice,
  type AppConfig,
  type AgentConfig,
  type Task,
} from '@veritas-kanban/shared';
import { helperChoice } from '@/lib/helper-choice';
const agent: AgentConfig = {
  type: 'codex',
  name: 'Local',
  enabled: true,
  args: [],
  command: 'codex',
};
const task = { type: 'code', project: 'Cedar' } as Task;
const config: AppConfig = { agents: [agent], repos: [], defaultAgent: 'codex' };
const route = { agent: 'codex', reason: 'default' };
const context = { signals: [{ agent: 'codex', working: 0, demonstrated: 2 }] };
it('keeps saved configurations and a manual fallback when nothing qualifies', () => {
  const entries = [
    'amp',
    'gemini',
    'ollama-local',
    'ollama-cloud',
    'lm-studio-local',
    'codex-cloud',
  ].map((type) => ({ ...agent, type }));
  expect(entries.filter(executableChoice)).toEqual([]);
  expect(entries.every((e) => e.enabled)).toBe(true);
  expect(helperChoice(task, agent, config, { signals: [] }, route).suggest).toBe(false);
  expect(helperChoice(task, agent, config, context, route).suggest).toBe(true);
  expect(
    helperChoice(task, agent, config, { signals: [{ ...context.signals[0], working: 1 }] }, route)
      .suggest
  ).toBe(false);
  expect(
    helperChoice(task, { ...agent, budget: { limits: { costUsd: 0 } } }, config, context, route)
      .blocked
  ).toMatch(/budget/);
});
it('checks project scope, declared skills, reviewer independence and suspended profiles', () => {
  const c: AppConfig = {
    ...config,
    teamRoster: {
      id: 'r',
      schemaVersion: 'team-roster/v1',
      workspaceId: 'local',
      name: 'Team',
      enabled: true,
      members: [
        {
          id: 'a',
          displayName: 'A',
          role: 'writer',
          agent: 'codex',
          status: 'enabled',
          capabilities: ['docs'],
          projects: ['Cedar'],
        },
      ],
      routingRules: [],
    },
  };
  const member = c.teamRoster!.members[0];
  const choice = () => helperChoice(task, agent, c, { signals: [] }, route);
  expect(choice().suggest).toBe(false);
  member.capabilities.push('code');
  expect(choice().suggest).toBe(true);
  member.projects = ['Oak'];
  expect(choice().blocked).toMatch(/scope/);
  member.projects = ['Cedar'];
  member.reviewerMemberIds = ['a'];
  expect(choice().blocked).toMatch(/independent/);
  member.status = 'disabled';
  expect(choice().blocked).toMatch(/disabled/);
});
