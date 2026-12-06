import type { ScreenPermission } from './screen-share';
import { ApiRequestError } from './api-request-error';

export class ScreenPermissionApi implements ScreenPermission {
  private leaseId?: string;
  constructor(private readonly endpoint: string, private readonly csrfToken: () => string) {}

  async set(enabled: boolean): Promise<void> {
    const response = await fetch(this.endpoint, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': this.csrfToken() }, body: JSON.stringify({ enabled }), signal: AbortSignal.timeout(10_000) });
    if (response.ok) {
      const result = await response.json() as { leaseId?: string };
      this.leaseId = enabled ? result.leaseId : undefined;
      return;
    }
    throw await ApiRequestError.from(response);
  }

  async renew(): Promise<void> {
    if (!this.leaseId) throw new Error('The publishing lease is unavailable.');
    const response = await fetch(this.endpoint.replace(/\/screen$/, '/heartbeat'), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': this.csrfToken() }, body: JSON.stringify({ leaseId: this.leaseId, screen: true }), signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('The publishing lease could not be renewed.');
  }

  async resume(): Promise<void> {
    if (!this.leaseId) throw new Error('The publishing lease is unavailable.');
    const response = await fetch(`${this.endpoint}/resume`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': this.csrfToken() }, body: JSON.stringify({ leaseId: this.leaseId }), signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw await ApiRequestError.from(response);
  }
}
