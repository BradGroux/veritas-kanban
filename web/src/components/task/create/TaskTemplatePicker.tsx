import { Select } from '@mantine/core';
import type { TaskTemplate } from '@veritas-kanban/shared';
import { getCategoryIcon } from '@/lib/template-categories';

export const starters = [
  {
    id: 'starter:release',
    category: 'feature',
    name: 'Release review',
    title: 'Review the release',
    checks: [
      'Confirm the changes match the release notes',
      'Verify the recovery plan',
      'Record the release decision',
    ],
  },
  {
    id: 'starter:design',
    category: 'feature',
    name: 'Design review',
    title: 'Review the design',
    checks: [
      'Check the main flow on a phone',
      'Check contrast and keyboard navigation',
      'Record feedback and next steps',
    ],
  },
  {
    id: 'starter:bug',
    category: 'bug',
    name: 'Bug report',
    title: 'Investigate a bug',
    checks: [
      'Describe the steps to reproduce',
      'Compare expected and actual behavior',
      'Confirm the fix with a repeatable check',
    ],
  },
];

export function TaskTemplatePicker({
  templates,
  category = 'all',
  value,
  onChange,
  disabled,
}: {
  templates: TaskTemplate[];
  category?: string;
  value: string | null;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const matches = (item: { category?: string }) =>
    category === 'all' || (item.category ?? 'custom') === category;
  return (
    <Select
      disabled={disabled}
      aria-label="Task template"
      value={value ?? 'none'}
      onChange={(id) => onChange(id ?? 'none')}
      allowDeselect={false}
      data={[
        { value: 'none', label: 'No template' },
        ...starters.filter(matches).map((s) => ({ value: s.id, label: s.name })),
        ...templates.filter(matches).map((t) => ({
          value: t.id,
          label:
            (t.category ? getCategoryIcon(t.category) + ' ' : '') +
            t.name +
            (t.description ? ' - ' + t.description : ''),
        })),
      ]}
      placeholder="Select template..."
      checkIconPosition="right"
    />
  );
}
