/**
 * Environment Variable Validation
 *
 * Validates all environment variables at startup using Zod.
 * Fails fast with clear, actionable error messages if required
 * variables are missing or invalid.
 *
 * Usage:
 *   import { env, validateEnv } from './config/env.js';
 *
 *   // Call validateEnv() at startup (index.ts)
 *   // Then use `env` anywhere for typed access
 */
import { z } from 'zod';
import { createLogger } from '../lib/logger.js';

const log = createLogger('env');

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

/**
 * Coerces a string to a positive integer, or returns undefined if blank.
 * Used for PORT-like variables that arrive as strings from the environment.
 */
const portSchema = z
  .string()
  .optional()
  .transform((val) => (val ? parseInt(val, 10) : undefined))
  .pipe(z.number().int().min(1).max(65535).optional());

const positiveIntString = z
  .string()
  .optional()
  .transform((val) => (val ? parseInt(val, 10) : undefined))
  .pipe(z.number().int().positive().optional());

const booleanString = z
  .string()
  .optional()
  .transform((val) => {
    if (val === undefined || val === '') return undefined;
    return val === 'true';
  });

const knownDefaults = new Set([
  'dev-admin-key',
  'demo-admin-key-2026',
  'your-secret-admin-key-here',
  'changeme',
  'admin',
  'password',
  'secret',
  'demo-admin-key-for-product-hunt-2026',
  'vk_agent123',
  'vk_dashboard456',
]);

const environmentFields = z.object({
  // ── Server ──────────────────────────────────────────────────────────
  /** HTTP port the server listens on */
  PORT: portSchema.default(3001),

  /** Optional HTTP host/bind address */
  HOST: z.string().optional(),

  /** Node environment: development | production | test */
  NODE_ENV: z.enum(['development', 'production', 'test']).optional().default('development'),

  // ── Security ────────────────────────────────────────────────────────
  /** Admin API key — required. The server will not start without it. */
  VERITAS_ADMIN_KEY: z.string().min(1, 'VERITAS_ADMIN_KEY must not be empty'),

  /** JWT secret for auth tokens. Auto-generated if omitted, but
   *  setting it explicitly is recommended for production. */
  VERITAS_JWT_SECRET: z.string().optional(),

  VERITAS_REMOTE_MODE: z
    .string()
    .optional()
    .transform((value) => value?.trim().toLowerCase() === 'true'),
  /** Enable/disable the auth middleware (default: true) */
  VERITAS_AUTH_ENABLED: booleanString.default(true),
  VERITAS_BROWSER_PASSWORD_ENABLED: z.enum(['false', '0', 'true']).optional(),
  VERITAS_BROWSER_WORKSPACE_ID: z.string().optional(),
  VERITAS_PUBLIC_ORIGIN: z.string().optional(),
  VERITAS_BROWSER_IDLE_SECONDS: z.coerce.number().int().positive().max(2592000).default(86400),
  VERITAS_BROWSER_ABSOLUTE_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .max(2592000)
    .default(1209600),
  TRUST_PROXY: z.string().optional(),
  DATA_DIR: z.string().optional(),
  /** Allow localhost requests to bypass authentication */
  VERITAS_AUTH_LOCALHOST_BYPASS: booleanString.default(false),

  /** Role assigned to localhost-bypass connections */
  VERITAS_AUTH_LOCALHOST_ROLE: z
    .enum(['admin', 'agent', 'read-only'])
    .optional()
    .default('read-only'),

  /** Comma-separated additional API keys (format: name:key:role,name:key:role) */
  VERITAS_API_KEYS: z.string().optional().default(''),

  /** Enable the optional Sign in with ChatGPT identity provider. */
  VERITAS_OPENAI_OIDC_ENABLED: booleanString.default(false),

  /** OpenAI-issued OAuth client ID for identity sign-in. */
  VERITAS_OPENAI_OIDC_CLIENT_ID: z.string().min(1).optional(),

  /** Optional secret for a confidential OAuth client. Never expose this to the web app. */
  VERITAS_OPENAI_OIDC_CLIENT_SECRET: z.string().min(1).optional(),

  /** Exact callback URI registered for this deployment. */
  VERITAS_OPENAI_OIDC_REDIRECT_URI: z.string().url().optional(),

  // ── Data ────────────────────────────────────────────────────────────
  /** Root directory for data storage */
  VERITAS_DATA_DIR: z.string().optional(),

  /** Storage backend: file remains the default until the v5 migration completes */
  VERITAS_STORAGE: z.enum(['file', 'sqlite']).optional().default('file'),

  /** SQLite database file path when VERITAS_STORAGE=sqlite */
  VERITAS_SQLITE_PATH: z.string().optional(),

  /** Explicit topology required before single-host compatibility or override mode */
  VERITAS_SQLITE_TOPOLOGY: z.enum(['single-host', 'clustered']).optional(),

  /** Stable operator-provided host identity used by SQLite ownership policy */
  VERITAS_SQLITE_HOST_ID: z.string().min(8).optional(),

  // ── CORS ────────────────────────────────────────────────────────────
  /** Comma-separated list of allowed CORS origins */
  CORS_ORIGINS: z.string().optional(),

  // ── Logging ─────────────────────────────────────────────────────────
  /** Pino log level */
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .optional()
    .default('info'),

  // ── CSP ─────────────────────────────────────────────────────────────
  /** Use Content-Security-Policy-Report-Only instead of enforcing */
  CSP_REPORT_ONLY: booleanString.default(false),

  /** URL to receive CSP violation reports */
  CSP_REPORT_URI: z.string().url().optional(),

  // ── Rate Limiting ───────────────────────────────────────────────────
  /** Max requests per rate-limit window */
  RATE_LIMIT_MAX: positiveIntString.default(300),

  // ── Telemetry ───────────────────────────────────────────────────────
  /** Days to retain raw telemetry events */
  TELEMETRY_RETENTION_DAYS: positiveIntString,

  /** Days after which telemetry is compressed */
  TELEMETRY_COMPRESS_DAYS: positiveIntString,

  /** Allow unauthenticated Prometheus scraping in production */
  PROMETHEUS_METRICS_PUBLIC: booleanString.default(false),

  /** Dedicated bearer token for Prometheus scraping */
  PROMETHEUS_METRICS_TOKEN: z.string().optional(),

  // ── External Services ───────────────────────────────────────────────
  /** Clawdbot gateway URL */
  CLAWDBOT_GATEWAY: z.string().url().optional().default('http://127.0.0.1:18789'),
});
export const envSchema = environmentFields.superRefine((env, ctx) => {
  if (
    env.VERITAS_BROWSER_PASSWORD_ENABLED === 'true' &&
    (env.NODE_ENV !== 'production' ||
      !env.VERITAS_REMOTE_MODE ||
      !env.VERITAS_AUTH_ENABLED ||
      env.VERITAS_AUTH_LOCALHOST_BYPASS ||
      env.VERITAS_OPENAI_OIDC_ENABLED ||
      env.VERITAS_STORAGE !== 'sqlite' ||
      env.VERITAS_SQLITE_PATH ||
      env.VERITAS_DATA_DIR ||
      !env.VERITAS_SQLITE_HOST_ID?.trim() ||
      env.VERITAS_SQLITE_TOPOLOGY !== 'single-host' ||
      !env.DATA_DIR ||
      !env.HOST ||
      !env.TRUST_PROXY ||
      !env.VERITAS_PUBLIC_ORIGIN ||
      env.VERITAS_BROWSER_WORKSPACE_ID !== 'local' ||
      env.VERITAS_BROWSER_IDLE_SECONDS > env.VERITAS_BROWSER_ABSOLUTE_SECONDS ||
      !env.VERITAS_JWT_SECRET ||
      env.VERITAS_JWT_SECRET.trim().length < 32 ||
      env.VERITAS_ADMIN_KEY.trim().length < 32 ||
      env.VERITAS_ADMIN_KEY.trim() === env.VERITAS_JWT_SECRET.trim() ||
      env.VERITAS_API_KEYS.split(',')
        .filter(Boolean)
        .some(
          (entry) =>
            (entry.split(':')[1]?.trim().length ?? 0) < 32 ||
            entry.split(':')[1]?.trim() === env.VERITAS_JWT_SECRET?.trim()
        ))
  )
    ctx.addIssue({
      code: 'custom',
      path: ['VERITAS_BROWSER_PASSWORD_ENABLED'],
      message:
        'Shared sign-in requires a dedicated production SQLite team store, authenticated HTTPS proxy and independent credentials.',
    });
  if (env.NODE_ENV !== 'production' && !env.VERITAS_REMOTE_MODE) return;
  const used = new Set([env.VERITAS_ADMIN_KEY.trim()]);
  const invalid = (value: string) => !value.trim() || knownDefaults.has(value.trim().toLowerCase());
  if (invalid(env.VERITAS_ADMIN_KEY))
    ctx.addIssue({
      code: 'custom',
      path: ['VERITAS_ADMIN_KEY'],
      message: 'Generate a private installation key.',
    });
  const names = new Set<string>(['admin']);
  for (const item of env.VERITAS_API_KEYS.split(',').filter(Boolean)) {
    const [name, key, role, ...extra] = item.split(':').map((value) => value.trim());
    if (
      !name ||
      names.has(name) ||
      !key ||
      invalid(key) ||
      used.has(key) ||
      extra.length ||
      !['read-only', 'agent', 'admin'].includes(role)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['VERITAS_API_KEYS'],
        message: 'Use unique service names, private keys and valid roles.',
      });
      break;
    }
    names.add(name);
    used.add(key);
  }
});

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The validated and typed environment object */
export type Env = z.infer<typeof envSchema>;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Module-level cache — populated by validateEnv() */
let _env: Env | null = null;

/**
 * Validate `process.env` against the schema.
 *
 * On success:
 *   - Logs the names of configured env vars (not values) at info level
 *   - Returns the typed env object
 *
 * On failure:
 *   - Logs ALL issues in a single error message
 *   - Calls `process.exit(1)`
 */
export function validateEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => {
        const path = issue.path.join('.');
        return `  • ${path}: ${issue.message}`;
      })
      .join('\n');

    log.fatal(
      `\n╔══════════════════════════════════════════════════════════╗\n` +
        `║  ENVIRONMENT VALIDATION FAILED                          ║\n` +
        `╠══════════════════════════════════════════════════════════╣\n` +
        `║  The following environment variables are missing or     ║\n` +
        `║  invalid. Fix them and restart the server.              ║\n` +
        `╚══════════════════════════════════════════════════════════╝\n\n` +
        `${issues}\n`
    );

    process.exit(1);
  }

  _env = result.data;

  // Log which env vars are configured (names only, never values)
  const configuredVars = Object.keys(envSchema.shape)
    .filter((key) => process.env[key] !== undefined && process.env[key] !== '')
    .sort();

  log.info(
    { configured: configuredVars },
    `Environment validated — ${configuredVars.length} vars configured`
  );

  return _env;
}

/**
 * Access the validated environment. Throws if validateEnv() hasn't been called.
 */
export function getEnv(): Env {
  if (!_env) {
    throw new Error(
      'Environment not validated yet. Call validateEnv() at startup before accessing env.'
    );
  }
  return _env;
}

/**
 * Convenience accessor — same as getEnv() but shorter.
 * Use: `import { env } from './config/env.js'`
 */
export const env = new Proxy({} as Env, {
  get(_target, prop: string) {
    return getEnv()[prop as keyof Env];
  },
});
