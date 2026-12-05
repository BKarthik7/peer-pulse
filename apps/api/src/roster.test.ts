import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { INestApplication } from '@nestjs/common';
import type { RosterPreview, TenantRole } from '@peer-pulse/contracts';
import { createApplication } from './application.js';
import { LoginSessionService } from './login-session.service.js';

const tenantId = randomUUID();
const classId = randomUUID();
const users = { admin: randomUUID(), teacher: randomUUID(), peer: randomUUID() };
const inserted: string[] = [];
let owner: Pool;
let app: INestApplication;
let sessions: LoginSessionService;
let apiUrl: string;

beforeAll(async () => {
  const databaseUrl = inject('databaseUrl');
  owner = new Pool({ connectionString: databaseUrl });
  await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Roster','https://roster.test','peerpulse')", [tenantId, `roster-${tenantId}`]);
  for (const [role, userId] of Object.entries(users)) {
    await owner.query('INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)', [userId, 'https://roster.test', userId, role]);
    await owner.query('INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, userId, role]);
  }
  await owner.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Roster class','2026',$3)", [tenantId, classId, users.admin]);
  await owner.query('INSERT INTO pulse.class_teachers(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users.teacher]);
  vi.stubEnv('DATABASE_URL', databaseUrl);
  app = await createApplication(true);
  await app.listen(0, '127.0.0.1');
  apiUrl = await app.getUrl();
  sessions = app.get(LoginSessionService);
});

afterAll(async () => {
  await app?.close();
  const members = await owner?.query('SELECT user_id FROM pulse.memberships WHERE tenant_id=$1', [tenantId]);
  inserted.push(...members.rows.map(row => row.user_id));
  await owner?.query('DELETE FROM pulse.classes WHERE tenant_id=$1', [tenantId]);
  await owner?.query('DELETE FROM pulse.tenants WHERE id=$1', [tenantId]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [[...Object.values(users), ...inserted]]);
  await owner?.end();
  vi.unstubAllEnvs();
});

async function headers(role: keyof typeof users) {
  const session = await sessions.create({ tenantId, userId: users[role], role: role as TenantRole, displayName: role });
  return { cookie: `${sessions.cookieName(tenantId)}=${session.token}`, origin: 'http://localhost:5173', 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' };
}

async function post(action: string, role: keyof typeof users, body: unknown) {
  return fetch(`${apiUrl}/api/tenants/${tenantId}/classes/${classId}/roster/${action}`, { method: 'POST', headers: await headers(role), body: JSON.stringify(body) });
}

async function preview(csv: string, role: keyof typeof users = 'admin'): Promise<RosterPreview> {
  const response = await post('preview', role, { csv });
  expect(response.status).toBe(201);
  return response.json();
}

it('previews without side effects and imports exact quoted SSO subjects atomically', async () => {
  const subject = ` opaque-${randomUUID()} `;
  const csv = `subject,display_name,student_reference\n"${subject}","Doe, Jane",STUDENT-01`;
  const report = await preview(csv);
  expect(report.errors).toHaveLength(0);
  expect(report.rows[0]).toMatchObject({ subject, displayName: 'Doe, Jane', action: 'provision' });
  const before = await owner.query('SELECT id FROM pulse.identities WHERE issuer=$1 AND subject=$2', ['https://roster.test', subject]);
  expect(before.rowCount).toBe(0);
  expect((await post('import', 'admin', { csv, digest: report.digest })).status).toBe(201);
  expect((await post('import', 'admin', { csv, digest: report.digest })).status).toBe(201);
  const after = await owner.query('SELECT i.id FROM pulse.identities i JOIN pulse.class_enrollments e ON e.user_id=i.id WHERE e.tenant_id=$1 AND e.class_id=$2 AND i.subject=$3', [tenantId, classId, subject]);
  expect(after.rowCount).toBe(1);
});

it('reports duplicate rows and refuses the whole batch', async () => {
  const subject = `duplicate-${randomUUID()}`;
  const csv = `subject,display_name,student_reference\n${subject},First,REF-X\n${subject},Second,REF-X`;
  const report = await preview(csv);
  expect(report.errors.some(error => error.row === 3)).toBe(true);
  expect((await post('import', 'admin', { csv, digest: report.digest })).status).toBe(422);
  expect((await owner.query('SELECT id FROM pulse.identities WHERE subject=$1', [subject])).rowCount).toBe(0);
});

it('revalidates saved previews and rejects changed CSV', async () => {
  const csv = `subject,display_name\n${users.peer},Peer`;
  const report = await preview(csv);
  expect((await post('import', 'admin', { csv: `${csv}\nnew,New student`, digest: report.digest })).status).toBe(409);
  await owner.query('UPDATE pulse.memberships SET active=false WHERE tenant_id=$1 AND user_id=$2', [tenantId, users.peer]);
  try {
    expect((await post('import', 'admin', { csv, digest: report.digest })).status).toBe(422);
  } finally {
    await owner.query('UPDATE pulse.memberships SET active=true WHERE tenant_id=$1 AND user_id=$2', [tenantId, users.peer]);
  }
});

it('lets assigned teachers enroll existing peers and requires staff provisioning for new identities', async () => {
  const existing = `subject,display_name\n${users.peer},Peer`;
  const report = await preview(existing, 'teacher');
  expect(report.errors).toHaveLength(0);
  expect((await post('import', 'teacher', { csv: existing, digest: report.digest })).status).toBe(201);
  const unknown = `subject,display_name\nunknown-${randomUUID()},Unknown`;
  const blocked = await preview(unknown, 'teacher');
  expect(blocked.errors).toHaveLength(1);
  expect((await post('import', 'teacher', { csv: unknown, digest: blocked.digest })).status).toBe(422);
  expect((await post('preview', 'peer', { csv: existing })).status).toBe(403);
});

it('rejects role-bearing CSV headers and conflicting existing student references', async () => {
  expect((await post('preview', 'admin', { csv: 'subject,display_name,role\nnew,New,admin' })).status).toBe(400);
  const conflict = await preview(`subject,display_name,student_reference\nnew-${randomUUID()},New,STUDENT-01`);
  expect(conflict.errors.some(error => error.message.includes('another enrolled student'))).toBe(true);
});

it('allows enrolled peers to read the roster without disclosing OIDC subjects', async () => {
  const response = await fetch(`${apiUrl}/api/tenants/${tenantId}/classes/${classId}/roster`, { headers: await headers('peer') });
  expect(response.status).toBe(200);
  const rows = await response.json();
  expect(rows.some((row: { userId: string }) => row.userId === users.peer)).toBe(true);
  expect(rows.every((row: Record<string, unknown>) => !('subject' in row))).toBe(true);
});

it('returns a correlated upload-limit error from the actual application entry point', async () => {
  const response = await post('preview', 'admin', { csv: 'x'.repeat(1_100_000) });
  expect(response.status).toBe(413);
  const body = await response.json();
  expect(body.error.code).toBe('PAYLOAD_TOO_LARGE');
  expect(body.error.traceId).toBe(response.headers.get('x-trace-id'));
});

it('rolls back newly provisioned identities and enrollments after a mid-batch database failure', async () => {
  const first = `a-${randomUUID()}`;
  const second = `z-${randomUUID()}`;
  const csv = `subject,display_name,student_reference\n${first},First,ROLLBACK-FIRST\n${second},Second,ROLLBACK-FAIL`;
  const report = await preview(csv);
  await owner.query("CREATE FUNCTION pulse.reject_roster_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.student_reference='ROLLBACK-FAIL' THEN RAISE EXCEPTION 'deliberate test failure'; END IF; RETURN NEW; END $$");
  await owner.query('CREATE TRIGGER reject_roster_fixture BEFORE INSERT OR UPDATE ON pulse.class_enrollments FOR EACH ROW EXECUTE FUNCTION pulse.reject_roster_fixture()');
  try {
    expect((await post('import', 'admin', { csv, digest: report.digest })).status).toBe(500);
    const identities = await owner.query('SELECT id FROM pulse.identities WHERE issuer=$1 AND subject=ANY($2)', ['https://roster.test', [first, second]]);
    expect(identities.rowCount).toBe(0);
    const enrollments = await owner.query("SELECT user_id FROM pulse.class_enrollments WHERE tenant_id=$1 AND student_reference='ROLLBACK-FIRST'", [tenantId]);
    expect(enrollments.rowCount).toBe(0);
  } finally {
    await owner.query('DROP TRIGGER reject_roster_fixture ON pulse.class_enrollments');
    await owner.query('DROP FUNCTION pulse.reject_roster_fixture()');
  }
});

it('serializes concurrent imports that claim the same student reference', async () => {
  const reference = `RACE-${randomUUID()}`;
  const csvs = [1, 2].map(index => `subject,display_name,student_reference\nrace-${randomUUID()},Student ${index},${reference}`);
  const reports = await Promise.all(csvs.map(csv => preview(csv)));
  const results = await Promise.all(csvs.map((csv, index) => post('import', 'admin', { csv, digest: reports[index]!.digest })));
  expect(results.map(response => response.status).sort()).toEqual([201, 422]);
  const rows = await owner.query('SELECT user_id FROM pulse.class_enrollments WHERE tenant_id=$1 AND class_id=$2 AND student_reference=$3', [tenantId, classId, reference]);
  expect(rows.rowCount).toBe(1);
});

it('previews a full five-hundred-row batch larger than the default HTTP parser limit', async () => {
  const csv = 'subject,display_name\n' + Array.from({ length: 500 }, (_, index) => `${String(index).padStart(3, '0')}-${'s'.repeat(210)},${'N'.repeat(100)}`).join('\n');
  expect(Buffer.byteLength(csv)).toBeGreaterThan(100_000);
  const report = await preview(csv);
  expect(report.rowCount).toBe(500);
  expect(report.errors).toHaveLength(0);
});
