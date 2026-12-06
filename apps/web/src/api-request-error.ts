import type { ApiErrorResponse } from '@peer-pulse/contracts';

export class ApiRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly errorId?: string, readonly traceId?: string) { super(message); this.name = 'ApiRequestError'; }

  static async from(response: Response): Promise<ApiRequestError> {
    try {
      const result = await response.json() as ApiErrorResponse;
      if (typeof result.error?.message === 'string' && typeof result.error.code === 'string') return new ApiRequestError(response.status, result.error.code, result.error.message, result.error.errorId, result.error.traceId);
    } catch {}
    return new ApiRequestError(response.status, 'REQUEST_FAILED', 'The server could not complete this request. Try again.');
  }
}
