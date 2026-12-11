import { redirectToLogin } from './nav';

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 0,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Builds an ApiError from a non-2xx response. The API answers `{ error: { code, message } }`. */
export async function errorFromResponse(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    if (body?.error?.message) return new ApiError(body.error.code ?? 'ERROR', body.error.message, res.status);
  } catch {
    /* not JSON (e.g. a proxy error page) */
  }
  return new ApiError('HTTP_ERROR', `Request failed (HTTP ${res.status}).`, res.status);
}

export async function api<T = void>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const h = new Headers(headers);
  let body = rest.body;
  if (json !== undefined) {
    h.set('Content-Type', 'application/json');
    body = JSON.stringify(json);
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { ...rest, body, headers: h, credentials: 'same-origin' });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    throw new ApiError('NETWORK', 'Could not reach the server. Check your connection and try again.');
  }
  if (!res.ok) {
    const err = await errorFromResponse(res);
    if (res.status === 401 && !path.startsWith('/auth/') && typeof window !== 'undefined') {
      redirectToLogin();
    }
    throw err;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
