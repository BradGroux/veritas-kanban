import { PlaybookEditor } from './PlaybookEditor';
import { Button, Stack, Text, Group } from '@mantine/core';
import { PrimaryPageShell } from '@/components/layout/PrimaryPageShell';
import { useView } from '@/contexts/ViewContext';
import { useKeyboard } from '@/hooks/useKeyboard';
import { useIdentity } from '@/hooks/useIdentity';
import type { ViewComponentProps } from '@/lib/views';

export default function PlaybooksPage({ onBack }: ViewComponentProps) {
  const { setView } = useView();
  const { openCreateDialog } = useKeyboard();
  const { hasPermission, activeWorkspaceId, authContext } = useIdentity();
  return (
    <PrimaryPageShell title="Playbooks" onBack={onBack}>
      <Stack gap="lg" className="max-w-3xl">
        <section className="rounded-lg border border-border bg-card p-5">
          <h2 className="font-semibold">Start a task</h2>
          <Text size="sm" c="dimmed" mt="xs">
            Start with a title or reuse a template. You can change the checks before you create the
            task.
          </Text>
          <Group mt="md">
            {hasPermission('task:write') && (
              <Button onClick={() => openCreateDialog()}>Blank task</Button>
            )}
            <Button variant="light" onClick={() => setView('templates')}>
              Task templates
            </Button>
          </Group>
        </section>
        {hasPermission('workflow:read') && (
          <PlaybookEditor
            key={JSON.stringify([
              activeWorkspaceId,
              authContext?.userId,
              authContext?.deviceSessionId,
            ])}
          />
        )}
        {hasPermission('workflow:read') && (
          <details className="rounded-lg border border-border bg-card p-5">
            <summary className="cursor-pointer font-semibold">Automation</summary>
            <Text size="sm" c="dimmed" my="sm">
              Explore guides, edit workflows or review previous runs. Opening a workflow does not
              start it.
            </Text>
            <Button variant="light" onClick={() => setView('workflows')}>
              Open workflows
            </Button>
          </details>
        )}
      </Stack>
    </PrimaryPageShell>
  );
}
