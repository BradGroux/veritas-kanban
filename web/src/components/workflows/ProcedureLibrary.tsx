import { useState } from 'react';
import { Button, Group, Paper, Stack, Text, TextInput, Title } from '@mantine/core';
import { findProcedures, starterPlaybooks, type PlaybookDraft } from '@veritas-kanban/shared';
import { workflowsApi } from '@/lib/api/workflows';

function Starter({
  draft,
  canSave,
  refresh,
}: {
  draft: PlaybookDraft;
  canSave: boolean;
  refresh: () => void;
}) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  async function save() {
    if (state === 'saving' || state === 'saved') return;
    setState('saving');
    try {
      await workflowsApi.createPlaybook(draft);
      setState('saved');
      refresh();
    } catch {
      setState('error');
    }
  }
  return (
    <Paper withBorder p="md">
      <details>
        <summary className="cursor-pointer font-semibold">{draft.name}</summary>
        <Stack gap="sm" mt="sm">
          <Text size="sm" c="dimmed">
            {draft.applicability}
          </Text>
          <ol className="list-decimal space-y-3 pl-5">
            {draft.steps.map((step) => (
              <li key={step.name}>
                <strong>{step.name}</strong> · {step.responsibility}
                <Text size="sm">{step.proof}</Text>
              </li>
            ))}
          </ol>
          {[draft.review, draft.exceptions, draft.escalation].filter(Boolean).map((note) => (
            <Text size="sm" key={note}>
              {note}
            </Text>
          ))}
          <details>
            <summary className="cursor-pointer text-sm">Developer view</summary>
            <pre className="mt-2 whitespace-pre-wrap break-words text-xs">
              {JSON.stringify({ draft }, null, 2)}
            </pre>
          </details>
          {canSave && (
            <Group>
              <Button
                size="xs"
                loading={state === 'saving'}
                disabled={state === 'saved'}
                onClick={save}
              >
                Save private draft
              </Button>
              {state === 'saved' && (
                <Text size="sm" role="status">
                  Saved in Browse. No work started.
                </Text>
              )}
              {state === 'error' && (
                <Text size="sm" role="alert">
                  Unable to save. Check your access and try again.
                </Text>
              )}
            </Group>
          )}
        </Stack>
      </details>
    </Paper>
  );
}

export function ProcedureLibrary({ canSave, refresh }: { canSave: boolean; refresh: () => void }) {
  const [search, setSearch] = useState('');
  const results = findProcedures(search);
  return (
    <Stack gap="md">
      <Title order={2} size="h4">
        Starter playbooks
      </Title>
      <Text size="sm" c="dimmed">
        Preview a real example. One person can take several roles.
      </Text>
      {Object.values(starterPlaybooks).map((draft) => (
        <Starter key={draft.name} draft={draft} canSave={canSave} refresh={refresh} />
      ))}
      <Title order={2} size="h4">
        Procedure guides
      </Title>
      <TextInput
        label="Search guides"
        placeholder="Try security, feedback or reviewer"
        value={search}
        onChange={(e) => setSearch(e.currentTarget.value)}
      />
      <Text size="sm" role="status">
        {results.length} guides · Suggested owners and review timing
      </Text>
      <ul className="divide-y divide-border">
        {results.map((g) => (
          <li
            className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
            key={g.slug}
          >
            <div>
              <a
                className="font-medium underline underline-offset-4"
                target="_blank"
                rel="noopener noreferrer"
                href={
                  'https://github.com/BradGroux/veritas-kanban/blob/main/docs/SOP-' + g.slug + '.md'
                }
              >
                {g.title} ↗
              </a>
              <Text size="xs" c="dimmed" mt={4}>
                {g.owner} · {g.cadence}
              </Text>
            </div>
            <Text size="sm">{g.starter ? starterPlaybooks[g.starter].name : 'Reference only'}</Text>
          </li>
        ))}
      </ul>
    </Stack>
  );
}
