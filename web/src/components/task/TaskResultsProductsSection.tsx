import { useState } from 'react';
import { TaskBrief } from './TaskBrief';
import { UiAction } from '@/components/ui/UiVocabulary';
import { Divider, Stack, Text, Group } from '@mantine/core';
import type { Task } from '@veritas-kanban/shared';
import { DeliverablesSection } from './DeliverablesSection';
import { WorkProductsSection } from './WorkProductsSection';

interface TaskResultsProductsSectionProps {
  task: Task;
  onOpenSources?: () => void;
  onOpenEvidence: () => void;
}

export function TaskResultsProductsSection({
  task,
  onOpenSources,
  onOpenEvidence,
}: TaskResultsProductsSectionProps) {
  const [showBrief, setShowBrief] = useState(false);
  const requested = task.deliverables ?? [];
  const accepted = requested.filter((item) => item.status === 'accepted').length;
  const decision = task.review?.decision;
  return (
    <Stack gap="lg">
      <Stack gap="xs" component="section" aria-label="Handoff">
        <Text fw={600}>Handoff</Text>
        <Text size="sm">
          {requested.length
            ? accepted + ' of ' + requested.length + ' deliverables accepted'
            : 'No deliverables requested'}
          {decision && ' · Review ' + decision.replaceAll('-', ' ')}
        </Text>
        {decision && task.review?.summary && (
          <Text size="sm" className="break-words">
            {task.review.summary}
          </Text>
        )}
        <Group gap="xs">
          <UiAction
            variant="secondary"
            aria-expanded={showBrief}
            onClick={() => setShowBrief((value) => !value)}
          >
            {showBrief ? 'Hide brief' : 'Prepare brief'}
          </UiAction>
          {onOpenSources && (
            <UiAction variant="secondary" onClick={onOpenSources}>
              Source files ({task.attachments?.length ?? 0})
            </UiAction>
          )}
          <UiAction variant="secondary" onClick={onOpenEvidence}>
            View evidence
          </UiAction>
        </Group>
        {showBrief && <TaskBrief key={task.id} task={task} />}
        {onOpenSources && (
          <Text size="xs" c="dimmed">
            Source files provide context. Adding a file leaves deliverable acceptance unchanged.
          </Text>
        )}
      </Stack>
      <Divider />
      <DeliverablesSection task={task} />
      <Divider label="Delivered versions" labelPosition="left" />
      <WorkProductsSection taskId={task.id} />
    </Stack>
  );
}
