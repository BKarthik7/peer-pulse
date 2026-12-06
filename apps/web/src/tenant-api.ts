import { ApiRequestError } from './api-request-error';

export async function readJson<T>(
  url: string,
  init: RequestInit = {},
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
  });
  if (!response.ok) throw await ApiRequestError.from(response);
  const body = await response.text();
  return body ? (JSON.parse(body) as T) : (undefined as T);
}

/** Scoped to one signed-in institution; credentials stay in HttpOnly cookies. */
export class TenantApi {
  readonly base: string;
  constructor(
    tenantId: string,
    private readonly csrfToken: () => string,
  ) {
    this.base = `/api/tenants/${encodeURIComponent(tenantId)}`;
  }
  get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return readJson<T>(`${this.base}/${path}`, {}, signal);
  }
  post<T>(path: string, body: unknown): Promise<T> {
    return this.change(path, 'POST', body);
  }
  patch<T>(path: string, body: unknown): Promise<T> {
    return this.change(path, 'PATCH', body);
  }
  delete<T = void>(path: string): Promise<T> {
    return this.change(path, 'DELETE');
  }

  private change<T>(path: string, method: string, body?: unknown): Promise<T> {
    return readJson<T>(`${this.base}/${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-csrf-token': this.csrfToken() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
}

export function describeError(error: unknown): string {
  if (error instanceof ApiRequestError)
    return `${error.message}${error.errorId ? ` Reference: ${error.errorId}` : ''}`;
  return 'The service could not complete this request. Try again.';
}
