import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { MovePolicy } from '@/components/task/MovePolicy';
vi.mock('@/hooks/useIdentity', () => ({ useIdentity: () => ({ hasPermission: () => false }) }));
afterEach(cleanup);
// Mirrors the workspace session cases exercised by task-service-sqlite.test.ts.
it.each(['agent', 'reviewer', 'member', 'admin'])(
  'shows the server decision for %s without granting controls',
  (role) => {
    const assigned = role === 'reviewer';
    render(
      <MovePolicy
        from="todo"
        to="done"
        policy={{
          source: 'Workspace role',
          role,
          workspace: 'local',
          move: assigned ? 'denied' : 'allowed',
          reviewer: 'Alex',
          canReview: assigned,
        }}
      />
    );
    const summary = screen.getByRole('region').textContent;
    expect(summary).toContain(
      assigned ? 'Move denied' : 'Move permission and configured checks passed'
    );
    expect(summary).toContain(assigned ? 'You can review' : 'cannot approve');
    expect(summary).toContain('Workspace role · ' + role + ' · local');
    expect(summary).toContain('Eligible reviewer · Alex');
    expect(screen.queryByRole('button')).toBeNull();
  }
);
