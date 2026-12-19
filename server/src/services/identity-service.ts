import { disconnectMember } from './session-connections.js';
import { createHash, randomBytes } from 'node:crypto';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../middleware/error-handler.js';
import type { AuthPermission } from '../middleware/auth.js';
import { auditLog, type AuditEvent } from './audit-service.js';
import { ActivityService } from './activity-service.js';
import { SqliteDatabase, type SqliteConnectionOptions } from '../storage/sqlite/database.js';
import {
  WORKSPACE_ROLES,
  SqliteIdentityRepository,
  type IdentityUser,
  type WorkspaceIdentity,
  type WorkspaceInvitation,
  type WorkspaceMembership,
  type WorkspaceRole,
} from '../storage/sqlite/identity-repository.js';

const DEFAULT_INVITATION_TTL_DAYS = 7;
const MANAGER_ROLES = new Set<WorkspaceRole>(['owner', 'admin']);

export interface IdentityActor {
  userId: string;
  role: WorkspaceRole;
  displayName?: string;
  permissions?: AuthPermission[];
  /** Set only from a verified installation-password context. */
  installationOwner?: boolean;
}

export interface CreateInvitationResult {
  invitation: WorkspaceInvitation;
  token: string;
}

export interface IdentityServiceOptions {
  repository?: SqliteIdentityRepository;
  sqliteDatabase?: SqliteDatabase;
  sqliteConnectionOptions?: SqliteConnectionOptions;
  audit?: (event: AuditEvent) => Promise<void>;
  activity?: Pick<ActivityService, 'logActivity'>;
}

export interface ExternalIdentitySession {
  user: IdentityUser;
  workspace: WorkspaceIdentity;
  membership: WorkspaceMembership;
}

export class IdentityService {
  private readonly repository: SqliteIdentityRepository;
  private readonly sqliteDatabase: SqliteDatabase | null = null;
  private readonly ownsSqliteDatabase: boolean = false;
  private readonly audit: (event: AuditEvent) => Promise<void>;
  private readonly activity: Pick<ActivityService, 'logActivity'>;

  constructor(options: IdentityServiceOptions = {}) {
    if (options.repository) {
      this.repository = options.repository;
    } else {
      this.sqliteDatabase =
        options.sqliteDatabase ?? new SqliteDatabase(options.sqliteConnectionOptions);
      this.ownsSqliteDatabase = !options.sqliteDatabase;
      this.sqliteDatabase.open();
      this.repository = new SqliteIdentityRepository(this.sqliteDatabase);
    }

    this.audit = options.audit ?? auditLog;
    this.activity =
      options.activity ??
      new ActivityService({
        storageType: process.env.VERITAS_STORAGE === 'sqlite' ? 'sqlite' : 'file',
        sqliteDatabase: options.sqliteDatabase,
      });
  }

  canInitializePersonalOwner() {
    return this.repository.canInitializePersonalOwner();
  }
  ensureOwnerSetup(input: { displayName?: string; email?: string | null } = {}): {
    user: IdentityUser;
    workspace: WorkspaceIdentity;
    membership: WorkspaceMembership;
  } {
    return this.repository.ensureLocalOwner(input);
  }

  resolveFederatedSession(userId: string, workspaceId: string): ExternalIdentitySession | null {
    const identity = this.resolveActiveMembership(userId, workspaceId);
    return identity?.user.authSubject ? identity : null;
  }

  // One process serves a single SQLite store. Never select a store from a client ID.
  resolveActiveMembership(userId: string, workspaceId: string): ExternalIdentitySession | null {
    if (workspaceId !== 'local') return null;
    const user = this.repository.getUser(userId);
    const workspace = this.repository.getWorkspace(workspaceId);
    const membership = this.repository.getMembership(workspaceId, userId);
    if (
      !user ||
      user.disabledAt ||
      !workspace ||
      workspace.archivedAt ||
      !membership ||
      membership.status !== 'active' ||
      membership.disabledAt
    )
      return null;
    return { user, workspace, membership };
  }

  resolveExternalIdentity(
    input: {
      issuer: string;
      clientId: string;
      subject: string;
      email: string | null;
      emailVerified: boolean;
      displayName: string;
      avatarUrl: string | null;
    },
    link?: { userId: string; workspaceId: string }
  ): ExternalIdentitySession {
    if (link && link.workspaceId !== 'local') throw new ForbiddenError('Unsupported workspace');
    const authSubject = JSON.stringify([input.issuer, input.clientId, input.subject]);
    let user = this.repository.getUserByAuthSubject(authSubject);

    if (user && link && user.id !== link.userId) {
      throw new ForbiddenError('This ChatGPT identity is already linked to another Veritas user');
    }

    if (!user && !link) {
      throw new ForbiddenError(
        'This ChatGPT identity is not linked. Sign in with an existing Veritas method to link it.'
      );
    }

    if (!user && link) {
      const linkUser = this.repository.getUser(link.userId);
      const membership = this.repository.getMembership(link.workspaceId, link.userId);
      if (
        !linkUser ||
        linkUser.disabledAt ||
        !membership ||
        membership.status !== 'active' ||
        membership.disabledAt
      ) {
        throw new ForbiddenError('The authenticated Veritas account cannot be linked');
      }
      if (linkUser.authSubject && linkUser.authSubject !== authSubject) {
        throw new ForbiddenError('This Veritas user is already linked to another identity');
      }
      user = this.repository.bindExternalIdentity({
        userId: linkUser.id,
        authSubject,
      });
    } else if (user) {
      user = this.repository.bindExternalIdentity({
        userId: user.id,
        authSubject,
      });
    }

    if (!user || user.disabledAt) throw new ForbiddenError('Veritas user is disabled');
    const selected = this.resolveActiveMembership(user.id, 'local');
    if (!selected) {
      throw new ForbiddenError('No active Veritas workspace membership');
    }
    return { user, workspace: selected.workspace, membership: selected.membership };
  }

  getProfile(actor: IdentityActor): {
    user: IdentityUser;
    workspaces: Array<{ workspace: WorkspaceIdentity; membership: WorkspaceMembership }>;
  } {
    const user = this.repository.getUser(actor.userId);
    if (!user) throw new NotFoundError('User not found');

    return {
      user,
      workspaces: this.listWorkspaces(actor),
    };
  }

  listWorkspaces(actor: IdentityActor): Array<{
    workspace: WorkspaceIdentity;
    membership: WorkspaceMembership;
  }> {
    const selected = this.resolveActiveMembership(actor.userId, 'local');
    return selected ? [{ workspace: selected.workspace, membership: selected.membership }] : [];
  }

  switchWorkspace(
    workspaceId: string,
    actor: IdentityActor
  ): { workspace: WorkspaceIdentity; membership: WorkspaceMembership } {
    const membership = this.resolveActiveMembership(actor.userId, workspaceId)?.membership;
    if (!membership) {
      throw new ForbiddenError('No active membership for workspace');
    }

    const workspace = this.repository.getWorkspace(workspaceId);
    if (!workspace) throw new NotFoundError('Workspace not found');

    return { workspace, membership };
  }

  listMembers(workspaceId: string, actor: IdentityActor): WorkspaceMembership[] {
    this.assertWorkspaceAccess(workspaceId, actor);
    return this.repository.listMembers(workspaceId);
  }

  listInvitations(workspaceId: string, actor: IdentityActor): WorkspaceInvitation[] {
    this.assertCanManageMembers(workspaceId, actor);
    return this.repository.listInvitations(workspaceId, { includeInactive: true });
  }

  async createInvitation(
    input: {
      workspaceId: string;
      email?: string | null;
      role: WorkspaceRole;
      expiresAt?: string | null;
    },
    actor: IdentityActor
  ): Promise<CreateInvitationResult> {
    const manager = this.assertCanManageMembers(input.workspaceId, actor);
    this.assertAssignableRole(input.role, manager);

    if (this.repository.getWorkspace(input.workspaceId)?.mode === 'shared') {
      if (!input.email?.trim())
        throw new ValidationError('Enter the recipient email for operator verification.');
      if (input.expiresAt && !(Date.parse(input.expiresAt) > Date.now()))
        throw new ValidationError('Choose a future expiry.');
    }
    const token = randomBytes(32).toString('hex');
    const invitation = this.repository.createInvitation({
      workspaceId: input.workspaceId,
      email: input.email,
      role: input.role,
      tokenHash: hashInvitationToken(token),
      invitedBy: actor.userId,
      expiresAt: input.expiresAt ?? defaultInvitationExpiry(),
    });

    await this.recordIdentityChange('identity.invitation.create', actor, input.workspaceId, {
      invitationId: invitation.id,
      email: invitation.email,
      role: invitation.role,
    });

    return { invitation, token };
  }

  async resendInvitation(id: string, actor: IdentityActor): Promise<CreateInvitationResult> {
    const previous = this.repository.getInvitation(id);
    if (!previous) throw new NotFoundError('Invitation not found');
    const manager = this.assertCanManageMembers(previous.workspaceId, actor);
    this.assertAssignableRole(previous.role, manager);
    if (previous.acceptedAt || previous.revokedAt || !previous.email || previous.email.length > 254)
      throw new ValidationError('Create a new invitation instead.');
    const token = randomBytes(32).toString('hex');
    const invitation = this.repository.replaceInvitation(
      previous,
      actor.userId,
      hashInvitationToken(token),
      defaultInvitationExpiry()
    );
    await this.recordIdentityChange('identity.invitation.create', actor, previous.workspaceId, {
      invitationId: invitation.id,
      replaces: id,
      role: invitation.role,
    });
    return { invitation, token };
  }

  async acceptInvitation(input: {
    token: string;
    displayName?: string | null;
    email?: string | null;
  }): Promise<{
    invitation: WorkspaceInvitation;
    user: IdentityUser;
    membership: WorkspaceMembership;
  }> {
    const tokenHash = hashInvitationToken(input.token);
    const invitation = this.repository.getInvitationByTokenHash(tokenHash);
    if (!invitation) throw new NotFoundError('Invitation not found');
    if (this.repository.getWorkspace(invitation.workspaceId)?.mode === 'shared')
      throw new ForbiddenError(
        'Ask the server operator to verify the recipient and accept this invitation offline.'
      );
    if (invitation.role === 'agent')
      throw new ValidationError('Use device or API credentials for agents.');
    if (invitation.revokedAt) throw new ValidationError('Invitation has been revoked');
    if (invitation.acceptedAt) throw new ValidationError('Invitation has already been accepted');
    if (Date.parse(invitation.expiresAt) <= Date.now()) {
      throw new ValidationError('Invitation has expired');
    }

    if (
      invitation.workspaceId !== 'local' ||
      (input.email &&
        input.email.trim().toLowerCase() !== invitation.email?.trim().toLowerCase()) ||
      (invitation.email && this.repository.getUserByEmail(invitation.email))
    ) {
      throw new ForbiddenError('Invitation requires a new matching recipient');
    }
    const result = this.repository.acceptInvitation({
      tokenHash,
      displayName: input.displayName,
      email: input.email,
    });

    await this.recordIdentityChange(
      'identity.invitation.accept',
      {
        userId: result.user.id,
        role: result.membership.role,
        displayName: result.user.displayName,
      },
      result.invitation.workspaceId,
      {
        invitationId: result.invitation.id,
        role: result.membership.role,
      }
    );

    return result;
  }

  async revokeInvitation(invitationId: string, actor: IdentityActor): Promise<WorkspaceInvitation> {
    const existing = this.repository.getInvitation(invitationId);
    if (!existing) throw new NotFoundError('Invitation not found');

    const manager = this.assertCanManageMembers(existing.workspaceId, actor);
    if (existing.role !== 'agent') this.assertAssignableRole(existing.role, manager);
    const invitation = this.repository.revokeInvitation(invitationId);
    if (!invitation) throw new ValidationError('Invitation cannot be revoked');

    await this.recordIdentityChange('identity.invitation.revoke', actor, invitation.workspaceId, {
      invitationId,
    });

    return invitation;
  }

  async updateMemberRole(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
    actor: IdentityActor,
    expectedRole?: WorkspaceRole
  ): Promise<WorkspaceMembership> {
    const { existing, membership } = this.repository.withMembershipWrite(() => {
      const manager = this.assertCanManageMembers(workspaceId, actor);
      this.assertAssignableRole(role, manager);

      const existing = this.repository.getMembership(workspaceId, userId);
      if (!existing || existing.status !== 'active') throw new NotFoundError('Member not found');
      if (existing.role !== 'agent') this.assertAssignableRole(existing.role, manager);
      if (expectedRole && expectedRole !== existing.role)
        throw new ConflictError('Role changed. Refresh members before confirming.');
      if (existing.role === 'agent')
        throw new ValidationError('Agent identities cannot become people.');
      if (
        existing.role === 'owner' &&
        role !== 'owner' &&
        this.repository.countActiveOwners(workspaceId) <= 1
      ) {
        throw new ValidationError('Cannot remove the last workspace owner role');
      }

      const membership = this.repository.updateMembershipRole(workspaceId, userId, role);
      if (!membership) throw new NotFoundError('Member not found');
      return { existing, membership };
    });

    if (existing.role !== role) disconnectMember(workspaceId, userId);
    await this.recordIdentityChange('identity.member.role_update', actor, workspaceId, {
      userId,
      previousRole: existing.role,
      role,
    });

    return membership;
  }

  async removeMember(
    workspaceId: string,
    userId: string,
    actor: IdentityActor,
    expectedRole?: WorkspaceRole
  ): Promise<WorkspaceMembership> {
    const { existing, membership } = this.repository.withMembershipWrite(() => {
      const manager = this.assertCanManageMembers(workspaceId, actor);

      const existing = this.repository.getMembership(workspaceId, userId);
      if (!existing || existing.status !== 'active') throw new NotFoundError('Member not found');
      if (existing.role !== 'agent') this.assertAssignableRole(existing.role, manager);
      if (expectedRole && expectedRole !== existing.role)
        throw new ConflictError('Role changed. Refresh members before confirming.');

      if (existing.role === 'owner' && this.repository.countActiveOwners(workspaceId) <= 1) {
        throw new ValidationError('Cannot remove the last workspace owner');
      }

      const membership = this.repository.removeMembership(workspaceId, userId);
      if (!membership) throw new NotFoundError('Member not found');
      return { existing, membership };
    });

    disconnectMember(workspaceId, userId);
    await this.recordIdentityChange('identity.member.remove', actor, workspaceId, {
      userId,
      role: existing.role,
    });

    return membership;
  }

  close(): void {
    if (this.ownsSqliteDatabase) {
      this.sqliteDatabase?.close();
    }
  }

  private assertWorkspaceAccess(workspaceId: string, actor: IdentityActor): void {
    const membership = this.resolveActiveMembership(actor.userId, workspaceId)?.membership;
    if (!membership) {
      throw new ForbiddenError('No active membership for workspace');
    }
  }

  private assertCanManageMembers(workspaceId: string, actor: IdentityActor): WorkspaceRole {
    const current = this.resolveActiveMembership(actor.userId, workspaceId)?.membership.role;
    if (!current || !MANAGER_ROLES.has(current) || !MANAGER_ROLES.has(actor.role)) {
      throw new ForbiddenError('Only workspace owners and admins can manage members');
    }
    return current === 'owner' && actor.role === 'owner' ? 'owner' : 'admin';
  }

  private assertAssignableRole(role: WorkspaceRole, manager: WorkspaceRole): void {
    if (role === 'agent') throw new ValidationError('Use device or API credentials for agents.');
    if (!WORKSPACE_ROLES.includes(role)) {
      throw new ValidationError('Invalid workspace role');
    }
    if (role === 'owner' && manager !== 'owner') {
      throw new ForbiddenError('Only owners can assign the owner role');
    }
  }

  private async recordIdentityChange(
    action: string,
    actor: IdentityActor,
    workspaceId: string,
    details: Record<string, unknown>
  ): Promise<void> {
    await this.audit({
      action,
      actor: actor.displayName || actor.userId,
      resource: workspaceId,
      details: { ...details, actorId: actor.userId },
    });

    await this.activity.logActivity(
      'membership_updated',
      `workspace:${workspaceId}`,
      `Workspace ${workspaceId}`,
      {
        action,
        actor: actor.userId,
        ...details,
      }
    );
  }
}

let identityService: IdentityService | null = null;

export function getIdentityService(): IdentityService {
  if (!identityService) {
    identityService = new IdentityService();
  }
  return identityService;
}

export function resetIdentityServiceForTests(): void {
  identityService?.close();
  identityService = null;
}

export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function isWorkspaceRole(value: string): value is WorkspaceRole {
  return (WORKSPACE_ROLES as readonly string[]).includes(value);
}

function defaultInvitationExpiry(): string {
  const expiresAt = new Date();
  expiresAt.setUTCDate(expiresAt.getUTCDate() + DEFAULT_INVITATION_TTL_DAYS);
  return expiresAt.toISOString();
}
