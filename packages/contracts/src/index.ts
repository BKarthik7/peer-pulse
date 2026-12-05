export interface HealthResponse {
  status: 'ok';
  service: 'peer-pulse-api';
}

export interface ApiErrorResponse {
  error: { code: string; message: string; errorId: string; traceId: string };
}
