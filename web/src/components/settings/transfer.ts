import { z } from 'zod';
import { DEFAULT_FEATURE_SETTINGS, type FeatureSettings } from '@veritas-kanban/shared';

// Only typed display and editing choices may cross installations. No strings
// supplied by users, saved searches, URLs, execution policy or retention rules.
const shape = z.strictObject({
  board: z.strictObject({
    showDashboard: z.boolean(),
    showArchiveSuggestions: z.boolean(),
    cardDensity: z.enum(['normal', 'compact']),
    showPriorityIndicators: z.boolean(),
    showProjectBadges: z.boolean(),
    showSprintBadges: z.boolean(),
    enableDragAndDrop: z.boolean(),
    showDoneMetrics: z.boolean(),
  }),
  tasks: z.strictObject({
    defaultPriority: z.enum(['none', 'low', 'medium', 'high', 'critical']),
    autoSaveDelayMs: z.number().int().min(200).max(5000),
  }),
  markdown: z.strictObject({ enableMarkdown: z.boolean(), enableCodeHighlighting: z.boolean() }),
});
const documentSchema = z.strictObject({
  format: z.literal('veritas-preferences'),
  version: z.literal(1),
  settings: shape,
});
export type Preferences = z.infer<typeof shape>;
export function preferences(settings: FeatureSettings) {
  const result: Record<string, unknown> = {};
  for (const section of Object.keys(shape.shape) as (keyof Preferences)[]) {
    const values = { ...DEFAULT_FEATURE_SETTINGS[section], ...settings[section] };
    result[section] = Object.fromEntries(
      Object.keys(shape.shape[section].shape).map((key) => [key, Reflect.get(values, key)])
    );
  }
  return shape.parse(result);
}
export function encodePreferences(value: Preferences) {
  return JSON.stringify(
    documentSchema.parse({ format: 'veritas-preferences', version: 1, settings: value }),
    null,
    2
  );
}
export function decodePreferences(text: string) {
  if (text.length > 32768) throw Error();
  return documentSchema.parse(JSON.parse(text)).settings;
}
export function comparePreferences(before: Preferences, after: Preferences) {
  const patch: Record<string, Record<string, unknown>> = {};
  const rows = [];
  for (const section of Object.keys(after) as (keyof Preferences)[]) {
    for (const [field, value] of Object.entries(after[section])) {
      const old = Reflect.get(before[section], field);
      if (value === old) continue;
      (patch[section] ??= {})[field] = value;
      rows.push({
        label: section + ' · ' + field.replace(/([A-Z])/g, ' $1').toLowerCase(),
        before: String(old),
        after: String(value),
      });
    }
  }
  return { patch, rows };
}
