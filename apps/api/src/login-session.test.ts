import 'reflect-metadata';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from './app.module.js';
import { LoginSessionService } from './login-session.service.js';
import { hashToken } from './security.js';

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const userId = randomUUID();
const principal = { tenantId, userId, role: 'teacher' as const, displayName: 'Session user' };
let owner: Pool;
let app: INestApplication;
let service: LoginSessionService;
let apiUrl: string;

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl');
  owner = new Pool({ connectionString: databaseUrl });
  await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Sessions','https://session.test','peerpulse'),($3,$4,'Other sessions','https://session.test','peerpulse')", [tenantId, `sessions-${tenantId}`, otherTenantId, `sessions-${otherTenantId}`]);
  await owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,'https://session.test',$2,'Session user')", [userId, randomUUID()]);
  await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,'teacher'),($3,$2,'peer')", [tenantId, userId, otherTenantId]);
  vi.stubEnv('DATABASE_URL', databaseUrl);
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  apiUrl = await app.getUrl();
  service = app.get(LoginSessionService);
});

afterAll(async () => {
  await app?.close();
  await owner?.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=$1', [userId]);
  await owner?.end();
  vi.unstubAllEnvs();
});

function cookie(token: string, tenant = tenantId): string {
  return `${service.cookieName(tenant)}=${token}`;
}

async function current(token: string, tenant = tenantId) {
  return fetch(`${apiUrl}/api/tenants/${tenant}/auth/session`, { headers: { cookie: cookie(token, tenant) } });
}

it('stores only the hash and resolves current database permissions through HTTP', async () => {
  const session = await service.create(principal);
  const stored = await owner.query('SELECT token_hash FROM pulse.login_sessions WHERE id=$1', [session.sessionId]);
  expect(stored.rows[0].token_hash).toBe(hashToken(session.token));
  expect(stored.rows[0].token_hash).not.toContain(session.token);
  const response = await current(session.token);
  expect(response.status).toBe(200);
  expect((await response.json()).principal).toEqual(principal);
  await owner.query("UPDATE pulse.memberships SET role='peer' WHERE tenant_id=$1 AND user_id=$2", [tenantId, userId]);
  expect((await (await current(session.token)).json()).principal.role).toBe('peer');
  await owner.query("UPDATE pulse.memberships SET role='teacher' WHERE tenant_id=$1 AND user_id=$2", [tenantId, userId]);
});

it('rejects a valid token presented under a different tenant cookie', async () => {
  const session = await service.create(principal);
  expect((await current(session.token, otherTenantId)).status).toBe(401);
});

it.each(['expires_at', 'last_seen_at'])('rejects sessions outside their %s window', async column => {
  const session = await service.create(principal);
  if (column === 'expires_at') await owner.query("UPDATE pulse.login_sessions SET expires_at=now()-interval '1 second' WHERE id=$1", [session.sessionId]);
  else await owner.query("UPDATE pulse.login_sessions SET last_seen_at=now()-interval '31 minutes' WHERE id=$1", [session.sessionId]);
  expect((await current(session.token)).status).toBe(401);
});

it('enforces origin and CSRF checks and makes logout idempotent', async () => {
  const session = await service.create(principal);
  const url = `${apiUrl}/api/tenants/${tenantId}/auth/session`;
  const missing = await fetch(url, { method: 'DELETE', headers: { cookie: cookie(session.token) } });
  expect(missing.status).toBe(403);
  const crossOrigin = await fetch(url, { method: 'DELETE', headers: { cookie: cookie(session.token), origin: 'https://attacker.test', 'x-csrf-token': session.csrfToken } });
  expect(crossOrigin.status).toBe(403);
  expect((await current(session.token)).status).toBe(200);
  const headers = { cookie: cookie(session.token), origin: 'http://localhost:5173', 'x-csrf-token': session.csrfToken };
  expect((await fetch(url, { method: 'DELETE', headers })).status).toBe(204);
  expect((await current(session.token)).status).toBe(401);
  expect((await fetch(url, { method: 'DELETE', headers })).status).toBe(204);
});

it('rejects a session immediately after membership deactivation', async () => {
  const session = await service.create(principal);
  try {
    await owner.query('UPDATE pulse.memberships SET active=false WHERE tenant_id=$1 AND user_id=$2', [tenantId, userId]);
    expect((await current(session.token)).status).toBe(401);
  } finally {
    await owner.query('UPDATE pulse.memberships SET active=true WHERE tenant_id=$1 AND user_id=$2', [tenantId, userId]);
  }
});
