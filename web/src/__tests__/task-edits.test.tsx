import { cleanup, screen, waitFor, within, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TaskEdits } from '@/components/task/TaskEdits';
import { createMockTask, renderWithProviders } from './test-utils';

const mocks = vi.hoisted(() => ({ history: vi.fn(), update: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { tasks: mocks } }));
const task = createMockTask({ id: 'task-example', title: 'After', revision: 3 });
beforeEach(() => {
  mocks.history.mockResolvedValue({
    storage: 'sqlite',
    currentRevision: 3,
    nextBefore: null,
    entries: [
      {
        revision: 2,
        changedAt: '2026-01-01T00:00:00Z',
        operation: 'update',
        actor: 'user:alex',
        fields: [
          { field: 'title', before: 'Before', after: 'After' },
          { field: 'status', before: 'in-progress', after: 'done' },
          { field: 'review', redacted: true },
          { field: 'attempt', redacted: true },
        ],
      },
    ],
  });
  mocks.update.mockResolvedValue({ ...task, title: 'Before', revision: 4 });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it('previews only reversible fields and submits one confirmed change at the reviewed revision', async () => {
  renderWithProviders(<TaskEdits task={task} pending={false} readOnly={false} />);
  const review = await screen.findByRole('button', { name: 'Review title' });
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(review);
  const panel = within(screen.getByRole('region', { name: 'Review restoration' }));
  expect(panel.getByText(/user:alex/)).toBeDefined();
  expect(panel.getByText('After')).toBeDefined();
  expect(panel.getByText('Before')).toBeDefined();
  fireEvent.click(panel.getByText('Cancel'));
  expect(mocks.update).not.toHaveBeenCalled();
  fireEvent.click(review);
  fireEvent.click(screen.getByText('Confirm restore'));
  await waitFor(() =>
    expect(mocks.update).toHaveBeenCalledWith(task.id, { title: 'Before', expectedRevision: 3 }, 3)
  );
});
it('blocks a stale preview, pending edits and read-only access', async () => {
  const view = renderWithProviders(<TaskEdits task={task} pending={false} readOnly={false} />);
  fireEvent.click(await screen.findByText('Review title'));
  view.rerender(<TaskEdits task={task} pending readOnly={false} />);
  expect(
    (screen.getByText('Confirm restore').closest('button') as HTMLButtonElement).disabled
  ).toBe(true);
  view.rerender(<TaskEdits task={{ ...task, revision: 4 }} pending={false} readOnly={false} />);
  await screen.findByText(/This task changed/);
  fireEvent.click(screen.getByText('Confirm restore'));
  view.rerender(<TaskEdits task={task} pending={false} readOnly />);
  await screen.findByText(/Edited/);
  expect(screen.queryByText('Before')).toBeNull();
  expect(screen.queryByText('Review title')).toBeNull();
  expect(mocks.update).not.toHaveBeenCalled();
});
