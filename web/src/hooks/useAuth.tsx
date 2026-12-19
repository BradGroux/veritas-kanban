import { resetTaskConflicts } from './useTaskConflicts';
import { resetTaskSaveWrites } from '@/lib/task-save-writes';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { SESSION_INVALIDATED } from '@/lib/session-events';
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
import { apiFetch } from '@/lib/api/helpers';

function clearSession(client: QueryClient) {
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
  const refreshStatus = useCallback(async () => {
    const request = ++generation.current;
    try {
      const data = await apiFetch<AuthStatus>('/api/auth/status', { cache: 'no-store' });
      if (request !== generation.current) return;
      if (
        typeof data?.authenticated !== 'boolean' ||
        typeof data.authEnabled !== 'boolean' ||
        typeof data.needsSetup !== 'boolean'
      )
        throw new Error('Unable to verify your session.');
      const identity = JSON.stringify(data.team ?? null);
      if (
        data.needsSetup ||
        (data.authEnabled && !data.authenticated) ||
        (previousIdentity.current !== null && previousIdentity.current !== identity)
      )
        clearSession(queryClient);
      previousIdentity.current = identity;
      if (data.needsSetup || !data.authEnabled || data.authenticated) {
        previouslySignedIn.current = data.authEnabled && data.authenticated && !data.needsSetup;
        setSessionEnded(false);
      } else {
        setSessionEnded(previouslySignedIn.current);
      }
      setError(null);
      setStatus(data);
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

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      previouslySignedIn.current = false;
      setSessionEnded(false);
      clearSession(queryClient);
      notifyDesktopAuthChange();
      await refreshStatus();
    }
  }, [refreshStatus, queryClient]);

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

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      return { success: true };
    } catch (err) {
      console.error('[Auth] Password change failed:', err);
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Password change failed',
      };
    }
  }, []);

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
