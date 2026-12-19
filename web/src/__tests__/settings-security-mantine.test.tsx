import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SecurityTab } from '@/components/settings/tabs/SecurityTab';
import { SettingsErrorBoundary } from '@/components/settings/shared/SettingsErrorBoundary';
import { renderWithProviders } from './test-utils';

const mocks = vi.hoisted(() => ({
  changePassword: vi.fn(),
  apiFetch: vi.fn(),
  logout: vi.fn(),
  browserRole: '',
  toast: vi.fn(),
  openaiSignInEnabled: false,
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    changePassword: mocks.changePassword,
    logout: mocks.logout,
    status: {
      openaiSignInEnabled: mocks.openaiSignInEnabled,
      browserPassword: !!mocks.browserRole,
      team: { userId: 'actor', workspaceId: 'local', role: mocks.browserRole },
    },
  }),
}));

vi.mock('@/lib/api/helpers', () => ({ apiFetch: mocks.apiFetch }));

vi.mock('@/hooks/useToast', () => ({
  useToast: () => ({
    toast: mocks.toast,
  }),
}));

describe('Security settings Mantine migration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.browserRole = '';
    mocks.openaiSignInEnabled = false;
    mocks.changePassword.mockResolvedValue({ success: true });
  });

  it('offers explicit ChatGPT linking only when the provider is enabled', () => {
    mocks.openaiSignInEnabled = true;
    renderWithProviders(<SecurityTab />);

    const link = screen.getByRole('link', { name: 'Link ChatGPT sign-in' });
    expect(link.getAttribute('href')).toBe('/api/auth/openai/link/start');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders password controls through direct Mantine primitives and changes passwords', async () => {
    const { container } = renderWithProviders(<SecurityTab />);

    expect(screen.getByRole('heading', { name: 'Security' })).toBeDefined();
    expect(container.querySelectorAll('[data-settings-section]')).toHaveLength(2);
    expect(screen.getByLabelText('Current Password')).toBeDefined();
    expect(screen.getByLabelText('New Password')).toBeDefined();
    expect(screen.getByLabelText('Confirm New Password')).toBeDefined();
    expect(container.querySelectorAll('.mantine-PasswordInput-root')).toHaveLength(3);
    expect(container.querySelectorAll('.mantine-Button-root').length).toBeGreaterThanOrEqual(2);

    fireEvent.change(screen.getByLabelText('Current Password'), {
      target: { value: 'current-pass' },
    });
    fireEvent.change(screen.getByLabelText('New Password'), {
      target: { value: 'New-Password-123!' },
    });
    fireEvent.change(screen.getByLabelText('Confirm New Password'), {
      target: { value: 'New-Password-123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

    await waitFor(() => {
      expect(mocks.changePassword).toHaveBeenCalledWith('current-pass', 'New-Password-123!');
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Password changed' })
    );
  });

  it('shows current and member browser sessions and lets an admin sign out one session after confirmation', async () => {
    const user = userEvent.setup();
    mocks.browserRole = 'admin';
    const url = '/api/auth/browser/member-sessions';
    const current = {
      id: 'current',
      current: true,
      clientLabel: 'Chrome on macOS',
      createdAt: '2026-10-18T12:00:00.000Z',
      lastActivityAt: '2026-10-18T13:00:00.000Z',
      idleExpiresAt: '2026-10-19T13:00:00.000Z',
      absoluteExpiresAt: '2026-10-20T13:00:00.000Z',
    };
    const member = {
      ...current,
      id: 'member-session',
      current: false,
      clientLabel: 'Firefox on Linux',
      member: { id: 'member', displayName: 'Workspace Member', role: 'member' },
    };
    const other = { ...member, id: 'other-session', member: { ...member.member, id: 'other' } };
    let active = true;
    mocks.apiFetch.mockImplementation(async (path) => {
      if (path === '/api/auth/browser/sessions') return { sessions: [current] };
      if (path === url) return { sessions: active ? [member, other] : [other] };
      active = false;
    });
    renderWithProviders(<SecurityTab />);

    const own = within(screen.getByRole('region', { name: 'Browser sessions' }));
    expect(await own.findByText('This browser · Chrome on macOS')).toBeInTheDocument();
    expect(own.getByText(/Last active .*Expires/)).toBeInTheDocument();
    expect(own.getByText(/Paired devices and API tokens/)).toBeInTheDocument();

    const managed = within(screen.getByRole('region', { name: 'Member browser sessions' }));
    expect(
      await managed.findByText('Workspace Member (member) · member · Firefox on Linux')
    ).toBeInTheDocument();
    await user.click(
      managed.getByRole('button', {
        name: 'Sign out this session',
        description: /Workspace Member \(member\)/,
      })
    );
    const confirmation = screen.getByRole('dialog', { name: 'Sign out this session?' });
    expect(confirmation).toHaveTextContent('Workspace Member (member)');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(confirmation).not.toBeInTheDocument());
    expect(active).toBe(true);

    await user.click(
      managed.getByRole('button', {
        name: 'Sign out this session',
        description: /Workspace Member \(member\)/,
      })
    );
    await user.click(screen.getByRole('button', { name: 'Confirm sign out' }));
    expect(
      await managed.findByText('Workspace Member (other) · member · Firefox on Linux')
    ).toBeInTheDocument();
    expect(mocks.apiFetch).toHaveBeenCalledWith(`${url}/member-session`, { method: 'DELETE' });
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(own.getByText('This browser · Chrome on macOS')).toBeInTheDocument();
  });

  it('shows only personal browser sessions to regular members and retains the sign-in time when the client is unavailable', async () => {
    mocks.browserRole = 'member';
    mocks.apiFetch.mockResolvedValue({
      sessions: [
        {
          id: 'another',
          current: false,
          clientLabel: null,
          createdAt: '2026-10-18T12:00:00.000Z',
          lastActivityAt: '2026-10-18T13:00:00.000Z',
          idleExpiresAt: '2026-10-19T13:00:00.000Z',
          absoluteExpiresAt: '2026-10-20T13:00:00.000Z',
        },
      ],
    });
    renderWithProviders(<SecurityTab />);

    expect(await screen.findByText('Browser session')).toBeInTheDocument();
    expect(screen.getByText(/Signed in/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Member browser sessions' })).toBeNull();
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('renders the settings error fallback through Mantine buttons', () => {
    let shouldThrow = true;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    function FlakySettingsSection() {
      if (shouldThrow) throw new Error('settings exploded');
      return <div>Recovered settings</div>;
    }

    const { container } = renderWithProviders(
      <SettingsErrorBoundary tabName="Security">
        <FlakySettingsSection />
      </SettingsErrorBoundary>
    );

    expect(screen.getByText('This section failed to load')).toBeDefined();
    expect(container.querySelectorAll('.mantine-Button-root')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Show error details' }));

    expect(screen.getAllByText(/settings exploded/).length).toBeGreaterThanOrEqual(1);

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));

    expect(screen.getByText('Recovered settings')).toBeDefined();
    consoleError.mockRestore();
  });
});
