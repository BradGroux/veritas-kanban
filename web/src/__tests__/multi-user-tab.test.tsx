import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from './test-utils';
import { IdentityProvider } from '@/hooks/useIdentity';
import { MultiUserTab } from '@/components/settings/tabs/MultiUserTab';
import type { WorkspaceInvitation } from '@/lib/api/identity';

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  );
}

const ownerProfile = {
  user: {
    id: 'local-user',
    displayName: 'Local User',
    email: 'local@example.com',
    handle: null,
    authSubject: null,
    avatarUrl: null,
    disabledAt: null,
    lastSeenAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  workspaces: [
    {
      workspace: {
        id: 'local',
        slug: 'local',
        name: 'Local Workspace',
        description: 'Default workspace',
        mode: 'local',
        createdBy: 'local-user',
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      membership: {
        workspaceId: 'local',
        userId: 'local-user',
        role: 'owner',
        status: 'active',
        invitedBy: null,
        joinedAt: '2026-01-01T00:00:00.000Z',
        disabledAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    },
  ],
};

const authContext = {
  role: 'admin',
  keyName: 'session',
  isLocalhost: true,
  userId: 'local-user',
  workspaceId: 'local',
  actorType: 'user',
  authMethod: 'session',
  tokenName: undefined,
  permissions: ['*'],
};

function renderMultiUserTab() {
  return renderWithProviders(
    <IdentityProvider>
      <MultiUserTab />
    </IdentityProvider>
  );
}

describe('MultiUserTab', () => {
  afterEach(() => {
    window.localStorage?.clear?.();
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders workspace members, invitations, and current API context for owners', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/auth/context')) return jsonResponse(authContext);
        if (url.endsWith('/api/identity/profile')) return jsonResponse(ownerProfile);
        if (url.endsWith('/api/identity/workspaces/local/members')) {
          return jsonResponse([
            {
              ...ownerProfile.workspaces[0].membership,
              user: ownerProfile.user,
            },
          ]);
        }
        if (url.endsWith('/api/identity/workspaces/local/invitations')) {
          return jsonResponse([
            {
              id: 'inv_expired',
              workspaceId: 'local',
              email: 'expired@example.com',
              role: 'reviewer',
              tokenHash: 'hash',
              invitedBy: 'local-user',
              createdAt: '2026-01-01T00:00:00.000Z',
              expiresAt: '2026-01-02T00:00:00.000Z',
              acceptedBy: null,
              acceptedAt: null,
              revokedAt: null,
            },
          ]);
        }
        if (url.endsWith('/api/identity/workspaces/local/api-tokens')) {
          return jsonResponse([
            {
              id: 'token_cli',
              workspaceId: 'local',
              name: 'CLI worker',
              tokenPrefix: 'vk_pat_abcd1234',
              scopes: ['workspace:read', 'task:read'],
              createdBy: 'local-user',
              createdAt: '2026-01-01T00:00:00.000Z',
              expiresAt: null,
              revokedAt: null,
              revokedBy: null,
              lastUsedAt: null,
              lastUsedIp: null,
            },
          ]);
        }
        if (url.endsWith('/api/identity/workspaces/local/device-sessions')) {
          return jsonResponse([
            {
              id: 'devsess_phone',
              workspaceId: 'local',
              userId: 'local-user',
              deviceName: 'Brad phone',
              deviceType: 'pwa',
              deviceId: 'device_phone',
              clientId: 'mobile-client-1',
              clientMode: 'mobile-pwa',
              capabilities: ['workspace:read', 'task:read'],
              scopes: ['workspace:read', 'task:read'],
              role: 'member',
              tokenPrefix: 'vk_dev_abcd1234',
              nonce: 'nonce',
              signedAt: '2026-01-01T00:00:00.000Z',
              createdAt: '2026-01-01T00:00:00.000Z',
              expiresAt: '2026-12-31T00:00:00.000Z',
              revokedAt: null,
              revokedBy: null,
              lastSeenAt: '2026-01-01T01:00:00.000Z',
              lastSeenIp: '127.0.0.1',
              connectionState: 'connected',
              stateReason: null,
              lastAuthFailure: null,
              degradedReason: null,
            },
          ]);
        }
        return jsonResponse({ error: `Unexpected ${url}` }, 404);
      })
    );

    const { baseElement } = renderMultiUserTab();

    expect(await screen.findByRole('heading', { name: 'Multi-user' })).toBeDefined();
    expect(screen.getByRole('navigation', { name: 'Multi-user settings sections' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'Devices' }).getAttribute('href')).toBe(
      '#multi-user-devices'
    );
    expect(baseElement.querySelectorAll('[data-settings-section]')).toHaveLength(5);
    expect(screen.getByText('Local Workspace')).toBeDefined();
    const address = screen.getByLabelText('Team server address');
    for (const value of [
      'http://team.example.org',
      'https://user@team.example.org',
      'https://team.example.org/task/secret',
      'https://team.example.org/?key=private',
      'https://' + window.location.hostname + ':9443',
    ]) {
      fireEvent.change(address, { target: { value } });
      expect(screen.queryByRole('link', { name: /Open team server/ })).toBeNull();
    }
    fireEvent.change(address, { target: { value: 'https://team.example.org' } });
    const link = screen.getByRole('link', { name: /Open team server/ });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('href')).toBe('https://team.example.org/');
    expect(await screen.findByText('Local User')).toBeDefined();
    expect(await screen.findByText('expired@example.com')).toBeDefined();
    expect(await screen.findByText('Brad phone')).toBeDefined();
    expect(await screen.findByText('CLI worker')).toBeDefined();
    expect(screen.getByText('Expired')).toBeDefined();
    expect(screen.getByText('Active')).toBeDefined();
    expect(screen.getAllByText('session').length).toBeGreaterThan(0);
    expect(baseElement.querySelector('.mantine-Select-root')).toBeDefined();
    expect(baseElement.querySelector('.mantine-TextInput-root')).toBeDefined();
    expect(baseElement.querySelector('.mantine-Checkbox-root')).toBeDefined();
    expect(baseElement.querySelector('.mantine-Button-root')).toBeDefined();
    expect(baseElement.querySelector('.mantine-Badge-root')).toBeDefined();
    expect(baseElement.querySelector('.mantine-ActionIcon-root')).toBeDefined();
    expect(baseElement.querySelector('[data-slot="button"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="input"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="checkbox"]')).toBeNull();
    expect(baseElement.querySelector('[data-slot="select-trigger"]')).toBeNull();
  });

  it('manages shared browser invitations and displays codes only after generation', async () => {
    const invitation = {
      id: 'inv-new',
      workspaceId: 'local',
      email: 'new@example.com',
      role: 'member',
      invitedBy: 'local-user',
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z',
      acceptedBy: null,
      acceptedAt: null,
      revokedAt: null,
    } satisfies WorkspaceInvitation;
    let invitations: WorkspaceInvitation[] = [
      {
        ...invitation,
        id: 'inv-expired',
        email: 'expired@example.com',
        expiresAt: '2026-01-02T00:00:00.000Z',
      },
      {
        ...invitation,
        id: 'inv-accepted',
        email: 'accepted@example.com',
        acceptedBy: 'accepted-member',
        acceptedAt: '2026-01-02T00:00:00.000Z',
      },
    ];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/auth/context')) return jsonResponse(authContext);
      if (url.endsWith('/api/identity/profile')) {
        const entry = ownerProfile.workspaces[0];
        return jsonResponse({
          ...ownerProfile,
          workspaces: [{ ...entry, workspace: { ...entry.workspace, mode: 'shared' } }],
        });
      }
      if (url.endsWith('/workspaces/local/invitations')) {
        if (init?.method === 'POST') {
          invitations = [...invitations, invitation];
          return jsonResponse({ invitation, token: 'sample-created-code' }, 201);
        }
        return jsonResponse(invitations);
      }
      if (url.endsWith('/invitations/inv-new/resend')) {
        return jsonResponse({ invitation, token: 'sample-replacement-code' }, 201);
      }
      if (url.endsWith('/invitations/inv-new/revoke')) {
        const revoked = { ...invitation, revokedAt: '2026-01-02T00:00:00.000Z' };
        invitations = invitations.map((entry) => (entry.id === revoked.id ? revoked : entry));
        return jsonResponse(revoked);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderMultiUserTab();

    const email = await screen.findByRole('textbox', { name: 'Recipient email' });
    const create = screen.getByRole('button', { name: 'Create invitation' });
    expect(email).toBeRequired();
    expect(create).toBeDisabled();
    expect(await screen.findByText('Expired')).toBeDefined();
    expect(screen.getByText('Accepted')).toBeDefined();
    expect(screen.queryByRole('textbox', { name: 'Invitation code' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Resend invitation for expired@example.com' })
    ).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: 'Resend invitation for accepted@example.com' })
    ).toBeNull();

    fireEvent.change(email, { target: { value: invitation.email } });
    fireEvent.click(create);
    const code = await screen.findByRole('textbox', { name: 'Invitation code' });
    expect(code).toHaveValue('sample-created-code');
    expect(screen.getByText('Pending')).toBeDefined();
    expect(fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')?.[1]?.body).toBe(
      JSON.stringify({ email: invitation.email, role: invitation.role })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Resend invitation for new@example.com' }));
    expect(await screen.findByDisplayValue('sample-replacement-code')).toBeDefined();
    expect(screen.queryByDisplayValue('sample-created-code')).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/identity\/invitations\/inv-new\/resend$/),
      expect.objectContaining({ method: 'POST', body: '{}' })
    );
    expect(window.location.href).not.toContain('sample-replacement-code');
    expect(JSON.stringify(window.localStorage)).not.toContain('sample-replacement-code');

    fireEvent.click(screen.getByRole('button', { name: 'Revoke invitation for new@example.com' }));
    expect(await screen.findByText('Revoked')).toBeDefined();
    await waitFor(() => {
      expect(screen.queryByRole('textbox', { name: 'Invitation code' })).toBeNull();
    });
    expect(
      screen.queryByRole('button', { name: 'Resend invitation for new@example.com' })
    ).toBeNull();
  });

  it('lets a workspace admin confirm or cancel removal without installation privileges', async () => {
    const membership = { ...ownerProfile.workspaces[0].membership, role: 'admin' };
    const peer = {
      ...membership,
      role: 'reviewer',
      userId: 'peer',
      user: { ...ownerProfile.user, id: 'peer', displayName: 'Taylor' },
    };
    const writes: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/auth/context'))
          return jsonResponse({
            ...authContext,
            role: 'read-only',
            permissions: ['workspace:read', 'workspace:members', 'task:read'],
          });
        if (url.endsWith('/identity/profile'))
          return jsonResponse({
            ...ownerProfile,
            workspaces: [{ ...ownerProfile.workspaces[0], membership }],
          });
        if (url.endsWith('/members')) return jsonResponse([peer]);
        if (init?.method === 'DELETE') {
          writes.push(url);
          return jsonResponse(peer);
        }
        return jsonResponse([]);
      })
    );
    renderMultiUserTab();
    const remove = await screen.findByRole('button', { name: 'Remove Taylor' });
    fireEvent.click(remove);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(writes).toEqual([]);
    fireEvent.click(remove);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove access' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toContain('/members/peer?expectedRole=reviewer');
  });
  it('shows invite permission state for read-only workspace members', async () => {
    const readOnlyProfile = {
      ...ownerProfile,
      workspaces: [
        {
          ...ownerProfile.workspaces[0],
          membership: {
            ...ownerProfile.workspaces[0].membership,
            role: 'read-only',
          },
        },
      ],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/auth/context')) {
          return jsonResponse({
            ...authContext,
            role: 'read-only',
            permissions: ['workspace:read', 'task:read', 'settings:read'],
          });
        }
        if (url.endsWith('/api/identity/profile')) return jsonResponse(readOnlyProfile);
        if (url.endsWith('/api/identity/workspaces/local/members')) {
          return jsonResponse([
            {
              ...readOnlyProfile.workspaces[0].membership,
              user: readOnlyProfile.user,
            },
          ]);
        }
        return jsonResponse([]);
      })
    );

    renderMultiUserTab();

    await waitFor(() => {
      expect(screen.getByText('Read-only')).toBeDefined();
      expect(
        screen.getByText('Owner or admin permission is required to view and send invitations.')
      ).toBeDefined();
    });
  });
});
