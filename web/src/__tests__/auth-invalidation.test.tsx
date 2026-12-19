import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen } from '@testing-library/react';
import { getTaskConflict, recordTaskConflict } from '@/hooks/useTaskConflicts';
import { getTaskSaveWrites } from '@/lib/task-save-writes';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { AuthProvider, useAuth } from '@/hooks/useAuth';
import { handleResponse } from '@/lib/api/helpers';
import { renderWithProviders } from './test-utils';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const status = (authenticated: boolean) =>
  Response.json({ authenticated, needsSetup: false, authEnabled: true });
describe('Session invalidation', () => {
  it('clears projects, tasks, counts and drafts when another identity replaces a live team session', async () => {
    const signedIn = (userId: string) =>
      Response.json({
        authenticated: true,
        needsSetup: false,
        authEnabled: true,
        team: { workspaceId: 'local', createdAt: '2026-01-01', role: 'member', userId },
      });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(signedIn('a')).mockResolvedValueOnce(signedIn('b'))
    );
    const { queryClient } = renderWithProviders(
      <AuthProvider>
        <AuthGuard>
          <input aria-label="draft" />
        </AuthGuard>
      </AuthProvider>
    );
    const input = (await screen.findByLabelText('draft')) as HTMLInputElement;
    input.value = 'private';
    const keys = ['tasks', 'projects', 'task-counts', 'identity'];
    for (const key of keys) queryClient.setQueryData([key], ['private']);
    const writer = getTaskSaveWrites(queryClient);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(writer.isActive()).toBe(false);
    expect((screen.getByLabelText('draft') as HTMLInputElement).value).toBe('');
    for (const key of keys) expect(queryClient.getQueryData([key])).toBeUndefined();
  });
  it('shows a normal login on a fresh visit', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(status(false)));
    renderWithProviders(
      <AuthProvider>
        <AuthGuard>Private board</AuthGuard>
      </AuthProvider>
    );
    await screen.findByText('Enter your password to access Veritas Kanban.');
    expect(screen.queryByText(/Your session ended/)).toBeNull();
  });
  it('keeps the ordinary login prompt after intentional logout', async () => {
    function SignOut() {
      const { logout } = useAuth();
      return <button onClick={() => void logout()}>Sign out</button>;
    }
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(status(true))
        .mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(status(false))
    );
    renderWithProviders(
      <AuthProvider>
        <AuthGuard>
          <SignOut />
        </AuthGuard>
      </AuthProvider>
    );
    const button = await screen.findByText('Sign out');
    await act(async () => button.click());
    await screen.findByText('Enter your password to access Veritas Kanban.');
    expect(screen.queryByText(/Your session ended/)).toBeNull();
  });

  it.each([401, 403])('clears cached work on an authentication failure %i', async (code) => {
    const fetch = vi.fn().mockResolvedValueOnce(status(true)).mockResolvedValueOnce(status(false));
    vi.stubGlobal('fetch', fetch);
    const { queryClient } = renderWithProviders(
      <AuthProvider>
        <AuthGuard>Private board</AuthGuard>
      </AuthProvider>
    );
    await screen.findByText('Private board');
    queryClient.setQueryData(['tasks'], ['private']);
    const writer = getTaskSaveWrites(queryClient);
    recordTaskConflict({ taskId: 'secret', taskTitle: 'Private draft', operation: 'task update' });
    expect(getTaskConflict('secret')).not.toBeNull();
    await act(async () => {
      await expect(
        handleResponse(Response.json({ code: 'FORBIDDEN' }, { status: 403 }), '/api/tasks')
      ).rejects.toThrow();
      await expect(
        handleResponse(Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 }), '/api/auth/login')
      ).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
      await expect(
        handleResponse(Response.json({ code: 'AUTH_REQUIRED' }, { status: code }), '/api/tasks')
      ).rejects.toThrow();
    });
    expect(queryClient.getQueryData(['tasks'])).toBeUndefined();
    expect(writer.isActive()).toBe(false);
    expect(getTaskConflict('secret')).toBeNull();
    expect(screen.queryByText('Private board')).toBeNull();
    await screen.findByText('Your session ended. Sign in again to continue.');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('ignores an older successful focus check after a revoked session', async () => {
    let finish: (response: Response) => void = () => {
      throw new Error('Missing request');
    };
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(status(true))
        .mockReturnValueOnce(pending)
        .mockResolvedValueOnce(status(false))
    );
    renderWithProviders(
      <AuthProvider>
        <AuthGuard>Private board</AuthGuard>
      </AuthProvider>
    );
    await screen.findByText('Private board');
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('veritas:session-invalidated'));
    });
    await screen.findByText('Your session ended. Sign in again to continue.');
    await act(async () => {
      finish(status(true));
    });
    expect(screen.queryByText('Private board')).toBeNull();
  });
});
