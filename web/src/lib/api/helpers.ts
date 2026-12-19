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

export async function handleResponse<T>(response: Response, url = response.url): Promise<T> {
  if (response.status === 204) {
    return undefined as T;
  }

  const body: unknown = await response.json().catch(() => null);

  // Login failures and status checks must never trigger another status request.
  if (!/\/api\/auth(?:[/?]|$)/.test(url) && (response.status === 401 || response.status === 403)) {
    const code =
      isEnvelope(body) && !body.success
        ? body.error?.code
        : (body as { code?: string } | null)?.code;
    if (
      response.status === 401 ||
      code === 'AUTH_REQUIRED' ||
      code === 'PASSWORD_SESSION_LOCAL_ONLY'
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

/**
 * Convenience wrapper: fetch + handleResponse in one call.
 * Use this in hooks instead of raw `fetch` + `response.json()`.
 */
export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const fullUrl = resolveApiUrl(url);
  const response = await fetch(fullUrl, {
    credentials: 'include',
    ...init,
  });
  return handleResponse<T>(response, url);
}

/**
 * Credential-aware transport for endpoints that return text, blobs, or streams.
 * JSON endpoints should continue to use apiFetch().
 */
export async function apiResponse(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(resolveApiUrl(url), {
    credentials: 'include',
    ...init,
  });
  if (!response.ok) {
    await handleResponse<never>(response, url);
  }
  return response;
}

export async function apiText(url: string, init?: RequestInit): Promise<string> {
  return (await apiResponse(url, init)).text();
}
