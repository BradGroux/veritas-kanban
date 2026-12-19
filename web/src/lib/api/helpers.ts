/**
 * Shared API helpers and base URL.
 */
import { invalidateSession } from '../session-events';
import { API_BASE } from '../config';

export { API_BASE };

/**
 * Standard API envelope shapes returned by the server.
 */
interface ApiSuccessEnvelope<T = unknown> {
  success: true;
  data: T;
  meta: { timestamp: string; requestId?: string };
}

interface ApiErrorEnvelope {
  success: false;
  error: { code: string; message: string; details?: unknown };
  meta: { timestamp: string; requestId?: string };
}

type ApiEnvelope<T = unknown> = ApiSuccessEnvelope<T> | ApiErrorEnvelope;

/**
 * Type guard: returns true when the payload looks like a response envelope.
 */
function isEnvelope(data: unknown): data is ApiEnvelope {
  return (
    typeof data === 'object' &&
    data !== null &&
    'success' in data &&
    typeof (data as Record<string, unknown>).success === 'boolean' &&
    'meta' in data
  );
}

export const BROWSER_LOGIN_PATH = '/api/auth/browser/login';
let browserSession = { enabled: false, csrfToken: undefined as string | undefined };

export function setBrowserSessionTransport(enabled: boolean, csrfToken?: string) {
  browserSession = { enabled, csrfToken };
}

export function clearBrowserCsrf() {
  setBrowserSessionTransport(browserSession.enabled);
}

export async function handleResponse<T>(response: Response, url = response.url): Promise<T> {
  if (response.status === 204) {
    return undefined as T;
  }

  const body: unknown = await response.json().catch(() => null);

  if (response.status === 401 || response.status === 403 || response.status === 503) {
    const code =
      isEnvelope(body) && !body.success
        ? body.error?.code
        : (body as { code?: string } | null)?.code;
    const path = new URL(url || '/', 'http://localhost').pathname;
    // Login failures and status checks must never trigger another status request.
    const browserControl =
      /\/api\/(?:v1\/)?auth\/(?:context|browser\/(?:logout|password|(?:member-)?sessions(?:\/[^/]+)?))\/?$/.test(
        path
      );
    const otherAuthRoute = /\/api\/(?:v1\/)?auth(?:\/|$)/.test(path);
    if (
      (!otherAuthRoute || browserControl) &&
      (response.status === 401 ||
        code === 'AUTH_REQUIRED' ||
        code === 'PASSWORD_SESSION_LOCAL_ONLY' ||
        code === 'INVALID_CSRF' ||
        code === 'BROWSER_UNAVAILABLE')
    )
      invalidateSession();
  }

  // Unwrap the standard envelope
  if (isEnvelope(body)) {
    if (!body.success) {
      // Error envelope — throw with the server-provided message
      const errMsg = body.error?.message || `HTTP ${response.status}`;
      const err = new Error(errMsg) as Error & { code?: string; details?: unknown };
      Object.assign(err, { status: response.status });
      err.code = body.error?.code;
      err.details = body.error?.details;
      throw err;
    }
    // Success envelope — return unwrapped data
    return body.data as T;
  }

  // Non-envelope response (e.g., legacy or non-API endpoint)
  if (!response.ok) {
    const errBody = body as Record<string, unknown> | null;
    const err = new Error(
      (errBody && typeof errBody.error === 'string' ? errBody.error : null) ||
        (errBody && typeof errBody.message === 'string' ? errBody.message : null) ||
        `HTTP ${response.status}`
    ) as Error & { code?: string; details?: unknown };
    Object.assign(err, { status: response.status });
    if (errBody && typeof errBody.code === 'string') {
      err.code = errBody.code;
    }
    if (errBody && 'details' in errBody) {
      err.details = errBody.details;
    }
    throw err;
  }

  return body as T;
}

function resolveApiUrl(url: string): string {
  if (/^[a-z][a-z\d+\-.]*:\/\//i.test(url)) {
    return url;
  }

  const apiBase = API_BASE.replace(/\/$/, '');
  if (url === apiBase || url.startsWith(`${apiBase}/`)) {
    return url;
  }

  if (url === '/api' || url.startsWith('/api/')) {
    return `${apiBase}${url.slice('/api'.length)}`;
  }

  const base = (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
  return base && url.startsWith('/') ? base + url : url;
}

function isSameOriginHttps(url: string): boolean {
  if (typeof window === 'undefined') return false;
  const target = new URL(url, window.location.href);
  return target.protocol === 'https:' && target.origin === window.location.origin;
}

export function supportsBrowserSessionTransport(): boolean {
  return isSameOriginHttps(resolveApiUrl('/api/auth/status'));
}

function fetchApi(url: string, init?: RequestInit): Promise<Response> {
  const fullUrl = resolveApiUrl(url);
  const login = url === BROWSER_LOGIN_PATH;
  if (!browserSession.enabled && !login) {
    return fetch(fullUrl, { credentials: 'include', ...init });
  }
  if (!isSameOriginHttps(fullUrl)) {
    throw new Error('Browser sessions require the same HTTPS origin as the workspace.');
  }

  const method = (init?.method ?? 'GET').toUpperCase();
  const request: RequestInit = {
    ...init,
    credentials: 'same-origin',
    mode: 'same-origin',
    redirect: 'error',
  };
  if (method !== 'GET' && method !== 'HEAD') {
    const headers = new Headers(init?.headers);
    if (login) {
      headers.set('X-Veritas-Browser', '1');
    } else {
      if (!browserSession.csrfToken)
        throw new Error('Your browser session must be verified first.');
      headers.set('X-Veritas-CSRF', browserSession.csrfToken);
      if (request.body == null && method !== 'DELETE') {
        headers.set('Content-Type', 'application/json');
        request.body = '{}';
      }
    }
    request.headers = headers;
  }
  return fetch(fullUrl, request);
}

/**
 * Convenience wrapper: fetch + handleResponse in one call.
 * Use this in hooks instead of raw `fetch` + `response.json()`.
 */
export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetchApi(url, init);
  return handleResponse<T>(response, url);
}

/**
 * Credential-aware transport for endpoints that return text, blobs, or streams.
 * JSON endpoints should continue to use apiFetch().
 */
export async function apiResponse(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetchApi(url, init);
  if (!response.ok) {
    await handleResponse<never>(response, url);
  }
  return response;
}

export async function apiText(url: string, init?: RequestInit): Promise<string> {
  return (await apiResponse(url, init)).text();
}
