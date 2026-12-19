import { UiModal as Modal, OverlayFooter } from '@/components/ui/UiOverlay';
import { UiAction } from '@/components/ui/UiVocabulary';
import { SettingsGroup } from '@/components/settings/shared/SettingsLayout';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/helpers';
import { useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { PasswordInput, Stack, Text } from '@mantine/core';
import { Eye, EyeOff, Check } from 'lucide-react';
import { useToast } from '@/hooks/useToast';
import { authApi } from '@/lib/api/auth';
import { API_BASE } from '@/lib/config';
import { SettingsPage, SettingsSection } from '../shared';

// Password strength calculation (same as SetupScreen)
function getPasswordStrength(password: string): { score: number; label: string; color: string } {
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++;
  if (/\d/.test(password)) score++;
  if (/[^a-zA-Z0-9]/.test(password)) score++;

  if (score <= 1) return { score, label: 'Weak', color: 'bg-red-500' };
  if (score <= 2) return { score, label: 'Fair', color: 'bg-orange-500' };
  if (score <= 3) return { score, label: 'Good', color: 'bg-yellow-500' };
  if (score <= 4) return { score, label: 'Strong', color: 'bg-green-500' };
  return { score, label: 'Very Strong', color: 'bg-emerald-500' };
}

interface BrowserSessionRow {
  id: string;
  current: boolean;
  createdAt: string;
  lastActivityAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
}
function BrowserSessions() {
  const { logout } = useAuth();
  const url = '/api/auth/browser/sessions';
  const list = useQuery({
    queryKey: ['identity', 'browser-sessions'],
    queryFn: () => apiFetch<{ sessions: BrowserSessionRow[] }>(url),
    staleTime: 0,
  });
  const [selected, choose] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function end(row: BrowserSessionRow) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (row.current) await logout();
      else {
        await apiFetch<void>(url + '/' + encodeURIComponent(row.id), { method: 'DELETE' });
        await list.refetch();
      }
      choose(null);
    } catch {
      setFailed(true);
      await list.refetch();
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsSection
      title="Browser sessions"
      description="Signing out ends access in every tab using that session. Paired devices and API tokens are separate."
    >
      <Stack>
        {list.isLoading && <Text role="status">Checking sessions…</Text>}
        {list.isError && (
          <UiAction variant="secondary" onClick={() => void list.refetch()}>
            Retry loading sessions
          </UiAction>
        )}
        {failed && (
          <Text role="alert">
            Could not confirm sign-out. Check the session list and try again.
          </Text>
        )}
        {list.data?.sessions.map((row) => (
          <div className="border-b border-border pb-3" key={row.id}>
            <Text fw={600}>
              {row.current
                ? 'This browser'
                : 'Browser signed in ' + new Date(row.createdAt).toLocaleString()}
            </Text>
            <Text size="sm" c="dimmed">
              Last active {new Date(row.lastActivityAt).toLocaleString()} · Expires{' '}
              {new Date(row.idleExpiresAt).toLocaleString()}
            </Text>
            {selected === row.id ? (
              <div className="flex gap-2 mt-2">
                <UiAction disabled={busy} variant="primary" onClick={() => void end(row)}>
                  Confirm sign out
                </UiAction>
                <UiAction disabled={busy} variant="secondary" onClick={() => choose(null)}>
                  Cancel
                </UiAction>
              </div>
            ) : (
              <UiAction variant="secondary" disabled={busy} onClick={() => choose(row.id)}>
                Sign out {row.current ? 'this browser' : 'this session'}
              </UiAction>
            )}
          </div>
        ))}
      </Stack>
    </SettingsSection>
  );
}

export function SecurityTab() {
  const { changePassword, status } = useAuth();
  const { toast } = useToast();
  const browserPassword = status?.browserPassword === true;

  // Change password form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [isChanging, setIsChanging] = useState(false);
  const [changeSuccess, setChangeSuccess] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);

  const strength = getPasswordStrength(newPassword);
  const passwordsMatch = newPassword === confirmPassword;
  const validNewPassword = browserPassword
    ? [...newPassword].length >= 15 &&
      new TextEncoder().encode(newPassword).length <= 72 &&
      !/[\uD800-\uDFFF]/u.test(newPassword)
    : newPassword.length >= 8;
  const canChange = currentPassword.length > 0 && validNewPassword && passwordsMatch;

  const handleChangePassword = async () => {
    if (!canChange || isChanging) return;

    setIsChanging(true);
    const result = await changePassword(currentPassword, newPassword);
    setIsChanging(false);

    if (result.success) {
      setChangeSuccess(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast({
        title: 'Password changed',
        description: 'Your password has been updated successfully.',
        duration: 3000,
      });
      setTimeout(() => setChangeSuccess(false), 3000);
    } else {
      toast({
        title: 'Failed to change password',
        description: result.error || 'Please check your current password and try again.',
        duration: 5000,
      });
    }
  };

  return (
    <SettingsPage title="Security" description="Manage your password and security settings.">
      <SettingsSection
        title="Change Password"
        description={
          browserPassword
            ? 'Changing your password signs you out of all browser sessions for this workspace.'
            : 'Choose a strong password and confirm it before saving.'
        }
      >
        <div className="space-y-4 max-w-md">
          <div className="space-y-2">
            <PasswordInput
              id="current-password"
              label="Current Password"
              visible={showPasswords}
              onVisibilityChange={setShowPasswords}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="Enter current password"
              autoComplete="current-password"
              visibilityToggleIcon={({ reveal }) =>
                reveal ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />
              }
            />
          </div>

          <div className="space-y-2">
            <PasswordInput
              id="new-password"
              label="New Password"
              visible={showPasswords}
              onVisibilityChange={setShowPasswords}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={
                browserPassword ? 'Enter new password' : 'Enter new password (8+ characters)'
              }
              description={
                browserPassword
                  ? 'Use at least 15 characters and at most 72 UTF-8 bytes.'
                  : undefined
              }
              autoComplete="new-password"
              visibilityToggleIcon={({ reveal }) =>
                reveal ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />
              }
            />
            {newPassword && (
              <div className="space-y-1">
                <div className="flex gap-1 h-1">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <div
                      key={i}
                      className={`flex-1 rounded-full transition-colors ${
                        i <= strength.score ? strength.color : 'bg-muted'
                      }`}
                    />
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Strength: <span className="font-medium">{strength.label}</span>
                </p>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <PasswordInput
              id="confirm-new-password"
              label="Confirm New Password"
              visible={showPasswords}
              onVisibilityChange={setShowPasswords}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Confirm new password"
              autoComplete="new-password"
              visibilityToggleIcon={({ reveal }) =>
                reveal ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />
              }
            />
            {confirmPassword && !passwordsMatch && (
              <p className="text-xs text-destructive">Passwords do not match</p>
            )}
          </div>

          <UiAction
            variant="primary"
            onClick={handleChangePassword}
            disabled={!canChange || isChanging}
            fullWidth
            leftSection={changeSuccess ? <Check className="w-4 h-4" /> : undefined}
          >
            {isChanging ? 'Changing...' : changeSuccess ? 'Password Changed' : 'Change Password'}
          </UiAction>
        </div>
      </SettingsSection>

      {browserPassword && <BrowserSessions />}
      {!browserPassword && status?.openaiSignInEnabled && (
        <SettingsSection
          title="ChatGPT sign-in"
          description="Link your signed-in Veritas account before using Continue with ChatGPT."
        >
          <UiAction component="a" href={`${API_BASE}/auth/openai/link/start`} variant="secondary">
            Link ChatGPT sign-in
          </UiAction>
        </SettingsSection>
      )}

      {!browserPassword && (
        <SettingsSection
          title="Reset Security Settings"
          description="Clear the password and recovery key, then require first-run setup again."
          tone="danger"
        >
          <SettingsGroup className="space-y-3">
            <div>
              <p className="font-medium text-sm">Reset Security Settings</p>
              <p className="text-xs text-muted-foreground mt-1">
                This will clear your password and recovery key. You'll need to set up a new
                password. Use the CLI command instead:{' '}
                <code className="bg-muted px-1 rounded">pnpm run reset-password</code>
              </p>
            </div>

            <UiAction variant="destructive" onClick={() => setResetOpen(true)}>
              Reset All Security
            </UiAction>
            <Modal
              variant="confirm"
              compound
              opened={resetOpen}
              onClose={() => setResetOpen(false)}
              title="Reset all security settings?"
              centered
            >
              <Stack gap="1rem" className="vk-overlay-scroll">
                <Text size="sm" c="dimmed">
                  This action cannot be undone. Your password and recovery key will be deleted.
                  You'll need to set up a new password on the next page load.
                </Text>
              </Stack>
              <OverlayFooter>
                <UiAction variant="quiet" data-autofocus onClick={() => setResetOpen(false)}>
                  Cancel
                </UiAction>
                <UiAction
                  variant="destructive"
                  onClick={async () => {
                    // Call the reset endpoint
                    try {
                      await authApi.reset();
                      window.location.reload();
                    } catch (err) {
                      console.error('[Security] Auth reset failed:', err);
                      toast({
                        title: 'Reset failed',
                        description: 'Please use the CLI command instead.',
                        duration: 5000,
                      });
                    } finally {
                      setResetOpen(false);
                    }
                  }}
                >
                  Reset Everything
                </UiAction>
              </OverlayFooter>
            </Modal>
          </SettingsGroup>
        </SettingsSection>
      )}
    </SettingsPage>
  );
}
