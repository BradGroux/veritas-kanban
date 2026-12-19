/// <reference types="vitest/jsdom" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { AuthProvider, useAuth } from '@/hooks/useAuth';
import { apiFetch, apiResponse } from '@/lib/api/helpers';
import { renderWithProviders } from './test-utils';

const ready = {
  authEnabled: true,
  authenticated: false,
  needsSetup: false,
  sessionExpiry: null,
  browserPassword: true,
};
const signedIn = (userId: string, csrfToken: string) =>
  Response.json({
    ...ready,
    authenticated: true,
    userId,
    workspaceId: 'local',
    csrfToken,
    idleSeconds: 86400,
    absoluteSeconds: 1209600,
    sessionExpiry: '2099-01-01T00:00:00Z',
  });

function renderAuth() {
  function Board() {
    const { logout, changePassword } = useAuth();
    return (
      <>
        <input aria-label="Private draft" />
        <button onClick={() => void logout()}>Sign out</button>
        <button onClick={() => void changePassword('mock-current-input', 'mock-replacement-input')}>
          Change password
        </button>
      </>
    );
  }

  return renderWithProviders(
    <AuthProvider>
      <AuthGuard>
        <Board />
      </AuthGuard>
    </AuthProvider>
  );
}

describe('Browser password sign-in', () => {
  beforeEach(() => {
    jsdom.reconfigure({ url: 'https://veritas.example/' });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('offers operator guidance before credentials and preserves configured ChatGPT sign-in', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ code: 'BROWSER_DISABLED' }, { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({
          ...ready,
          browserPassword: false,
          remoteBrowserDisabled: true,
          openaiSignInEnabled: true,
        })
      );
    vi.stubGlobal('fetch', fetch);
    renderAuth();

    await screen.findByRole('heading', { name: 'Browser password sign-in unavailable' });
    expect(screen.getByText(/open your personal board locally/i)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Continue with ChatGPT' })).toBeTruthy();
    expect(screen.queryByLabelText(/^Password/, { selector: 'input' })).toBeNull();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/auth/status', '/api/auth/status']);
  });

  it('posts browser credentials and logs out with the CSRF token from verified status', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(ready))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(signedIn('member-a', 'mock-csrf-a'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(ready));
    vi.stubGlobal('fetch', fetch);
    renderAuth();

    fireEvent.change(await screen.findByRole('textbox', { name: 'Username' }), {
      target: { value: 'member-a' },
    });
    fireEvent.change(screen.getByLabelText(/^Password/, { selector: 'input' }), {
      target: { value: 'mock-password-input' },
    });
    expect(screen.queryByText(/remember me/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const signOut = await screen.findByRole('button', { name: 'Sign out' });
    const [loginUrl, loginInit] = fetch.mock.calls[1];
    expect(loginUrl).toBe('/api/auth/browser/login');
    expect(loginInit.credentials).toBe('same-origin');
    expect(loginInit.redirect).toBe('error');
    expect(new Headers(loginInit.headers).get('X-Veritas-Browser')).toBe('1');
    expect(new Headers(loginInit.headers).has('X-Veritas-CSRF')).toBe(false);
    expect(JSON.parse(loginInit.body)).toEqual({
      login: 'member-a',
      password: 'mock-password-input',
    });

    fireEvent.click(signOut);
    await screen.findByRole('button', { name: 'Sign in' });
    expect(screen.queryByText(/your session ended/i)).toBeNull();
    const [logoutUrl, logoutInit] = fetch.mock.calls[3];
    expect(logoutUrl).toBe('/api/auth/browser/logout');
    expect(new Headers(logoutInit.headers).get('X-Veritas-CSRF')).toBe('mock-csrf-a');
    expect(logoutInit.body).toBe('{}');
    await expect(apiFetch('/api/tasks', { method: 'POST' })).rejects.toThrow('verified first');
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('keeps CSRF on same-origin writes and replaces it when the user changes', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(signedIn('member-a', 'mock-csrf-a'))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(signedIn('member-b', 'mock-csrf-b'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const { queryClient } = renderAuth();

    const draft = (await screen.findByLabelText('Private draft')) as HTMLInputElement;
    draft.value = 'Private draft content';
    queryClient.setQueryData(['tasks'], ['member-a task']);
    await expect(
      apiFetch('https://different.example/api/tasks', { method: 'POST' })
    ).rejects.toThrow('same HTTPS origin');
    await apiFetch('/api/tasks');
    expect(new Headers(fetch.mock.calls[1][1].headers).has('X-Veritas-CSRF')).toBe(false);

    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(queryClient.getQueryData(['tasks'])).toBeUndefined();
    expect((screen.getByLabelText('Private draft') as HTMLInputElement).value).toBe('');
    await apiResponse('/api/v1/tasks/example', { method: 'DELETE' });
    expect(new Headers(fetch.mock.calls[3][1].headers).get('X-Veritas-CSRF')).toBe('mock-csrf-b');
    expect(fetch.mock.calls[3][1].body).toBeUndefined();
  });

  it('removes browser authority immediately after invalidation while status is pending', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(signedIn('member-a', 'mock-csrf-a'))
      .mockReturnValueOnce(new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetch);
    renderAuth();

    await screen.findByLabelText('Private draft');
    await act(async () => window.dispatchEvent(new Event('veritas:session-invalidated')));
    expect(screen.queryByLabelText('Private draft')).toBeNull();
    await expect(apiFetch('/api/tasks', { method: 'POST' })).rejects.toThrow('verified first');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('ends the browser session after changing the password', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(signedIn('member-a', 'mock-csrf-a'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(ready));
    vi.stubGlobal('fetch', fetch);
    renderAuth();

    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }));
    await screen.findByRole('button', { name: 'Sign in' });
    const [passwordUrl, passwordInit] = fetch.mock.calls[1];
    expect(passwordUrl).toBe('/api/auth/browser/password');
    expect(JSON.parse(passwordInit.body)).toEqual({
      currentPassword: 'mock-current-input',
      newPassword: 'mock-replacement-input',
    });
    expect(new Headers(passwordInit.headers).get('X-Veritas-CSRF')).toBe('mock-csrf-a');
    expect(screen.queryByLabelText('Private draft')).toBeNull();
  });
});
