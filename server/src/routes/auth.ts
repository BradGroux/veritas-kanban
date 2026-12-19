import { authAllowsLocalAgentControls } from '../middleware/local-agent-capability.js';
import { disconnectSessions } from '../services/session-connections.js';
import { Router, Request, Response, type NextFunction, type IRouter } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { z } from 'zod';
import { asyncHandler } from '../middleware/async-handler.js';
import {
  getSecurityConfig,
  initializeOwnerSecurity,
  getJwtSecret,
  getValidJwtSecrets,
  getSessionVersion,
  nextSessionVersion,
  saveSecurityConfig,
  SecurityConfig,
  generateRecoveryKey,
  hashRecoveryKey,
  rotateJwtSecret,
  getJwtRotationStatus,
} from '../config/security.js';
import {
  authenticate,
  authorize,
  hasPermission,
  verifySessionJwtToken,
  type AuthenticatedRequest,
  type AuthPermission,
} from '../middleware/auth.js';
import { allowsFederatedStore, isDirectLocalOwnerRequest } from '../utils/direct-loopback.js';
import { ValidationError } from '../middleware/error-handler.js';
import { authStatusRateLimit } from '../middleware/rate-limit.js';
import { auditLog } from '../services/audit-service.js';
import { getIdentityService } from '../services/identity-service.js';
import { SCOPED_API_TOKEN_PERMISSIONS } from '../services/api-token-service.js';
import {
  getDeviceSessionService,
  type ExchangeDevicePairingInput,
} from '../services/device-session-service.js';
import { getDesktopSetupContext } from '../services/desktop-setup-context-service.js';
import {
  consumeOpenAiOidcTransaction,
  getOpenAiOidcService,
  isOpenAiOidcConfigured,
  storeOpenAiOidcTransaction,
} from '../services/openai-oidc-service.js';

const router: IRouter = Router();

// Validation schemas
const setupSchema = z.object({
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

const loginSchema = z.object({
  password: z.string().min(1, 'Password is required'),
  rememberMe: z.boolean().optional(),
});

const recoverSchema = z.object({
  recoveryKey: z.string().min(1, 'Recovery key is required'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters'),
});

const rotateSecretSchema = z
  .object({
    gracePeriodDays: z.number().min(0).max(90).optional(),
  })
  .optional()
  .default({});

const acceptInvitationSchema = z.object({
  token: z.string().min(32),
  displayName: z.string().min(1).max(120).optional(),
  email: z.string().email().optional(),
});

const devicePairingPayloadSchema = z.object({
  code: z.string().min(6).max(120).optional(),
  nonce: z.string().min(16).max(128).optional(),
  signedAt: z.string().datetime().optional(),
  signature: z.string().min(16).max(256).optional(),
  clientId: z.string().trim().min(1).max(160).optional(),
  clientMode: z
    .enum(['desktop-remote', 'desktop-local', 'mobile-pwa', 'browser', 'cli'])
    .optional(),
  capabilities: z.array(z.string().trim().min(1).max(80)).optional(),
  scopes: z.array(z.enum(SCOPED_API_TOKEN_PERMISSIONS)).optional(),
});

const redeemPairingCodeSchema = devicePairingPayloadSchema.extend({
  pairingCode: z.string().min(6).max(120).optional(),
  payload: devicePairingPayloadSchema.optional(),
});

type RedeemPairingCodeBody = z.infer<typeof redeemPairingCodeSchema>;

function pairingExchangeInputFromBody(body: RedeemPairingCodeBody): ExchangeDevicePairingInput {
  const payload = body.payload ?? {};
  return {
    code: requiredPairingField(payload.code ?? body.code ?? body.pairingCode, 'code'),
    nonce: requiredPairingField(payload.nonce ?? body.nonce, 'nonce'),
    signedAt: requiredPairingField(payload.signedAt ?? body.signedAt, 'signedAt'),
    signature: requiredPairingField(payload.signature ?? body.signature, 'signature'),
    clientId: body.clientId ?? payload.clientId,
    clientMode: body.clientMode ?? payload.clientMode,
    capabilities: body.capabilities ?? payload.capabilities,
    scopes: (body.scopes ?? payload.scopes) as AuthPermission[] | undefined,
  };
}

function requiredPairingField(value: string | undefined, field: string): string {
  if (!value) {
    throw new ValidationError('Invalid pairing request', [{ path: field, message: 'Required' }]);
  }
  return value;
}

// Constants
const SALT_ROUNDS = process.env.NODE_ENV === 'test' ? 4 : 12;
const JWT_EXPIRY_DEFAULT = '24h';
const JWT_EXPIRY_REMEMBER = '30d';
const OPENAI_TRANSACTION_COOKIE = 'veritas_openai_oidc_txn';
const OPENAI_TRANSACTION_MAX_AGE_MS = 10 * 60 * 1000;

// Rate limiting for login attempts (in-memory, resets on restart)
const loginAttempts = new Map<string, { count: number; lastAttempt: number }>();
const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 30000; // 30 seconds

function checkRateLimit(ip: string): { allowed: boolean; retryAfter?: number } {
  const now = Date.now();
  const attempts = loginAttempts.get(ip);

  if (!attempts) {
    return { allowed: true };
  }

  // Reset if lockout expired
  if (now - attempts.lastAttempt > LOCKOUT_MS) {
    loginAttempts.delete(ip);
    return { allowed: true };
  }

  if (attempts.count >= MAX_ATTEMPTS) {
    const retryAfter = Math.ceil((LOCKOUT_MS - (now - attempts.lastAttempt)) / 1000);
    return { allowed: false, retryAfter };
  }

  return { allowed: true };
}

function recordFailedAttempt(ip: string): void {
  const now = Date.now();
  const attempts = loginAttempts.get(ip) || { count: 0, lastAttempt: now };
  attempts.count++;
  attempts.lastAttempt = now;
  loginAttempts.set(ip, attempts);
}

function clearAttempts(ip: string): void {
  loginAttempts.delete(ip);
}

function stringQueryValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function timingSafeStringEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return (
    leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function canInitializeOwner(req: Request): boolean {
  if (isDirectLocalOwnerRequest(req)) return true;
  const adminKey = process.env.VERITAS_ADMIN_KEY;
  const bearer = req.get('authorization');
  const provided = bearer?.startsWith('Bearer ') ? bearer.slice(7) : req.get('x-api-key');
  return Boolean(adminKey && provided && timingSafeStringEqual(provided, adminKey));
}

function requireLocalPasswordTransport(req: Request, res: Response, next: NextFunction): void {
  if (isDirectLocalOwnerRequest(req)) {
    next();
    return;
  }
  res.status(403).json({
    code: 'LOCAL_PASSWORD_REQUIRED',
    error: 'Password sessions require a direct local connection.',
  });
}

function transactionIdFromCookie(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  for (const secret of getValidJwtSecrets()) {
    try {
      const payload = jwt.verify(value, secret, { algorithms: ['HS256'] });
      if (
        typeof payload !== 'string' &&
        payload.type === 'openai-oidc-browser' &&
        typeof payload.transactionId === 'string'
      ) {
        return payload.transactionId;
      }
    } catch {
      // Try the next still-valid signing secret during key rotation.
    }
  }
  return null;
}

// ============ Routes ============

/**
 * @openapi
 * /api/auth/status:
 *   get:
 *     summary: Check auth status
 *     description: Check whether initial setup is required and whether the current session is authenticated.
 *     tags: [Auth]
 *     security: []
 *     responses:
 *       200:
 *         description: Auth status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 needsSetup: { type: boolean, description: 'True if no password has been set yet' }
 *                 authenticated: { type: boolean, description: 'True if current session is valid' }
 *                 sessionExpiry: { type: string, format: date-time, nullable: true }
 *                 authEnabled: { type: boolean }
 *                 setupContext:
 *                   type: object
 *                   description: Present only during password setup in the local desktop runtime.
 *                   properties:
 *                     storageMode: { type: string, enum: [sqlite] }
 *                     hasExistingData: { type: boolean }
 *                     counts:
 *                       type: object
 *                       properties:
 *                         tasks: { type: integer }
 *                         squadMessages: { type: integer }
 *                         telemetryEvents: { type: integer }
 *                         workflowDefinitions: { type: integer }
 *                         workflowRuns: { type: integer }
 */
router.get(
  '/status',
  authStatusRateLimit,
  asyncHandler(async (req: Request, res: Response) => {
    const config = getSecurityConfig();
    const needsSetup = !config.passwordHash;

    // Check for existing JWT
    let authenticated = false;
    let team: import('@veritas-kanban/shared').AuthStatus['team'];
    res.setHeader('Cache-Control', 'private, no-store');
    let sessionExpiry: string | null = null;

    const token = req.cookies?.veritas_session;
    if (token && !needsSetup) {
      const verified = verifySessionJwtToken(token);
      if (verified.valid && verified.payload) {
        const payload = verified.payload;
        if (payload.sessionKind !== 'openai-oidc') {
          authenticated = isDirectLocalOwnerRequest(req);
        } else if (
          typeof payload.userId === 'string' &&
          typeof payload.workspaceId === 'string' &&
          allowsFederatedStore(req)
        ) {
          const identity = getIdentityService().resolveFederatedSession(
            payload.userId,
            payload.workspaceId
          );
          if (identity) {
            authenticated = true;
            team = {
              workspaceId: identity.workspace.id,
              userId: identity.user.id,
              role: identity.membership.role,
              createdAt: identity.workspace.createdAt,
            };
          }
        }
        if (authenticated && verified.payload.exp) {
          sessionExpiry = new Date(verified.payload.exp * 1000).toISOString();
        }
      }
    }

    const operator = canInitializeOwner(req);
    res.json({
      ...(!authenticated && !isDirectLocalOwnerRequest(req)
        ? { browserPassword: false, remoteBrowserDisabled: true }
        : {}),
      ...(team ? { team } : {}),
      needsSetup: needsSetup && operator,
      authenticated,
      sessionExpiry,
      authEnabled: operator || authenticated ? config.authEnabled !== false : true,
      openaiSignInEnabled: isOpenAiOidcConfigured(),
      ...(needsSetup && operator ? { setupContext: getDesktopSetupContext() } : {}),
    });
  })
);

router.get('/openai/status', (_req: Request, res: Response) => {
  res.json({ enabled: isOpenAiOidcConfigured(), capability: 'identity' });
});

router.get(
  '/openai/start',
  asyncHandler(async (_req: Request, res: Response) => {
    if (!isOpenAiOidcConfigured()) {
      res.status(404).json({ code: 'OPENAI_SIGN_IN_DISABLED', message: 'Sign in is not enabled' });
      return;
    }
    const { authorizationUrl, transaction } = await getOpenAiOidcService().begin();
    const transactionId = storeOpenAiOidcTransaction(transaction);
    const transactionCookie = jwt.sign(
      { type: 'openai-oidc-browser', transactionId },
      getJwtSecret(),
      { algorithm: 'HS256', expiresIn: '10m' }
    );
    res.cookie(OPENAI_TRANSACTION_COOKIE, transactionCookie, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' || transaction.redirectUri.startsWith('https:'),
      sameSite: 'lax',
      maxAge: OPENAI_TRANSACTION_MAX_AGE_MS,
      path: '/api/auth/openai/callback',
    });
    res.redirect(302, authorizationUrl);
  })
);

router.get(
  '/openai/link/start',
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!isOpenAiOidcConfigured()) {
      res.status(404).json({ code: 'OPENAI_SIGN_IN_DISABLED', message: 'Sign in is not enabled' });
      return;
    }
    if (
      req.auth?.authMethod !== 'session' ||
      req.auth.actorType !== 'user' ||
      !req.auth.userId ||
      !req.auth.workspaceId
    ) {
      res.status(403).json({
        code: 'USER_SESSION_REQUIRED',
        message: 'Sign in with an existing Veritas user session before linking ChatGPT',
      });
      return;
    }
    const { authorizationUrl, transaction } = await getOpenAiOidcService().begin();
    const transactionId = storeOpenAiOidcTransaction({
      ...transaction,
      linkUserId: req.auth.userId,
      linkWorkspaceId: req.auth.workspaceId,
    });
    const transactionCookie = jwt.sign(
      { type: 'openai-oidc-browser', transactionId },
      getJwtSecret(),
      { algorithm: 'HS256', expiresIn: '10m' }
    );
    res.cookie(OPENAI_TRANSACTION_COOKIE, transactionCookie, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' || transaction.redirectUri.startsWith('https:'),
      sameSite: 'lax',
      maxAge: OPENAI_TRANSACTION_MAX_AGE_MS,
      path: '/api/auth/openai/callback',
    });
    res.redirect(302, authorizationUrl);
  })
);

router.get(
  '/openai/callback',
  asyncHandler(async (req: Request, res: Response) => {
    const transactionId = transactionIdFromCookie(req.cookies?.[OPENAI_TRANSACTION_COOKIE]);
    const transaction = transactionId ? consumeOpenAiOidcTransaction(transactionId) : null;
    res.clearCookie(OPENAI_TRANSACTION_COOKIE, {
      httpOnly: true,
      secure:
        process.env.NODE_ENV === 'production' ||
        transaction?.redirectUri.startsWith('https:') ||
        req.secure,
      sameSite: 'lax',
      path: '/api/auth/openai/callback',
    });

    const state = stringQueryValue(req.query.state);
    if (!transaction || !state || !timingSafeStringEqual(transaction.state, state)) {
      res.status(400).json({ code: 'INVALID_OAUTH_STATE', message: 'Sign-in state was invalid' });
      return;
    }
    const oauthError = stringQueryValue(req.query.error);
    if (oauthError) {
      res.status(400).json({ code: 'OPENAI_SIGN_IN_DENIED', message: 'Sign in was not completed' });
      return;
    }
    const code = stringQueryValue(req.query.code);
    if (!code) {
      res
        .status(400)
        .json({ code: 'MISSING_AUTHORIZATION_CODE', message: 'Sign in was incomplete' });
      return;
    }

    const identity = await getOpenAiOidcService().complete(code, transaction);
    const linked = getIdentityService().resolveExternalIdentity(
      identity,
      transaction.linkUserId && transaction.linkWorkspaceId
        ? { userId: transaction.linkUserId, workspaceId: transaction.linkWorkspaceId }
        : undefined
    );
    const role = 'read-only'; // Effective grants come from live membership.
    const config = getSecurityConfig();
    const token = jwt.sign(
      {
        type: 'session',
        sessionKind: 'openai-oidc',
        userId: linked.user.id,
        workspaceId: linked.workspace.id,
        role,
        sessionVersion: getSessionVersion(config),
      },
      getJwtSecret(),
      { algorithm: 'HS256', expiresIn: JWT_EXPIRY_DEFAULT }
    );
    res.cookie('veritas_session', token, {
      httpOnly: true,
      secure:
        process.env.NODE_ENV === 'production' || req.secure || !isDirectLocalOwnerRequest(req),
      sameSite: 'strict',
      maxAge: 24 * 60 * 60 * 1000,
      path: '/',
    });
    await auditLog({
      action: 'auth.openai.login',
      actor: linked.user.id,
      resource: linked.workspace.id,
      details: { identityProvider: 'openai', role },
    });
    res.redirect(302, '/');
  })
);

/**
 * @openapi
 * /api/auth/context:
 *   get:
 *     summary: Return current authenticated API context
 *     description: Returns non-secret auth metadata for CLI/MCP scoped token preflight.
 *     tags: [Auth]
 *     responses:
 *       200:
 *         description: Current auth context
 *       401:
 *         description: Authentication required
 */
router.get(
  '/context',
  authStatusRateLimit,
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.set('Cache-Control', 'private, no-store');
    res.json({
      role: req.auth?.role,
      keyName: req.auth?.keyName,
      isLocalhost: req.auth?.isLocalhost,
      userId: req.auth?.userId,
      workspaceId: req.auth?.workspaceId,
      actorType: req.auth?.actorType,
      authMethod: req.auth?.authMethod,
      tokenName: req.auth?.tokenName,
      permissions:
        req.auth?.permissions?.filter((permission) => hasPermission(req.auth, permission)) ?? [],
      localAgentControls: authAllowsLocalAgentControls(req.auth),
      deviceSessionId: req.auth?.deviceSessionId,
      deviceId: req.auth?.deviceId,
      clientId: req.auth?.clientId,
      clientMode: req.auth?.clientMode,
      capabilities: req.auth?.capabilities,
      degradedReason: req.auth?.degradedReason,
    });
  })
);

/**
 * @openapi
 * /api/auth/device-pairing/exchange:
 *   post:
 *     summary: Redeem a short-lived pairing code for a device session
 *     tags: [Auth]
 *     security: []
 *     responses:
 *       201:
 *         description: Device session created. The secret is returned once.
 */
router.post(
  '/device-pairing/exchange',
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = redeemPairingCodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'Invalid pairing request',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
      return;
    }

    const result = await getDeviceSessionService().exchangePairingCode(
      pairingExchangeInputFromBody(parsed.data)
    );
    res.status(201).json(result);
  })
);

router.post(
  '/pairing/redeem',
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = redeemPairingCodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'Invalid pairing request',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
      return;
    }

    const result = await getDeviceSessionService().exchangePairingCode(
      pairingExchangeInputFromBody(parsed.data)
    );
    res.status(201).json(result);
  })
);

/**
 * @openapi
 * /api/auth/setup:
 *   post:
 *     summary: First-time password setup
 *     description: >
 *       Set the initial admin password. Only allowed when no password has been configured yet.
 *       Returns a recovery key that should be saved securely (only shown once).
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/AuthSetupInput'
 *     responses:
 *       200:
 *         description: Password set successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 recoveryKey: { type: string, description: 'One-time recovery key — save it!' }
 *                 message: { type: string }
 *       400:
 *         description: Password already configured or invalid input
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post(
  '/setup',
  asyncHandler(async (req: Request, res: Response) => {
    if (!canInitializeOwner(req)) {
      res.status(403).json({
        error:
          'Initialize the owner on the server locally or authenticate with the installation administrator key.',
        code: 'SETUP_OPERATOR_REQUIRED',
      });
      return;
    }

    const config = getSecurityConfig();

    if (
      process.env.VERITAS_STORAGE === 'sqlite' &&
      !getIdentityService().canInitializePersonalOwner()
    ) {
      res.status(403).json({
        error: 'This workspace requires offline account administration.',
        code: 'SETUP_OPERATOR_REQUIRED',
      });
      return;
    }

    // Only allow setup if no password exists
    if (config.passwordHash) {
      res.status(400).json({
        error: 'Password already configured',
        code: 'ALREADY_SETUP',
      });
      return;
    }

    // Validate request body with Zod
    const parseResult = setupSchema.safeParse(req.body);
    if (!parseResult.success) {
      const firstError = parseResult.error.issues[0];
      const isPasswordMissing = !req.body?.password || typeof req.body.password !== 'string';
      res.status(400).json({
        error: firstError.message,
        code: isPasswordMissing ? 'MISSING_PASSWORD' : 'PASSWORD_TOO_SHORT',
        details: parseResult.error.issues.map((e) => ({
          path: e.path.join('.'),
          message: e.message,
        })),
      });
      return;
    }

    const { password } = parseResult.data;

    // Hash password
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

    // Generate recovery key
    const recoveryKey = generateRecoveryKey();
    const recoveryKeyHash = await hashRecoveryKey(recoveryKey);

    let identity: unknown;
    const initialized = initializeOwnerSecurity((current) => {
      if (process.env.VERITAS_STORAGE === 'sqlite') {
        identity = getIdentityService().ensureOwnerSetup();
      }
      return {
        ...current,
        passwordHash,
        recoveryKeyHash,
        authEnabled: true,
        sessionVersion: getSessionVersion(current),
        setupCompletedAt: new Date().toISOString(),
        ...(!process.env.VERITAS_JWT_SECRET && {
          jwtSecret: crypto.randomBytes(64).toString('hex'),
        }),
      };
    });
    if (!initialized) {
      res.status(400).json({ error: 'Password already configured', code: 'ALREADY_SETUP' });
      return;
    }

    disconnectSessions(
      (auth) => auth.authMethod === 'disabled' || auth.authMethod === 'localhost-bypass'
    );
    // Return recovery key (only time it's shown in plaintext)
    res.json({
      success: true,
      recoveryKey,
      identity,
      message: 'Password set successfully. Save your recovery key!',
    });
  })
);

router.post(
  '/invitations/accept',
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = acceptInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid invitation request',
        code: 'INVALID_INVITATION_REQUEST',
        details: parsed.error.issues.map((e) => ({
          path: e.path.join('.'),
          message: e.message,
        })),
      });
      return;
    }

    const result = await getIdentityService().acceptInvitation(parsed.data);
    res.status(201).json(result);
  })
);

/**
 * @openapi
 * /api/auth/login:
 *   post:
 *     summary: Login with password
 *     description: >
 *       Authenticate with the admin password. On success, sets an httpOnly session cookie.
 *       Rate-limited to 5 attempts per 30 seconds per IP.
 *     tags: [Auth]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/LoginInput'
 *     responses:
 *       200:
 *         description: Login successful — session cookie set
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 expiresAt: { type: string, format: date-time }
 *       400:
 *         description: Password not configured
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Invalid password
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       429:
 *         description: Rate limited — too many login attempts
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error: { type: string }
 *                 code: { type: string }
 *                 retryAfter: { type: number, description: 'Seconds until retry is allowed' }
 */
router.post(
  '/login',
  requireLocalPasswordTransport,
  asyncHandler(async (req: Request, res: Response) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';

    // Check rate limit
    const rateCheck = checkRateLimit(ip);
    if (!rateCheck.allowed) {
      res.status(429).json({
        error: 'Too many login attempts',
        code: 'RATE_LIMITED',
        retryAfter: rateCheck.retryAfter,
      });
      return;
    }

    const config = getSecurityConfig();

    if (!config.passwordHash) {
      res.status(400).json({
        error: 'Password not configured. Run setup first.',
        code: 'NOT_SETUP',
      });
      return;
    }

    // Validate request body with Zod
    const loginParsed = loginSchema.safeParse(req.body);
    if (!loginParsed.success) {
      res.status(400).json({
        error: 'Password is required',
        code: 'MISSING_PASSWORD',
        details: loginParsed.error.issues.map((e) => ({
          path: e.path.join('.'),
          message: e.message,
        })),
      });
      return;
    }

    const { password, rememberMe } = loginParsed.data;

    // Verify password
    const valid = await bcrypt.compare(password, config.passwordHash);

    if (!valid) {
      recordFailedAttempt(ip);
      await auditLog({
        action: 'auth.failed',
        actor: 'anonymous',
        details: { ip, userAgent: req.headers['user-agent'] },
      });
      res.status(401).json({
        error: 'Invalid password',
        code: 'INVALID_PASSWORD',
      });
      return;
    }

    // Clear failed attempts on success
    clearAttempts(ip);

    // Generate JWT
    const expiryStr = rememberMe
      ? JWT_EXPIRY_REMEMBER
      : config.sessionTimeout || JWT_EXPIRY_DEFAULT;
    const token = jwt.sign(
      {
        type: 'session',
        iat: Math.floor(Date.now() / 1000),
        sessionVersion: getSessionVersion(config),
      },
      getJwtSecret(),
      { expiresIn: expiryStr as jwt.SignOptions['expiresIn'] }
    );

    // Set cookie
    const maxAge = rememberMe ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    res.cookie('veritas_session', token, {
      httpOnly: true,
      secure:
        process.env.NODE_ENV === 'production' || req.secure || !isDirectLocalOwnerRequest(req),
      sameSite: 'strict',
      maxAge,
      path: '/',
    });

    await auditLog({
      action: 'auth.login',
      actor: 'admin',
      details: { ip, userAgent: req.headers['user-agent'], rememberMe: !!rememberMe },
    });

    res.json({
      success: true,
      expiresAt: new Date(Date.now() + maxAge).toISOString(),
    });
  })
);

/**
 * POST /api/auth/logout
 * Clear session
 */
router.post(
  '/logout',
  asyncHandler(async (req: Request, res: Response) => {
    res.clearCookie('veritas_session', {
      httpOnly: true,
      secure:
        process.env.NODE_ENV === 'production' || req.secure || !isDirectLocalOwnerRequest(req),
      sameSite: 'strict',
      path: '/',
    });

    await auditLog({
      action: 'auth.logout',
      actor: 'admin',
      details: { ip: req.ip || req.socket.remoteAddress },
    });

    res.json({ success: true });
  })
);

/**
 * POST /api/auth/recover
 * Reset password using recovery key
 */
router.post(
  '/recover',
  requireLocalPasswordTransport,
  asyncHandler(async (req: Request, res: Response) => {
    const config = getSecurityConfig();

    if (!config.recoveryKeyHash) {
      res.status(400).json({
        error: 'No recovery key configured',
        code: 'NO_RECOVERY_KEY',
      });
      return;
    }

    // Validate request body with Zod
    const recoverParsed = recoverSchema.safeParse(req.body);
    if (!recoverParsed.success) {
      const firstError = recoverParsed.error.issues[0];
      const isRecoveryKeyMissing =
        !req.body?.recoveryKey || typeof req.body.recoveryKey !== 'string';
      res.status(400).json({
        error: firstError.message,
        code: isRecoveryKeyMissing ? 'MISSING_RECOVERY_KEY' : 'INVALID_NEW_PASSWORD',
        details: recoverParsed.error.issues.map((e) => ({
          path: e.path.join('.'),
          message: e.message,
        })),
      });
      return;
    }

    const { recoveryKey, newPassword } = recoverParsed.data;

    // Verify recovery key
    const recoveryKeyHash = await hashRecoveryKey(recoveryKey);

    // Timing-safe comparison to prevent side-channel attacks
    const storedBuf = Buffer.from(config.recoveryKeyHash, 'hex');
    const inputBuf = Buffer.from(recoveryKeyHash, 'hex');
    const valid =
      storedBuf.length === inputBuf.length && crypto.timingSafeEqual(storedBuf, inputBuf);

    if (!valid) {
      res.status(401).json({
        error: 'Invalid recovery key',
        code: 'INVALID_RECOVERY_KEY',
      });
      return;
    }

    // Hash new password
    const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);

    // Generate new recovery key
    const newRecoveryKey = generateRecoveryKey();
    const newRecoveryKeyHash = await hashRecoveryKey(newRecoveryKey);

    // Build config and revoke existing sessions regardless of JWT secret source.
    const updatedConfig: SecurityConfig = {
      ...config,
      passwordHash,
      recoveryKeyHash: newRecoveryKeyHash,
      lastPasswordChange: new Date().toISOString(),
      sessionVersion: nextSessionVersion(config),
    };

    // Rotate file-based secret if no env var (invalidates all existing sessions)
    if (!process.env.VERITAS_JWT_SECRET) {
      updatedConfig.jwtSecret = crypto.randomBytes(64).toString('hex');
    }

    // Save config
    saveSecurityConfig(updatedConfig);
    disconnectSessions((auth) => auth.authMethod === 'session');

    res.json({
      success: true,
      recoveryKey: newRecoveryKey,
      message: 'Password reset successfully. Save your new recovery key!',
    });
  })
);

/**
 * POST /api/auth/change-password
 * Change password (requires current password)
 */
router.post(
  '/change-password',
  requireLocalPasswordTransport,
  asyncHandler(async (req: Request, res: Response) => {
    const config = getSecurityConfig();

    if (!config.passwordHash) {
      res.status(400).json({
        error: 'Password not configured',
        code: 'NOT_SETUP',
      });
      return;
    }

    // Validate request body with Zod
    const changeParsed = changePasswordSchema.safeParse(req.body);
    if (!changeParsed.success) {
      const firstError = changeParsed.error.issues[0];
      const isCurrentMissing =
        !req.body?.currentPassword || typeof req.body.currentPassword !== 'string';
      res.status(400).json({
        error: firstError.message,
        code: isCurrentMissing ? 'MISSING_CURRENT_PASSWORD' : 'INVALID_NEW_PASSWORD',
        details: changeParsed.error.issues.map((e) => ({
          path: e.path.join('.'),
          message: e.message,
        })),
      });
      return;
    }

    const { currentPassword, newPassword } = changeParsed.data;

    // Verify current password
    const valid = await bcrypt.compare(currentPassword, config.passwordHash);

    if (!valid) {
      res.status(401).json({
        error: 'Current password is incorrect',
        code: 'INVALID_CURRENT_PASSWORD',
      });
      return;
    }

    // Hash new password
    const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);

    // Save config
    saveSecurityConfig({
      ...config,
      passwordHash,
      lastPasswordChange: new Date().toISOString(),
      sessionVersion: nextSessionVersion(config),
    });
    disconnectSessions((auth) => auth.authMethod === 'session');

    res.json({
      success: true,
      message: 'Password changed successfully',
    });
  })
);

// ============ JWT Secret Rotation (Admin-Only) ============

/**
 * POST /api/auth/rotate-secret
 * Rotate the JWT signing secret. Requires admin authentication.
 * Old secrets are kept for a configurable grace period (default 7 days)
 * so existing sessions continue to work.
 *
 * Body (optional):
 *   gracePeriodDays: number — how many days to keep old secrets valid (default: 7)
 */
router.post(
  '/rotate-secret',
  authenticate,
  authorize('admin'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    // Validate request body with Zod
    const rotateParsed = rotateSecretSchema.safeParse(req.body || {});
    if (!rotateParsed.success) {
      res.status(400).json({
        error: 'gracePeriodDays must be a number between 0 and 90',
        code: 'INVALID_GRACE_PERIOD',
        details: rotateParsed.error.issues.map((e) => ({
          path: e.path.join('.'),
          message: e.message,
        })),
      });
      return;
    }

    const { gracePeriodDays } = rotateParsed.data;

    let gracePeriodMs: number | undefined;
    if (gracePeriodDays !== undefined) {
      gracePeriodMs = gracePeriodDays * 24 * 60 * 60 * 1000;
    }

    const result = rotateJwtSecret(gracePeriodMs);

    if (!result.success) {
      res.status(409).json({
        error: result.message,
        code: 'ROTATION_NOT_AVAILABLE',
      });
      return;
    }

    res.json({
      success: true,
      newVersion: result.newVersion,
      prunedExpiredSecrets: result.prunedCount,
      gracePeriodDays: gracePeriodDays ?? 7,
      message: `JWT secret rotated to version ${result.newVersion}. Previous secret(s) valid for ${gracePeriodDays ?? 7} more day(s).`,
    });
  })
);

/**
 * GET /api/auth/rotation-status
 * Get current JWT secret rotation status. Requires admin authentication.
 */
router.get(
  '/rotation-status',
  authenticate,
  authorize('admin'),
  asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
    const status = getJwtRotationStatus();
    res.json(status);
  })
);

export default router;
