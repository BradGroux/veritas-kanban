import { useState } from 'react';
import { Button, Group, Paper, Stack, Text, TextInput, CopyButton } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Task } from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { clientAllowsLocalAgentControls } from '@/lib/client-policy';
import { tasksApi } from '@/lib/api/tasks';

export function CommitEvidencePanel({
  task,
  readOnly,
  pending,
}: {
  task: Task;
  readOnly: boolean;
  pending: boolean;
}) {
  const [value, setValue] = useState('');
  const { authContext, hasPermission } = useIdentity();
  const client = useQueryClient();
  const canEdit =
    !readOnly &&
    hasPermission('task:write') &&
    (authContext?.isLocalhost || authContext?.authMethod === 'session') &&
    clientAllowsLocalAgentControls(authContext);
  const repo = task.git?.repo;
  const update = useMutation({
    mutationFn: (input: Parameters<typeof tasksApi.changeCommit>[1]) =>
      tasksApi.changeCommit(task, input),
    onSuccess: async () => {
      setValue('');
      await client.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
  const entries = task.commitEvidence ?? [];
  if (!entries.length && (!canEdit || !repo)) return null;
  return (
    <Paper withBorder p="sm" mt="md">
      <Stack gap="xs">
        <Text fw={600}>Commit evidence</Text>
        {entries.map((entry, index) => (
          <Group key={index} gap="xs">
            <code>{entry.id.slice(0, 10)}</code>
            <Text size="sm">{entry.committedAt}</Text>
            {entry.unlinked ? (
              <Text size="sm" c="dimmed">
                Unlinked by {entry.unlinked.actor} · {entry.unlinked.at}
              </Text>
            ) : (
              <>
                <CopyButton value={entry.id}>
                  {({ copied, copy }) => (
                    <Button size="xs" variant="subtle" onClick={copy}>
                      {copied ? 'Copied' : 'Copy full ID'}
                    </Button>
                  )}
                </CopyButton>
                {entry.githubRepo && /^[\w-]+\/[\w-][\w.-]*$/.test(entry.githubRepo) && (
                  <Button
                    component="a"
                    variant="subtle"
                    size="xs"
                    target="_blank"
                    rel="noopener noreferrer"
                    href={'https://github.com/' + entry.githubRepo + '/commit/' + entry.id}
                  >
                    View on GitHub ↗
                  </Button>
                )}
                {canEdit && (
                  <Button
                    size="xs"
                    variant="subtle"
                    disabled={pending || update.isPending}
                    onClick={() => update.mutate({ action: 'unlink', id: entry.id })}
                  >
                    Unlink
                  </Button>
                )}
              </>
            )}
          </Group>
        ))}
        {canEdit && repo && (
          <Group align="end">
            <TextInput
              label="Commit ID"
              placeholder="Short or full ID"
              value={value}
              onChange={(e) => setValue(e.currentTarget.value)}
            />
            <Button
              disabled={pending || update.isPending || !/^[a-f0-9]{4,64}$/i.test(value.trim())}
              onClick={() => update.mutate({ action: 'link', id: value.trim(), repo })}
            >
              Link commit
            </Button>
          </Group>
        )}
        {pending && canEdit && (
          <Text size="sm">Save your changes before editing commit evidence.</Text>
        )}
        {update.isError && (
          <Text role="alert" size="sm" c="red">
            {update.error.message}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
