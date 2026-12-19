import { clientAllowsLocalAgentControls } from '@/lib/client-policy';
import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { Button, Checkbox, Select, Stack, Text } from '@mantine/core';
import {
  type TransitionHooksConfig,
  type TransitionRule,
  DEFAULT_FEATURE_SETTINGS,
  normalizeBoardColumns,
} from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { apiFetch } from '@/lib/api/helpers';
import { useFeatureSettings } from '@/hooks/useFeatureSettings';
const url = '/api/settings/transition-hooks';
async function load() {
  const response = await apiFetch<TransitionHooksConfig | { data: TransitionHooksConfig }>(url, {
    cache: 'no-store',
  });
  return 'data' in response ? response.data : response;
}
const types = [
  ['require-verification-complete', 'Task checklist'],
  ['require-verified-output', 'Verified output from a managed run'],
  ['require-human-approval', 'Assigned human approval'],
] as const;
const levels = [
  { value: 'off', label: 'Off' },
  { value: 'advisory', label: 'Suggest' },
  { value: 'required', label: 'Require' },
];
export function MoveRules() {
  const { hasPermission, authContext } = useIdentity();
  const [open, setOpen] = useState(false);
  const { settings } = useFeatureSettings();
  const columns = normalizeBoardColumns(
    settings.board?.columns ?? DEFAULT_FEATURE_SETTINGS.board.columns
  );
  const [target, setTarget] = useState('done');
  const allowed = hasPermission('admin:manage');
  const config = useQuery({
    queryKey: ['settings', 'transition-hooks'],
    queryFn: load,
    enabled: allowed && open,
    retry: false,
  });
  if (!allowed) return null;
  return (
    <details
      id="move-checks"
      className="rounded-md border border-border p-3"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer text-sm font-medium">Checks before moving</summary>
      {open && (
        <Stack gap="sm" mt="sm">
          <Text size="sm">
            Applies to everyone on this server. Moving from any column into the destination checks
            the current task. Other rules still apply.
          </Text>
          <Select
            label="Destination column"
            data={columns.map((c) => ({ value: c.id, label: c.title }))}
            value={target}
            allowDeselect={false}
            onChange={(v) => v && setTarget(v)}
          />
          {config.isError ? (
            <Text role="alert">Unable to read transition settings.</Text>
          ) : config.data ? (
            <fieldset disabled={!clientAllowsLocalAgentControls(authContext)} className="space-y-3">
              {!clientAllowsLocalAgentControls(authContext) && (
                <Text>Use an authorized local session to change move rules.</Text>
              )}
              <RuleForm
                key={target + config.dataUpdatedAt}
                initial={config.data}
                target={target}
                refresh={() => void config.refetch()}
              />
            </fieldset>
          ) : (
            <Text>Loading checks…</Text>
          )}
        </Stack>
      )}
    </details>
  );
}
function RuleForm({
  initial,
  target,
  refresh,
}: {
  initial: TransitionHooksConfig;
  target: string;
  refresh: () => void;
}) {
  const id = 'vk-move-checks-' + target;
  const current = initial.rules.find((r) => r.id === id);
  const [waivable, setWaivable] = useState(
    !!current?.gates.find((g) => g.type === 'require-verification-complete')?.waivable
  );
  const [enabled, setEnabled] = useState(initial.enabled);
  const [selected, setSelected] = useState(() =>
    types.map(([type]) => {
      const gate = current?.gates.find((g) => g.type === type);
      return !current?.enabled || !gate?.enabled ? 'off' : gate.advisory ? 'advisory' : 'required';
    })
  );
  const save = useMutation({
    mutationFn: async () => {
      const latest = await load();
      if (JSON.stringify(latest) !== JSON.stringify(initial)) throw Error();
      const rule: TransitionRule = {
        id,
        name: 'Checks before ' + target,
        enabled: true,
        from: '*',
        to: target,
        actions: [],
        gates: types.flatMap(([type, name], i) =>
          selected[i] === 'off'
            ? []
            : [
                {
                  id: id + '-' + type,
                  name,
                  type,
                  enabled: true,
                  waivable:
                    type === 'require-verification-complete' &&
                    selected[i] === 'required' &&
                    waivable,
                  advisory: selected[i] === 'advisory',
                },
              ]
        ),
      };
      const rules = latest.rules.filter((r) => r.id !== id);
      if (rule.gates.length) rules.push(rule);
      await apiFetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...latest, enabled, rules }),
      });
    },
    onSuccess: refresh,
  });
  if (
    current &&
    (current.actions.length ||
      current.from !== '*' ||
      current.to !== target ||
      current.projects ||
      current.taskTypes ||
      current.gates.some(
        (g) => !types.some(([t]) => t === g.type) || g.projects || g.taskTypes || g.errorMessage
      ))
  )
    return <Text>This rule is customized. Edit it through the transition API.</Text>;
  return (
    <>
      {types.map(([type, label], index) => (
        <Select
          key={type}
          label={label}
          data={levels}
          allowDeselect={false}
          value={selected[index]}
          onChange={(value) => {
            if (value === 'required' || value === 'advisory' || value === 'off')
              setSelected((old) => old.map((v, i) => (i === index ? value : v)));
          }}
        />
      ))}
      {selected[0] === 'required' && (
        <Checkbox
          checked={waivable}
          onChange={(e) => setWaivable(e.currentTarget.checked)}
          label="Allow an assigned reviewer to make a temporary checklist exception"
          description="Proof and approval stay required when configured."
        />
      )}
      <Text size="xs" c="dimmed">
        A checked box records what someone reported. Verified output requires evidence from the
        current run. Approval requires a separate decision by the assigned reviewer. Changes can
        reopen checks.
      </Text>
      {!initial.enabled && (
        <Checkbox
          label="Enable transition hooks for this server, including existing rules and actions"
          description={initial.rules
            .filter((r) => r.enabled)
            .map((r) => r.name)
            .join(', ')}
          checked={enabled}
          onChange={(e) => setEnabled(e.currentTarget.checked)}
        />
      )}
      <Button
        loading={save.isPending}
        disabled={!enabled || (!initial.enabled && selected.every((v) => v === 'off'))}
        onClick={() => save.mutate()}
      >
        Save move checks
      </Button>
      {save.isError && (
        <Text role="alert">Unable to save. Reload settings and check for changes.</Text>
      )}
    </>
  );
}
