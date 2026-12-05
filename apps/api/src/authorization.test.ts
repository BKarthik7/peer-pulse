import 'reflect-metadata';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import type { Principal, TenantRole } from '@peer-pulse/contracts';
import { AppModule } from './app.module.js';
import { LoginSessionService } from './login-session.service.js';
import { DatabaseService } from './database.js';
import { sql } from 'drizzle-orm';

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const users = { admin: randomUUID(), lab_instructor: randomUUID(), teacher: randomUUID(), peer: randomUUID() };
const secondAdmin = randomUUID();
const provisioned: string[] = [];
const principals = Object.fromEntries(Object.entries(users).map(([role, userId]) => [role, { tenantId, userId, role, displayName: role }])) as Record<TenantRole, Principal>;
let owner: Pool;
let app: INestApplication;
let sessions: LoginSessionService;
let apiUrl: string;

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl');
  owner = new Pool({ connectionString: databaseUrl });
  await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Roles','https://roles.test','peerpulse'),($3,$4,'Other roles','https://roles.test','peerpulse')", [tenantId, `roles-${tenantId}`, otherTenantId, `roles-${otherTenantId}`]);
  for (const [role, userId] of Object.entries(users)) {
    await owner.query('INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)', [userId, 'https://roles.test', userId, role]);
    await owner.query('INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, userId, role]);
  }
  await owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,'https://roles.test',$2,'Second admin')", [secondAdmin, secondAdmin]);
  await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,'admin')", [otherTenantId, secondAdmin]);
  vi.stubEnv('DATABASE_URL', databaseUrl);
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  apiUrl = await app.getUrl();
  sessions = app.get(LoginSessionService);
});

afterAll(async () => {
  await app?.close();
  await owner?.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [[...Object.values(users), secondAdmin, ...provisioned]]);
  await owner?.end();
  vi.unstubAllEnvs();
});

async function headers(role: TenantRole) {
  const login = await sessions.create(principals[role]);
  return { cookie: `${sessions.cookieName(tenantId)}=${login.token}`, origin: 'http://localhost:5173', 'x-csrf-token': login.csrfToken, 'content-type': 'application/json' };
}

it.each<[TenantRole, number]>([['admin', 200], ['lab_instructor', 200], ['teacher', 403], ['peer', 403]])('enforces member-list permission for %s', async (role, status) => {
  const response = await fetch(`${apiUrl}/api/tenants/${tenantId}/members`, { headers: await headers(role) });
  expect(response.status).toBe(status);
});

it('rejects unauthenticated, cross-tenant, and forged actor requests', async () => {
  expect((await fetch(`${apiUrl}/api/tenants/${tenantId}/members`)).status).toBe(401);
  const authenticated = await headers('admin');
  const crossTenant = await fetch(`${apiUrl}/api/tenants/${otherTenantId}/members`, { headers: authenticated });
  expect(crossTenant.status).toBe(401);
  const forged = await fetch(`${apiUrl}/api/tenants/${tenantId}/members/${users.peer}`, { method: 'PATCH', headers: authenticated, body: JSON.stringify({ role: 'admin', actorId: users.admin }) });
  expect(forged.status).toBe(400);
});

it('allows lab instructors to manage teachers and peers and blocks privileged escalation', async () => {
  const authenticated = await headers('lab_instructor');
  const allowed = await fetch(`${apiUrl}/api/tenants/${tenantId}/members/${users.peer}`, { method: 'PATCH', headers: authenticated, body: JSON.stringify({ role: 'teacher' }) });
  expect(allowed.status).toBe(200);
  await owner.query("UPDATE pulse.memberships SET role='peer' WHERE tenant_id=$1 AND user_id=$2", [tenantId, users.peer]);
  const escalation = await fetch(`${apiUrl}/api/tenants/${tenantId}/members/${users.lab_instructor}`, { method: 'PATCH', headers: authenticated, body: JSON.stringify({ role: 'admin' }) });
  expect(escalation.status).toBe(403);
  const adminChange = await fetch(`${apiUrl}/api/tenants/${tenantId}/members/${users.admin}`, { method: 'PATCH', headers: authenticated, body: JSON.stringify({ active: false }) });
  expect(adminChange.status).toBe(403);
});

it('rejects another institution member identifier inside an otherwise authorized request', async () => {
  const response = await fetch(`${apiUrl}/api/tenants/${tenantId}/members/${secondAdmin}`, { method: 'PATCH', headers: await headers('admin'), body: JSON.stringify({ role: 'peer' }) });
  expect(response.status).toBe(404);
  const retained = await owner.query('SELECT role FROM pulse.memberships WHERE tenant_id=$1 AND user_id=$2', [otherTenantId, secondAdmin]);
  expect(retained.rows[0].role).toBe('admin');
});

it('provisions exact SSO subjects idempotently through a narrowly privileged function', async () => {
  const authenticated = await headers('admin');
  const input = { subject: `new-${randomUUID()}`, displayName: 'New student', role: 'peer' };
  const first = await fetch(`${apiUrl}/api/tenants/${tenantId}/members`, { method: 'POST', headers: authenticated, body: JSON.stringify(input) });
  expect(first.status).toBe(201);
  const member = await first.json();
  provisioned.push(member.userId);
  const second = await fetch(`${apiUrl}/api/tenants/${tenantId}/members`, { method: 'POST', headers: authenticated, body: JSON.stringify(input) });
  expect(second.status).toBe(201);
  expect((await second.json()).userId).toBe(member.userId);
  const role = await owner.query("SELECT rolcanlogin,rolsuper,rolbypassrls FROM pg_roles WHERE rolname='peerpulse_identity_provisioner'");
  expect(role.rows[0]).toEqual({ rolcanlogin: false, rolsuper: false, rolbypassrls: false });
  const database = app.get(DatabaseService);
  await expect(database.tenant(tenantId, db => db.execute(sql`select pulse.provision_member(${users.peer}::uuid, 'uninvited', 'Uninvited', 'admin'::pulse.tenant_role)`))).rejects.toThrow();
});

it('retains an administrator when two administrators concurrently deactivate themselves', async () => {
  await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,'admin')", [tenantId, secondAdmin]);
  const firstHeaders = await headers('admin');
  const secondSession = await sessions.create({ tenantId, userId: secondAdmin, role: 'admin', displayName: 'Second admin' });
  const secondHeaders = { cookie: `${sessions.cookieName(tenantId)}=${secondSession.token}`, origin: 'http://localhost:5173', 'x-csrf-token': secondSession.csrfToken, 'content-type': 'application/json' };
  const responses = await Promise.all([
    fetch(`${apiUrl}/api/tenants/${tenantId}/members/${users.admin}`, { method: 'PATCH', headers: firstHeaders, body: JSON.stringify({ active: false }) }),
    fetch(`${apiUrl}/api/tenants/${tenantId}/members/${secondAdmin}`, { method: 'PATCH', headers: secondHeaders, body: JSON.stringify({ active: false }) }),
  ]);
  expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
  const admins = await owner.query("SELECT count(*)::int AS count FROM pulse.memberships WHERE tenant_id=$1 AND role='admin' AND active", [tenantId]);
  expect(admins.rows[0].count).toBe(1);
  await owner.query('UPDATE pulse.memberships SET active=true WHERE tenant_id=$1 AND user_id=$2', [tenantId, users.admin]);
});

it('records tenant-scoped audit events and prevents runtime modification of history', async () => {
  const response = await fetch(`${apiUrl}/api/tenants/${tenantId}/members/audit`, { headers: await headers('admin') });
  expect(response.status).toBe(200);
  const events = await response.json();
  expect(events.some((event: { event: string }) => event.event === 'membership.updated')).toBe(true);
  expect(events.every((event: { tenantId: string }) => event.tenantId === tenantId)).toBe(true);
  expect(events.every((event: { traceId: string }) => /^[a-f0-9]{32}$/.test(event.traceId))).toBe(true);
  const database = app.get(DatabaseService);
  await expect(database.tenant(tenantId, db => db.execute(sql`delete from pulse.audit_events`))).rejects.toThrow();
});
