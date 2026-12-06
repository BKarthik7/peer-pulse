import 'reflect-metadata';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import type { TenantRole } from '@peer-pulse/contracts';
import { AppModule } from './app.module.js';
import { LoginSessionService } from './login-session.service.js';

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const people = { admin: randomUUID(), teacher: randomUUID(), peer: randomUUID() };
const otherTeacher = randomUUID();
let owner: Pool;
let app: INestApplication;
let sessions: LoginSessionService;
let apiUrl: string;

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl');
  owner = new Pool({ connectionString: databaseUrl });
  await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Classes','https://classes.test','peerpulse'),($3,$4,'Other classes','https://classes.test','peerpulse')", [tenantId, `classes-${tenantId}`, otherTenantId, `classes-${otherTenantId}`]);
  for (const [role, userId] of Object.entries(people)) {
    await owner.query('INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)', [userId, 'https://classes.test', userId, role]);
    await owner.query('INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, userId, role]);
  }
  await owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,'https://classes.test',$2,'Other teacher')", [otherTeacher, otherTeacher]);
  await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,'teacher')", [otherTenantId, otherTeacher]);
  vi.stubEnv('DATABASE_URL', databaseUrl);
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  apiUrl = await app.getUrl();
  sessions = app.get(LoginSessionService);
});

afterAll(async () => {
  await app?.close();
  await owner?.query('DELETE FROM pulse.classes WHERE tenant_id=$1', [tenantId]);
  await owner?.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [[...Object.values(people), otherTeacher]]);
  await owner?.end();
  vi.unstubAllEnvs();
});

async function headers(role: keyof typeof people) {
  const login = await sessions.create({ tenantId, userId: people[role], role: role as TenantRole, displayName: role });
  return { cookie: `${sessions.cookieName(tenantId)}=${login.token}`, origin: 'http://localhost:5173', 'x-csrf-token': login.csrfToken, 'content-type': 'application/json' };
}

async function create(role: keyof typeof people, input: { id: string; name: string; term: string }) {
  return fetch(`${apiUrl}/api/tenants/${tenantId}/classes`, { method: 'POST', headers: await headers(role), body: JSON.stringify(input) });
}

it('creates a teacher-owned class once when the same request is retried', async () => {
  const input = { id: randomUUID(), name: 'Distributed systems', term: '2026' };
  expect((await create('teacher', input)).status).toBe(201);
  expect((await create('teacher', input)).status).toBe(201);
  const rows = await owner.query('SELECT id FROM pulse.classes WHERE tenant_id=$1 AND id=$2', [tenantId, input.id]);
  expect(rows.rowCount).toBe(1);
  const listed = await fetch(`${apiUrl}/api/tenants/${tenantId}/classes`, { headers: await headers('teacher') });
  expect((await listed.json()).some((row: { id: string }) => row.id === input.id)).toBe(true);
  expect((await create('teacher', { ...input, name: 'Changed request' })).status).toBe(409);
});

it('requires an instructor assignment and makes removal effective immediately', async () => {
  const input = { id: randomUUID(), name: 'Assigned class', term: '2026' };
  expect((await create('admin', input)).status).toBe(201);
  const teacherHeaders = await headers('teacher');
  const classUrl = `${apiUrl}/api/tenants/${tenantId}/classes/${input.id}`;
  expect((await fetch(classUrl, { headers: teacherHeaders })).status).toBe(404);
  const adminHeaders = await headers('admin');
  const assigned = await fetch(`${classUrl}/teachers`, { method: 'POST', headers: adminHeaders, body: JSON.stringify({ userId: people.teacher }) });
  expect(assigned.status).toBe(201);
  const teacherList = await fetch(`${classUrl}/teachers`, { headers: adminHeaders });
  expect(teacherList.status).toBe(200);
  expect(await teacherList.json()).toEqual([{ userId: people.teacher, displayName: 'teacher' }]);
  expect((await fetch(`${classUrl}/teachers`, { headers: teacherHeaders })).status).toBe(403);
  expect((await fetch(`${classUrl}/teachers`, { headers: await headers('peer') })).status).toBe(403);
  expect((await fetch(classUrl, { headers: teacherHeaders })).status).toBe(200);
  expect((await fetch(`${classUrl}/teachers/${people.teacher}`, { method: 'DELETE', headers: adminHeaders })).status).toBe(200);
  expect((await fetch(classUrl, { headers: teacherHeaders })).status).toBe(404);
  expect(await (await fetch(`${classUrl}/teachers`, { headers: adminHeaders })).json()).toEqual([]);
});

it('prevents peers from creating classes and limits peers to enrolled classes', async () => {
  const input = { id: randomUUID(), name: 'Enrolled class', term: '2026' };
  expect((await create('peer', input)).status).toBe(403);
  expect((await create('admin', input)).status).toBe(201);
  const peerHeaders = await headers('peer');
  const url = `${apiUrl}/api/tenants/${tenantId}/classes/${input.id}`;
  expect((await fetch(url, { headers: peerHeaders })).status).toBe(404);
  await owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, input.id, people.peer]);
  expect((await fetch(url, { headers: peerHeaders })).status).toBe(200);
});

it('blocks cross-institution instructor assignment', async () => {
  const input = { id: randomUUID(), name: 'Scoped class', term: '2026' };
  await create('admin', input);
  const response = await fetch(`${apiUrl}/api/tenants/${tenantId}/classes/${input.id}/teachers`, { method: 'POST', headers: await headers('admin'), body: JSON.stringify({ userId: otherTeacher }) });
  expect(response.status).toBe(400);
  const assignments = await owner.query('SELECT user_id FROM pulse.class_teachers WHERE tenant_id=$1 AND class_id=$2', [tenantId, input.id]);
  expect(assignments.rowCount).toBe(0);
});

it('prevents a creation replay from restoring a revoked teacher assignment', async () => {
  const input = { id: randomUUID(), name: 'Revoked creator', term: '2026' };
  await create('teacher', input);
  await fetch(`${apiUrl}/api/tenants/${tenantId}/classes/${input.id}/teachers/${people.teacher}`, { method: 'DELETE', headers: await headers('admin') });
  expect((await create('teacher', input)).status).toBe(404);
  const assignments = await owner.query('SELECT user_id FROM pulse.class_teachers WHERE tenant_id=$1 AND class_id=$2', [tenantId, input.id]);
  expect(assignments.rowCount).toBe(0);
});
