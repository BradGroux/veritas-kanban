import { resetTaskConflicts } from './useTaskConflicts';
import { resetTaskSaveWrites } from '@/lib/task-save-writes';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { SESSION_INVALIDATED, sessionIdentity } from '@/lib/session-events';
import { useDesktopAuthSync, notifyDesktopAuthChange } from './useSettingsWindowSync';
import {
  useRef,
  useState,
  useEffect,
  useCallback,
  createContext,
  useContext,
  type ReactNode,
} from 'react';
import type { AuthStatus } from '@veritas-kanban/shared';
import {
  apiFetch,
  BROWSER_LOGIN_PATH,
  clearBrowserCsrf,
  setBrowserSessionTransport,
  supportsBrowserSessionTransport,
} from '@/lib/api/helpers';

function authErrorCode(error: unknown) {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}

async function fetchStatus() {
  const request = () => apiFetch<AuthStatus>('/api/auth/status', { cache: 'no-store' });
  try {
    return await request();
  } catch (error) {
    // A disabled server clears a stale browser cookie on the first request.
    if (authErrorCode(error) === 'BROWSER_DISABLED') return request();
    throw error;
  }
}

function clearSession(client: QueryClient) {
  clearBrowserCsrf();
  resetTaskSaveWrites(client);
  resetTaskConflicts();
  client.clear();
}

// Types
export type { AuthStatus } from '@veritas-kanban/shared';

export interface AuthContextValue {
  /** Current auth status */
  status: AuthStatus | null;
  sessionEnded: boolean;
  /** Loading state */
  isLoading: boolean;
  /** Error message */
  error: string | null;
  /** Refresh auth status */
  refreshStatus: () => Promise<void>;
  /** Setup password (first time) */
  setup: (password: string) => Promise<{ success: boolean; recoveryKey?: string; error?: string }>;
  /** Login with password */
  login: (password: string, rememberMe?: boolean) => Promise<{ success: boolean; error?: string }>;
  loginBrowser: (login: string, password: string) => Promise<{ success: boolean; error?: string }>;
  /** Logout */
  logout: () => Promise<void>;
  /** Recover password with recovery key */
  recover: (
    recoveryKey: string,
    newPassword: string
  ) => Promise<{ success: boolean; recoveryKey?: string; error?: string }>;
  /** Change password */
  changePassword: (
    currentPassword: string,
    newPassword: string
  ) => Promise<{ success: boolean; error?: string }>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Auth Provider
export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const queryClient = useQueryClient();
  const generation = useRef(0);
  const previouslySignedIn = useRef(false);
  const previousIdentity = useRef<string | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const checkStatus = useCallback(async () => {
    const request = ++generation.current;
    try {
      const { csrfToken, ...data } = await fetchStatus();
      if (request !== generation.current) return;
      if (
        typeof data?.authenticated !== 'boolean' ||
        typeof data.authEnabled !== 'boolean' ||
        typeof data.needsSetup !== 'boolean'
      )
        throw new Error('Unable to verify your session.');
      if (data.browserPassword && !supportsBrowserSessionTransport()) {
        data.browserPassword = false;
        data.remoteBrowserDisabled = true;
      }
      if (
        data.browserPassword &&
        data.authenticated &&
        (!csrfToken || !data.userId || !data.workspaceId)
      )
        throw new Error('Unable to verify your browser session.');

      const identity = sessionIdentity(data);
      if (
        data.remoteBrowserDisabled ||
        data.needsSetup ||
        (data.authEnabled && !data.authenticated) ||
        (previousIdentity.current !== null && previousIdentity.current !== identity)
      )
        clearSession(queryClient);
      setBrowserSessionTransport(
        data.browserPassword === true,
        data.browserPassword && data.authenticated ? csrfToken : undefined
      );
      previousIdentity.current = identity;
      if (data.needsSetup || !data.authEnabled || data.authenticated) {
        previouslySignedIn.current = data.authEnabled && data.authenticated && !data.needsSetup;
        setSessionEnded(false);
      } else {
        setSessionEnded(previouslySignedIn.current);
      }
      setError(null);
      setStatus(data);
      return data;
    } catch (err) {
      if (request !== generation.current) return;
      clearSession(queryClient);
      setStatus(null);
      console.error('[Auth] Failed to check auth status:', err);
      setError(err instanceof Error ? err.message : 'Failed to check auth status');
    } finally {
      if (request === generation.current) setIsLoading(false);
    }
  }, [queryClient]);

  const refreshStatus = useCallback(async () => {
    await checkStatus();
  }, [checkStatus]);

  useDesktopAuthSync(refreshStatus);

  useEffect(() => {
    const cancelChecks = () => {
      generation.current++;
    };
    const refresh = () => void refreshStatus();
    const invalidate = () => {
      setIsLoading(true);
      setStatus(null);
      clearSession(queryClient);
      refresh();
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener(SESSION_INVALIDATED, invalidate);
    return () => {
      cancelChecks();
      setBrowserSessionTransport(false);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(SESSION_INVALIDATED, invalidate);
    };
  }, [refreshStatus, queryClient]);

  const setup = useCallback(async (password: string) => {
    try {
      const data = await apiFetch<{ success: boolean; recoveryKey: string }>('/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      // Don't refresh status here - let SetupScreen show the recovery key first
      // The user will trigger a refresh when they click "Continue to App"
      return { success: true, recoveryKey: data.recoveryKey };
    } catch (err) {
      console.error('[Auth] Setup failed:', err);
      return { success: false, error: err instanceof Error ? err.message : 'Setup failed' };
    }
  }, []);

  const login = useCallback(
    async (password: string, rememberMe = false) => {
      try {
        await apiFetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password, rememberMe }),
        });
        await refreshStatus();
        notifyDesktopAuthChange();
        return { success: true };
      } catch (err) {
        console.error('[Auth] Login failed:', err);
        return { success: false, error: err instanceof Error ? err.message : 'Login failed' };
      }
    },
    [refreshStatus]
  );

  const loginBrowser = useCallback(
    async (login: string, password: string) => {
      try {
        await apiFetch<void>(BROWSER_LOGIN_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ login, password }),
        });
        const verified = await checkStatus();
        return verified?.authenticated && verified.browserPassword
          ? { success: true }
          : { success: false, error: 'Unable to verify your browser session.' };
      } catch (err) {
        const code = authErrorCode(err);
        return {
          success: false,
          error:
            code === 'INVALID_LOGIN'
              ? 'The username or password is incorrect.'
              : code === 'LOGIN_LIMIT'
                ? 'Too many sign-in attempts. Try again in a minute.'
                : 'Sign-in is unavailable. Try again or contact your server operator.',
        };
      }
    },
    [checkStatus]
  );

  const endBrowserSession = useCallback(async () => {
    previouslySignedIn.current = false;
    setSessionEnded(false);
    setIsLoading(true);
    setStatus(null);
    clearSession(queryClient);
    await refreshStatus();
  }, [refreshStatus, queryClient]);

  const browserPassword = status?.browserPassword === true;
  const logout = useCallback(async () => {
    if (browserPassword) {
      await apiFetch<void>('/api/auth/browser/logout', { method: 'POST' });
      await endBrowserSession();
      return;
    }
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      previouslySignedIn.current = false;
      setSessionEnded(false);
      clearSession(queryClient);
      notifyDesktopAuthChange();
      await refreshStatus();
    }
  }, [browserPassword, endBrowserSession, refreshStatus, queryClient]);

  const recover = useCallback(
    async (recoveryKey: string, newPassword: string) => {
      try {
        const data = await apiFetch<{ success: boolean; recoveryKey: string }>(
          '/api/auth/recover',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recoveryKey, newPassword }),
          }
        );
        await refreshStatus();
        return { success: true, recoveryKey: data.recoveryKey };
      } catch (err) {
        console.error('[Auth] Recovery failed:', err);
        return { success: false, error: err instanceof Error ? err.message : 'Recovery failed' };
      }
    },
    [refreshStatus]
  );

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      try {
        await apiFetch(
          browserPassword ? '/api/auth/browser/password' : '/api/auth/change-password',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPassword, newPassword }),
          }
        );
        if (browserPassword) await endBrowserSession();
        return { success: true };
      } catch (err) {
        if (browserPassword) {
          const code = authErrorCode(err);
          return {
            success: false,
            error:
              code === 'INVALID_CURRENT_PASSWORD'
                ? 'The current password is incorrect.'
                : code === 'INVALID_NEW_PASSWORD' || code === 'INVALID_PASSWORD_CHANGE'
                  ? 'Use at least 15 characters and at most 72 UTF-8 bytes for the new password.'
                  : code === 'PASSWORD_CHANGE_LIMIT'
                    ? 'Too many password change attempts. Try again in a minute.'
                    : 'Unable to change your browser password. Try again.',
          };
        }
        console.error('[Auth] Password change failed:', err);
        return {
          success: false,
          error: err instanceof Error ? err.message : 'Password change failed',
        };
      }
    },
    [browserPassword, endBrowserSession]
  );

  return (
    <AuthContext.Provider
      value={{
        status,
        sessionEnded,
        isLoading,
        error,
        refreshStatus,
        setup,
        login,
        loginBrowser,
        logout,
        recover,
        changePassword,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// Hook to use auth context
export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}
