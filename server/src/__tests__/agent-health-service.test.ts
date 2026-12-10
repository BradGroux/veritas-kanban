import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfig } from '@veritas-kanban/shared';
import {
  AgentHealthService,
  type AgentHealthCommandRunner,
} from '../services/agent-health-service.js';

const baseAgent: AgentConfig = {
  type: 'fixture-agent',
  name: 'Fixture Agent',
  command: process.execPath,
  args: [],
  enabled: true,
  provider: 'custom',
};

const originalHermesApiKey = process.env.HERMES_API_KEY;
const originalAnthropicApiKey = process.env.ANTHROPIC_API_KEY;
const originalAnthropicAuthToken = process.env.ANTHROPIC_AUTH_TOKEN;

afterEach(() => {
  vi.restoreAllMocks();
  restoreEnv('HERMES_API_KEY', originalHermesApiKey);
  restoreEnv('ANTHROPIC_API_KEY', originalAnthropicApiKey);
  restoreEnv('ANTHROPIC_AUTH_TOKEN', originalAnthropicAuthToken);
});

describe('AgentHealthService provider version evidence', () => {
  it('requires NODECODE_API_KEY without treating OpenAI login as Nodecode authentication', async () => {
    const original = process.env.NODECODE_API_KEY;
    const runCommand = vi
      .fn<AgentHealthCommandRunner>()
      .mockResolvedValue({ stdout: 'codex-cli 0.162.1\n', stderr: '' });
    const nodecodeAgent: AgentConfig = {
      ...baseAgent,
      type: 'nodecode-codex',
      provider: 'codex-cli',
    };
    try {
      delete process.env.NODECODE_API_KEY;
      expect(await new AgentHealthService(runCommand).checkAgent(nodecodeAgent)).toMatchObject({
        authenticated: false,
        healthy: false,
      });
      process.env.NODECODE_API_KEY = 'synthetic-nodecode-value';
      const status = await new AgentHealthService(runCommand).checkAgent(nodecodeAgent);
      expect(status.authenticated).toBe(true);
      expect(JSON.stringify(status)).not.toContain('synthetic-nodecode-value');
      expect(runCommand.mock.calls.some(([, args]) => args.includes('login'))).toBe(false);
    } finally {
      restoreEnv('NODECODE_API_KEY', original);
    }
  });

  it('requires the gateway environment key without treating OpenAI login as gateway authentication', async () => {
    const original = process.env.ORCAROUTER_API_KEY;
    const runCommand = vi
      .fn<AgentHealthCommandRunner>()
      .mockResolvedValue({ stdout: 'codex-cli 0.155.1\n', stderr: '' });
    const gateway: AgentConfig = { ...baseAgent, type: 'orcarouter-codex', provider: 'codex-cli' };
    try {
      delete process.env.ORCAROUTER_API_KEY;
      expect(await new AgentHealthService(runCommand).checkAgent(gateway)).toMatchObject({
        authenticated: false,
        healthy: false,
      });
      process.env.ORCAROUTER_API_KEY = 'synthetic-gateway-value';
      const status = await new AgentHealthService(runCommand).checkAgent(gateway);
      expect(status.authenticated).toBe(true);
      expect(JSON.stringify(status)).not.toContain('synthetic-gateway-value');
      expect(runCommand.mock.calls.some(([, args]) => args.includes('login'))).toBe(false);
    } finally {
      restoreEnv('ORCAROUTER_API_KEY', original);
    }
  });

  it('captures version evidence with a bounded no-shell probe', async () => {
    const runCommand = vi.fn<AgentHealthCommandRunner>().mockResolvedValue({
      stdout: 'fixture-provider 1.2.3\n',
      stderr: '',
    });

    const result = await new AgentHealthService(runCommand).checkAgent(baseAgent);

    expect(result).toMatchObject({
      healthy: true,
      authenticated: null,
      providerVersion: 'fixture-provider 1.2.3',
      providerVersionSource: `${process.platform === 'win32' ? 'node.exe' : 'node'} --version`,
    });
    expect(runCommand).toHaveBeenCalledOnce();
    expect(runCommand).toHaveBeenCalledWith(process.execPath, ['--version'], {
      timeout: 5_000,
      maxBuffer: 8 * 1024,
      shell: false,
    });
  });

  it('keeps version probe failures advisory for providers without version-based auth', async () => {
    const runCommand = vi
      .fn<AgentHealthCommandRunner>()
      .mockRejectedValue(new Error('version command failed'));

    const result = await new AgentHealthService(runCommand).checkAgent(baseAgent);

    expect(result.healthy).toBe(true);
    expect(result.authenticated).toBeNull();
    expect(result.providerVersion).toBeUndefined();
    expect(result.providerVersionSource).toBeUndefined();
    expect(result.reason).toBeUndefined();
  });

  it('caps recorded version evidence at 8 KiB even when a runner exceeds its contract', async () => {
    const runCommand = vi.fn<AgentHealthCommandRunner>().mockResolvedValue({
      stdout: 'v'.repeat(9 * 1024),
      stderr: '',
    });

    const result = await new AgentHealthService(runCommand).checkAgent(baseAgent);

    expect(Buffer.byteLength(result.providerVersion ?? '', 'utf8')).toBe(8 * 1024);
  });

  it('reuses the version evidence for Hermes authentication instead of probing twice', async () => {
    process.env.HERMES_API_KEY = 'test-only';
    delete process.env.ANTHROPIC_API_KEY;
    const runCommand = vi.fn<AgentHealthCommandRunner>().mockResolvedValue({
      stdout: 'Hermes Agent 2026.7.7.2\n',
      stderr: '',
    });
    const hermesAgent: AgentConfig = {
      ...baseAgent,
      type: 'hermes',
      name: 'Hermes',
      provider: 'hermes-cli',
    };

    const result = await new AgentHealthService(runCommand).checkAgent(hermesAgent);

    expect(result).toMatchObject({
      healthy: true,
      authenticated: true,
      providerVersion: 'Hermes Agent 2026.7.7.2',
    });
    expect(runCommand).toHaveBeenCalledOnce();
  });

  it('probes Claude Code auth and agent discovery without trusting OAuth for bare mode', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-only';
    const runCommand = vi
      .fn<AgentHealthCommandRunner>()
      .mockResolvedValueOnce({
        stdout: '2.1.218 (Claude Code)\n',
        stderr: '',
      })
      .mockResolvedValueOnce({
        stdout: '{"loggedIn":true,"authMethod":"api_key"}\n',
        stderr: '',
      })
      .mockResolvedValueOnce({
        stdout: '[{"name":"reviewer"},{"name":"builder"}]\n',
        stderr: '',
      });
    const claudeAgent: AgentConfig = {
      ...baseAgent,
      type: 'claude-code',
      name: 'Claude Code',
      command: process.execPath,
      provider: 'claude-code',
    };

    const result = await new AgentHealthService(runCommand).checkAgent(claudeAgent);

    expect(result).toMatchObject({
      healthy: true,
      authenticated: true,
      providerVersion: '2.1.218 (Claude Code)',
      diagnostics: expect.arrayContaining([
        'Claude Code authentication status is ready.',
        'Explicit bare-mode authentication is configured.',
        'Claude Code agent discovery returned 2 definition(s).',
      ]),
    });
    expect(runCommand).toHaveBeenNthCalledWith(2, process.execPath, ['auth', 'status'], {
      timeout: 5_000,
      maxBuffer: 8 * 1024,
      shell: false,
    });
    expect(runCommand).toHaveBeenNthCalledWith(3, process.execPath, ['agents', '--json'], {
      timeout: 5_000,
      maxBuffer: 8 * 1024,
      shell: false,
    });
  });

  it('fails Claude Code readiness when bare-mode authentication is absent', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    const runCommand = vi
      .fn<AgentHealthCommandRunner>()
      .mockResolvedValueOnce({
        stdout: '2.1.218 (Claude Code)\n',
        stderr: '',
      })
      .mockResolvedValueOnce({
        stdout: '{"loggedIn":true,"authMethod":"oauth"}\n',
        stderr: '',
      })
      .mockResolvedValueOnce({
        stdout: '[]\n',
        stderr: '',
      });
    const result = await new AgentHealthService(runCommand).checkAgent({
      ...baseAgent,
      type: 'claude-code',
      name: 'Claude Code',
      command: process.execPath,
      provider: 'claude-code',
    });

    expect(result).toMatchObject({
      healthy: false,
      authenticated: false,
      reason: expect.stringMatching(/bare mode requires explicit environment authentication/i),
    });
  });
});

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}
