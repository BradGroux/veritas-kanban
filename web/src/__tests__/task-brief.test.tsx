import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, screen, fireEvent } from '@testing-library/react';
import { renderWithProviders, createMockTask } from './test-utils';
import { TaskBrief } from '@/components/task/TaskBrief';

const state = vi.hoisted(() => ({ allowed: true, loading: false }));
vi.mock('@/hooks/useIdentity', () => ({
  useIdentity: () => ({ hasPermission: () => state.allowed }),
}));
vi.mock('@/hooks/useTaskPeople', () => ({
  useTaskPeople: () => ({ workspace: null, people: new Map(), loading: false }),
  belongsHere: () => false,
}));
vi.mock('@/hooks/useWorkProducts', () => ({
  useTaskWorkProducts: () => ({
    isLoading: state.loading,
    data: [
      { workspaceId: 'local', taskId: 't', title: 'Launch report', version: 2, status: 'active' },
      { workspaceId: 'other', taskId: 't', title: 'Foreign', version: 1, status: 'active' },
      {
        workspaceId: 'local',
        taskId: 't',
        title: 'Sensitive',
        redacted: true,
        status: 'active',
        version: 1,
      },
    ],
  }),
}));
afterEach(() => {
  cleanup();
  state.allowed = true;
  state.loading = false;
  vi.unstubAllGlobals();
});
const task = createMockTask({
  id: 't',
  status: 'blocked',
  title: 'Launch',
  deliverables: [
    {
      id: 'd',
      title: 'Private report',
      type: 'document',
      created: '2026-01-02',
      status: 'accepted',
      redaction: { level: 'strict' },
    },
  ],
  dueDate: '2026-12-24',
  blockedReason: { category: 'other', note: 'Approval needed' },
  verificationSteps: [{ id: '1', description: 'Send update', checked: false }],
});
const value = () => (screen.getByLabelText('Handoff brief') as HTMLTextAreaElement).value;
it('updates the brief and only copies after review, with a manual fallback', async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  const view = renderWithProviders(<TaskBrief task={task} />);
  expect(value()).toContain('Approval needed');
  expect(value()).toContain('Send update');
  expect(value()).toContain('Unassigned');
  expect(value()).toContain('2026-12-24');
  expect(value()).toContain('Launch report · v2');
  expect(value()).not.toMatch(/Foreign|Sensitive|Private report/);
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Copy brief'));
  await screen.findByText(/Clipboard unavailable/);
  view.rerender(<TaskBrief task={{ ...task, status: 'in-progress', dueDate: null }} />);
  expect(value()).not.toMatch(/Approval needed|2026-12-24/);
  expect(value()).toContain('Send update');
  view.rerender(<TaskBrief task={{ ...task, status: 'done' }} />);
  expect(value()).not.toMatch(/Approval needed|Send update|Remaining checks/);
  fireEvent.click(screen.getByText('Copy brief'));
  await screen.findByText('Brief copied.');
  expect(writeText).toHaveBeenLastCalledWith(value());
});
it('drops the previous task while preparing a brief and when access ends', () => {
  state.loading = true;
  const view = renderWithProviders(<TaskBrief task={task} />);
  expect(screen.queryByText('Copy brief')).toBeNull();
  state.loading = false;
  const other = createMockTask({ id: 'new', title: 'Next task' });
  view.rerender(<TaskBrief task={other} />);
  expect(value()).toContain('Next task');
  expect(value()).not.toMatch(/Launch|Approval needed/);
  state.allowed = false;
  view.rerender(<TaskBrief task={other} />);
  expect(screen.queryByLabelText('Handoff brief')).toBeNull();
});
