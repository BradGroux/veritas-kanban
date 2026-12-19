import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskDueDate } from '@/components/task/TaskDueDate';

describe('local task dates', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2028, 1, 29, 23, 59, 59));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });
  it('updates open tasks together at local midnight and stops after unmount', () => {
    const { unmount } = render(
      <>
        <TaskDueDate date="2028-02-29" status="blocked" />
        <TaskDueDate date="2028-03-01" status="todo" />
      </>
    );
    expect(screen.getAllByText('Today')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByText(/Overdue/).getAttribute('datetime')).toBe('2028-02-29');
    expect(screen.getByText('Today').getAttribute('datetime')).toBe('2028-03-01');
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['done', 'cancelled'])(
    'retains dates without warnings for %s until reopened',
    (status) => {
      const { rerender, container } = render(<TaskDueDate date="2028-02-28" status={status} />);
      expect(screen.queryByText(/Overdue/)).toBeNull();
      expect(container.querySelector('time')?.dateTime).toBe('2028-02-28');
      rerender(<TaskDueDate date="2028-02-28" status="in-progress" />);
      expect(screen.getByText(/Overdue/)).toBeDefined();
    }
  );
  it('discards malformed legacy values', () => {
    const { container } = render(<TaskDueDate date="2027-02-29" status="todo" />);
    expect(container.querySelector('time')).toBeNull();
  });
});
