import { describe, expect, it } from 'vitest';
import type { AgentConfig } from '@veritas-kanban/shared';
import {
  buildNodecodeCodexArgs,
  NODECODE_BASE_URL,
  NODECODE_CODEX_VERSION,
} from '../utils/nodecode-codex.js';
import { buildSafeCodexEnv } from '../utils/codex-env.js';
import { normalizeHarnessSupportProfile } from '../services/harness-support-profile-registry.js';
import { evaluateHarnessSupportStatus } from '../services/harness-support-service.js';

const agent: AgentConfig = {
  type: 'nodecode-codex',
  name: 'Nodecode',
  provider: 'codex-cli',
  command: 'codex',
  args: ['exec'],
  enabled: true,
  model: 'nodecode-cyber-v1',
};

describe('Nodecode Codex launch boundary', () => {
  it('binds fixed Responses routing and an environment reference without changing sandbox or tools', () => {
    const args = buildNodecodeCodexArgs(agent);
    expect(args).toContain(
      'model_providers.veritas_nodecode.base_url=' + JSON.stringify(NODECODE_BASE_URL)
    );
    expect(args).toContain('model_providers.veritas_nodecode.env_key="NODECODE_API_KEY"');
    expect(args).toContain('model_providers.veritas_nodecode.wire_api="responses"');
    expect(args).toContain('model_providers.veritas_nodecode.stream_max_retries=0');
    expect(args).not.toContain('--sandbox');
    expect(args.some((value) => /approval|mcp|permission/.test(value))).toBe(false);
  });

  it.each([
    { provider: 'codex-sdk' },
    { model: undefined },
    { model: 'auto' },
    { model: 'AUTO' },
    { model: 'nodecode-cyber-v1,other' },
    { model: 'nodecode-cyber-v1/extra' },
    { model: 'nodecode-cyber-v1"\nbase_url="https://other.test' },
    { args: ['exec', '-c', 'model_provider="other"'] },
    { args: ['exec', '--api-key', 'synthetic-raw-value'] },
  ] as Partial<AgentConfig>[])(
    'rejects incompatible or caller-overridden routing: %j',
    (override) => {
      expect(() => buildNodecodeCodexArgs({ ...agent, ...override })).toThrow();
    }
  );

  it('passes only NODECODE_API_KEY and excludes ambient OpenAI and OrcaRouter credentials', () => {
    const source = {
      NODECODE_API_KEY: 'synthetic-nodecode',
      ORCAROUTER_API_KEY: 'synthetic-orca',
      OPENAI_API_KEY: 'synthetic-openai',
      CODEX_API_KEY: 'synthetic-codex',
      OPENAI_BASE_URL: 'https://other.test',
      GITHUB_TOKEN: 'synthetic-github',
      PATH: '/usr/bin',
    };
    const selected = buildSafeCodexEnv(
      source,
      ['NODECODE_API_KEY', 'ORCAROUTER_API_KEY', 'GITHUB_TOKEN'],
      agent
    );
    expect(selected).toEqual({
      NODECODE_API_KEY: 'synthetic-nodecode',
      PATH: '/usr/bin',
      VK_API_URL: 'http://localhost:3001',
    });
    const ordinary = buildSafeCodexEnv(source, ['NODECODE_API_KEY']);
    expect(ordinary).not.toHaveProperty('NODECODE_API_KEY');
    expect(ordinary.OPENAI_API_KEY).toBe('synthetic-openai');
  });

  it('changes the support digest for model changes and rejects runtime version drift', () => {
    const profile = normalizeHarnessSupportProfile(agent);
    expect(profile.launch.args).toContain('nodecode-cyber-v1');
    expect(profile.compatibility.configurationDigest).not.toBe(
      normalizeHarnessSupportProfile({ ...agent, model: 'nodecode-decide-v1' }).compatibility
        .configurationDigest
    );
    const health = {
      type: agent.type,
      name: agent.name,
      enabled: true,
      configured: true,
      command: 'codex',
      executableFound: true,
      authenticated: true,
      healthy: true,
      checkedAt: '2026-12-10T09:00:00.000Z',
    };
    expect(
      evaluateHarnessSupportStatus(agent, { ...health, providerVersion: 'codex-cli 0.163.0' })
    ).toMatchObject({ failureClass: 'incompatible-build' });
    expect(
      evaluateHarnessSupportStatus(agent, { ...health, providerVersion: NODECODE_CODEX_VERSION })
        .failureClass
    ).not.toBe('incompatible-build');
  });
});
