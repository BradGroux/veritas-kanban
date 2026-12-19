import type {
  AppConfig,
  FeatureSettings,
  HookConfig,
  HooksSettings,
  NotificationSettings,
  SquadWebhookSettings,
} from '@veritas-kanban/shared';
const HOOK_KEYS = ['onCreated', 'onStarted', 'onBlocked', 'onCompleted', 'onArchived'] as const;

function hasConfiguredValue(value?: string): boolean {
  return Boolean(value?.trim());
}

function sanitizeNotificationSettings(
  settings: NotificationSettings,
  includeSensitiveUrls: boolean
): NotificationSettings {
  const sanitized: NotificationSettings = { ...settings };
  const webhookUrlConfigured = hasConfiguredValue(sanitized.webhookUrl);
  sanitized.webhookUrlConfigured = webhookUrlConfigured;
  sanitized.webhookUrlRedacted = webhookUrlConfigured && !includeSensitiveUrls;
  if (sanitized.webhookUrlRedacted) {
    delete sanitized.webhookUrl;
  }
  return sanitized;
}

function sanitizeHookConfig(
  hook: HookConfig | undefined,
  includeSensitiveUrls: boolean
): HookConfig | undefined {
  if (!hook) return hook;
  const sanitized: HookConfig = { ...hook };
  const webhookConfigured = hasConfiguredValue(sanitized.webhook);
  sanitized.webhookConfigured = webhookConfigured;
  sanitized.webhookRedacted = webhookConfigured && !includeSensitiveUrls;
  if (sanitized.webhookRedacted) {
    delete sanitized.webhook;
  }
  return sanitized;
}

function sanitizeHooksSettings(
  settings: HooksSettings,
  includeSensitiveUrls: boolean
): HooksSettings {
  const sanitized: HooksSettings = { ...settings };
  for (const key of HOOK_KEYS) {
    sanitized[key] = sanitizeHookConfig(settings?.[key], includeSensitiveUrls);
  }
  return sanitized;
}

function sanitizeSquadWebhookSettings(
  settings: SquadWebhookSettings,
  includeSensitiveUrls: boolean
): SquadWebhookSettings {
  const sanitized: SquadWebhookSettings = { ...settings };

  const urlConfigured = hasConfiguredValue(sanitized.url);
  sanitized.urlConfigured = urlConfigured;
  sanitized.urlRedacted = urlConfigured && !includeSensitiveUrls;
  if (sanitized.urlRedacted) {
    delete sanitized.url;
  }

  const openclawGatewayUrlConfigured = hasConfiguredValue(sanitized.openclawGatewayUrl);
  sanitized.openclawGatewayUrlConfigured = openclawGatewayUrlConfigured;
  sanitized.openclawGatewayUrlRedacted = openclawGatewayUrlConfigured && !includeSensitiveUrls;
  if (sanitized.openclawGatewayUrlRedacted) {
    delete sanitized.openclawGatewayUrl;
  }

  sanitized.secretConfigured = hasConfiguredValue(sanitized.secret);
  sanitized.secretRedacted = sanitized.secretConfigured;
  if ('secret' in sanitized) {
    delete sanitized.secret;
  }

  sanitized.openclawGatewayTokenConfigured = hasConfiguredValue(sanitized.openclawGatewayToken);
  sanitized.openclawGatewayTokenRedacted = sanitized.openclawGatewayTokenConfigured;
  if ('openclawGatewayToken' in sanitized) {
    delete sanitized.openclawGatewayToken;
  }

  return sanitized;
}

export function sanitizeFeatureSettings(
  settings: FeatureSettings,
  includeSensitiveUrls = false
): FeatureSettings {
  const sanitized: FeatureSettings = {
    ...settings,
    notifications: sanitizeNotificationSettings(settings.notifications, includeSensitiveUrls),
    hooks: sanitizeHooksSettings(settings.hooks, includeSensitiveUrls),
    squadWebhook: settings.squadWebhook
      ? sanitizeSquadWebhookSettings(settings.squadWebhook, includeSensitiveUrls)
      : settings.squadWebhook,
  };

  return sanitized;
}

export function configResponse(config: AppConfig): AppConfig {
  const result = { ...config };
  if (config.features) result.features = sanitizeFeatureSettings(config.features);
  if (config.coolify?.services) {
    result.coolify = {
      services: Object.fromEntries(
        Object.entries(config.coolify.services).map(([name, service]) => {
          const { apiKey: _key, ...visible } = service ?? {};
          return [name, visible];
        })
      ),
    };
  }
  return result;
}
