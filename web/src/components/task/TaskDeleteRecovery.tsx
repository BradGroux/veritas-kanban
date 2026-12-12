import { Anchor, Text } from '@mantine/core';
import { useView } from '@/contexts/ViewContext';
import { VIEW_PATHS } from '@/lib/views';

const archiveHref = `${(import.meta.env.BASE_URL || '/').replace(/\/$/, '')}${VIEW_PATHS.archive}`;

export function TaskDeleteRecovery({ count = 1, pending }: { count?: number; pending: boolean }) {
  const { setView } = useView();

  return (
    <Text size="sm">
      You can restore {count === 1 ? 'this task' : 'these tasks'} from{' '}
      {pending ? (
        'Archive'
      ) : (
        <Anchor
          href={archiveHref}
          inherit
          underline="always"
          onClick={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault();
            setView('archive');
          }}
        >
          Archive
        </Anchor>
      )}{' '}
      for 30 days after deletion.
    </Text>
  );
}
