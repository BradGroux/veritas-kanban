import { TaskTemplatePicker, starters } from '../task/create/TaskTemplatePicker';
import { useState } from 'react';
import { Button, Stack, Group, TextInput, Textarea, NativeSelect, Text } from '@mantine/core';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  starterPlaybooks,
  type PlaybookDraft,
  type PlaybookRecord,
  type Task,
} from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { useTaskTypes } from '@/hooks/useTaskTypes';
import { useTemplates } from '@/hooks/useTemplates';

import { clientAllowsLocalAgentControls } from '@/lib/client-policy';
import { workflowsApi } from '@/lib/api/workflows';
import { apiFetch } from '@/lib/api/helpers';
import { useView } from '@/contexts/ViewContext';

const examples: PlaybookDraft[] = [
  {
    name: 'Publish a newsletter',
    steps: [
      { name: 'Draft the issue', proof: 'Confirm the audience and subject line' },
      { name: 'Send a test', proof: 'Check the links on a phone' },
      { name: 'Publish and record the link' },
    ],
    review: 'Ask a reader to check the test copy.',
  },
  {
    name: 'Fix a bug',
    steps: [
      { name: 'Reproduce the problem', proof: 'Record the failing example' },
      { name: 'Make the change' },
      { name: 'Repeat the test', proof: 'Confirm the same example passes' },
    ],
    review: 'Ask a teammate to review the change.',
  },
];
type Source = {
  draft: PlaybookDraft;
  id?: string;
  record?: PlaybookRecord;
  edit?: boolean;
  execute?: boolean;
};
function Templates({ choose }: { choose: (s: Source) => void }) {
  const { data } = useTemplates();
  const templates = (data ?? []).filter((t) => !t.blueprint?.length);
  return (
    <TaskTemplatePicker
      templates={templates}
      value={null}
      onChange={(id) => {
        const starter = starters.find((x) => x.id === id);
        if (starter) {
          choose({
            draft: { name: starter.title, steps: starter.checks.map((name) => ({ name })) },
          });
          return;
        }
        const t = templates.find((t) => t.id === id);
        if (!t) return;
        const steps = [...(t.subtaskTemplates ?? [])]
          .sort((a, b) => a.order - b.order)
          .map((s) => ({
            name: s.title,
            proof: s.acceptanceCriteria?.join('\n') || undefined,
          }));
        choose({ draft: { name: t.name, steps: steps.length ? steps : [{ name: t.name }] } });
      }}
    />
  );
}

export function PlaybookEditor() {
  const { hasPermission, authContext, activeWorkspaceId } = useIdentity();
  const [source, setSource] = useState<Source>();
  const list = useQuery({
    queryKey: ['manual-books', activeWorkspaceId, authContext?.userId],
    queryFn: workflowsApi.list,
    gcTime: 0,
    retry: false,
  });
  const load = useMutation({
    mutationFn: async (id: string) => {
      const [book, access] = await Promise.all([workflowsApi.get(id), workflowsApi.access(id)]);
      if (!book.playbook || book.playbook.retiredAt) throw Error();
      return {
        id,
        draft: book.playbook.draft,
        record: book.playbook,
        edit: access.canEdit,
        execute: access.canExecute,
      };
    },
    onSuccess: setSource,
  });
  if (source)
    return (
      <Editor
        key={source.id ?? 'draft'}
        source={source}
        close={() => {
          setSource(undefined);
          void list.refetch();
        }}
        choose={setSource}
      />
    );
  return (
    <section className="workspace-sheet">
      <Stack gap="var(--page-gap, 16px)">
        <div className="panel-heading">
          <h2 className="font-semibold">Reusable checklists</h2>
          <Text size="sm" c="dimmed">
            Preview the steps or adapt a copy. Nothing runs when you open a playbook.
          </Text>
        </div>
        <Group>
          {examples.map((draft) => (
            <Button variant="light" key={draft.name} onClick={() => setSource({ draft })}>
              {draft.name}
            </Button>
          ))}
        </Group>
        <details>
          <summary className="cursor-pointer">More examples</summary>
          <Group mt="xs">
            {Object.values(starterPlaybooks).map((draft) => (
              <Button variant="light" key={draft.name} onClick={() => setSource({ draft })}>
                {draft.name}
              </Button>
            ))}
          </Group>
        </details>
        {hasPermission('settings:read') && hasPermission('workflow:write') && (
          <details>
            <summary className="cursor-pointer">Start from a saved task template</summary>
            <Text size="xs">
              Copies step names and checks only. Review placeholders before saving.
            </Text>
            <Templates choose={setSource} />
          </details>
        )}
        {!list.error &&
          list.data
            ?.filter((b) => b.manualPlaybook)
            .map((b) => (
              <button
                className="flex justify-between rounded border p-3 text-left"
                key={b.id}
                disabled={load.isPending}
                onClick={() => load.mutate(b.id)}
              >
                <strong>{b.name}</strong>
                <span>{b.version ? 'v' + b.version : 'Draft'}</span>
              </button>
            ))}
        {(list.error || load.isError) && (
          <Text role="alert">Playbook unavailable. Check access or retirement.</Text>
        )}
      </Stack>
    </section>
  );
}

function Editor({
  source,
  close,
  choose,
}: {
  source: Source;
  close: () => void;
  choose: (s: Source) => void;
}) {
  const { hasPermission } = useIdentity();
  const [draft, setDraft] = useState(source.draft);
  const [version, setVersion] = useState(source.record?.versions.at(-1)?.version ?? 0);
  const [summary, setSummary] = useState('');
  const [editing, setEditing] = useState(!version);
  const canEdit = hasPermission('workflow:write') && (!source.id || source.edit);
  const published = source.record?.versions.find((v) => v.version === version)?.instructions;
  const shown = editing ? draft : (published ?? draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(source.draft);
  const save = useMutation({
    mutationFn: async (action: 'save' | 'publish' | 'copy') => {
      if (!source.id || !source.record || action === 'copy') {
        const created = await workflowsApi.createPlaybook(
          action === 'copy' ? { ...shown, name: shown.name.slice(0, 193) + ' (copy)' } : draft
        );
        return {
          id: created.id,
          record: created.playbook,
          edit: true,
          execute: hasPermission('workflow:execute'),
        };
      }
      const expectedRevision = source.record.revision;
      const record = await workflowsApi.revisePlaybook(
        source.id,
        action === 'save'
          ? { action, draft, expectedRevision }
          : { action, summary, expectedRevision }
      );
      return { ...source, record };
    },
    onSuccess: (s, action) => {
      setSummary('');
      setDraft(s.record.draft);
      setVersion(s.record.versions.at(-1)?.version ?? 0);
      setEditing(action !== 'publish');
      choose({ ...s, draft: s.record.draft });
    },
  });
  function update(i: number, change: Partial<PlaybookDraft['steps'][number]>) {
    setDraft({
      ...draft,
      steps: draft.steps.map((step, n) => (n === i ? { ...step, ...change } : step)),
    });
  }
  function move(i: number, delta: number) {
    const steps = [...draft.steps];
    const [step] = steps.splice(i, 1);
    steps.splice(i + delta, 0, step);
    setDraft({ ...draft, steps });
  }
  return (
    <section className="workspace-sheet">
      <Stack gap="sm">
        <Group justify="space-between">
          <h2 className="font-semibold">
            {source.id
              ? editing
                ? 'Saved playbook · draft'
                : 'Version ' + version
              : 'New playbook'}
          </h2>
          <Button variant="subtle" disabled={save.isPending} onClick={close}>
            {dirty ? 'Discard edits' : 'Back to playbooks'}
          </Button>
        </Group>
        <fieldset disabled={save.isPending} className="space-y-3">
          {editing && canEdit ? (
            <>
              <TextInput
                label="Playbook name"
                value={draft.name}
                maxLength={200}
                onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })}
              />
              {draft.steps.map((step, i) => (
                <div key={i} className="rounded border p-3">
                  <TextInput
                    label={'Step ' + (i + 1)}
                    value={step.name}
                    maxLength={200}
                    onChange={(e) => update(i, { name: e.currentTarget.value })}
                  />
                  <Textarea
                    label={'Check ' + (i + 1) + ' (optional)'}
                    value={step.proof ?? ''}
                    maxLength={2000}
                    onChange={(e) => update(i, { proof: e.currentTarget.value || undefined })}
                  />
                  <TextInput
                    label={'Responsibility ' + (i + 1) + ' (optional)'}
                    value={step.responsibility ?? ''}
                    onChange={(e) =>
                      update(i, { responsibility: e.currentTarget.value || undefined })
                    }
                  />
                  <Group gap="xs" mt="xs">
                    {[-1, 1].map((delta) => (
                      <Button
                        key={delta}
                        size="xs"
                        variant="subtle"
                        disabled={!draft.steps[i + delta]}
                        onClick={() => move(i, delta)}
                      >
                        {delta === -1 ? 'Move up' : 'Move down'}
                      </Button>
                    ))}
                    <Button
                      size="xs"
                      variant="subtle"
                      disabled={draft.steps.length === 1}
                      onClick={() =>
                        setDraft({ ...draft, steps: draft.steps.filter((_, n) => n !== i) })
                      }
                    >
                      Remove
                    </Button>
                  </Group>
                </div>
              ))}
              <Button
                variant="light"
                disabled={draft.steps.length >= 50}
                onClick={() => setDraft({ ...draft, steps: [...draft.steps, { name: '' }] })}
              >
                Add step
              </Button>
              <Textarea
                label="Review instructions (optional)"
                value={draft.review ?? ''}
                onChange={(e) => setDraft({ ...draft, review: e.currentTarget.value || undefined })}
              />
              <details>
                <summary className="cursor-pointer">Advanced policy notes</summary>
                {(
                  [
                    'owner',
                    'applicability',
                    'startConditions',
                    'escalation',
                    'exceptions',
                    'reviewDate',
                  ] as const
                ).map((key, i) => (
                  <TextInput
                    key={key}
                    label={
                      [
                        'Owner',
                        'When to use',
                        'Before starting',
                        'Escalation',
                        'Exceptions',
                        'Review date',
                      ][i]
                    }
                    type={key === 'reviewDate' ? 'date' : 'text'}
                    value={draft[key] ?? ''}
                    onChange={(e) =>
                      setDraft({ ...draft, [key]: e.currentTarget.value || undefined })
                    }
                  />
                ))}
              </details>
            </>
          ) : null}
          <details open={!editing || !canEdit}>
            <summary className="cursor-pointer">Preview checklist</summary>
            <h3 className="font-semibold mt-2">{shown.name}</h3>
            <ol className="list-decimal pl-6">
              {shown.steps.map((s, i) => (
                <li key={i} className="break-words">
                  {s.name} {s.responsibility && '· ' + s.responsibility}
                  <p className="text-sm text-muted-foreground">{s.proof}</p>
                </li>
              ))}
            </ol>
            {shown.review && <p>Review · {shown.review}</p>}
          </details>
          <Group>
            {editing && canEdit && (
              <Button
                disabled={
                  !draft.name.trim() ||
                  draft.steps.some((s) => !s.name.trim()) ||
                  (!!source.id && !dirty)
                }
                onClick={() => save.mutate('save')}
              >
                {source.id ? 'Save changes' : 'Save private draft'}
              </Button>
            )}
            {source.id && hasPermission('workflow:write') && (
              <Button variant="light" onClick={() => save.mutate('copy')}>
                Duplicate privately
              </Button>
            )}
            {!editing && canEdit && (
              <Button variant="light" onClick={() => setEditing(true)}>
                Edit draft
              </Button>
            )}
            {editing && published && !dirty && (
              <Button variant="light" onClick={() => setEditing(false)}>
                View versions
              </Button>
            )}
          </Group>
          {editing && source.id && canEdit && !dirty && (
            <>
              <Text size="sm">
                Publishing freezes this version for reuse. Access stays unchanged.
              </Text>
              <TextInput
                label="Version note"
                value={summary}
                onChange={(e) => setSummary(e.currentTarget.value)}
              />
              <Button disabled={!summary.trim()} onClick={() => save.mutate('publish')}>
                Publish version
              </Button>
            </>
          )}
        </fieldset>
        {save.isError && (
          <Text role="alert">Could not save. Check the fields or reopen the latest version.</Text>
        )}
        {!editing && source.id && published && (
          <>
            <NativeSelect
              label="Use version"
              value={version}
              onChange={(e) => setVersion(Number(e.currentTarget.value))}
              data={source.record!.versions.map((v) => ({
                label: 'v' + v.version + ' · ' + v.summary,
                value: String(v.version),
              }))}
            />
            <ExportVersion
              draft={published}
              key={'export' + version}
              id={source.id}
              version={version}
            />
            {source.execute && hasPermission('workflow:execute') && hasPermission('task:write') && (
              <UseVersion key={version} draft={published} id={source.id} version={version} />
            )}
          </>
        )}
      </Stack>
    </section>
  );
}

function ExportVersion({
  id,
  version,
  draft,
}: {
  id: string;
  version: number;
  draft: PlaybookDraft;
}) {
  const copy = useMutation({
    mutationFn: async () => {
      const data = await apiFetch<{ draft: PlaybookDraft }>(
        '/api/workflows/playbooks/' + encodeURIComponent(id) + '/export?version=' + version,
        { cache: 'no-store' }
      );
      if (JSON.stringify(data.draft) !== JSON.stringify(draft)) throw Error('Version changed');
      await navigator.clipboard.writeText(JSON.stringify({ draft }, null, 2));
    },
  });
  return (
    <details>
      <summary className="cursor-pointer">Share a copy</summary>
      <Text size="sm">
        Includes all instructions and policy notes. Review them before sharing. This does not grant
        access.
      </Text>
      <pre className="my-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-xs">
        {JSON.stringify({ draft }, null, 2)}
      </pre>
      <Button variant="light" loading={copy.isPending} onClick={() => copy.mutate()}>
        Copy version
      </Button>
      {copy.isSuccess && <p>Copied to clipboard.</p>}
      {copy.isError && <p role="alert">Could not copy this version.</p>}
    </details>
  );
}

function UseVersion({ id, version, draft }: { id: string; version: number; draft: PlaybookDraft }) {
  const { authContext, hasPermission } = useIdentity();
  const canAssign = hasPermission('agent:write') && clientAllowsLocalAgentControls(authContext);
  const { data: helpers, error } = useQuery({
    queryKey: ['playbook-helpers', authContext?.userId, authContext?.deviceSessionId],
    enabled: canAssign,
    gcTime: 0,
    retry: false,
    queryFn: () =>
      apiFetch<{ type: string; name: string }[]>('/api/workflows/playbooks/helpers', {
        cache: 'no-store',
      }),
  });
  const agents = canAssign && !error ? (helpers ?? []) : [];
  const [step, setStep] = useState('');
  const [agent, setAgent] = useState('');
  const { data: types = [] } = useTaskTypes();
  const [kind, setKind] = useState('');
  const taskType = step
    ? 'code'
    : kind || types.find((t) => t.id === 'content')?.id || types[0]?.id;
  const [title, setTitle] = useState(draft.name);
  const [confirm, setConfirm] = useState(false);
  const { navigateToTask } = useView();
  const cache = useQueryClient();
  const create = useMutation({
    mutationFn: () =>
      apiFetch<Task>('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          playbookChecklist: {
            taskType,
            id,
            version,
            assignment: step ? { index: Number(step), agent } : undefined,
          },
        }),
      }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['tasks'] });
      setConfirm(false);
    },
  });
  return (
    <Stack gap="sm">
      <h3 className="font-semibold">Create work from v{version}</h3>
      {!confirm ? (
        <>
          <TextInput
            label="New task title"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.currentTarget.value)}
          />
          {!step && types.length > 0 && (
            <NativeSelect
              label="Task type"
              data={types.map((t) => ({ value: t.id, label: t.label }))}
              value={taskType}
              onChange={(e) => setKind(e.currentTarget.value)}
            />
          )}
          {(agents.length > 0 || !!step) && (
            <NativeSelect
              label="Work to create"
              value={step}
              onChange={(e) => {
                setStep(e.currentTarget.value);
                setAgent('');
              }}
              data={[
                { label: 'Manual checklist', value: '' },
                ...draft.steps.map((s, i) => ({
                  value: String(i),
                  label: 'Assign step ' + (i + 1) + ' · ' + s.name,
                })),
              ]}
            />
          )}
          {step && (
            <NativeSelect
              label="AI helper"
              value={agent}
              onChange={(e) => setAgent(e.currentTarget.value)}
              data={[
                { value: '', label: 'Choose a helper' },
                ...agents.map((a) => ({ label: a.name, value: a.type })),
              ]}
            />
          )}
          <Button
            disabled={!title.trim() || (!!step && !agents.some((a) => a.type === agent))}
            onClick={() => {
              create.reset();
              setConfirm(true);
            }}
          >
            Preview new task
          </Button>
          {create.data && (
            <Button variant="light" onClick={() => navigateToTask(create.data.id)}>
              Open {create.data.title}
            </Button>
          )}
        </>
      ) : (
        <>
          <p>
            One board task · {title} ·{' '}
            {step
              ? 'Step ' + (Number(step) + 1) + ' for ' + agent
              : draft.steps.length + ' manual steps'}
          </p>
          <Text size="sm">
            {types.find((t) => t.id === taskType)?.label || taskType || 'Board default'} ·{' '}
            {draft.name} · v{version}
          </Text>
          <ol className="list-decimal pl-5">
            {(step ? [draft.steps[Number(step)]] : draft.steps).map((s, i) => (
              <li key={i}>
                {s.name} {s.responsibility && '· ' + s.responsibility}
                <p>{s.proof}</p>
              </li>
            ))}
          </ol>
          {draft.review && <p>Review · {draft.review}</p>}
          <Text size="sm">
            The selected steps, checks and review instructions will be visible to board readers. No
            helper starts. Normal task notifications and configured webhooks apply.
          </Text>
          <Group>
            <Button
              loading={create.isPending}
              disabled={!!step && !agents.some((a) => a.type === agent)}
              onClick={() => create.mutate()}
            >
              Create task
            </Button>
            <Button variant="light" disabled={create.isPending} onClick={() => setConfirm(false)}>
              Cancel
            </Button>
          </Group>
          {create.isError && (
            <Text role="alert">Check access and the board before trying again.</Text>
          )}
        </>
      )}
    </Stack>
  );
}
