import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { INestApplication } from '@nestjs/common';
import type { TenantRole } from '@peer-pulse/contracts';
import { createApplication } from './application.js';
import { LoginSessionService } from './login-session.service.js';
import { DatabaseService } from './database.js';
import { projects, teamMembers } from './academic.schema.js';

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const classId = randomUUID();
const privateClassId = randomUUID();
const foreignClassId = randomUUID();
const foreignProjectId = randomUUID();
const users = { admin: randomUUID(), lab_instructor: randomUUID(), teacher: randomUUID(), peer: randomUUID(), second: randomUUID(), third: randomUUID(), outsider: randomUUID(), unassigned: randomUUID() };
type User = keyof typeof users;
const roleOf = (user: User): TenantRole => user === 'unassigned' ? 'teacher' : ['second', 'third', 'outsider'].includes(user) ? 'peer' : user as TenantRole;
let owner: Pool;
const apps: INestApplication[] = [];
const urls: string[] = [];
let sessions: LoginSessionService;

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl');
  owner = new Pool({ connectionString: databaseUrl });
  for (const id of [tenantId, otherTenantId]) await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Projects','https://projects.test','peerpulse')", [id, `projects-${id}`]);
  for (const [user, id] of Object.entries(users)) {
    await owner.query('INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)', [id, 'https://projects.test', id, user]);
    await owner.query('INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, id, roleOf(user as User)]);
  }
  await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,'admin')", [otherTenantId, users.admin]);
  for (const id of [classId, privateClassId]) await owner.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Class','2026',$3)", [tenantId, id, users.admin]);
  await owner.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Foreign','2026',$3)", [otherTenantId, foreignClassId, users.admin]);
  await owner.query("INSERT INTO pulse.projects(tenant_id,id,class_id,title,max_team_size,created_by) VALUES($1,$2,$3,'Foreign project',4,$4)", [otherTenantId, foreignProjectId, foreignClassId, users.admin]);
  await owner.query('INSERT INTO pulse.class_teachers(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users.teacher]);
  for (const user of ['peer', 'second', 'third'] as const) await owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users[user]]);
  vi.stubEnv('DATABASE_URL', databaseUrl);
  for (let index = 0; index < 2; index++) {
    const app = await createApplication(true);
    await app.listen(0, '127.0.0.1');
    apps.push(app);
    urls.push(await app.getUrl());
  }
  sessions = apps[0]!.get(LoginSessionService);
});

afterAll(async () => {
  await Promise.all(apps.map(app => app.close()));
  await owner?.query('DELETE FROM pulse.classes WHERE tenant_id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [Object.values(users)]);
  await owner?.end();
  vi.unstubAllEnvs();
});

async function request(path: string, user: User = 'admin', method = 'GET', body?: unknown, server = 0) {
  const session = await sessions.create({ tenantId, userId: users[user], role: roleOf(user), displayName: user });
  return fetch(`${urls[server]}/api/tenants/${tenantId}/${path}`, { method, headers: { cookie: `${sessions.cookieName(tenantId)}=${session.token}`, origin: 'http://localhost:5173', 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function project(maxTeamSize = 4) {
  const id = randomUUID();
  const response = await request(`classes/${classId}/projects`, 'teacher', 'POST', { id, title: 'Presentation project', maxTeamSize });
  expect(response.status).toBe(201);
  return id;
}

async function team(projectId: string, memberIds: string[] = [], name = randomUUID()) {
  const id = randomUUID();
  const response = await request(`projects/${projectId}/teams`, 'admin', 'POST', { id, name, memberIds });
  expect(response.status).toBe(201);
  return id;
}

it('makes project creation idempotent and limits creation to staff with class access', async () => {
  const id = randomUUID();
  const input = { id, title: 'Repeatable', maxTeamSize: 4 };
  for (let index = 0; index < 2; index++) expect((await request(`classes/${classId}/projects`, 'teacher', 'POST', input)).status).toBe(201);
  expect((await request(`classes/${classId}/projects`, 'teacher', 'POST', { ...input, title: 'Changed' })).status).toBe(409);
  expect((await request(`classes/${classId}/projects`, 'peer', 'POST', { ...input, id: randomUUID() })).status).toBe(403);
  expect((await request(`classes/${privateClassId}/projects`, 'teacher', 'POST', { ...input, id: randomUUID() })).status).toBe(404);
  expect((await request(`classes/${classId}/projects`, 'unassigned', 'POST', { ...input, id: randomUUID() })).status).toBe(404);
  expect((await request(`classes/${classId}/projects`, 'lab_instructor', 'POST', { ...input, id: randomUUID() })).status).toBe(201);
});

it('limits project and team reads to the institution and class', async () => {
  const id = await project();
  expect((await request(`projects/${id}`, 'peer')).status).toBe(200);
  expect((await request(`projects/${id}`, 'outsider')).status).toBe(404);
  expect((await request(`projects/${id}/teams`, 'unassigned')).status).toBe(404);
  expect((await request(`projects/${foreignProjectId}`)).status).toBe(404);
  expect((await request(`classes/${foreignClassId}/projects`)).status).toBe(404);
  expect((await request(`projects/${foreignProjectId}/teams`, 'admin', 'POST', { id: randomUUID(), name: 'Intrusion' })).status).toBe(404);
});

it('lets peers form their own teams and join voluntarily without assigning classmates', async () => {
  const id = await project();
  const teamId = randomUUID();
  const path = `projects/${id}/teams`;
  const created = await request(path, 'peer', 'POST', { id: teamId, name: 'Student team' });
  expect(created.status).toBe(201);
  expect((await created.json()).members.map((member: { userId: string }) => member.userId)).toEqual([users.peer]);
  expect((await request(path, 'second', 'POST', { id: randomUUID(), name: 'Forced', memberIds: [users.peer] })).status).toBe(403);
  expect((await request(`${path}/${teamId}/members`, 'second', 'POST', { userId: users.third })).status).toBe(403);
  expect((await request(`${path}/${teamId}/members`, 'second', 'POST', {})).status).toBe(201);
  expect((await request(`${path}/${teamId}/members/${users.peer}`, 'second', 'DELETE')).status).toBe(403);
  expect((await request(`${path}/${teamId}/members/${users.second}`, 'second', 'DELETE')).status).toBe(204);
});

it('rejects duplicate UUIDs after normalization and invalid member roles or enrollment', async () => {
  const id = await project();
  for (const memberIds of [[users.peer, users.peer.toUpperCase()], [users.teacher], [users.outsider], [randomUUID()]]) {
    const response = await request(`projects/${id}/teams`, 'admin', 'POST', { id: randomUUID(), name: randomUUID(), memberIds });
    expect(response.status).toBe(400);
  }
  const teamId = await team(id);
  await owner.query('UPDATE pulse.memberships SET active=false WHERE tenant_id=$1 AND user_id=$2', [tenantId, users.third]);
  try {
    expect((await request(`projects/${id}/teams/${teamId}/members`, 'teacher', 'POST', { userId: users.third })).status).toBe(400);
  } finally {
    await owner.query('UPDATE pulse.memberships SET active=true WHERE tenant_id=$1 AND user_id=$2', [tenantId, users.third]);
  }
});

it('enforces configured size and one team per student per project', async () => {
  const id = await project(1);
  const first = await team(id, [users.peer]);
  const second = await team(id);
  expect((await request(`projects/${id}/teams/${first}/members`, 'second', 'POST', {})).status).toBe(409);
  expect((await request(`projects/${id}/teams/${second}/members`, 'peer', 'POST', {})).status).toBe(409);
  expect((await request(`projects/${id}/teams`, 'admin', 'POST', { id: randomUUID(), name: 'Oversized', memberIds: [users.second, users.third] })).status).toBe(409);
  const anotherProject = await project(1);
  await team(anotherProject, [users.peer]);
});

it('serializes two API instances competing for the final team place', async () => {
  const id = await project(2);
  const teamId = await team(id, [users.peer]);
  const responses = await Promise.all((['second', 'third'] as const).map((user, server) => request(`projects/${id}/teams/${teamId}/members`, user, 'POST', {}, server)));
  expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
  const rows = await owner.query('SELECT user_id FROM pulse.team_members WHERE tenant_id=$1 AND project_id=$2 AND team_id=$3', [tenantId, id, teamId]);
  expect(rows.rowCount).toBe(2);
});

it('serializes two API instances assigning one student to competing teams', async () => {
  const id = await project();
  const first = await team(id);
  const second = await team(id);
  const responses = await Promise.all([first, second].map((teamId, server) => request(`projects/${id}/teams/${teamId}/members`, 'peer', 'POST', {}, server)));
  expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
  expect((await owner.query('SELECT team_id FROM pulse.team_members WHERE tenant_id=$1 AND project_id=$2 AND user_id=$3', [tenantId, id, users.peer])).rowCount).toBe(1);
});

it('does not restore departed members when a team creation request is retried', async () => {
  const id = await project();
  const teamId = randomUUID();
  const input = { id: teamId.toUpperCase(), name: 'Retry safely', memberIds: [users.peer.toUpperCase()] };
  const path = `projects/${id.toUpperCase()}/teams`;
  expect((await request(path, 'admin', 'POST', input)).status).toBe(201);
  expect((await request(`${path}/${teamId}/members/${users.peer}`, 'peer', 'DELETE')).status).toBe(204);
  const retry = await request(path, 'admin', 'POST', input);
  expect(retry.status).toBe(201);
  expect((await retry.json()).members).toEqual([]);
  expect((await request(path, 'admin', 'POST', { ...input, name: 'Changed' })).status).toBe(409);
  expect((await request(path, 'admin', 'POST', { id: randomUUID(), name: input.name })).status).toBe(409);
});

it('makes repeated joins and removals idempotent and hides internal creation hashes', async () => {
  const id = await project();
  const teamId = await team(id);
  const path = `projects/${id}/teams/${teamId}/members`;
  for (let index = 0; index < 2; index++) expect((await request(path, 'peer', 'POST', {})).status).toBe(201);
  const list = await (await request(`projects/${id}/teams`, 'peer')).json();
  expect(list[0].members).toHaveLength(1);
  expect(list[0]).not.toHaveProperty('creationHash');
  expect(list[0].members[0]).not.toHaveProperty('subject');
  for (let index = 0; index < 2; index++) expect((await request(`${path}/${users.peer}`, 'admin', 'DELETE')).status).toBe(204);
});

it('backs tenant and project-class isolation with database policies and composite keys', async () => {
  const database = apps[0]!.get(DatabaseService);
  const id = await project();
  const teamId = await team(id);
  const rows = await database.tenant(tenantId, db => db.select().from(projects));
  expect(rows.some(row => row.id === foreignProjectId)).toBe(false);
  await expect(database.tenant(tenantId, db => db.insert(teamMembers).values({ tenantId, projectId: id, classId: privateClassId, teamId, userId: users.peer }))).rejects.toThrow();
  await expect(database.tenant(tenantId, db => db.insert(teamMembers).values({ tenantId: otherTenantId, projectId: foreignProjectId, classId: foreignClassId, teamId, userId: users.peer }))).rejects.toThrow();
});
