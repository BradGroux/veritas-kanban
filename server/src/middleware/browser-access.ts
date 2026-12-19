import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { Express, Request, Response, RequestHandler } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import { type BrowserSessions, normalizeLogin } from '../storage/sqlite/browser-sessions.js';
import { WORKSPACE_ROLES, type WorkspaceRole } from '../storage/sqlite/identity-repository.js';
import { disconnectSessions } from '../services/session-connections.js';
import { workspacePermissions } from './workspace-permissions.js';
import type { AuthContext, WebSocketAuthResult } from './auth.js';

export const browserCookie = '__Host-veritas_browser_session';
const cookieOptions = { secure: true, httpOnly: true, path: '/', sameSite: 'lax' } as const;
const loginBody = z
  .object({ login: z.string().min(1).max(256), password: z.string().min(1).max(128) })
  .strict();
type Session = NonNullable<ReturnType<BrowserSessions['resolve']>>;
type Options = {
  origin: string;
  trustProxy: string;
  host: string;
  keys: readonly string[];
  sessions: BrowserSessions;
  onFailure: (reason: 'audit-pending' | 'storage') => void;
};
const serviceOnly = new WeakSet<Request>();
export function requiresServiceCredential(req: Request) {
  return serviceOnly.has(req);
}
const admitted = new WeakMap<Request, () => AuthContext | undefined>();
export function browserAuthority(req: Request) {
  return admitted.get(req)?.();
}
export function browserToken(req: IncomingMessage) {
  const pairs =
    req.headers.cookie
      ?.split(';')
      .map((pair) => pair.trim())
      .filter((pair) => pair.split('=', 1)[0].trim() === browserCookie) ?? [];
  if (!pairs.length) return undefined;
  if (pairs.length !== 1 || !pairs[0].startsWith(browserCookie + '=')) return '';
  return pairs[0].slice(browserCookie.length + 1);
}
function mixed(req: IncomingMessage) {
  return (
    req.headers.authorization !== undefined ||
    req.headers['x-api-key'] !== undefined ||
    !!req.headers.cookie?.split(';').some((pair) => pair.trim().startsWith('veritas_session='))
  );
}
function boundedProxy(value: string, host: string) {
  if (value === 'loopback') return host === '127.0.0.1' || host === '::1';
  return value.split(',').every((raw) => {
    const [ip, prefix, ...extra] = raw.trim().split('/');
    const bits = isIP(ip) === 4 ? 32 : isIP(ip) === 6 ? 128 : 0;
    return (
      bits > 0 &&
      !extra.length &&
      ip !== '0.0.0.0' &&
      ip !== '::' &&
      (prefix === undefined ||
        (/^[1-9]\d*$/.test(prefix) &&
          Number(prefix) <= bits &&
          Number(prefix) >= (bits === 32 ? 8 : 32)))
    );
  });
}
export function browserContext(session: Session): AuthContext {
  const role = session.role as WorkspaceRole;
  if (!WORKSPACE_ROLES.includes(role) || role === 'agent')
    throw new Error('Unsupported browser membership');
  return {
    userId: session.userId,
    workspaceId: session.workspaceId,
    workspaceRole: role,
    actorType: 'user',
    authMethod: 'session',
    isLocalhost: false,
    role: 'read-only',
    permissions: workspacePermissions(role),
    browserSessionId: session.id,
    expiresAtMs: Math.min(session.idleExpiresAt, session.absoluteExpiresAt),
  };
}
function csrf(key: string, session: Session, nonce: string) {
  return createHmac('sha256', key)
    .update(JSON.stringify(['veritas.browser.csrf.v1', session.id, nonce]))
    .digest();
}
// A fixed window caps both attempts per client and distributed guesses for one
// login. Only short-lived counters are retained. Never log the submitted name.
class LoginLimits {
  private attempts = new Map<string, { until: number; count: number }>();
  allow(ip: string, login: string) {
    const now = Date.now();
    for (const [key, entry] of this.attempts) if (entry.until <= now) this.attempts.delete(key);
    let name: string;
    try {
      name = normalizeLogin(login);
    } catch {
      name = 'invalid';
    }
    for (const [key, max] of [
      ['ip:' + ipKeyGenerator(ip), 10],
      ['login:' + name, 20],
    ] as const) {
      const entry = this.attempts.get(key) ?? { until: now + 60000, count: 0 };
      if (this.attempts.size >= 8192 && !this.attempts.has(key)) return false;
      this.attempts.set(key, entry);
      if (++entry.count > max) return false;
    }
    return true;
  }
}
export function disabledBrowserCookie(req: Request, res: Response, next: () => void) {
  if (browserToken(req) === undefined) return next();
  res.clearCookie(browserCookie, cookieOptions);
  res.set('Cache-Control', 'no-store').status(401).json({ code: 'BROWSER_DISABLED' });
}

// Staged integration. Production startup rejects enabled configuration until
// the browser and WebSocket acceptance matrix has passed.
export class BrowserAccess {
  private readonly limits = new LoginLimits();
  private readonly host: string;
  private stopped = false;
  private readonly trusted: (ip: string, index: number) => boolean;
  constructor(
    app: Express,
    private readonly options: Options
  ) {
    const url = new URL(options.origin);
    if (
      url.protocol !== 'https:' ||
      url.origin !== options.origin ||
      url.hostname.endsWith('.') ||
      !boundedProxy(options.trustProxy, options.host) ||
      !options.keys.length ||
      options.keys.some((key) => Buffer.byteLength(key.trim()) < 32)
    )
      throw new Error('Invalid HTTPS browser configuration');
    options.sessions.assertSharedWorkspace();
    this.host = url.host;
    app.set('trust proxy', options.trustProxy);
    this.trusted = app.get('trust proxy fn');
  }
  transport(req: IncomingMessage) {
    const peer = req.socket.remoteAddress;
    const h = req.headers;
    if (h['sec-fetch-site'] !== undefined && h['sec-fetch-site'] !== 'same-origin') return false;
    if (h.referer !== undefined) {
      try {
        if (new URL(h.referer).origin !== this.options.origin) return false;
      } catch {
        return false;
      }
    }
    return (
      !this.stopped &&
      !!peer &&
      this.trusted(peer, 0) &&
      h.host === this.host &&
      h['x-forwarded-proto'] === 'https' &&
      !h.forwarded &&
      (!h['x-forwarded-host'] || h['x-forwarded-host'] === this.host) &&
      typeof h['x-forwarded-for'] === 'string' &&
      isIP(h['x-forwarded-for'].trim()) !== 0 &&
      (h.origin === undefined || h.origin === this.options.origin)
    );
  }
  socket(req: IncomingMessage, token: string): WebSocketAuthResult {
    const rejected = {
      authenticated: false,
      isLocalhost: false,
      error: 'Browser sign-in required',
    };
    if (!token || mixed(req) || !this.transport(req) || req.headers.origin !== this.options.origin)
      return rejected;
    const lookup = this.options.sessions.socketLookup(token);
    const revalidateAuth = () => {
      if (this.stopped) return null;
      try {
        this.options.sessions.assertSharedWorkspace();
        const session = lookup();
        return session ? browserContext(session) : null;
      } catch {
        this.fail('storage');
        return null;
      }
    };
    const auth = revalidateAuth();
    return auth ? { ...auth, authenticated: true, revalidateAuth } : rejected;
  }
  private fail(reason: 'storage' | 'audit-pending') {
    if (reason === 'storage') {
      this.stopped = true;
      disconnectSessions((a) => !!a.browserSessionId);
    }
    this.options.onFailure(reason);
  }
  private validCsrf(req: Request, session: Session) {
    const token = req.headers['x-veritas-csrf'];
    if (typeof token !== 'string' || !/^[\w-]{24}\.[\w-]{43}$/.test(token)) return false;
    const [nonce, signature] = token.split('.');
    return this.options.keys.some((key) =>
      timingSafeEqual(
        Buffer.from(signature),
        Buffer.from(csrf(key, session, nonce).toString('base64url'))
      )
    );
  }
  readonly http: RequestHandler = async (req, res, next) => {
    const deny = (status = 403, code = 'BROWSER_DENIED') => {
      res.status(status).json({ code });
    };
    const path = req.path.replace(/^\/v1(?=\/)/i, '').replace(/\/$/, '');
    const login = path === '/auth/browser/login' && req.method === 'POST';
    const status = path === '/auth/status' && req.method === 'GET';
    const token = browserToken(req);
    const service =
      req.headers.authorization !== undefined || req.headers['x-api-key'] !== undefined;
    if (
      path === '/auth/device-pairing/exchange' &&
      req.method === 'POST' &&
      token === undefined &&
      !mixed(req) &&
      this.transport(req) &&
      req.secure &&
      req.is('application/json')
    )
      return next();
    if (
      token === undefined &&
      service &&
      !login &&
      !status &&
      (path === '/auth/context' || !/^\/auth(?:\/|$)/i.test(path))
    ) {
      serviceOnly.add(req);
      return next();
    }
    res.set('Cache-Control', 'private, no-store');
    if (!this.transport(req) || !req.secure || !req.ip || !isIP(req.ip) || mixed(req))
      return deny();
    const write = !['GET', 'HEAD'].includes(req.method);
    if (
      write &&
      (req.headers.origin !== this.options.origin ||
        (!req.is('application/json') &&
          !(
            req.method === 'DELETE' &&
            !req.headers['content-length'] &&
            !req.headers['transfer-encoding']
          )))
    )
      return deny();
    try {
      const { sessions, keys } = this.options;
      sessions.assertSharedWorkspace();
      if (login) {
        if (req.headers['x-veritas-browser'] !== '1') return deny();
        const body = loginBody.safeParse(req.body);
        if (!body.success) return deny(400, 'INVALID_LOGIN');
        if (!this.limits.allow(req.ip, body.data.login)) {
          res.set('Retry-After', '60');
          return deny(429, 'LOGIN_LIMIT');
        }
        const previous = token ? sessions.resolve(token) : null;
        const created = await sessions.login(body.data.login, body.data.password, token);
        if (!created || this.stopped) return deny(401, 'INVALID_LOGIN');
        if (previous) disconnectSessions((a) => a.browserSessionId === previous.id);
        res.cookie(browserCookie, created.token, {
          ...cookieOptions,
          maxAge: Math.max(0, created.expiresAt - Date.now()),
        });
        res.status(204).end();
        return;
      }
      const session = token ? sessions.resolve(token) : null;
      if (!session && token !== undefined) res.clearCookie(browserCookie, cookieOptions);
      if (status) {
        const nonce = randomBytes(18).toString('base64url');
        res.json({
          needsSetup: false,
          authEnabled: true,
          browserPassword: true,
          authenticated: !!session,
          ...(session
            ? {
                userId: session.userId,
                workspaceId: session.workspaceId,
                sessionExpiry: new Date(session.idleExpiresAt).toISOString(),
                csrfToken: nonce + '.' + csrf(keys[0], session, nonce).toString('base64url'),
              }
            : {}),
        });
        return;
      }
      if (!session || !token) return deny(401, 'BROWSER_LOGIN_REQUIRED');
      if (write && !this.validCsrf(req, session)) return deny(403, 'INVALID_CSRF');
      if (path === '/auth/browser/logout' && req.method === 'POST') {
        const outcome = sessions.revoke(session.userId, session.userId, session.id);
        disconnectSessions((a) => a.browserSessionId === session.id);
        res.clearCookie(browserCookie, cookieOptions);
        if (outcome === 'audit-pending') this.fail(outcome);
        res.status(204).end();
        return;
      }
      if (/^\/auth(?:\/|$)/i.test(path) && path !== '/auth/context') return deny();
      const current = write ? sessions.resolve(token, true) : session;
      if (!current) return deny(401, 'BROWSER_LOGIN_REQUIRED');
      admitted.set(req, () => {
        if (this.stopped) return;
        try {
          const live = sessions.resolve(token);
          if (live && live.id === current.id) return browserContext(live);
        } catch {
          this.fail('storage');
        }
      });
    } catch {
      this.fail('storage');
      return deny(503, 'BROWSER_UNAVAILABLE');
    }
    next();
  };
}
