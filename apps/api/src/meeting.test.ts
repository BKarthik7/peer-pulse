import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { INestApplication } from '@nestjs/common';
import type { TenantRole } from '@peer-pulse/contracts';
import { createApplication } from './application.js';
import { LoginSessionService } from './login-session.service.js';

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const classId = randomUUID();
const projectId = randomUUID();
const otherProjectId = randomUUID();
const teamId = randomUUID();
const emptyTeamId = randomUUID();
const wrongTeamId = randomUUID();
const foreignSessionId = randomUUID();
const users = { admin: randomUUID(), teacher: randomUUID(), peer: randomUUID(), second: randomUUID(), outsider: randomUUID(), unassigned: randomUUID() };
const ratingId = randomUUID();
const textId = randomUUID();
const definition = { title: 'Presentation rubric', criteria: [{ id: ratingId, type: 'rating', label: 'Clarity', required: true, min: 1, max: 5, weight: 2 }, { id: textId, type: 'text', label: 'Feedback', required: false, maxLength: 2000 }] };
let rubricVersion = 0;
type User = keyof typeof users;
const roleOf = (user: User): TenantRole => user === 'unassigned' ? 'teacher' : ['second', 'outsider'].includes(user) ? 'peer' : user as TenantRole;
interface Snapshot { id: string; status: string; revision: number; serverTime: string; rounds: Array<{ id: string; status: string; position: number; presenterIds: string[]; canEvaluate: boolean; presentationDeadline: string | null; evaluationDeadline: string | null; completedAt: string | null; eligiblePeerIds?: string[] }> }
let owner: Pool;
const apps: INestApplication[] = [];
const urls: string[] = [];
let sessions: LoginSessionService;

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl');
  owner = new Pool({ connectionString: databaseUrl });
  for (const id of [tenantId, otherTenantId]) await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Meetings','https://meetings.test','peerpulse')", [id, `meetings-${id}`]);
  for (const [user, id] of Object.entries(users)) {
    await owner.query('INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)', [id, 'https://meetings.test', id, user]);
    await owner.query('INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, id, roleOf(user as User)]);
  }
  await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,'admin')", [otherTenantId, users.admin]);
  for (const id of [tenantId, otherTenantId]) {
    await owner.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Class','2026',$3)", [id, classId, users.admin]);
    await owner.query("INSERT INTO pulse.projects(tenant_id,id,class_id,title,max_team_size,created_by) VALUES($1,$2,$3,'Project',4,$4)", [id, projectId, classId, users.admin]);
  }
  await owner.query("INSERT INTO pulse.projects(tenant_id,id,class_id,title,max_team_size,created_by) VALUES($1,$2,$3,'Other project',4,$4)", [tenantId, otherProjectId, classId, users.admin]);
  await owner.query("INSERT INTO pulse.meeting_sessions(tenant_id,id,project_id,title,created_by) VALUES($1,$2,$3,'Foreign session',$4)", [otherTenantId, foreignSessionId, projectId, users.admin]);
  await owner.query('INSERT INTO pulse.class_teachers(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users.teacher]);
  for (const user of ['peer', 'second'] as const) await owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users[user]]);
  for (const id of [teamId, emptyTeamId, wrongTeamId]) await owner.query("INSERT INTO pulse.teams(tenant_id,project_id,id,name,creation_hash,created_by) VALUES($1,$2,$3,$4,'fixture',$5)", [tenantId, id === wrongTeamId ? otherProjectId : projectId, id, id, users.admin]);
  await owner.query('INSERT INTO pulse.team_members(tenant_id,project_id,class_id,team_id,user_id) VALUES($1,$2,$3,$4,$5)', [tenantId, projectId, classId, teamId, users.peer]);
  vi.stubEnv('DATABASE_URL', databaseUrl);
  for (let index = 0; index < 2; index++) {
    const app = await createApplication(true);
    await app.listen(0, '127.0.0.1');
    apps.push(app);
    urls.push(await app.getUrl());
  }
  sessions = apps[0]!.get(LoginSessionService);
  await publishRubric();
});

afterAll(async () => {
  await Promise.all(apps.map(app => app.close()));
  await owner?.query('DELETE FROM pulse.classes WHERE tenant_id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [Object.values(users)]);
  await owner?.end();
  vi.unstubAllEnvs();
});

async function request(path: string, user: User = 'teacher', body?: unknown, server = 0) {
  const session = await sessions.create({ tenantId, userId: users[user], role: roleOf(user), displayName: user });
  return fetch(`${urls[server]}/api/tenants/${tenantId}/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: `${sessions.cookieName(tenantId)}=${session.token}`, origin: 'http://localhost:5173', 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function meeting(): Promise<Snapshot> {
  const response = await request(`projects/${projectId}/sessions`, 'teacher', { id: randomUUID(), title: 'Presentation day' });
  expect(response.status).toBe(201);
  return response.json();
}
async function publishRubric() {
  const response = await request(`projects/${projectId}/rubrics`, 'teacher', { id: randomUUID(), expectedVersion: rubricVersion, definition });
  expect(response.status).toBe(201);
  const rubric = await response.json();
  rubricVersion = rubric.version;
  return rubric;
}
async function command(snapshot: Snapshot, action: string): Promise<Snapshot> {
  const response = await request(`sessions/${snapshot.id}/commands`, 'teacher', { expectedRevision: snapshot.revision, action });
  expect(response.status).toBe(201);
  return response.json();
}
async function queue(snapshot: Snapshot, team = teamId): Promise<Snapshot> {
  const response = await request(`sessions/${snapshot.id}/rounds`, 'teacher', { id: randomUUID(), teamId: team, expectedRevision: snapshot.revision, presentationSeconds: 30, evaluationSeconds: 30 });
  expect(response.status).toBe(201);
  return response.json();
}
async function roundCommand(snapshot: Snapshot, action: string, index = 0): Promise<Snapshot> {
  const response = await request(`sessions/${snapshot.id}/rounds/${snapshot.rounds[index]!.id}/commands`, 'teacher', { expectedRevision: snapshot.revision, action });
  expect(response.status).toBe(201);
  return response.json();
}
async function liveRound(): Promise<Snapshot> {
  let snapshot = await queue(await meeting());
  snapshot = await command(snapshot, 'open_lobby');
  snapshot = await command(snapshot, 'start_live');
  return roundCommand(snapshot, 'start');
}

it('persists the complete host-controlled lifecycle with monotonic revisions and deadlines', async () => {
  let snapshot = await liveRound();
  expect(snapshot.revision).toBe(4);
  expect(snapshot.status).toBe('live');
  expect(snapshot.rounds[0]!.status).toBe('presenting');
  expect(Date.parse(snapshot.rounds[0]!.presentationDeadline!) - Date.parse(snapshot.serverTime)).toBe(30_000);
  snapshot = await roundCommand(snapshot, 'open_evaluation');
  expect(snapshot.rounds[0]!.status).toBe('evaluating');
  expect(Date.parse(snapshot.rounds[0]!.evaluationDeadline!) - Date.parse(snapshot.serverTime)).toBe(30_000);
  snapshot = await roundCommand(snapshot, 'complete');
  snapshot = await command(snapshot, 'close');
  expect(snapshot.status).toBe('closed');
  expect(snapshot.revision).toBe(7);
  expect((await (await request(`sessions/${snapshot.id}`, 'peer')).json()).revision).toBe(7);
});

it('denies peer hosting, unassigned instructors, unenrolled students, and foreign sessions', async () => {
  const snapshot = await meeting();
  expect((await request(`projects/${projectId}/sessions`, 'peer', { id: randomUUID(), title: 'Forbidden' })).status).toBe(403);
  expect((await request(`sessions/${snapshot.id}/commands`, 'peer', { expectedRevision: 0, action: 'open_lobby' })).status).toBe(403);
  expect((await request(`sessions/${snapshot.id}`, 'unassigned')).status).toBe(404);
  expect((await request(`sessions/${snapshot.id}`, 'outsider')).status).toBe(404);
  expect((await request(`sessions/${foreignSessionId}`, 'admin')).status).toBe(404);
  expect((await request(`sessions/${foreignSessionId}/commands`, 'admin', { expectedRevision: 0, action: 'close' })).status).toBe(404);
});

it('makes session creation retryable without reopening a closed session', async () => {
  const snapshot = await command(await meeting(), 'close');
  const retry = await request(`projects/${projectId}/sessions`, 'teacher', { id: snapshot.id.toUpperCase(), title: 'Presentation day' });
  expect(retry.status).toBe(201);
  expect((await retry.json()).status).toBe('closed');
  expect((await request(`projects/${projectId}/sessions`, 'teacher', { id: snapshot.id, title: 'Changed' })).status).toBe(409);
  expect((await request(`sessions/${snapshot.id}/commands`, 'teacher', { expectedRevision: snapshot.revision, action: 'open_lobby' })).status).toBe(409);
});

it('accepts only one command when hosts on separate API instances use the same revision', async () => {
  const snapshot = await meeting();
  const results = await Promise.all([0, 1].map(server => request(`sessions/${snapshot.id}/commands`, 'teacher', { expectedRevision: 0, action: 'open_lobby' }, server)));
  expect(results.map(result => result.status).sort()).toEqual([201, 409]);
  const conflict = await results.find(result => result.status === 409)!.json();
  expect(conflict.error.code).toBe('REVISION_CONFLICT');
  const current = await (await request(`sessions/${snapshot.id}`)).json();
  expect(current).toMatchObject({ status: 'lobby', revision: 1 });
});

it('rejects illegal transitions, out-of-order starts, overlapping rounds, and empty presenters', async () => {
  let snapshot = await meeting();
  expect((await request(`sessions/${snapshot.id}/commands`, 'teacher', { expectedRevision: 0, action: 'start_live' })).status).toBe(409);
  snapshot = await queue(snapshot);
  snapshot = await queue(snapshot, emptyTeamId);
  snapshot = await command(await command(snapshot, 'open_lobby'), 'start_live');
  const path = (index: number) => `sessions/${snapshot.id}/rounds/${snapshot.rounds[index]!.id}/commands`;
  expect((await request(path(1), 'teacher', { expectedRevision: snapshot.revision, action: 'start' })).status).toBe(409);
  snapshot = await roundCommand(snapshot, 'start');
  expect((await request(path(1), 'teacher', { expectedRevision: snapshot.revision, action: 'start' })).status).toBe(409);
  expect((await request(path(0), 'teacher', { expectedRevision: snapshot.revision, action: 'complete' })).status).toBe(409);
  snapshot = await roundCommand(await roundCommand(snapshot, 'open_evaluation'), 'complete');
  const empty = await request(path(1), 'teacher', { expectedRevision: snapshot.revision, action: 'start' });
  expect(empty.status).toBe(409);
  expect((await empty.json()).error.code).toBe('PRESENTERS_REQUIRED');
});

it('requires teams from the same project and validates timer bounds', async () => {
  const snapshot = await meeting();
  const body = { id: randomUUID(), teamId: wrongTeamId, expectedRevision: 0, presentationSeconds: 30, evaluationSeconds: 30 };
  expect((await request(`sessions/${snapshot.id}/rounds`, 'teacher', body)).status).toBe(404);
  expect((await request(`sessions/${snapshot.id}/rounds`, 'teacher', { ...body, teamId, presentationSeconds: 0 })).status).toBe(400);
  expect((await request(`sessions/${snapshot.id}/rounds`, 'teacher', { ...body, teamId, evaluationSeconds: 1801 })).status).toBe(400);
});

it('advances an expired presentation using its original deadline', async () => {
  const snapshot = await liveRound();
  const deadline = new Date(Date.now() - 5_000);
  await owner.query('UPDATE pulse.presentation_rounds SET presentation_deadline=$1 WHERE tenant_id=$2 AND id=$3', [deadline, tenantId, snapshot.rounds[0]!.id]);
  const current: Snapshot = await (await request(`sessions/${snapshot.id}`)).json();
  expect(current.revision).toBe(snapshot.revision + 1);
  expect(current.rounds[0]!.status).toBe('evaluating');
  expect(Date.parse(current.rounds[0]!.evaluationDeadline!)).toBe(deadline.getTime() + 30_000);
});

it('recovers both expired phases after downtime without duplicate transitions on later reads', async () => {
  const snapshot = await liveRound();
  const deadline = new Date(Date.now() - 100_000);
  await owner.query('UPDATE pulse.presentation_rounds SET presentation_deadline=$1 WHERE tenant_id=$2 AND id=$3', [deadline, tenantId, snapshot.rounds[0]!.id]);
  for (const server of [1, 0]) {
    const response = await request(`sessions/${snapshot.id}`, 'teacher', undefined, server);
    const current: Snapshot = await response.json();
    expect(current.revision).toBe(snapshot.revision + 2);
    expect(current.rounds[0]!.status).toBe('completed');
    expect(Date.parse(current.rounds[0]!.completedAt!)).toBe(deadline.getTime() + 30_000);
  }
  const events = await owner.query("SELECT event FROM pulse.audit_events WHERE tenant_id=$1 AND subject_id=$2 AND event IN ('round.evaluation_opened','round.completed')", [tenantId, snapshot.id]);
  expect(events.rows).toHaveLength(2);
});

it('freezes evaluation eligibility and prevents departed presenters from evaluating their team', async () => {
  let snapshot = await liveRound();
  await owner.query('DELETE FROM pulse.team_members WHERE tenant_id=$1 AND project_id=$2 AND user_id=$3', [tenantId, projectId, users.peer]);
  await owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users.outsider]);
  try {
    snapshot = await roundCommand(snapshot, 'open_evaluation');
    for (const [user, eligible] of [['peer', false], ['second', true], ['outsider', false]] as const) {
      const view: Snapshot = await (await request(`sessions/${snapshot.id}`, user)).json();
      expect(view.rounds[0]!.canEvaluate).toBe(eligible);
      expect(view.rounds[0]!.presenterIds).toEqual([users.peer]);
      expect(view.rounds[0]).not.toHaveProperty('eligiblePeerIds');
    }
  } finally {
    await owner.query('INSERT INTO pulse.team_members(tenant_id,project_id,class_id,team_id,user_id) VALUES($1,$2,$3,$4,$5)', [tenantId, projectId, classId, teamId, users.peer]);
    await owner.query('DELETE FROM pulse.class_enrollments WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3', [tenantId, classId, users.outsider]);
  }
});

it('closes an active round and survives an API restart using persisted state', async () => {
  const snapshot = await command(await liveRound(), 'close');
  expect(snapshot.rounds[0]!.status).toBe('completed');
  await apps[1]!.close();
  apps[1] = await createApplication(true);
  await apps[1]!.listen(0, '127.0.0.1');
  urls[1] = await apps[1]!.getUrl();
  const restored = await (await request(`sessions/${snapshot.id}`, 'peer', undefined, 1)).json();
  expect(restored).toMatchObject({ status: 'closed', revision: snapshot.revision });
  expect(restored.rounds[0].status).toBe('completed');
});

it('rolls back a state transition if its audit write fails', async () => {
  const snapshot = await meeting();
  await owner.query(`CREATE FUNCTION pulse.reject_meeting_audit_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.subject_id='${snapshot.id}'::uuid AND NEW.event='session.lobby' THEN RAISE EXCEPTION 'deliberate test failure'; END IF; RETURN NEW; END $$`);
  await owner.query('CREATE TRIGGER reject_meeting_audit_fixture BEFORE INSERT ON pulse.audit_events FOR EACH ROW EXECUTE FUNCTION pulse.reject_meeting_audit_fixture()');
  try {
    expect((await request(`sessions/${snapshot.id}/commands`, 'teacher', { expectedRevision: 0, action: 'open_lobby' })).status).toBe(500);
    const current = await (await request(`sessions/${snapshot.id}`)).json();
    expect(current).toMatchObject({ status: 'draft', revision: 0 });
  } finally {
    await owner.query('DROP TRIGGER reject_meeting_audit_fixture ON pulse.audit_events');
    await owner.query('DROP FUNCTION pulse.reject_meeting_audit_fixture()');
  }
});

it('publishes rating and text versions and freezes a round while later rounds use the new rubric', async () => {
  const first = await publishRubric();
  let snapshot = await liveRound();
  const path = `sessions/${snapshot.id}/rounds/${snapshot.rounds[0]!.id}/rubric`;
  const second = await publishRubric();
  expect(second.version).toBe(first.version + 1);
  const frozen = await (await request(path, 'second')).json();
  expect(frozen).toMatchObject({ id: first.id, definition, definitionHash: first.definitionHash });
  snapshot = await roundCommand(await roundCommand(snapshot, 'open_evaluation'), 'complete');
  snapshot = await queue(snapshot);
  snapshot = await roundCommand(snapshot, 'start', 1);
  expect((await (await request(`sessions/${snapshot.id}/rounds/${snapshot.rounds[1]!.id}/rubric`, 'second')).json()).id).toBe(second.id);
  const history = await (await request(`projects/${projectId}/rubrics`, 'peer')).json();
  expect(history.currentVersionId).toBe(second.id);
  expect(history.versions[0].id).toBe(second.id);
});

it('serializes rubric publication across API instances and retries without restoring an old version', async () => {
  const expectedVersion = rubricVersion;
  const bodies = [0, 1].map(() => ({ id: randomUUID(), expectedVersion, definition }));
  const responses = await Promise.all(bodies.map((body, server) => request(`projects/${projectId}/rubrics`, 'teacher', body, server)));
  expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
  const winner = responses.findIndex(response => response.status === 201);
  const created = await responses[winner]!.json();
  rubricVersion = created.version;
  const next = await publishRubric();
  const retry = await request(`projects/${projectId}/rubrics`, 'teacher', { definition: { criteria: definition.criteria, title: definition.title }, expectedVersion, id: bodies[winner]!.id });
  expect(retry.status).toBe(201);
  expect((await retry.json()).id).toBe(created.id);
  expect((await (await request(`projects/${projectId}/rubrics`)).json()).currentVersionId).toBe(next.id);
  expect((await request(`projects/${projectId}/rubrics`, 'teacher', { ...bodies[winner], definition: { ...definition, title: 'Different' } })).status).toBe(409);
});

it('rejects malformed criteria and denies peer, unassigned teacher, outsider and cross-tenant rubric access', async () => {
  const body = { id: randomUUID(), expectedVersion: rubricVersion, definition };
  for (const criteria of [[], [definition.criteria[1]], [definition.criteria[0], definition.criteria[0]], [{ ...definition.criteria[0], min: 5, max: 1 }], [{ ...definition.criteria[0], weight: 0 }], [{ ...definition.criteria[1], maxLength: 4001 }, definition.criteria[0]]]) {
    expect((await request(`projects/${projectId}/rubrics`, 'teacher', { ...body, definition: { ...definition, criteria } })).status).toBe(400);
  }
  expect((await request(`projects/${projectId}/rubrics`, 'peer', body)).status).toBe(403);
  expect((await request(`projects/${projectId}/rubrics`, 'unassigned', body)).status).toBe(404);
  expect((await request(`projects/${projectId}/rubrics`, 'outsider')).status).toBe(404);
  const foreign = await owner.query('SELECT id FROM pulse.presentation_rounds WHERE tenant_id=$1 LIMIT 1', [tenantId]);
  expect((await request(`sessions/${foreignSessionId}/rounds/${foreign.rows[0].id}/rubric`, 'admin')).status).toBe(404);
});

it('requires a rubric for a new round and keeps unstarted or legacy rounds explicit', async () => {
  const current = await owner.query('SELECT rubric_version_id FROM pulse.project_rubrics WHERE tenant_id=$1 AND project_id=$2', [tenantId, projectId]);
  await owner.query('DELETE FROM pulse.project_rubrics WHERE tenant_id=$1 AND project_id=$2', [tenantId, projectId]);
  try {
    const snapshot = await command(await command(await queue(await meeting()), 'open_lobby'), 'start_live');
    const path = `sessions/${snapshot.id}/rounds/${snapshot.rounds[0]!.id}`;
    expect((await request(`${path}/rubric`, 'peer')).status).toBe(409);
    const response = await request(`${path}/commands`, 'teacher', { expectedRevision: snapshot.revision, action: 'start' });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('RUBRIC_REQUIRED');
    expect((await (await request(`sessions/${snapshot.id}`)).json()).revision).toBe(snapshot.revision);
  } finally {
    await owner.query('INSERT INTO pulse.project_rubrics(tenant_id,project_id,rubric_version_id) VALUES($1,$2,$3)', [tenantId, projectId, current.rows[0].rubric_version_id]);
  }
});

it('enforces immutable definitions, frozen references and tenant isolation in PostgreSQL', async () => {
  const snapshot = await liveRound();
  const first = await (await request(`sessions/${snapshot.id}/rounds/${snapshot.rounds[0]!.id}/rubric`)).json();
  const second = await publishRubric();
  await expect(owner.query('UPDATE pulse.presentation_rounds SET rubric_version_id=$1 WHERE tenant_id=$2 AND id=$3', [second.id, tenantId, snapshot.rounds[0]!.id])).rejects.toThrow('Round rubric is immutable');
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE peerpulse_app');
    await client.query("SELECT set_config('pulse.tenant_id',$1,true)", [otherTenantId]);
    expect((await client.query('SELECT id FROM pulse.rubric_versions WHERE id=$1', [first.id])).rows).toHaveLength(0);
    await expect(client.query('UPDATE pulse.rubric_versions SET definition=definition WHERE id=$1', [first.id])).rejects.toThrow('permission denied');
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
