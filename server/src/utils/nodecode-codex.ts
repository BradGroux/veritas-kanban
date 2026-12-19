import type { AgentConfig } from '@veritas-kanban/shared';

export const NODECODE_CODEX_AGENT_TYPE = 'nodecode-codex';
export const NODECODE_CODEX_PROFILE_ID = 'nodecode-codex-cli';
export const NODECODE_CODEX_VERSION = 'codex-cli 0.162.1';
export const NODECODE_BASE_URL = 'https://api.nodecode.ai/v1';
export const NODECODE_CREDENTIAL_ENV_KEY = 'NODECODE_API_KEY';

export function isNodecodeCodexAgent(agent: AgentConfig | undefined): boolean {
  return agent?.type === NODECODE_CODEX_AGENT_TYPE;
}

/** Build only non-secret, system-owned provider configuration for the pinned CLI. */
export function buildNodecodeCodexArgs(agent: AgentConfig): string[] {
  if (agent.provider !== 'codex-cli') {
    throw new Error('Nodecode requires the codex-cli provider.');
  }
  if (
    !agent.model ||
    agent.model.toLowerCase() === 'auto' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(agent.model)
  ) {
    throw new Error('Nodecode requires an explicit model identifier such as nodecode-cyber-v1.');
  }
  if (agent.args.length > 1 || (agent.args.length === 1 && agent.args[0] !== 'exec')) {
    throw new Error('Nodecode owns its Codex arguments; configure args as ["exec"].');
  }
  const provider = 'model_providers.veritas_nodecode';
  return [
    'exec',
    '--model',
    agent.model,
    '-c',
    'model_provider="veritas_nodecode"',
    '-c',
    `${provider}.name="Nodecode"`,
    '-c',
    `${provider}.base_url=${JSON.stringify(NODECODE_BASE_URL)}`,
    '-c',
    `${provider}.env_key=${JSON.stringify(NODECODE_CREDENTIAL_ENV_KEY)}`,
    '-c',
    `${provider}.wire_api="responses"`,
    '-c',
    `${provider}.requires_openai_auth=false`,
    '-c',
    `${provider}.supports_websockets=false`,
    '-c',
    `${provider}.stream_max_retries=0`,
  ];
}
