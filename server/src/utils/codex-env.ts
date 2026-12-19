import type { AgentConfig } from '@veritas-kanban/shared';
import { isNodecodeCodexAgent, NODECODE_CREDENTIAL_ENV_KEY } from './nodecode-codex.js';
import { isOrcaRouterCodexAgent, ORCAROUTER_CREDENTIAL_ENV_KEY } from './orcarouter-codex.js';

const CODEX_ENV_ALLOWLIST = new Set([
  'CI',
  'CODEX_API_KEY',
  'CODEX_HOME',
  'FORCE_COLOR',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LOGNAME',
  'NODE_EXTRA_CA_CERTS',
  'NO_COLOR',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_ORG_ID',
  'OPENAI_ORGANIZATION',
  'OPENAI_PROJECT',
  'PATH',
  'SHELL',
  'SSL_CERT_FILE',
  'TEMP',
  'TERM',
  'TMP',
  'TMPDIR',
  'USER',
  'VK_API_URL',
]);

const CODEX_AUTH_ENV_KEYS = new Set(['CODEX_API_KEY', 'OPENAI_API_KEY']);
const SECRET_ENV_KEY_PATTERN =
  /(?:SECRET|TOKEN|PASSWORD|PASS|CREDENTIAL|COOKIE|SESSION|WEBHOOK|DATABASE|DB_URL|PRIVATE|SERVICE_ROLE|ADMIN_KEY|API_KEYS?|GITHUB|GH_|SUPABASE|STRIPE|AWS_|AZURE_|GCP_|GOOGLE_)/i;

export function isSensitiveCodexEnvKey(key: string): boolean {
  if (CODEX_AUTH_ENV_KEYS.has(key)) return false;
  return SECRET_ENV_KEY_PATTERN.test(key);
}

export function buildSafeCodexEnv(
  source: NodeJS.ProcessEnv = process.env,
  passthroughKeys?: Iterable<string>,
  agent?: AgentConfig
): Record<string, string> {
  const env: Record<string, string> = {};
  const allowlist = new Set(CODEX_ENV_ALLOWLIST);
  if (passthroughKeys) {
    for (const key of passthroughKeys) allowlist.add(key.toUpperCase());
  }
  const orcaRouter = isOrcaRouterCodexAgent(agent);
  const nodecode = isNodecodeCodexAgent(agent);
  if (orcaRouter || nodecode) {
    allowlist.add(orcaRouter ? ORCAROUTER_CREDENTIAL_ENV_KEY : NODECODE_CREDENTIAL_ENV_KEY);
    for (const key of [
      'CODEX_API_KEY',
      'OPENAI_API_KEY',
      'OPENAI_BASE_URL',
      'OPENAI_ORG_ID',
      'OPENAI_ORGANIZATION',
      'OPENAI_PROJECT',
    ]) {
      allowlist.delete(key);
    }
  }

  for (const key of allowlist) {
    const value = source[key];
    if (
      typeof value === 'string' &&
      (!isSensitiveCodexEnvKey(key) ||
        (orcaRouter && key === ORCAROUTER_CREDENTIAL_ENV_KEY) ||
        (nodecode && key === NODECODE_CREDENTIAL_ENV_KEY))
    ) {
      env[key] = value;
    }
  }

  env.VK_API_URL = source.VK_API_URL || 'http://localhost:3001';
  return env;
}
