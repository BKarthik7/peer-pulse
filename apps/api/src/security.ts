import { createHash, randomBytes } from 'node:crypto';
import { ApiError } from './errors.js';

export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function requireTenantId(value: string): string {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) {
    throw new ApiError('INVALID_TENANT', 400, 'A valid institution identifier is required.');
  }
  return value.toLowerCase();
}
