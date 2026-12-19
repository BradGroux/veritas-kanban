import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen } from '@testing-library/react';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { AuthProvider } from '@/hooks/useAuth';
import { handleResponse } from '@/lib/api/helpers';
import { renderWithProviders } from './test-utils';

vi.mock('@/components/auth/LoginScreen', () => ({ LoginScreen: () => <div>Sign in again</div> }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const status = (authenticated: boolean) =>
  Response.json({ authenticated, needsSetup: false, authEnabled: true });
describe('Session invalidation', () => {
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
    expect(screen.queryByText('Private board')).toBeNull();
    await screen.findByText('Sign in again');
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
    await screen.findByText('Sign in again');
    await act(async () => {
      finish(status(true));
    });
    expect(screen.queryByText('Private board')).toBeNull();
  });
});
