import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

import { renderWithProviders } from './test-utils';
import {
  DESKTOP_ONBOARDING_STORAGE_KEY,
  DesktopOnboardingPanel,
} from '@/components/auth/DesktopOnboarding';
import { PRODUCT_MODE_PENDING_STORAGE_KEY } from '@/lib/product-modes';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { SetupScreen } from '@/components/auth/SetupScreen';
import { AuthProvider } from '@/hooks/useAuth';

function diagnostics() {
  return {
    generatedAt: '2026-05-31T00:00:00.000Z',
    checks: [
      {
        name: 'local-server-health',
        state: 'ok' as const,
        detail: 'ready',
        checkedAt: '2026-05-31T00:00:00.000Z',
      },
    ],
    supportSnapshot: null,
  };
}

describe('desktop onboarding', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'veritasDesktop', {
      configurable: true,
      value: {
        getSetupDiagnostics: vi.fn(async () => diagnostics()),
        validateConnectionConfig: vi.fn(async () => ({
          mode: 'local',
          valid: true,
          normalizedServerUrl: null,
          errors: [],
          warnings: [],
        })),
      },
    });
  });
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    delete (window as Window & { veritasDesktop?: unknown }).veritasDesktop;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('presents sign-in for the public remote status throughout first-run setup', async () => {
    delete (window as Window & { veritasDesktop?: unknown }).veritasDesktop;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              authEnabled: true,
              authenticated: false,
              needsSetup: false,
              sessionExpiry: null,
            })
          )
      )
    );
    renderWithProviders(
      <AuthProvider>
        <AuthGuard>Private board</AuthGuard>
      </AuthProvider>
    );
    expect(await screen.findByText('Welcome Back')).toBeDefined();
    expect(screen.queryByText('Secure Your Board')).toBeNull();
    expect(screen.queryByText('Private board')).toBeNull();
  });

  it.each([false, true])(
    'uses server setup in a browser, including existing data: %s',
    async (existing) => {
      delete (window as Window & { veritasDesktop?: unknown }).veritasDesktop;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                needsSetup: true,
                authenticated: false,
                sessionExpiry: null,
                authEnabled: true,
                setupContext: {
                  hasExistingData: existing,
                  storageMode: 'sqlite',
                  counts: { tasks: existing ? 2 : 0 },
                },
              })
            )
        )
      );
      renderWithProviders(
        <AuthProvider>
          <SetupScreen />
        </AuthProvider>
      );
      if (existing) {
        await screen.findByText('Secure Existing Server Data');
        expect(screen.queryByLabelText('Password')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Secure Existing Data' }));
      }
      await screen.findByText('Secure Your Board');
      expect(screen.getByText(/Your board data stays on that server/)).toBeDefined();
      expect(screen.queryByText('Desktop Setup')).toBeNull();
      expect(screen.queryByText('Desktop Bridge')).toBeNull();
      expect(screen.queryByText(/create a new local SQLite/)).toBeNull();
      expect(window.localStorage.getItem(DESKTOP_ONBOARDING_STORAGE_KEY)).toBeNull();
    }
  );

  it.each([false, true])('handles restricted storage with native bridge: %s', async (native) => {
    if (!native) delete (window as Window & { veritasDesktop?: unknown }).veritasDesktop;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Storage denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage denied', 'SecurityError');
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ needsSetup: true, authenticated: false, authEnabled: true })
          )
      )
    );
    renderWithProviders(
      <AuthProvider>
        <SetupScreen />
      </AuthProvider>
    );
    if (native) {
      await screen.findByText('Desktop Setup');
      fireEvent.click(screen.getByRole('button', { name: 'Continue to Password' }));
    }
    expect(await screen.findByText('Secure Your Board')).toBeDefined();
    expect(screen.queryByText('Desktop Bridge')).toBeNull();
  });

  it('shows the board-only first-run path before password setup', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              needsSetup: true,
              authenticated: false,
              sessionExpiry: null,
              authEnabled: true,
            })
          )
      )
    );

    renderWithProviders(
      <AuthProvider>
        <SetupScreen />
      </AuthProvider>
    );

    expect(await screen.findByText('Start with a local board')).toBeDefined();
    expect(screen.queryByText('Choose setup path')).toBeNull();
    expect(screen.queryByTestId('setup-mode-agent')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Password' }));

    expect(screen.getByText('Secure Your Board').closest('.desktop-window-drag')).not.toBeNull();
    expect(window.localStorage.getItem(DESKTOP_ONBOARDING_STORAGE_KEY)).toBe('true');
    expect(window.localStorage.getItem(PRODUCT_MODE_PENDING_STORAGE_KEY)).toBe('board-only');
  });

  it('keeps desktop setup draggable while its controls remain interactive', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              needsSetup: true,
              authenticated: false,
              sessionExpiry: null,
              authEnabled: true,
            })
          )
      )
    );

    renderWithProviders(
      <AuthProvider>
        <SetupScreen />
      </AuthProvider>
    );

    const options = await screen.findByRole('button', { name: 'More setup options' });
    expect(options.classList.contains('desktop-no-drag')).toBe(true);
    fireEvent.click(options);
    const heading = await screen.findByText('Choose setup path');
    expect(screen.getByTestId('setup-mode-board').getAttribute('aria-pressed')).toBe('true');
    const setupSurface = heading.closest('.desktop-window-drag');
    const continueButton = screen.getByRole('button', { name: 'Continue to Password' });

    expect(setupSurface).not.toBeNull();
    expect(continueButton.classList.contains('desktop-no-drag')).toBe(true);
  });

  it('defaults a populated desktop database to using existing data without changing its mode', async () => {
    window.localStorage.setItem(DESKTOP_ONBOARDING_STORAGE_KEY, 'true');
    window.localStorage.setItem(PRODUCT_MODE_PENDING_STORAGE_KEY, 'agent-ready');
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              needsSetup: true,
              authenticated: false,
              sessionExpiry: null,
              authEnabled: true,
              setupContext: {
                storageMode: 'sqlite',
                hasExistingData: true,
                counts: {
                  tasks: 2236,
                  squadMessages: 74196,
                  telemetryEvents: 98,
                  workflowDefinitions: 2,
                  workflowRuns: 3,
                },
              },
            })
          )
      )
    );

    renderWithProviders(
      <AuthProvider>
        <SetupScreen />
      </AuthProvider>
    );

    expect(await screen.findByText('Use Existing Data')).toBeDefined();
    await waitFor(() => {
      expect(screen.getByTestId('setup-mode-existing').getAttribute('aria-pressed')).toBe('true');
    });
    expect(screen.queryByText('Start with a local board')).toBeNull();
    expect(screen.queryByTestId('setup-mode-board')).toBeNull();
    expect(screen.getByText('2,236 tasks')).toBeDefined();
    expect(screen.getByText('74,196 squad messages')).toBeDefined();
    expect(screen.getByText(/does not import, overwrite, or migrate it again/i)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Secure Existing Data' }));

    expect(screen.getByText('Secure Your Board')).toBeDefined();
    expect(window.localStorage.getItem(DESKTOP_ONBOARDING_STORAGE_KEY)).toBe('true');
    expect(window.localStorage.getItem(PRODUCT_MODE_PENDING_STORAGE_KEY)).toBeNull();
  });

  it('validates a remote URL through the desktop bridge', async () => {
    const validateConnectionConfig = vi.fn(async () => ({
      mode: 'remote' as const,
      valid: true,
      normalizedServerUrl: 'https://remote.example/',
      warnings: [],
      errors: [],
    }));
    Object.defineProperty(window, 'veritasDesktop', {
      configurable: true,
      value: {
        getSetupDiagnostics: vi.fn(async () => diagnostics()),
        validateConnectionConfig,
      },
    });

    renderWithProviders(<DesktopOnboardingPanel onContinue={vi.fn()} />);

    fireEvent.click(screen.getByTestId('setup-mode-remote'));
    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'https://remote.example' },
    });
    fireEvent.change(screen.getByLabelText('Token'), {
      target: { value: 'vk_pat_secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validate Remote' }));

    expect(await screen.findByText('Remote target is reachable.')).toBeDefined();
    expect(validateConnectionConfig).toHaveBeenCalledWith({
      mode: 'remote',
      serverUrl: 'https://remote.example',
      serverToken: 'vk_pat_secret',
      pairingPayload: undefined,
    });
  });

  it('labels browser-only remote checks as URL validation', async () => {
    delete (window as Window & { veritasDesktop?: unknown }).veritasDesktop;
    renderWithProviders(<DesktopOnboardingPanel onContinue={vi.fn()} />);

    fireEvent.click(screen.getByTestId('setup-mode-remote'));
    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'https://remote.example' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validate Remote' }));

    expect(await screen.findByText('URL syntax is valid.')).toBeDefined();
    expect(screen.getByText('Live reachability checks require the desktop app.')).toBeDefined();
  });

  it('blocks browser-only remote checks for local destinations', async () => {
    delete (window as Window & { veritasDesktop?: unknown }).veritasDesktop;
    renderWithProviders(<DesktopOnboardingPanel onContinue={vi.fn()} />);

    fireEvent.click(screen.getByTestId('setup-mode-remote'));
    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'https://127.0.0.1:3001' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validate Remote' }));

    expect(
      await screen.findByText('Remote server URL cannot target loopback address.')
    ).toBeDefined();
  });
});
